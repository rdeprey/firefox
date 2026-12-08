#filter dumbComments emptyLines substitution
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

pref("toolkit.defaultChromeURI", "chrome://geckoview/content/geckoview.xhtml");

// Desktop macOS sandbox, matching browser/app/profile/firefox.js. These live in
// Firefox's frontend prefs rather than in Gecko, so an embedder has to restate
// them or it silently gets a weaker sandbox.
#ifdef MOZ_SANDBOX
  // 3: no global read/write access; read access to $PROFILE/{extensions,chrome}.
  pref("security.sandbox.content.level", 3);
  // Cut content processes off from the window server (needs OOP WebGL and
  // non-native theming, both desktop defaults).
  pref("security.sandbox.content.mac.disconnect-windowserver", true);
  pref("security.sandbox.logging.enabled", false);
#endif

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
