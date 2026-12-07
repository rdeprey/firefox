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

/**
 * Ask Gecko to quit, on the main thread. Gecko runs its quit sequence and then
 * stops NSApp, so the host's run loop (aRunLoop) returns and GeckoViewMacMain
 * finishes Gecko's shutdown before returning. The host must not exit the
 * process itself, and must call this from applicationShouldTerminate: (Cmd-Q,
 * logout), since Gecko's own app delegate is replaced by the host's.
 */
MOZ_EXPORT void GeckoViewMacRequestQuit(void);

MOZ_END_EXTERN_C

#endif /* GeckoViewMacBootstrap_h */
