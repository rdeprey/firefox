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

// Security defaults Firefox sets in its frontend prefs (firefox.js) or only in
// official builds, which an embedder doesn't get. Locked, like the sandbox.

// Block http: scripts, styles and frames on https: pages; Gecko only blocks
// them on Android by default.
pref("security.mixed_content.block_active_content", true, locked);

// No remote debugging or automation: unofficial builds turn the debugger on,
// with no connection prompt, and an embedder never needs either.
pref("devtools.debugger.remote-enabled", false, locked);
pref("devtools.chrome.enabled", false, locked);
pref("devtools.debugger.prompt-connection", true, locked);
pref("remote.experimental.dynamicstart.enabled", false, locked);

// No about:config: an embedder's settings aren't the user's to change.
pref("general.aboutConfig.enable", false, locked);

// A certificate error is final: no "Accept the Risk and Continue".
pref("security.certerror.hideAddException", true, locked);

// No add-ons. Nothing in the embedder installs them, and this build doesn't
// require them to be signed.
pref("xpinstall.enabled", false, locked);

// Firefox's Enhanced Tracking Protection (standard): Total Cookie
// Protection in every session, and known fingerprinters and cryptominers
// blocked. Gecko's own default accepts every third-party cookie.
pref("network.cookie.cookieBehavior", 5, locked);
pref("network.cookie.cookieBehavior.pbmode", 5, locked);
pref("privacy.trackingprotection.fingerprinting.enabled", true, locked);
pref("privacy.trackingprotection.cryptomining.enabled", true, locked);
