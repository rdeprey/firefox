#filter dumbComments emptyLines substitution
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

pref("toolkit.defaultChromeURI", "chrome://geckoview/content/geckoview.xhtml");

// Desktop macOS sandbox, matching browser/app/profile/firefox.js. These live in
// Firefox's frontend prefs rather than in Gecko, so an embedder has to restate
// them or it silently gets a weaker sandbox. Locked, so a profile's prefs.js
// or a runtime pref change can't weaken them either.
#ifdef MOZ_SANDBOX
  // 3: no global read/write access; read access to $PROFILE/{extensions,chrome}.
  pref("security.sandbox.content.level", 3, locked);
  // Cut content processes off from the window server (needs OOP WebGL and
  // non-native theming, both desktop defaults).
  pref("security.sandbox.content.mac.disconnect-windowserver", true, locked);
  // Any level of at least 1 turns on the GPU process sandbox on macOS.
  pref("security.sandbox.gpu.level", 1, locked);
  pref("security.sandbox.logging.enabled", false);
#endif

// The main process runs without a JIT (StaticPrefList.yaml), so the embedder
// can sign it without com.apple.security.cs.allow-jit; turning the JIT back on
// there would crash it.
pref("javascript.options.main_process_disable_jit", true, locked);

// Gecko shares its process with the host app, so quitting must hand control
// back to it (GeckoViewMacStart's caller, or GeckoViewMacMain's) rather than
// end the process at profile-before-change, as release Firefox does for speed.
pref("toolkit.shutdown.fastShutdownStage", 0);

// Complete the page load progress bar at the first MozAfterPaint after
// DOMContentLoaded, as on iOS.
pref("page_load.progressbar_completion", 2);

// Block popups the user didn't start, as Firefox (firefox.js) and Android
// GeckoView (geckoview-prefs.js) do; Gecko's own default allows them.
pref("dom.disable_open_during_load", true);
