/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { GeckoViewActorChild } from "resource://gre/modules/GeckoViewActorChild.sys.mjs";

// Compiled scripts, by source, for this content process. A script compiles
// once and then runs synchronously in every document that wants it.
const compiled = new Map();

/**
 * The script for `source`, compiling it if needed: a PrecompiledScript once
 * compiled, a promise of one until then. Running it with executeInGlobal puts
 * it in the page's own world, as a page script, but without the page's CSP
 * (as extensions' MAIN-world scripts run).
 */
function compile(source) {
  let entry = compiled.get(source);
  if (!entry) {
    const promise = compileUncached(source);
    entry = { promise };
    promise.then(script => (entry.script = script));
    compiled.set(source, entry);
  }
  return entry.script ?? entry.promise;
}

/** A promise of the PrecompiledScript for a script that runs once. */
function compileUncached(source) {
  return ChromeUtils.compileScript(
    `data:text/javascript,${encodeURIComponent(source)}`,
    { filename: "<embedder script>" }
  );
}

// Runs the embedder's scripts in its own documents (see
// GeckoViewEmbedder.sys.mjs).
export class GeckoViewEmbedderChild extends GeckoViewActorChild {
  #evals = Promise.resolve();

  get config() {
    const config = Services.cpmm.sharedData.get(
      `GeckoViewEmbedder:${this.browsingContext.browserId}`
    );
    const origin = this.document?.nodePrincipal.originNoSuffix;
    return config?.origins.includes(origin) ? config : null;
  }

  handleEvent(aEvent) {
    // DOMDocElementInserted: the document has its root element and no script
    // of its own has run yet.
    if (aEvent.target !== this.document) {
      return;
    }
    const config = this.config;
    if (!config) {
      return;
    }
    this.defineIpc();
    const isTop = this.browsingContext === this.browsingContext.top;
    const scripts = config.scripts
      .filter(({ mainFrameOnly }) => isTop || !mainFrameOnly)
      .map(({ script }) => compile(script));
    if (scripts.every(script => !(script instanceof Promise))) {
      this.run(scripts);
      return;
    }
    const ready = Promise.all(scripts);
    this.document.blockParsing(ready, { blockScriptCreated: false });
    ready.then(compiledScripts => this.run(compiledScripts));
  }

  run(aScripts) {
    for (const script of aScripts) {
      if (!this.contentWindow) {
        return;
      }
      try {
        script.executeInGlobal(this.contentWindow, { reportExceptions: true });
      } catch (e) {
        warn`embedder script failed: ${e}`;
      }
    }
  }

  defineIpc() {
    const win = this.contentWindow;
    const ipc = Cu.createObjectIn(win, { defineAs: "ipc" });
    Cu.exportFunction(
      body => {
        this.sendAsyncMessage("Message", { body: String(body) });
      },
      ipc,
      { defineAs: "postMessage" }
    );
  }

  receiveMessage(aMessage) {
    if (aMessage.name !== "Eval" || !this.config) {
      return;
    }
    // In order, even when one script still compiles while the next is ready.
    const script = compileUncached(aMessage.data.script);
    this.#evals = this.#evals
      .then(() => script)
      .then(compiledScript => {
        if (this.config) {
          this.run([compiledScript]);
        }
      });
  }
}

const { debug, warn } = GeckoViewEmbedderChild.initLogging("GeckoViewEmbedder");
