/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { GeckoViewUtils } from "resource://gre/modules/GeckoViewUtils.sys.mjs";

const { debug, warn } = GeckoViewUtils.initLogging("EmbedderHosts");

/**
 * Serves an embedder's own hosts (an app's https://tauri.localhost, say) from
 * the embedder instead of the network, as WKURLSchemeHandler does for WebKit.
 *
 * A request to a registered host is held before it connects, its method,
 * headers and body go to the session it is for as
 * "GeckoView:Embedder:HostRequest", and the answer becomes the response (nsIHttpChannelInternal's response
 * override, which WebDriver BiDi's network.provideResponse also uses). The
 * origin stays an ordinary https one, so storage, secure-context APIs and
 * CORS work as they do for any site. Content processes need nothing: every
 * http(s) channel lives in the parent.
 *
 * Off until the embedder registers hosts with "GeckoView:Embedder:SetHosts";
 * an embedder showing the web never should.
 *
 * With "GeckoView:Embedder:CheckNavigation", it also asks the session about
 * every top-level http(s) document load, redirects included, as
 * "GeckoView:OnLoadRequest" (the same question Android's GeckoView asks from
 * DocumentLoadListener, which only Android builds compile), and cancels the
 * ones the session handles.
 *
 * With the "geckoview.embedder.refuseBackgroundRequests" pref, read at
 * startup so it covers Gecko's first requests, it refuses every http(s)
 * request Gecko makes for itself (system principal, no session: remote
 * settings, captive-portal checks, update pings) unless its host is in
 * "geckoview.embedder.backgroundRequestHosts" (comma-separated). OCSP
 * requests and the proxy auto-config file always pass: refusing them breaks
 * revocation checks and proxied networks. Requests pages make, workers'
 * included, carry the page's principal and are never refused here.
 */
export const GeckoViewEmbedderHosts = {
  hosts: new Set(),
  checkNavigation: false,
  refuseBackground: false,
  backgroundHosts: new Set(),
  observing: false,

  init() {
    this.refuseBackground = Services.prefs.getBoolPref(
      "geckoview.embedder.refuseBackgroundRequests",
      false
    );
    this.backgroundHosts = new Set(
      Services.prefs
        .getStringPref("geckoview.embedder.backgroundRequestHosts", "")
        .split(",")
        .map(host => host.trim().toLowerCase())
        .filter(Boolean)
    );
    this.updateObserver();
  },

  onEvent(aEvent, aData, aCallback) {
    debug`onEvent ${aEvent}`;
    if (aEvent === "GeckoView:Embedder:SetHosts") {
      this.hosts = new Set(aData.hosts.map(host => host.toLowerCase()));
    } else if (aEvent === "GeckoView:Embedder:CheckNavigation") {
      this.checkNavigation = !!aData.enabled;
    } else {
      return;
    }
    this.updateObserver();
    aCallback?.onSuccess();
  },

  updateObserver() {
    const observe =
      this.hosts.size > 0 || this.checkNavigation || this.refuseBackground;
    if (observe !== this.observing) {
      if (observe) {
        Services.obs.addObserver(this, "http-on-modify-request");
      } else {
        Services.obs.removeObserver(this, "http-on-modify-request");
      }
      this.observing = observe;
    }
  },

  observe(aSubject) {
    const channel = aSubject.QueryInterface(Ci.nsIHttpChannel);
    if (this.refuseBackground && this.isRefusedBackground(channel)) {
      warn`${channel.URI.spec} refused: a background request`;
      channel.cancel(Cr.NS_ERROR_ABORT);
      return;
    }
    const isHost = this.hosts.has(channel.URI.host);
    // A document load with no parent: Gecko's own requests have no parent
    // either, so isTopLevelLoad alone would count them.
    const isNavigation =
      this.checkNavigation &&
      channel.loadInfo.isTopLevelLoad &&
      channel.loadInfo.externalContentPolicyType ===
        Ci.nsIContentPolicy.TYPE_DOCUMENT;
    if (!isHost && !isNavigation) {
      return;
    }
    channel.suspend();
    this.handle(channel, isHost, isNavigation);
  },

  async handle(aChannel, aIsHost, aIsNavigation) {
    try {
      // Asked of the session the request is for, as an embedder serves its
      // hosts and guards its navigation per view (Tauri's handlers are per
      // webview).
      const dispatcher = sessionDispatcher(aChannel);
      if (!dispatcher) {
        throw new Error("not from a session");
      }
      if (aIsNavigation && (await isRefused(dispatcher, aChannel))) {
        debug`${aChannel.URI.spec} refused`;
        aChannel.cancel(Cr.NS_BINDING_ABORTED);
      } else if (aIsHost) {
        await answer(dispatcher, aChannel);
      }
    } catch (e) {
      warn`${aChannel.URI.spec} failed: ${e}`;
      aChannel.cancel(Cr.NS_ERROR_FAILURE);
    }
    aChannel.resume();
  },

  /** Whether `aChannel` is a request Gecko makes for itself that isn't allowed. */
  isRefusedBackground(aChannel) {
    if (
      !aChannel.loadInfo.triggeringPrincipal?.isSystemPrincipal ||
      sessionDispatcher(aChannel) ||
      this.backgroundHosts.has(aChannel.URI.host)
    ) {
      return false;
    }
    if (aChannel.QueryInterface(Ci.nsIHttpChannelInternal).isOCSP) {
      return false;
    }
    return !isProxyConfig(aChannel.URI);
  },
};

/** Whether `aURI` is the proxy auto-config file the network settings name. */
function isProxyConfig(aURI) {
  switch (Services.prefs.getIntPref("network.proxy.type", 0)) {
    case Ci.nsIProtocolProxyService.PROXYCONFIG_PAC:
      return (
        aURI.spec ===
        Services.prefs.getStringPref("network.proxy.autoconfig_url", "")
      );
    case Ci.nsIProtocolProxyService.PROXYCONFIG_WPAD:
      return aURI.host === "wpad";
    case Ci.nsIProtocolProxyService.PROXYCONFIG_SYSTEM:
      try {
        return (
          aURI.spec ===
          Cc["@mozilla.org/system-proxy-settings;1"].getService(
            Ci.nsISystemProxySettings
          ).PACURI
        );
      } catch {
        return false;
      }
    default:
      return false;
  }
}

/** Whether the session handles (and so stops) the top-level load `aChannel`. */
async function isRefused(aDispatcher, aChannel) {
  const { loadInfo } = aChannel;
  const isRedirect = !!(aChannel.loadFlags & Ci.nsIChannel.LOAD_REPLACE);
  return aDispatcher.sendRequestForResult("GeckoView:OnLoadRequest", {
    uri: aChannel.URI.spec,
    triggerUri: loadInfo.triggeringPrincipal?.URI?.spec ?? null,
    where: Ci.nsIBrowserDOMWindow.OPEN_CURRENTWINDOW,
    flags: isRedirect ? Ci.nsIWebNavigation.LOAD_FLAGS_IS_REDIRECT : 0,
    hasUserGesture: loadInfo.hasValidUserGestureActivation,
    isDirectNavigation: false,
  });
}

/** Serves `aChannel` with the session's answer. */
async function answer(aDispatcher, aChannel) {
  const response = await aDispatcher.sendRequestForResult(
    "GeckoView:Embedder:HostRequest",
    {
      url: aChannel.URI.spec,
      method: aChannel.requestMethod,
      headers: requestHeaders(aChannel),
      body: requestBody(aChannel),
    }
  );
  aChannel
    .QueryInterface(Ci.nsIHttpChannelInternal)
    .setResponseOverride(replacedResponse(response));
}

/** The event dispatcher of the session `aChannel` loads for, if any. */
function sessionDispatcher(aChannel) {
  // The document's own context for a navigation (a top-level load has no
  // context performing it), the worker's page for a worker's request.
  const { loadInfo } = aChannel;
  const context =
    loadInfo.targetBrowsingContext ?? loadInfo.associatedBrowsingContext;
  return context?.top.embedderElement?.documentGlobal?.moduleManager
    ?.eventDispatcher;
}

/**
 * Android's event dispatcher carries neither arrays of arrays nor byte arrays
 * from Java to JavaScript, so there headers travel as {name, value} bundles
 * and response bodies as base64. Remove once widget/android's GeckoBundle
 * conversions box both, as Apple's EventDispatcher.mm does.
 */
const isAndroid = Services.appinfo.OS === "Android";

function requestHeaders(aChannel) {
  const headers = [];
  aChannel.visitRequestHeaders({
    visitHeader(name, value) {
      headers.push(isAndroid ? { name, value } : [name, value]);
    },
  });
  return headers;
}

/** The request body, empty when there is none. */
function requestBody(aChannel) {
  const stream =
    aChannel instanceof Ci.nsIUploadChannel ? aChannel.uploadStream : null;
  if (!stream) {
    return new Uint8Array();
  }
  if (stream instanceof Ci.nsISeekableStream) {
    stream.seek(Ci.nsISeekableStream.NS_SEEK_SET, 0);
  }
  const binary = Cc["@mozilla.org/binaryinputstream;1"].createInstance(
    Ci.nsIBinaryInputStream
  );
  binary.setInputStream(stream);
  const bytes = new Uint8Array(binary.readByteArray(stream.available()));
  if (stream instanceof Ci.nsISeekableStream) {
    stream.seek(Ci.nsISeekableStream.NS_SEEK_SET, 0);
  }
  return bytes;
}

/**
 * @param {{status: number, statusText?: string, headers: Array<[string, string]>, body: Uint8Array}} aResponse
 *        The embedder's answer. On Android, headers are {name, value} objects
 *        and the body is a base64 string (see isAndroid).
 */
function replacedResponse(aResponse) {
  const replaced = Cc[
    "@mozilla.org/network/replaced-http-response;1"
  ].createInstance(Ci.nsIReplacedHttpResponse);
  replaced.responseStatus = aResponse.status;
  replaced.responseStatusText = aResponse.statusText ?? "";
  for (const header of aResponse.headers ?? []) {
    const [name, value] = isAndroid ? [header.name, header.value] : header;
    replaced.setResponseHeader(name, value, true);
  }
  // atob already gives one char per byte.
  replaced.responseBody = isAndroid
    ? atob(aResponse.body ?? "")
    : byteString(aResponse.body);
  return replaced;
}

/** One char per byte, as XPCOM's ACString takes binary data. */
function byteString(aBytes) {
  const chunk = 0x8000;
  let result = "";
  for (let i = 0; i < aBytes.length; i += chunk) {
    result += String.fromCharCode(...aBytes.subarray(i, i + chunk));
  }
  return result;
}
