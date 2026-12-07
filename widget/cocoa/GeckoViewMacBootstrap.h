/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

#ifndef GeckoViewMacBootstrap_h
#define GeckoViewMacBootstrap_h

/* Entry point for a macOS app embedding GeckoView (mobile/macos). This header
 * must stay valid Objective-C so a host can import it from Swift or Rust
 * bindings. */
#ifdef MOZILLA_CLIENT
#  include <mozilla/Types.h>
#else
#  define MOZ_EXPORT
#  define MOZ_BEGIN_EXTERN_C
#  define MOZ_END_EXTERN_C
#endif

#include <CoreGraphics/CGGeometry.h>

@class NSView;
@protocol GeckoViewWindow;
@protocol SwiftGeckoViewRuntime;

MOZ_BEGIN_EXTERN_C

/** Runs the host's own UI event loop; returns when the app quits. */
typedef void (*GeckoViewMacRunLoop)(void* aContext);

/**
 * Start Gecko in the calling process. Must be called on the main thread before
 * the host touches NSApp, so NSApp is Gecko's GeckoNSApplication.
 *
 * Gecko runs its startup, then, where Firefox would spin [NSApp run]
 * (nsAppShell::Run), it calls aRunLoop instead if one is given. The host spins
 * NSApp itself there (for example a Tauri/tao event loop); Gecko keeps running
 * because its events arrive through a CFRunLoopSource on the main run loop.
 * With a null aRunLoop, Gecko calls [NSApp run] itself and the host gets
 * control through NSApplicationDidFinishLaunchingNotification.
 */
MOZ_EXPORT int GeckoViewMacMain(int aArgc, char** aArgv,
                                id<SwiftGeckoViewRuntime> aRuntime,
                                GeckoViewMacRunLoop aRunLoop,
                                void* aRunLoopContext);

/** Called on the main thread once Gecko can open sessions. */
typedef void (*GeckoViewMacReady)(void* aContext);

/**
 * Start Gecko inside a host app whose NSApp is already running (for example a
 * Tauri app, when its in-app browser first opens). Returns at once; Gecko
 * starts on the next turn of the main run loop and calls aReady when sessions
 * can be opened. Main thread only, and once per process: Gecko can't restart.
 *
 * NSApp and its delegate stay the host's. Gecko runs its own event loop
 * nested in the host's [NSApp run] and serves the host's events from it until
 * it quits. Once Gecko starts, quitting the app must go through
 * GeckoViewMacRequestQuit.
 */
MOZ_EXPORT void GeckoViewMacStart(int aArgc, char** aArgv,
                                  id<SwiftGeckoViewRuntime> aRuntime,
                                  GeckoViewMacReady aReady,
                                  void* aReadyContext);

/**
 * Ask Gecko to quit, on the main thread. Gecko runs its quit sequence, shuts
 * down and then stops NSApp, so the host's [NSApp run] returns (with
 * GeckoViewMacMain, the host's run loop returns and GeckoViewMacMain finishes
 * Gecko's shutdown before returning). The host must not exit the process
 * itself while Gecko runs, and must call this from
 * applicationShouldTerminate: (Cmd-Q, logout), since Gecko's own app delegate
 * isn't installed.
 */
MOZ_EXPORT void GeckoViewMacRequestQuit(void);

/**
 * Show a session (from GeckoViewOpenWindow) in aParent, a view in one of the
 * host's windows, above aParent's other subviews. The session's own window
 * stays off screen. Keyboard focus, activation and visibility then follow the
 * host window and whether the session's view is its first responder, and the
 * view answers the host's Edit menu (cut:, copy:, paste:, selectAll:,
 * undo:...). Call once per session, on the main thread.
 */
MOZ_EXPORT void GeckoViewMacEmbedView(id<GeckoViewWindow> aWindow,
                                      NSView* aParent);

/**
 * Position an embedded session's view, in its parent's coordinates. Gecko lays
 * out at this size.
 */
MOZ_EXPORT void GeckoViewMacSetViewFrame(id<GeckoViewWindow> aWindow,
                                         CGRect aFrame);

MOZ_END_EXTERN_C

#endif /* GeckoViewMacBootstrap_h */
