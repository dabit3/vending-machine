import Foundation
import Observation
import SwiftUI

enum AppTab: Hashable {
    case home
    case myCodes
    case guide
    case admin
}

struct ToastMessage: Equatable, Identifiable {
    enum Kind { case success, error, info }
    let id = UUID()
    let kind: Kind
    let text: String
}

enum AppRoute: Hashable {
    case eventClaim(slug: String, preview: Bool)
    case eventQR(slug: String, eventName: String)
    case pickup(token: String)
    case walkUpSelfClaim(token: String)
    case walkUpAdmin(slug: String)
    case adminNewEvent
    case adminManageEvent(id: String)
    case adminCodes
    case adminBlacklist
    case adminAdmins
    case privacy
    case terms
}

@MainActor
@Observable
final class AppState {
    private static let themeKey = "trydevin_theme_preference"

    let auth: ClerkAuthService
    let convex: ConvexClient
    let offlineStore: OfflineCodeStore

    var selectedTab: AppTab = .home
    var homePath = NavigationPath()
    var myCodesPath = NavigationPath()
    var adminPath = NavigationPath()

    var themePreference: ThemePreference {
        didSet {
            UserDefaults.standard.set(themePreference.rawValue, forKey: Self.themeKey)
        }
    }

    var adminAccess: AdminAccessLevel = AdminAccessLevel(isGlobalAdmin: false, hasEventAccess: false)
    var showSignInSheet: Bool = false
    var showProfileSheet: Bool = false
    var showQRScanner: Bool = false
    var activeToast: ToastMessage?

    private var toastTask: Task<Void, Never>?

    init() {
        let authService = ClerkAuthService()
        self.auth = authService
        self.convex = ConvexClient(
            baseURL: AppConfig.current.convexURL,
            tokenProvider: { await authService.getConvexToken() }
        )
        self.offlineStore = OfflineCodeStore()

        let savedTheme = UserDefaults.standard.string(forKey: Self.themeKey)
        self.themePreference = savedTheme.flatMap(ThemePreference.init(rawValue:)) ?? .system
    }

    func bootstrap() async {
        await auth.restoreSession()
        await refreshAdminAccess()
    }

    func refreshAdminAccess() async {
        guard auth.isSignedIn else {
            adminAccess = AdminAccessLevel(isGlobalAdmin: false, hasEventAccess: false)
            return
        }
        do {
            let level: AdminAccessLevel = try await convex.query("admins:accessLevel")
            adminAccess = level
        } catch {
            adminAccess = AdminAccessLevel(isGlobalAdmin: false, hasEventAccess: false)
        }
    }

    func handleSignInCompleted() async {
        showSignInSheet = false
        await refreshAdminAccess()
        showToast("Signed in", kind: .success)
    }

    func signOut() async {
        await auth.signOut()
        adminAccess = AdminAccessLevel(isGlobalAdmin: false, hasEventAccess: false)
        offlineStore.clear()
        showProfileSheet = false
        if selectedTab == .admin {
            selectedTab = .home
        }
        showToast("Signed out", kind: .info)
    }

    func showToast(_ text: String, kind: ToastMessage.Kind = .info) {
        toastTask?.cancel()
        withAnimation(.spring(duration: 0.28)) {
            activeToast = ToastMessage(kind: kind, text: text)
        }
        toastTask = Task {
            try? await Task.sleep(for: .seconds(2.6))
            guard !Task.isCancelled else { return }
            withAnimation(.easeOut(duration: 0.2)) {
                activeToast = nil
            }
        }
    }

    func handleDeepLink(_ link: DeepLink) {
        switch link {
        case .home:
            selectedTab = .home
            homePath = NavigationPath()
        case .myCodes:
            selectedTab = .myCodes
            myCodesPath = NavigationPath()
        case .getStarted:
            selectedTab = .guide
        case .privacy:
            selectedTab = .home
            homePath.append(AppRoute.privacy)
        case .terms:
            selectedTab = .home
            homePath.append(AppRoute.terms)
        case .eventClaim(let slug, let preview):
            selectedTab = .home
            homePath.append(AppRoute.eventClaim(slug: slug, preview: preview))
        case .eventQR(let slug):
            selectedTab = .home
            homePath.append(AppRoute.eventQR(slug: slug, eventName: slug))
        case .pickup(let token):
            selectedTab = .home
            homePath.append(AppRoute.pickup(token: token))
        case .walkUpSelfClaim(let token):
            selectedTab = .home
            homePath.append(AppRoute.walkUpSelfClaim(token: token))
        case .walkUpAdmin(let slug):
            if adminAccess.hasEventAccess {
                selectedTab = .admin
                adminPath.append(AppRoute.walkUpAdmin(slug: slug))
            } else {
                selectedTab = .home
                homePath.append(AppRoute.walkUpAdmin(slug: slug))
            }
        case .adminDashboard:
            selectedTab = adminAccess.hasEventAccess ? .admin : .home
        case .adminNewEvent:
            selectedTab = .admin
            adminPath.append(AppRoute.adminNewEvent)
        case .adminManageEvent(let id):
            selectedTab = .admin
            adminPath.append(AppRoute.adminManageEvent(id: id))
        case .adminCodes:
            selectedTab = .admin
            adminPath.append(AppRoute.adminCodes)
        case .adminBlacklist:
            selectedTab = .admin
            adminPath.append(AppRoute.adminBlacklist)
        case .adminAdmins:
            selectedTab = .admin
            adminPath.append(AppRoute.adminAdmins)
        }
    }
}
