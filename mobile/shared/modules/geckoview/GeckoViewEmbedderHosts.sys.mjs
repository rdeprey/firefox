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
 */
export const GeckoViewEmbedderHosts = {
  hosts: new Set(),
  checkNavigation: false,
  observing: false,

  onEvent(aEvent, aData, aCallback) {
    debug`onEvent ${aEvent}`;
    if (aEvent === "GeckoView:Embedder:SetHosts") {
      this.hosts = new Set(aData.hosts.map(host => host.toLowerCase()));
    } else if (aEvent === "GeckoView:Embedder:CheckNavigation") {
      this.checkNavigation = !!aData.enabled;
    } else {
      return;
    }
    const observe = this.hosts.size > 0 || this.checkNavigation;
    if (observe !== this.observing) {
      if (observe) {
        Services.obs.addObserver(this, "http-on-modify-request");
      } else {
        Services.obs.removeObserver(this, "http-on-modify-request");
      }
      this.observing = observe;
    }
    aCallback?.onSuccess();
  },

  observe(aSubject) {
    const channel = aSubject.QueryInterface(Ci.nsIHttpChannel);
    const isHost = this.hosts.has(channel.URI.host);
    const isNavigation =
      this.checkNavigation && channel.loadInfo.isTopLevelLoad;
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
};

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

function requestHeaders(aChannel) {
  const headers = [];
  aChannel.visitRequestHeaders({
    visitHeader(name, value) {
      headers.push([name, value]);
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
 *        The embedder's answer.
 */
function replacedResponse(aResponse) {
  const replaced = Cc[
    "@mozilla.org/network/replaced-http-response;1"
  ].createInstance(Ci.nsIReplacedHttpResponse);
  replaced.responseStatus = aResponse.status;
  replaced.responseStatusText = aResponse.statusText ?? "";
  for (const [name, value] of aResponse.headers) {
    replaced.setResponseHeader(name, value, true);
  }
  replaced.responseBody = byteString(aResponse.body);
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
