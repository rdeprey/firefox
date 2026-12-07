/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/* GeckoView for macOS: the AppKit counterpart of the GeckoView pieces in
 * widget/uikit/nsWindow.mm and toolkit/xre/IOSBootstrap.mm. The event bus
 * (EventDispatcher, nsIOSBridge) is shared with iOS unchanged. */

#include "GeckoView/GeckoViewMacBootstrap.h"
#include "GeckoView/GeckoViewSwiftSupport.h"

#include "application.ini.h"
#include "mozilla/Bootstrap.h"
#include "mozilla/MacStringHelpers.h"
#include "mozilla/widget/EventDispatcher.h"
#include "mozilla/widget/GeckoViewSupport.h"
#include "mozilla/widget/IOSView.h"
#include "mozilla/WidgetUtils.h"
#include "nsCOMPtr.h"
#include "nsDebug.h"
#include "nsIAppWindow.h"
#include "nsIWidget.h"
#include "nsIWidgetListener.h"
#include "nsIWindowWatcher.h"
#include "nsPIDOMWindow.h"
#include "nsServiceManagerUtils.h"
#include "nsString.h"
#include "mozilla/ClearOnShutdown.h"
#include "mozilla/Preferences.h"
#include "mozilla/ProfilerLabels.h"
#include "mozilla/Services.h"
#include "mozilla/StaticPtr.h"
#include "mozilla/dom/Document.h"
#include "nsIObserver.h"
#include "nsIObserverService.h"
#include "nsTArray.h"
#include "mozilla/Components.h"
#include "nsIAppStartup.h"
#include "nsCocoaWindow.h"

#include <string>
#include <vector>

using namespace mozilla;
using namespace mozilla::widget;

static id<SwiftGeckoViewRuntime> gRuntime;

id<SwiftGeckoViewRuntime> mozilla::widget::GetSwiftRuntime() {
  return gRuntime;
}

// macOS child processes are ordinary helper executables, not ExtensionKit
// extensions, so there is no process extension to hand out.
id<GeckoProcessExtension> mozilla::widget::GetCurrentProcessExtension() {
  return nil;
}

namespace mozilla::widget {
// Called from nsAppShell::Run in place of [NSApp run].
bool RunGeckoViewEmbedderLoop();
// Called from nsAppShell::Init in the parent process.
void InitGeckoViewEmbedder();
// Called from nsAppShell::Run when Gecko runs nested in the host's NSApp.
void NotifyGeckoViewEmbedderReady();
}  // namespace mozilla::widget

namespace {
// The embedder owns the app's lifetime, as on iOS: Gecko starts with no
// windows (-silent) and keeps running when its last session closes. Without
// this, nsAppStartup::Run sees no windows and quits before it ever spins the
// event loop. nsIAppStartup::Quit still exits. Mirrors the
// "profile-after-change" branch of the iOS nsAppShell::Observe.
class GeckoViewMacStartupObserver final : public nsIObserver {
 public:
  NS_DECL_ISUPPORTS

  NS_IMETHOD Observe(nsISupports*, const char* aTopic,
                     const char16_t*) override {
    MOZ_ASSERT(!strcmp(aTopic, "profile-after-change"));
    nsCOMPtr<nsIAppStartup> appStartup = components::AppStartup::Service();
    appStartup->EnterLastWindowClosingSurvivalArea();
    nsCOMPtr<nsIObserverService> obs = services::GetObserverService();
    obs->RemoveObserver(this, aTopic);
    return NS_OK;
  }

 private:
  ~GeckoViewMacStartupObserver() = default;
};

NS_IMPL_ISUPPORTS(GeckoViewMacStartupObserver, nsIObserver)
}  // namespace

void mozilla::widget::InitGeckoViewEmbedder() {
  nsCOMPtr<nsIObserverService> obs = services::GetObserverService();
  obs->AddObserver(new GeckoViewMacStartupObserver(), "profile-after-change",
                   false);
}

static GeckoViewMacRunLoop gEmbedderRunLoop;
static void* gEmbedderRunLoopContext;

bool mozilla::widget::RunGeckoViewEmbedderLoop() {
  if (!gEmbedderRunLoop) {
    return false;
  }
  gEmbedderRunLoop(gEmbedderRunLoopContext);
  return true;
}

int GeckoViewMacMain(int aArgc, char** aArgv,
                     id<SwiftGeckoViewRuntime> aRuntime,
                     GeckoViewMacRunLoop aRunLoop, void* aRunLoopContext) {
  auto bootstrap = GetBootstrap();
  if (bootstrap.isErr()) {
    printf_stderr("Couldn't load XPCOM.\n");
    return 255;
  }

  gRuntime = [aRuntime retain];
  gEmbedderRunLoop = aRunLoop;
  gEmbedderRunLoopContext = aRunLoopContext;

  BootstrapConfig config;
  config.appData = &sAppData;
  config.appDataPath = nullptr;

  return bootstrap.inspect()->XRE_main(aArgc, aArgv, config);
}

static GeckoViewMacReady gEmbedderReady;
static void* gEmbedderReadyContext;

void mozilla::widget::NotifyGeckoViewEmbedderReady() {
  if (gEmbedderReady) {
    gEmbedderReady(gEmbedderReadyContext);
  }
}

static NSEvent* WakeUpEvent() {
  return [NSEvent otherEventWithType:NSEventTypeApplicationDefined
                            location:NSMakePoint(0, 0)
                       modifierFlags:0
                           timestamp:0
                        windowNumber:0
                             context:nil
                             subtype:0
                               data1:0
                               data2:0];
}

void GeckoViewMacStart(int aArgc, char** aArgv,
                       id<SwiftGeckoViewRuntime> aRuntime,
                       GeckoViewMacReady aReady, void* aReadyContext) {
  MOZ_RELEASE_ASSERT([NSThread isMainThread] && [NSApp isRunning]);
  MOZ_RELEASE_ASSERT(!gRuntime, "Gecko can only start once per process");

  gRuntime = [aRuntime retain];
  gEmbedderReady = aReady;
  gEmbedderReadyContext = aReadyContext;

  std::vector<std::string> args(aArgv, aArgv + aArgc);

  // XRE_main runs until Gecko quits, so it can't run under the caller, which
  // is typically inside the host's event handler (tao queues every later
  // event until its handler returns). A run loop block runs straight from the
  // host's [NSApp run] instead. Not dispatch_async: while a main-queue block
  // runs, GCD runs no other main-queue block, and AppKit and WebKit need them.
  CFRunLoopPerformBlock(CFRunLoopGetMain(), kCFRunLoopCommonModes, ^{
    std::vector<std::string> owned = args;
    std::vector<char*> argv;
    for (std::string& arg : owned) {
      argv.push_back(arg.data());
    }
    argv.push_back(nullptr);

    auto bootstrap = GetBootstrap();
    if (bootstrap.isErr()) {
      printf_stderr("Couldn't load XPCOM.\n");
      return;
    }
    BootstrapConfig config;
    config.appData = &sAppData;
    config.appDataPath = nullptr;
    bootstrap.inspect()->XRE_main(int(owned.size()), argv.data(), config);

    // Gecko has shut down. nsAppShell::Exit stopped NSApp, but [NSApp run]
    // only notices after its next event.
    [NSApp postEvent:WakeUpEvent() atStart:NO];
  });
  CFRunLoopWakeUp(CFRunLoopGetMain());
}

// What MacApplicationDelegate's applicationShouldTerminate: does in Firefox.
// Quit ends with nsAppShell::Exit, which stops NSApp, so the embedder's loop
// returns into nsAppShell::Run and XRE_main finishes shutting down.
void GeckoViewMacRequestQuit() {
  MOZ_RELEASE_ASSERT(NS_IsMainThread());
  nsCOMPtr<nsIAppStartup> appStartup = components::AppStartup::Service();
  bool mayQuit = true;
  appStartup->CanQuit(u""_ns, &mayQuit);
  if (mayQuit) {
    appStartup->Quit(nsIAppStartup::eForceQuit, 0);
  }
}

// IOSView carries no UIKit code; it is the nsIGeckoViewView handed to
// geckoview.xhtml as window.arguments[0] on both platforms.
NS_IMPL_ISUPPORTS(IOSView, nsIGeckoViewEventDispatcher, nsIGeckoViewView)

nsresult IOSView::GetInitData(JSContext* aCx,
                              JS::MutableHandle<JS::Value> aOut) {
  return EventDispatcher::UnboxBundle(aCx, mInitData.get(), aOut);
}

namespace {

// Open GeckoView sessions, keyed by their chrome window. iOS keeps the view on
// its nsWindow (nsWindow::GetEventDispatcher); the cocoa widget has no such
// slot, so the registry lives here.
struct Session {
  nsPIDOMWindowOuter* mOuterWindow;  // cleared in UnregisterSession
  RefPtr<IOSView> mView;
};

StaticAutoPtr<nsTArray<Session>> sSessions;

IOSView* FindSession(nsPIDOMWindowOuter* aOuterWindow) {
  if (!sSessions) {
    return nullptr;
  }
  for (const Session& session : *sSessions) {
    if (session.mOuterWindow == aOuterWindow) {
      return session.mView;
    }
  }
  return nullptr;
}

void UnregisterSession(IOSView* aView) {
  if (sSessions) {
    sSessions->RemoveElementsBy(
        [aView](const Session& aSession) { return aSession.mView == aView; });
  }
}

// Messages from the embedder queue in its dispatcher until the session's
// geckoview.xhtml has loaded; then the dispatcher is activated and the queue
// drains. Mirrors the "chrome-document-loaded" branch of the iOS
// nsAppShell::Observe.
class GeckoViewMacObserver final : public nsIObserver {
 public:
  NS_DECL_ISUPPORTS

  NS_IMETHOD Observe(nsISupports* aSubject, const char* aTopic,
                     const char16_t* aData) override {
    MOZ_ASSERT(!strcmp(aTopic, "chrome-document-loaded"));
    nsCOMPtr<dom::Document> doc = do_QueryInterface(aSubject);
    if (!doc) {
      return NS_OK;
    }
    if (IOSView* view = FindSession(doc->GetWindow())) {
      view->mEventDispatcher->Activate();
    }
    return NS_OK;
  }

 private:
  ~GeckoViewMacObserver() = default;
};

NS_IMPL_ISUPPORTS(GeckoViewMacObserver, nsIObserver)

void RegisterSession(nsPIDOMWindowOuter* aOuterWindow, IOSView* aView) {
  if (!sSessions) {
    sSessions = new nsTArray<Session>();
    ClearOnShutdown(&sSessions);
    nsCOMPtr<nsIObserverService> obs = services::GetObserverService();
    obs->AddObserver(new GeckoViewMacObserver(), "chrome-document-loaded",
                     false);
  }
  sSessions->AppendElement(Session{aOuterWindow, aView});
}

}  // namespace

@interface GeckoViewWindowImpl : NSObject <GeckoViewWindow> {
 @public
  nsCOMPtr<nsIWidget> mWidget;
  RefPtr<IOSView> mView;
  nsCOMPtr<nsPIDOMWindowOuter> mOuterWindow;
}
@end

@implementation GeckoViewWindowImpl
// The ChildView that Gecko renders into. The host adds it to its own view
// hierarchy; Gecko's own NSWindow for this session is kept off screen.
- (NSView*)view {
  return mWidget ? (NSView*)mWidget->GetNativeData(NS_NATIVE_WIDGET) : nil;
}

- (void)close {
  if (mView) {
    UnregisterSession(mView);
    mView->mEventDispatcher->Detach();
    mView = nullptr;
  }
  mWidget = nullptr;

  if (const nsCOMPtr<nsPIDOMWindowOuter> outerWin = std::move(mOuterWindow)) {
    outerWin->ForceClose();
  }
}
@end

static nsCocoaWindow* CocoaWindowOf(id<GeckoViewWindow> aWindow) {
  GeckoViewWindowImpl* impl = (GeckoViewWindowImpl*)aWindow;
  MOZ_RELEASE_ASSERT([impl isKindOfClass:[GeckoViewWindowImpl class]] &&
                     impl->mWidget);
  return static_cast<nsCocoaWindow*>(impl->mWidget.get());
}

void GeckoViewMacEmbedView(id<GeckoViewWindow> aWindow, NSView* aParent) {
  MOZ_RELEASE_ASSERT(NS_IsMainThread());
  CocoaWindowOf(aWindow)->EmbedInHostView(aParent);
}

void GeckoViewMacSetViewFrame(id<GeckoViewWindow> aWindow, CGRect aFrame) {
  MOZ_RELEASE_ASSERT(NS_IsMainThread());
  CocoaWindowOf(aWindow)->SetEmbeddedViewFrame(NSRectFromCGRect(aFrame));
}

id<GeckoViewWindow> GeckoViewOpenWindow(NSString* aId,
                                        id<SwiftEventDispatcher> aDispatcher,
                                        NSDictionary* aInitData,
                                        bool aPrivateMode) {
  MOZ_ASSERT(NS_IsMainThread());

  AUTO_PROFILER_LABEL("GeckoViewOpenWindow", OTHER);

  nsCOMPtr<nsIWindowWatcher> ww = do_GetService(NS_WINDOWWATCHER_CONTRACTID);
  MOZ_RELEASE_ASSERT(ww);

  nsAutoCString url;
  if (NS_FAILED(Preferences::GetCString("toolkit.defaultChromeURI", url))) {
    url = "chrome://geckoview/content/geckoview.xhtml"_ns;
  }

  auto view = MakeRefPtr<IOSView>();
  view->mEventDispatcher->Attach(aDispatcher);
  view->mInitData.AssignUnderGetRule((CFDictionaryRef)aInitData);

  nsAutoCString chromeFlags("chrome,dialog=0,remote,resizable");
  if (aPrivateMode) {
    chromeFlags += ",private";
  }

  nsAutoString windowId;
  CopyNSStringToXPCOMString(aId, windowId);

  nsCOMPtr<mozIDOMWindowProxy> domWindow;
  ww->OpenWindow(nullptr, url, windowId, chromeFlags, view,
                 getter_AddRefs(domWindow));
  MOZ_RELEASE_ASSERT(domWindow);

  nsCOMPtr<nsPIDOMWindowOuter> outerWindow =
      nsPIDOMWindowOuter::From(domWindow);
  nsCOMPtr<nsIWidget> widget = WidgetUtils::DOMWindowToWidget(outerWindow);
  MOZ_RELEASE_ASSERT(widget);

  if (nsIWidgetListener* listener = widget->GetWidgetListener()) {
    if (nsCOMPtr<nsIAppWindow> appWindow = listener->GetAppWindow()) {
      // The host sizes the view; don't let AppWindow size it from the
      // document.
      appWindow->SetIntrinsicallySized(false);
    }
  }

  // Activated from "chrome-document-loaded" once geckoview.xhtml has loaded.
  // Not here: the window's extant document at this point is its initial
  // about:blank, which already reports READYSTATE_COMPLETE.
  RegisterSession(outerWindow, view);

  GeckoViewWindowImpl* gvWindow = [[GeckoViewWindowImpl alloc] init];
  gvWindow->mWidget = widget;
  gvWindow->mView = view;
  gvWindow->mOuterWindow = outerWindow;
  return [gvWindow autorelease];
}
