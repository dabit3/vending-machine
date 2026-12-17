import Foundation

enum DeepLink: Equatable, Hashable, Sendable {
    case home
    case myCodes
    case getStarted
    case privacy
    case terms
    case eventClaim(slug: String, preview: Bool)
    case eventQR(slug: String)
    case pickup(token: String)
    case walkUpSelfClaim(token: String)
    case walkUpAdmin(slug: String)
    case adminDashboard
    case adminNewEvent
    case adminManageEvent(id: String)
    case adminCodes
    case adminBlacklist
    case adminAdmins

    static let reservedSlugs: Set<String> = [
        "admin", "api", "claim", "get-started", "my-codes",
        "pickup", "privacy", "sign-in", "sign-up", "terms", "wu",
    ]

    /// Parses either a full https://trydevin.ai/... URL, a trydevin://... URL,
    /// or a bare event slug / path entered by the user.
    static func parse(_ rawInput: String) -> DeepLink? {
        let trimmed = rawInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        if let url = URL(string: trimmed), url.scheme == "http" || url.scheme == "https" || url.scheme == "trydevin" {
            return parse(url: url)
        }

        // Allow bare path or slug like "hackathon-2026", "/hackathon-2026", "pickup/abc"
        let normalized = trimmed.hasPrefix("/") ? trimmed : "/\(trimmed)"
        if let url = URL(string: "https://trydevin.ai\(normalized)") {
            return parse(url: url)
        }
        return nil
    }

    static func parse(url: URL) -> DeepLink? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return nil
        }

        var pathSegments: [String] = []
        if components.scheme?.lowercased() == "trydevin" {
            if let host = components.host, !host.isEmpty, host != "oauth-callback" {
                pathSegments.append(host)
            }
            pathSegments.append(contentsOf: url.pathComponents.filter { $0 != "/" && !$0.isEmpty })
        } else {
            pathSegments = url.pathComponents.filter { $0 != "/" && !$0.isEmpty }
        }

        let queryItems = components.queryItems ?? []
        let preview = queryItems.first(where: { $0.name == "preview" })?.value == "1"

        guard let first = pathSegments.first else {
            return .home
        }

        switch first.lowercased() {
        case "oauth-callback":
            return nil
        case "my-codes":
            return .myCodes
        case "get-started":
            return .getStarted
        case "privacy":
            return .privacy
        case "terms":
            return .terms
        case "pickup":
            guard pathSegments.count >= 2 else { return nil }
            return .pickup(token: pathSegments[1])
        case "claim":
            guard pathSegments.count >= 2 else { return nil }
            return .walkUpSelfClaim(token: pathSegments[1])
        case "wu":
            guard pathSegments.count >= 2 else { return nil }
            return .walkUpAdmin(slug: pathSegments[1])
        case "admin":
            if pathSegments.count == 1 { return .adminDashboard }
            switch pathSegments[1].lowercased() {
            case "codes":
                return .adminCodes
            case "blacklist":
                return .adminBlacklist
            case "admins":
                return .adminAdmins
            case "events":
                if pathSegments.count >= 3 {
                    if pathSegments[2].lowercased() == "new" {
                        return .adminNewEvent
                    }
                    return .adminManageEvent(id: pathSegments[2])
                }
                return .adminDashboard
            default:
                return .adminDashboard
            }
        case "api", "sign-in", "sign-up":
            return .home
        default:
            if pathSegments.count >= 2 && pathSegments[1].lowercased() == "qr" {
                return .eventQR(slug: first)
            }
            return .eventClaim(slug: first, preview: preview)
        }
    }
}
