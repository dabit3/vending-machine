import Foundation

enum EventIdentity: String, Codable, CaseIterable, Sendable {
    case email
    case x

    var noun: String {
        switch self {
        case .email: "email address"
        case .x: "X handle"
        }
    }

    var placeholder: String {
        switch self {
        case .email: "name@example.com"
        case .x: "@handle"
        }
    }
}

enum ClaimMode: String, Codable, Sendable {
    case one
    case all
}

struct HomeEventItem: Codable, Identifiable, Equatable, Hashable, Sendable {
    let id: String
    let creationTime: Double?
    let name: String
    let slug: String
    let description: String?
    let eventDate: String?
    let eventEndDate: String?
    let claimed: Bool
    let favorite: Bool?

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case creationTime = "_creationTime"
        case name, slug, description, eventDate, eventEndDate, claimed, favorite
    }
}

struct StarredEventItem: Codable, Identifiable, Equatable, Hashable, Sendable {
    let id: String
    let creationTime: Double?
    let name: String
    let slug: String
    let description: String?
    let eventDate: String?
    let eventEndDate: String?
    let manages: Bool

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case creationTime = "_creationTime"
        case name, slug, description, eventDate, eventEndDate, manages
    }
}

struct LatestManagedItem: Codable, Identifiable, Equatable, Hashable, Sendable {
    let id: String
    let creationTime: Double?
    let name: String
    let slug: String
    let description: String?
    let eventDate: String?
    let eventEndDate: String?

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case creationTime = "_creationTime"
        case name, slug, description, eventDate, eventEndDate
    }
}

struct EventBySlug: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let creationTime: Double?
    let name: String
    let slug: String
    let description: String?
    let eventDate: String?
    let eventEndDate: String?
    let claimInstructions: String?
    let creditAmount: String?
    let codeTypeValues: [String: String]?
    let codeTypeTerms: [String: CodeTerms]?
    let dynamic: Bool
    let domainRestricted: Bool?
    let allowedDomains: [String]?
    let claimMode: ClaimMode
    let identity: EventIdentity
    let signInMessage: String?
    let claimMessage: String?
    let contactEmail: String?
    let viewerIsAdmin: Bool
    private let unpublishedFlag: Bool?
    let soldOut: Bool
    let codeTypes: [String]

    var unpublished: Bool { unpublishedFlag ?? false }

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case creationTime = "_creationTime"
        case name, slug, description, eventDate, eventEndDate
        case claimInstructions, creditAmount, codeTypeValues, codeTypeTerms
        case dynamic, domainRestricted, allowedDomains, claimMode, identity
        case signInMessage, claimMessage, contactEmail, viewerIsAdmin
        case unpublishedFlag = "unpublished"
        case soldOut, codeTypes
    }
}

struct ManagedEventItem: Codable, Identifiable, Equatable, Hashable, Sendable {
    let id: String
    let creationTime: Double
    let name: String
    let slug: String
    let description: String?
    let adminNote: String?
    let eventDate: String?
    let eventEndDate: String?
    let favorite: Bool?
    let dynamic: Bool?
    let allowedDomains: [String]?
    let identity: EventIdentity?
    let createdBy: String?
    let archived: Bool?
    let unpublished: Bool?

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case creationTime = "_creationTime"
        case name, slug, description, adminNote, eventDate, eventEndDate
        case favorite, dynamic, allowedDomains, identity, createdBy
        case archived, unpublished
    }
}

struct ManagedEventDetail: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let creationTime: Double
    let name: String
    let slug: String
    let description: String?
    let adminNote: String?
    let creditAmount: String?
    let codeTypes: [String]?
    let codeTypeValues: [String: String]?
    let archivedCodeTypes: [String]?
    let eventDate: String?
    let eventEndDate: String?
    let claimInstructions: String?
    let dynamic: Bool?
    let allowedDomains: [String]?
    let claimMode: ClaimMode?
    let countDuplicateEntries: Bool?
    let identity: EventIdentity
    let signInMessage: String?
    let claimMessage: String?
    let contactEmail: String?
    let createdBy: String?
    let archivedAt: Double?
    let unpublishedAt: Double?

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case creationTime = "_creationTime"
        case name, slug, description, adminNote, creditAmount
        case codeTypes, codeTypeValues, archivedCodeTypes
        case eventDate, eventEndDate, claimInstructions, dynamic
        case allowedDomains, claimMode, countDuplicateEntries, identity, signInMessage
        case claimMessage, contactEmail, createdBy, archivedAt, unpublishedAt
    }
}

struct AdminWalkUpEvent: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let slug: String
    let identity: EventIdentity
    let claimMode: ClaimMode
    let codeTypes: [String]
    let codeTypeValues: [String: String]?
    let soldOut: Bool

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case name, slug, identity, claimMode, codeTypes, codeTypeValues, soldOut
    }
}

struct DashboardEventStats: Codable, Equatable, Sendable {
    let totalCodes: Int
    let claimedCodes: Int
    let remainingCodes: Int
    let pendingRequests: Int
    let flaggedCount: Int
    let stripeClaimedCodes: Int
    let stripeRedeemedCodes: Int
    let stripeSyncedCodes: Int
    let stripeRedemptionSyncedAt: Double?
    let stripeRedemptionSyncStatus: String?
}

struct AttendeeSearchResult: Codable, Equatable, Sendable {
    let key: String
    let results: [AttendeeEventMatch]
}

struct AttendeeEventMatch: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let creationTime: Double
    let name: String
    let slug: String
    let eventDate: String?
    let eventEndDate: String?
    let listed: Bool?
    let claimed: Bool?
    let claimedAt: Double?
    let flagged: Bool?
    let requestStatus: String?
    let blacklistHit: Bool?
    let blocked: Bool?

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case creationTime = "_creationTime"
        case name, slug, eventDate, eventEndDate
        case listed, claimed, claimedAt, flagged, requestStatus, blacklistHit, blocked
    }
}
