import Foundation

struct AdminAccessLevel: Codable, Equatable, Sendable {
    let isGlobalAdmin: Bool
    let hasEventAccess: Bool
}

struct CanManageEventResult: Codable, Equatable, Sendable {
    let allowed: Bool
    let invalidId: Bool?
    let notFound: Bool?
}

struct AdminUser: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let email: String
    let isSelf: Bool?

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case email, isSelf
    }
}

struct BulkAddResult: Codable, Equatable, Sendable {
    let added: Int
    let skipped: Int
}

struct BlacklistEntry: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let email: String
    let addedBy: String?

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case email, addedBy
    }
}

struct BlacklistHit: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let eventId: String
    let email: String

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case eventId, email
    }
}

struct AttendeeHistorySearch: Codable, Equatable, Sendable {
    let attendees: [AttendeeHistoryEntry]
    let hasMore: Bool

    struct AttendeeHistoryEntry: Codable, Identifiable, Equatable, Sendable {
        var id: String { email }
        let email: String
        let events: [EventHit]
        let eligibilityTruncated: Bool?
        let claimsTruncated: Bool?

        struct EventHit: Codable, Identifiable, Equatable, Sendable {
            let id: String
            let name: String
            let eventDate: String?
            let eventEndDate: String?
            let claimedAt: Double?
        }
    }
}

struct EventEmailsSummary: Codable, Equatable, Sendable {
    let total: Int
    let claimed: Int?
    let blocked: Int?
}

struct ParticipantRow: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let email: String
    let entryCount: Int?
    let name: String?
    let blockedAt: Double?
    let cooldownWaivedAt: Double?
    let claimedCode: String?
    let claimedAt: Double?

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case email, entryCount, name, blockedAt, cooldownWaivedAt, claimedCode, claimedAt
    }
}

struct PaginatedResult<T: Codable & Sendable>: Codable, Sendable {
    let page: [T]
    let isDone: Bool
    let continueCursor: String?
}

struct CodesSummary: Codable, Equatable, Sendable {
    let total: Int
    let claimed: Int
    let dispensable: Int
    let stripeClaimed: Int?
    let stripeSynced: Int?
    let stripeRedeemed: Int?
    let blocks: [CodeBlockSummary]?

    struct CodeBlockSummary: Codable, Identifiable, Equatable, Sendable {
        var id: String { type }
        let type: String
        let total: Int
        let claimed: Int
        let unclaimed: Int
        let archived: Bool?
        let value: String?
    }
}

struct CodeRow: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let code: String
    let codeType: String?
    let claimedBy: String?
    let claimedAt: Double?
    let reservedFor: String?
    let expiresAt: Double?
    let stripeTimesRedeemed: Int?

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case code, codeType, claimedBy, claimedAt, reservedFor, expiresAt, stripeTimesRedeemed
    }
}

struct AccessRequestItem: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let email: String
    let status: String
    let note: String?
    let creationTime: Double
    let decidedBy: String?
    let decidedAt: Double?

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case creationTime = "_creationTime"
        case email, status, note, decidedBy, decidedAt
    }
}

struct FlaggedEmailItem: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let email: String
    let entryCount: Int?
    let matchedEvents: [MatchedEvent]?
    let otherMatchCount: Int?
    let claimCount: Int?

    struct MatchedEvent: Codable, Identifiable, Equatable, Sendable {
        let id: String
        let name: String
        let eventDate: String?
    }

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case email, entryCount, matchedEvents, otherMatchCount, claimCount
    }
}

struct AuditLogEntry: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let creationTime: Double
    let action: String
    let actorEmail: String?
    let subjectEmail: String?
    let details: String?

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case creationTime = "_creationTime"
        case action, actorEmail, subjectEmail, details
    }
}

struct StripeConfig: Codable, Equatable, Sendable {
    let configured: Bool
    let live: Bool?
}

struct StripeBatchSummary: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let creationTime: Double
    let name: String
    let prefix: String
    let amountCents: Int
    let quantity: Int
    let generatedCount: Int?
    let redemptionsPerCode: Int?
    let durationMonths: Int?
    let expiresAt: Double?
    let live: Bool
    let status: String
    let error: String?
    let createdBy: String
    let eventId: String?
    let targetEventId: String?
    let eventName: String?
    let codeType: String?

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case creationTime = "_creationTime"
        case name, prefix, amountCents, quantity, generatedCount
        case redemptionsPerCode, durationMonths, expiresAt, live
        case status, error, createdBy, eventId, targetEventId, eventName, codeType
    }
}

struct StripeBatchDetail: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let creationTime: Double
    let name: String
    let prefix: String
    let amountCents: Int
    let quantity: Int
    let redemptionsPerCode: Int?
    let durationMonths: Int?
    let expiresAt: Double?
    let live: Bool
    let status: String
    let error: String?
    let createdBy: String
    let eventId: String?
    let eventName: String?
    let codes: [BatchCode]

    struct BatchCode: Codable, Identifiable, Equatable, Sendable {
        let id: String
        let code: String
    }

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case creationTime = "_creationTime"
        case name, prefix, amountCents, quantity
        case redemptionsPerCode, durationMonths, expiresAt, live
        case status, error, createdBy, eventId, eventName, codes
    }
}

struct AddEmailsResult: Codable, Equatable, Sendable {
    let added: Int
    let flagged: Int?
    let blacklisted: Int?
    let skipped: Int?
}

struct SyncAllRedemptionsResult: Codable, Equatable, Sendable {
    let eventsStarted: Int
    let stripeCodes: Int
}
