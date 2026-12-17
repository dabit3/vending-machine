import Foundation

struct ClaimedCode: Codable, Identifiable, Equatable, Hashable, Sendable {
    var id: String { code }
    let code: String
    let codeType: String?
    let creditAmount: String?
    let terms: CodeTerms?
    let expiresAt: Double?
}

struct CooldownInfo: Codable, Equatable, Sendable {
    let recent: [RecentClaim]
    let eligibleAt: Double

    struct RecentClaim: Codable, Equatable, Sendable {
        let eventName: String?
        let claimedAt: Double
    }
}

struct PreviewCodeOption: Codable, Equatable, Sendable {
    let codeType: String?
    let expiresAt: Double?
    let terms: CodeTerms?
}

struct EligibilityResult: Codable, Equatable, Sendable {
    let eligible: Bool
    let reason: String?
    let identity: String?
    let allowedDomains: [String]?
    let instructionsViewed: Bool?
    let claimed: ClaimedCode?
    let claimedCodes: [ClaimedCode]?
    let pendingTypes: [String]?
    let cooldown: CooldownInfo?
    let preview: Bool?
    let previewCodes: [PreviewCodeOption]?

    var allClaimedCodes: [ClaimedCode] {
        if let list = claimedCodes, !list.isEmpty { return list }
        if let single = claimed { return [single] }
        return []
    }
}

struct ClaimMutationResult: Codable, Equatable, Sendable {
    let ok: Bool
    let error: String?
    let alreadyClaimed: Bool?
    let code: String?
    let codeType: String?
    let creditAmount: String?
    let terms: CodeTerms?
    let expiresAt: Double?
    let codes: [ClaimedCode]?
    let emailedTo: String?

    var allCodes: [ClaimedCode] {
        if let list = codes, !list.isEmpty { return list }
        if let code {
            return [ClaimedCode(code: code, codeType: codeType, creditAmount: creditAmount, terms: terms, expiresAt: expiresAt)]
        }
        return []
    }
}

struct DomainClaimMutationResult: Codable, Equatable, Sendable {
    let ok: Bool
    let error: String?
    let email: String?
    let codeCount: Int?
}

struct WaitlistStatus: Codable, Equatable, Sendable {
    let status: String
    let requestedAt: Double?
    let decidedAt: Double?
}

struct RequestAccessResult: Codable, Equatable, Sendable {
    let ok: Bool
    let status: String?
    let alreadyRequested: Bool?
    let error: String?
}

struct MyCodeEventInfo: Codable, Equatable, Hashable, Sendable {
    let id: String
    let name: String
    let slug: String
    let creditAmount: String?
    let eventDate: String?
    let eventEndDate: String?

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case name, slug, creditAmount, eventDate, eventEndDate
    }
}

struct MyCodeItem: Codable, Identifiable, Equatable, Hashable, Sendable {
    let id: String
    let code: String
    let codeType: String?
    let claimedAt: Double?
    let expiresAt: Double?
    let terms: CodeTerms?
    let event: MyCodeEventInfo?

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case code, codeType, claimedAt, expiresAt, terms, event
    }
}

struct PickupReceiptData: Codable, Equatable, Sendable {
    let eventName: String
    let eventSlug: String
    let instructions: String?
    let contactEmail: String?
    let email: String
    let identity: EventIdentity
    let codes: [ClaimedCode]
    let emailedTo: String?
}

struct PickupRedeemResult: Codable, Equatable, Sendable {
    let ok: Bool
    let reason: String?
    let eventName: String?
    let eventSlug: String?
    let instructions: String?
    let contactEmail: String?
    let email: String?
    let identity: EventIdentity?
    let codes: [ClaimedCode]?
    let emailedTo: String?

    var receiptData: PickupReceiptData? {
        guard ok,
              let eventName,
              let eventSlug,
              let email,
              let identity,
              let codes, !codes.isEmpty else {
            return nil
        }
        return PickupReceiptData(
            eventName: eventName,
            eventSlug: eventSlug,
            instructions: instructions,
            contactEmail: contactEmail,
            email: email,
            identity: identity,
            codes: codes,
            emailedTo: emailedTo
        )
    }
}

struct WalkUpTokenInfo: Codable, Equatable, Sendable {
    let status: String
    let eventName: String?
    let eventSlug: String?
    let identity: EventIdentity?
    let codeType: String?
    let creditAmount: String?
    let expiresAt: Double?
}

struct WalkUpRedeemResult: Codable, Equatable, Sendable {
    let ok: Bool
    let reason: String?
    let error: String?
    let eventName: String?
    let eventSlug: String?
    let instructions: String?
    let contactEmail: String?
    let email: String?
    let identity: EventIdentity?
    let codes: [ClaimedCode]?
    let emailedTo: String?

    var receiptData: PickupReceiptData? {
        guard ok,
              let eventName,
              let eventSlug,
              let email,
              let identity,
              let codes, !codes.isEmpty else {
            return nil
        }
        return PickupReceiptData(
            eventName: eventName,
            eventSlug: eventSlug,
            instructions: instructions,
            contactEmail: contactEmail,
            email: email,
            identity: identity,
            codes: codes,
            emailedTo: emailedTo
        )
    }
}

struct WalkUpDispenseResult: Codable, Equatable, Sendable {
    let ok: Bool
    let error: String?
    let email: String?
    let pickupToken: String?
    let emailedTo: String?
    let alreadyClaimed: Bool?
    let codeCount: Int?
}

struct CreateWalkUpTokenResult: Codable, Equatable, Sendable {
    let ok: Bool
    let error: String?
    let token: String?
    let expiresAt: Double?
    let codeType: String?
}

struct WalkUpTokenStatusResult: Codable, Equatable, Sendable {
    let status: String
    let claimedBy: String?
    let expiresAt: Double?
}
