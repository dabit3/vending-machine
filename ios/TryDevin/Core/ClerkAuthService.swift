import AuthenticationServices
import Foundation
import Observation
import UIKit

struct ClerkUserProfile: Codable, Equatable, Sendable {
    let id: String
    let email: String?
    let emailVerified: Bool
    let firstName: String?
    let lastName: String?
    let imageURL: URL?

    var displayName: String {
        let full = [firstName, lastName].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
        if !full.isEmpty { return full }
        return email ?? "Account"
    }

    var initials: String {
        let parts = displayName.split(separator: " ")
        if parts.count >= 2, let a = parts[0].first, let b = parts[1].first {
            return "\(a)\(b)".uppercased()
        }
        return String(displayName.prefix(2)).uppercased()
    }
}

enum ClerkAuthError: LocalizedError {
    case invalidURL
    case apiError(String)
    case missingSession
    case oauthCancelled
    case oauthFailed(String)

    var errorDescription: String? {
        switch self {
        case .invalidURL: return "Invalid authentication URL."
        case .apiError(let msg): return msg
        case .missingSession: return "No active session found."
        case .oauthCancelled: return "Sign-in was canceled."
        case .oauthFailed(let msg): return msg
        }
    }
}

enum ClerkOAuthProvider: String, CaseIterable {
    case google = "oauth_google"
    case x = "oauth_x"

    var label: String {
        switch self {
        case .google: "Continue with Google"
        case .x: "Continue with X"
        }
    }
}

/// Native Clerk Frontend API client using `_is_native=1` (Authorization header token flow).
/// Supports Email OTP, Password, Sign Up + Email Verification, Google/X OAuth via
/// ASWebAuthenticationSession, Keychain persistence, and `"convex"` JWT template minting.
@MainActor
@Observable
final class ClerkAuthService: NSObject {
    private static let clientTokenKey = "clerk_client_jwt"
    private static let cachedSessionKey = "clerk_cached_session"

    private struct CachedSession: Codable {
        let sessionId: String
        let user: ClerkUserProfile
    }

    private(set) var authReady: Bool = false
    private(set) var user: ClerkUserProfile?
    private(set) var sessionId: String?

    var isSignedIn: Bool { user != nil && sessionId != nil }

    private let host: String
    private let session: URLSession
    private var clientToken: String?
    private var cachedConvexJWT: String?
    private var cachedConvexJWTExpiry: Date?

    // In-progress sign-in / sign-up IDs for multi-step OTP verification
    private(set) var pendingSignInId: String?
    private(set) var pendingSignUpId: String?

    init(host: String = AppConfig.current.clerkFrontendAPIHost, urlSession: URLSession = .shared) {
        self.host = host
        self.session = urlSession
        super.init()
        self.clientToken = KeychainStorage.read(forKey: Self.clientTokenKey)
    }

    // MARK: - Session Bootstrap

    func restoreSession() async {
        defer { authReady = true }
        guard clientToken != nil else {
            user = nil
            sessionId = nil
            return
        }
        do {
            let json = try await request(method: "GET", path: "/v1/client")
            applyClientPayload(json)
        } catch is URLError {
            // Offline launch: fall back to the last signed-in user so offline My Codes remain accessible.
            restoreCachedSession()
        } catch {
            // Token expired or revoked by Clerk: clear session cleanly.
            clearCachedSession()
            user = nil
            sessionId = nil
        }
    }

    // MARK: - Convex JWT Minting

    func getConvexToken(forceRefresh: Bool = false) async -> String? {
        guard let sid = sessionId else { return nil }
        if !forceRefresh,
           let cached = cachedConvexJWT,
           let exp = cachedConvexJWTExpiry,
           exp.timeIntervalSinceNow > 12 {
            return cached
        }
        do {
            let json = try await request(method: "POST", path: "/v1/client/sessions/\(sid)/tokens/convex")
            if let jwt = json["jwt"] as? String {
                cachedConvexJWT = jwt
                cachedConvexJWTExpiry = Date().addingTimeInterval(50)
                return jwt
            }
        } catch {
            return nil
        }
        return nil
    }

    // MARK: - Sign In (Email Code / Password)

    /// Starts sign-in with an email address and sends a one-time verification code.
    func startEmailCodeSignIn(email: String) async throws {
        let trimmed = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let created = try await request(
            method: "POST",
            path: "/v1/client/sign_ins",
            form: ["identifier": trimmed]
        )
        guard let resp = created["response"] as? [String: Any],
              let signInId = resp["id"] as? String else {
            throw ClerkAuthError.apiError("Could not start sign-in.")
        }
        pendingSignInId = signInId

        // Find the email_address_id from supported_first_factors for email_code
        var form: [String: String] = ["strategy": "email_code"]
        if let factors = resp["supported_first_factors"] as? [[String: Any]],
           let match = factors.first(where: { ($0["strategy"] as? String) == "email_code" }),
           let emailId = match["email_address_id"] as? String {
            form["email_address_id"] = emailId
        }

        _ = try await request(
            method: "POST",
            path: "/v1/client/sign_ins/\(signInId)/prepare_first_factor",
            form: form
        )
    }

    func verifyEmailCodeSignIn(code: String) async throws {
        guard let signInId = pendingSignInId else {
            throw ClerkAuthError.apiError("Start sign-in first.")
        }
        let json = try await request(
            method: "POST",
            path: "/v1/client/sign_ins/\(signInId)/attempt_first_factor",
            form: [
                "strategy": "email_code",
                "code": code.trimmingCharacters(in: .whitespacesAndNewlines),
            ]
        )
        applyClientPayload(json["client"] as? [String: Any] ?? json)
        if !isSignedIn {
            try await refreshClient()
        }
        pendingSignInId = nil
    }

    func signInWithPassword(email: String, password: String) async throws {
        let trimmed = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let json = try await request(
            method: "POST",
            path: "/v1/client/sign_ins",
            form: [
                "identifier": trimmed,
                "password": password,
                "strategy": "password",
            ]
        )
        applyClientPayload(json["client"] as? [String: Any] ?? json)
        if !isSignedIn {
            try await refreshClient()
        }
    }

    // MARK: - Sign Up (Email + Verification Code)

    func startSignUp(email: String, password: String, firstName: String? = nil) async throws {
        let trimmed = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        var form: [String: String] = [
            "email_address": trimmed,
            "password": password,
        ]
        if let first = firstName?.trimmingCharacters(in: .whitespacesAndNewlines), !first.isEmpty {
            form["first_name"] = first
        }
        let created = try await request(
            method: "POST",
            path: "/v1/client/sign_ups",
            form: form
        )
        guard let resp = created["response"] as? [String: Any],
              let signUpId = resp["id"] as? String else {
            throw ClerkAuthError.apiError("Could not start sign-up.")
        }
        pendingSignUpId = signUpId
        _ = try await request(
            method: "POST",
            path: "/v1/client/sign_ups/\(signUpId)/prepare_verification",
            form: ["strategy": "email_code"]
        )
    }

    func verifySignUp(code: String) async throws {
        guard let signUpId = pendingSignUpId else {
            throw ClerkAuthError.apiError("Start sign-up first.")
        }
        let json = try await request(
            method: "POST",
            path: "/v1/client/sign_ups/\(signUpId)/attempt_verification",
            form: [
                "strategy": "email_code",
                "code": code.trimmingCharacters(in: .whitespacesAndNewlines),
            ]
        )
        applyClientPayload(json["client"] as? [String: Any] ?? json)
        if !isSignedIn {
            try await refreshClient()
        }
        pendingSignUpId = nil
    }

    // MARK: - OAuth (Google / X) via ASWebAuthenticationSession

    func signInWithOAuth(provider: ClerkOAuthProvider) async throws {
        let created = try await request(
            method: "POST",
            path: "/v1/client/sign_ins",
            form: [
                "strategy": provider.rawValue,
                "redirect_url": AppConfig.oauthRedirectURI,
                "action_complete_redirect_url": AppConfig.oauthRedirectURI,
            ]
        )
        guard let resp = created["response"] as? [String: Any],
              let verification = resp["first_factor_verification"] as? [String: Any],
              let authURLString = verification["external_verification_redirect_url"] as? String,
              let authURL = URL(string: authURLString) else {
            throw ClerkAuthError.oauthFailed("Could not initialize \(provider.label).")
        }

        let callbackURL = try await runWebAuthSession(url: authURL, scheme: AppConfig.oauthCallbackScheme)

        // If Clerk passed a rotating_token_nonce or ticket, refresh client to complete transfer/session
        if let components = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false),
           let ticket = components.queryItems?.first(where: { $0.name == "__clerk_ticket" })?.value {
            let ticketResp = try await request(
                method: "POST",
                path: "/v1/client/sign_ins",
                form: ["strategy": "ticket", "ticket": ticket]
            )
            applyClientPayload(ticketResp["client"] as? [String: Any] ?? ticketResp)
        } else {
            try await refreshClient()
        }

        // Handle Clerk sign-in -> sign-up transfer if user was new
        if !isSignedIn {
            let transfer = try? await request(
                method: "POST",
                path: "/v1/client/sign_ups",
                form: ["transfer": "true"]
            )
            if let transfer {
                applyClientPayload(transfer["client"] as? [String: Any] ?? transfer)
            }
        }
    }

    // MARK: - Sign Out

    func signOut() async {
        if let sid = sessionId {
            _ = try? await request(method: "POST", path: "/v1/client/sessions/\(sid)/remove")
        }
        clientToken = nil
        cachedConvexJWT = nil
        cachedConvexJWTExpiry = nil
        sessionId = nil
        user = nil
        pendingSignInId = nil
        pendingSignUpId = nil
        KeychainStorage.delete(forKey: Self.clientTokenKey)
        clearCachedSession()
    }

    // MARK: - Internal Helpers

    private func refreshClient() async throws {
        let json = try await request(method: "GET", path: "/v1/client")
        applyClientPayload(json)
    }

    private func applyClientPayload(_ root: [String: Any]) {
        let clientObj = (root["response"] as? [String: Any]) ?? root
        guard let sessions = clientObj["sessions"] as? [[String: Any]], !sessions.isEmpty else {
            clearCachedSession()
            user = nil
            sessionId = nil
            return
        }
        let lastActiveId = clientObj["last_active_session_id"] as? String
        let activeSession = sessions.first(where: { ($0["id"] as? String) == lastActiveId })
            ?? sessions.first(where: { ($0["status"] as? String) == "active" })
            ?? sessions.first

        guard let activeSession,
              let sid = activeSession["id"] as? String,
              let userObj = activeSession["user"] as? [String: Any],
              let uid = userObj["id"] as? String else {
            user = nil
            sessionId = nil
            return
        }

        let primaryEmailId = userObj["primary_email_address_id"] as? String
        let emails = userObj["email_addresses"] as? [[String: Any]] ?? []
        let primaryEmail = emails.first(where: { ($0["id"] as? String) == primaryEmailId }) ?? emails.first
        let emailStr = primaryEmail?["email_address"] as? String
        let verification = primaryEmail?["verification"] as? [String: Any]
        let verified = (verification?["status"] as? String) == "verified"

        let imageRaw = userObj["image_url"] as? String
        let profile = ClerkUserProfile(
            id: uid,
            email: emailStr,
            emailVerified: verified,
            firstName: userObj["first_name"] as? String,
            lastName: userObj["last_name"] as? String,
            imageURL: imageRaw.flatMap(URL.init(string:))
        )
        self.sessionId = sid
        self.user = profile
        self.cachedConvexJWT = nil
        self.cachedConvexJWTExpiry = nil
        saveCachedSession(CachedSession(sessionId: sid, user: profile))
    }

    private func saveCachedSession(_ cached: CachedSession) {
        if let data = try? JSONEncoder().encode(cached),
           let str = String(data: data, encoding: .utf8) {
            KeychainStorage.save(str, forKey: Self.cachedSessionKey)
        }
    }

    private func restoreCachedSession() {
        guard let raw = KeychainStorage.read(forKey: Self.cachedSessionKey),
              let data = raw.data(using: .utf8),
              let cached = try? JSONDecoder().decode(CachedSession.self, from: data) else {
            user = nil
            sessionId = nil
            return
        }
        self.sessionId = cached.sessionId
        self.user = cached.user
    }

    private func clearCachedSession() {
        KeychainStorage.delete(forKey: Self.cachedSessionKey)
    }

    private func request(
        method: String,
        path: String,
        form: [String: String]? = nil
    ) async throws -> [String: Any] {
        var components = URLComponents()
        components.scheme = "https"
        components.host = host
        components.path = path
        components.queryItems = [URLQueryItem(name: "_is_native", value: "1")]
        guard let url = components.url else { throw ClerkAuthError.invalidURL }

        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = 25
        if let token = clientToken {
            req.setValue(token, forHTTPHeaderField: "Authorization")
        }
        if let form {
            req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
            let bodyString = form
                .map { key, value in
                    "\(percentEncode(key))=\(percentEncode(value))"
                }
                .joined(separator: "&")
            req.httpBody = Data(bodyString.utf8)
        }

        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw ClerkAuthError.apiError("Invalid response from authentication service.")
        }

        if let authHeader = http.value(forHTTPHeaderField: "Authorization"), !authHeader.isEmpty {
            self.clientToken = authHeader
            KeychainStorage.save(authHeader, forKey: Self.clientTokenKey)
        }

        let parsed = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        if !(200..<300).contains(http.statusCode) {
            if let errors = parsed["errors"] as? [[String: Any]],
               let first = errors.first,
               let msg = (first["long_message"] as? String) ?? (first["message"] as? String) {
                throw ClerkAuthError.apiError(msg)
            }
            throw ClerkAuthError.apiError("Authentication failed (HTTP \(http.statusCode)).")
        }
        return parsed
    }

    private func percentEncode(_ string: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return string.addingPercentEncoding(withAllowedCharacters: allowed) ?? string
    }

    private func runWebAuthSession(url: URL, scheme: String) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            let authSession = ASWebAuthenticationSession(
                url: url,
                callbackURLScheme: scheme
            ) { callbackURL, error in
                if let error = error as? ASWebAuthenticationSessionError,
                   error.code == .canceledLogin {
                    continuation.resume(throwing: ClerkAuthError.oauthCancelled)
                    return
                }
                if let error {
                    continuation.resume(throwing: ClerkAuthError.oauthFailed(error.localizedDescription))
                    return
                }
                guard let callbackURL else {
                    continuation.resume(throwing: ClerkAuthError.oauthFailed("Missing callback URL."))
                    return
                }
                continuation.resume(returning: callbackURL)
            }
            authSession.presentationContextProvider = self
            authSession.prefersEphemeralWebBrowserSession = false
            authSession.start()
        }
    }
}

extension ClerkAuthService: ASWebAuthenticationPresentationContextProviding {
    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            if let keyWindow = scenes.flatMap(\.windows).first(where: \.isKeyWindow) {
                return keyWindow
            }
            if let firstScene = scenes.first {
                return ASPresentationAnchor(windowScene: firstScene)
            }
            return ASPresentationAnchor()
        }
    }
}
