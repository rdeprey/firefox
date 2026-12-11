/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { GeckoViewModule } from "resource://gre/modules/GeckoViewModule.sys.mjs";

/**
 * Lets an embedder that shows its own app in a session (rather than the web)
 * talk to it, as WKWebView's user scripts, script message handlers and
 * evaluateJavaScript do:
 *
 * - "GeckoView:Embedder:SetScripts" {origins, scripts: [{script,
 *   mainFrameOnly}]}: scripts every document from one of `origins` runs
 *   before its own, in the page's world. Those documents also get
 *   window.ipc.postMessage(string), which reaches the embedder as
 *   "GeckoView:Embedder:Message" {body, url}.
 * - "GeckoView:Embedder:Eval" {script}: run a script in the session's top
 *   document, if it is from one of `origins`.
 *
 * Until SetScripts, no document gets anything.
 */
export class GeckoViewEmbedder extends GeckoViewModule {
  onInit() {
    this.registerListener([
      "GeckoView:Embedder:SetScripts",
      "GeckoView:Embedder:Eval",
    ]);
  }

  onDestroy() {
    Services.ppmm.sharedData.delete(this.sharedDataKey);
  }

  get sharedDataKey() {
    return `GeckoViewEmbedder:${this.browser.browserId}`;
  }

  onEvent(aEvent, aData) {
    switch (aEvent) {
      case "GeckoView:Embedder:SetScripts": {
        // Content processes read this synchronously when a document starts,
        // before any of its scripts run.
        Services.ppmm.sharedData.set(this.sharedDataKey, {
          origins: aData.origins,
          scripts: aData.scripts,
        });
        Services.ppmm.sharedData.flush();
        break;
      }
      case "GeckoView:Embedder:Eval": {
        this.browser.browsingContext.currentWindowGlobal
          ?.getActor("GeckoViewEmbedder")
          .sendAsyncMessage("Eval", { script: aData.script });
        break;
      }
    }
  }
}

const { debug, warn } = GeckoViewEmbedder.initLogging("GeckoViewEmbedder");
