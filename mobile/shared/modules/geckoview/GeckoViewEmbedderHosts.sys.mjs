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
 */
export const GeckoViewEmbedderHosts = {
  hosts: new Set(),
  observing: false,

  onEvent(aEvent, aData, aCallback) {
    debug`onEvent ${aEvent}`;
    if (aEvent !== "GeckoView:Embedder:SetHosts") {
      return;
    }
    this.hosts = new Set(aData.hosts.map(host => host.toLowerCase()));
    const observe = this.hosts.size > 0;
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
    if (!this.hosts.has(channel.URI.host)) {
      return;
    }
    channel.suspend();
    this.answer(channel);
  },

  async answer(aChannel) {
    try {
      // Asked of the session the request is for, as an embedder serves its
      // hosts per view (Tauri's scheme handlers are per webview).
      const dispatcher = sessionDispatcher(aChannel);
      if (!dispatcher) {
        throw new Error("not from a session");
      }
      const response = await dispatcher.sendRequestForResult(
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
    } catch (e) {
      warn`${aChannel.URI.spec} failed: ${e}`;
      aChannel.cancel(Cr.NS_ERROR_FAILURE);
    }
    aChannel.resume();
  },
};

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

/** The request body, base64-encoded, or "" when there is none. */
function requestBody(aChannel) {
  const stream =
    aChannel instanceof Ci.nsIUploadChannel ? aChannel.uploadStream : null;
  if (!stream) {
    return "";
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
  return bytes.toBase64();
}

/**
 * @param {{status: number, statusText?: string, headers: Array<[string, string]>, body: string}} aResponse
 *        The embedder's answer; `body` is base64.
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
  replaced.responseBody = byteString(Uint8Array.fromBase64(aResponse.body));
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
