import SwiftUI

struct RootTabView: View {
    @Environment(AppState.self) private var appState

    var body: some View {
        @Bindable var state = appState

        ZStack {
            TabView(selection: $state.selectedTab) {
                NavigationStack(path: $state.homePath) {
                    HomeView()
                        .navigationDestination(for: AppRoute.self) { route in
                            routeDestination(route)
                        }
                }
                .tabItem {
                    Label("Home", systemImage: "house")
                }
                .tag(AppTab.home)

                NavigationStack(path: $state.myCodesPath) {
                    MyCodesView()
                        .navigationDestination(for: AppRoute.self) { route in
                            routeDestination(route)
                        }
                }
                .tabItem {
                    Label("My Codes", systemImage: "ticket")
                }
                .tag(AppTab.myCodes)

                NavigationStack {
                    GetStartedView()
                        .navigationDestination(for: AppRoute.self) { route in
                            routeDestination(route)
                        }
                }
                .tabItem {
                    Label("Guide", systemImage: "book")
                }
                .tag(AppTab.guide)

                if appState.adminAccess.hasEventAccess {
                    NavigationStack(path: $state.adminPath) {
                        AdminDashboardView()
                            .navigationDestination(for: AppRoute.self) { route in
                                routeDestination(route)
                            }
                    }
                    .tabItem {
                        Label("Admin", systemImage: "slider.horizontal.3")
                    }
                    .tag(AppTab.admin)
                }
            }
            .background(PaperTheme.background)

            ToastOverlay(toast: appState.activeToast)
        }
        .sheet(isPresented: $state.showSignInSheet) {
            SignInSheetView()
                .preferredColorScheme(appState.themePreference.colorScheme)
        }
        .sheet(isPresented: $state.showProfileSheet) {
            ProfileMenuSheet()
                .preferredColorScheme(appState.themePreference.colorScheme)
        }
        .sheet(isPresented: $state.showQRScanner) {
            QRScannerSheet { link in
                appState.handleDeepLink(link)
            }
            .preferredColorScheme(appState.themePreference.colorScheme)
        }
    }

    @ViewBuilder
    private func routeDestination(_ route: AppRoute) -> some View {
        switch route {
        case .eventClaim(let slug, let preview):
            EventClaimView(slug: slug, preview: preview)
        case .eventQR(let slug, let name):
            EventQRView(slug: slug, eventName: name)
        case .pickup(let token):
            PickupView(token: token)
        case .walkUpSelfClaim(let token):
            WalkUpSelfClaimView(token: token)
        case .walkUpAdmin(let slug):
            WalkUpConsoleView(slug: slug)
        case .adminNewEvent:
            NewEventView()
        case .adminManageEvent(let id):
            ManageEventView(eventId: id)
        case .adminCodes:
            CodeLibraryView()
        case .adminBlacklist:
            BlacklistView()
        case .adminAdmins:
            SystemAdminsView()
        case .privacy:
            LegalView(kind: .privacy)
        case .terms:
            LegalView(kind: .terms)
        }
    }
}
