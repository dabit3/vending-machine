import Foundation

struct AppConfig: Sendable {
    let convexURL: URL
    let clerkPublishableKey: String
    let clerkFrontendAPIHost: String
    let appURL: URL

    static let appName = "Try Devin"
    static let defaultSupportEmail = "events@cognition.ai"
    static let plansURL = URL(string: "https://app.devin.ai/settings/plans")!
    static let devinAppURL = URL(string: "https://app.devin.ai")!
    static let cliInstallCommand = "curl -fsSL https://cli.devin.ai/install.sh | bash"
    static let oauthCallbackScheme = "trydevin"
    static let oauthRedirectURI = "trydevin://oauth-callback"

    static let current: AppConfig = {
        let bundle = Bundle.main
        let convexRaw = (bundle.object(forInfoDictionaryKey: "TRYDEVIN_CONVEX_URL") as? String)
            ?? "https://intent-minnow-579.convex.cloud"
        let clerkKey = (bundle.object(forInfoDictionaryKey: "TRYDEVIN_CLERK_PUBLISHABLE_KEY") as? String)
            ?? "pk_live_Y2xlcmsudHJ5ZGV2aW4uYWkk"
        let appRaw = (bundle.object(forInfoDictionaryKey: "TRYDEVIN_APP_URL") as? String)
            ?? "https://trydevin.ai"

        let host = decodeClerkHost(from: clerkKey) ?? "clerk.trydevin.ai"
        return AppConfig(
            convexURL: URL(string: convexRaw) ?? URL(string: "https://intent-minnow-579.convex.cloud")!,
            clerkPublishableKey: clerkKey,
            clerkFrontendAPIHost: host,
            appURL: URL(string: appRaw) ?? URL(string: "https://trydevin.ai")!
        )
    }()

    static func decodeClerkHost(from publishableKey: String) -> String? {
        let parts = publishableKey.split(separator: "_", maxSplits: 2)
        guard parts.count == 3 else { return nil }
        var b64 = String(parts[2])
        let remainder = b64.count % 4
        if remainder > 0 {
            b64 += String(repeating: "=", count: 4 - remainder)
        }
        guard let data = Data(base64Encoded: b64),
              var decoded = String(data: data, encoding: .utf8) else {
            return nil
        }
        if decoded.hasSuffix("$") {
            decoded.removeLast()
        }
        return decoded.isEmpty ? nil : decoded
    }
}
