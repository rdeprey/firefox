/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { GeckoViewActorParent } from "resource://gre/modules/GeckoViewActorParent.sys.mjs";

// Passes a trusted document's window.ipc.postMessage to the embedder (see
// GeckoViewEmbedder.sys.mjs).
export class GeckoViewEmbedderParent extends GeckoViewActorParent {
  receiveMessage(aMessage) {
    if (aMessage.name !== "Message") {
      return;
    }
    // The child checked the document's origin, but a compromised content
    // process could lie about it: check what the parent knows.
    const origin = this.manager.documentPrincipal.originNoSuffix;
    const config = Services.ppmm.sharedData.get(
      `GeckoViewEmbedder:${this.browsingContext.browserId}`
    );
    if (!config?.origins.includes(origin)) {
      return;
    }
    this.eventDispatcher?.sendRequest("GeckoView:Embedder:Message", {
      body: aMessage.data.body,
      url: this.manager.documentURI.spec,
    });
  }
}
