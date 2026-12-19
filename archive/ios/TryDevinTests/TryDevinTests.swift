import XCTest
@testable import TryDevin

final class TryDevinTests: XCTestCase {
    func testListEntryEligibilityAndReceipt() throws {
        let initial = Data(#"{"eligible":true,"entryCount":10}"#.utf8)
        XCTAssertEqual(try JSONDecoder().decode(EligibilityResult.self, from: initial).entryCount, 10)
        let receipt = Data(#"{"eligible":true,"claimedCodes":[{"code":"ABC"}],"pendingTypes":[],"pendingEntries":2}"#.utf8)
        let result = try JSONDecoder().decode(EligibilityResult.self, from: receipt)
        XCTAssertEqual(result.allClaimedCodes.map(\.code), ["ABC"])
        XCTAssertEqual(result.pendingEntries, 2)
        XCTAssertNil(result.entryCount)
    }

    // MARK: - DeepLink Parsing

    func testDeepLinkParsesEventSlugAndPreview() {
        XCTAssertEqual(DeepLink.parse("https://trydevin.ai/sf-hackathon"), .eventClaim(slug: "sf-hackathon", preview: false))
        XCTAssertEqual(DeepLink.parse("https://trydevin.ai/sf-hackathon?preview=1"), .eventClaim(slug: "sf-hackathon", preview: true))
        XCTAssertEqual(DeepLink.parse("sf-hackathon"), .eventClaim(slug: "sf-hackathon", preview: false))
        XCTAssertEqual(DeepLink.parse("https://trydevin.ai/sf-hackathon/qr"), .eventQR(slug: "sf-hackathon"))
    }

    func testDeepLinkParsesTokensAndRoutes() {
        XCTAssertEqual(DeepLink.parse("https://trydevin.ai/pickup/tok_abc123"), .pickup(token: "tok_abc123"))
        XCTAssertEqual(DeepLink.parse("https://trydevin.ai/claim/wu_xyz789"), .walkUpSelfClaim(token: "wu_xyz789"))
        XCTAssertEqual(DeepLink.parse("https://trydevin.ai/wu/nyc-meetup"), .walkUpAdmin(slug: "nyc-meetup"))
        XCTAssertEqual(DeepLink.parse("https://trydevin.ai/my-codes"), .myCodes)
        XCTAssertEqual(DeepLink.parse("https://trydevin.ai/get-started"), .getStarted)
        XCTAssertEqual(DeepLink.parse("trydevin://admin/events/evt123"), .adminManageEvent(id: "evt123"))
        XCTAssertEqual(DeepLink.parse("https://trydevin.ai/admin/codes"), .adminCodes)
        XCTAssertEqual(DeepLink.parse("https://trydevin.ai/admin/blacklist"), .adminBlacklist)
        XCTAssertEqual(DeepLink.parse("https://trydevin.ai/admin/admins"), .adminAdmins)
    }

    // MARK: - Formatters & Identity Normalization

    func testIdentityNormalization() {
        XCTAssertEqual(TryDevinFormatters.normalizeEmail("  Alice@Example.COM "), "alice@example.com")
        XCTAssertEqual(TryDevinFormatters.normalizeXHandle(" @Nader "), "@nader")
        XCTAssertEqual(TryDevinFormatters.normalizeXHandle("nader"), "@nader")
        XCTAssertTrue(TryDevinFormatters.looksLikeAttendeeQuery("alice@example.com"))
        XCTAssertTrue(TryDevinFormatters.looksLikeAttendeeQuery("@nader"))
        XCTAssertFalse(TryDevinFormatters.looksLikeAttendeeQuery("hackathon"))
    }

    func testSlugify() {
        XCTAssertEqual(TryDevinFormatters.slugify("SF AI Hackathon 2026!"), "sf-ai-hackathon-2026")
        XCTAssertEqual(TryDevinFormatters.slugify("  Hello --- World  "), "hello-world")
    }

    func testBlockValueAndCodeTerms() {
        XCTAssertEqual(TryDevinFormatters.formatBlockValue("500"), "$500")
        XCTAssertEqual(TryDevinFormatters.formatBlockValue("$250"), "$250")
        let summary = TryDevinFormatters.codeValueSummary(
            "100",
            terms: CodeTerms(redemptions: 2, months: 3)
        )
        XCTAssertEqual(summary.headline, "$600 in credits total")
        XCTAssertNotNil(summary.detail)
    }

    func testStockStatus() {
        XCTAssertEqual(TryDevinFormatters.stockStatus(totalCodes: 10, remainingCodes: 0), .empty)
        XCTAssertEqual(TryDevinFormatters.stockStatus(totalCodes: 20, remainingCodes: 2), .low)
        XCTAssertEqual(TryDevinFormatters.stockStatus(totalCodes: 20, remainingCodes: 15), .healthy)
    }

    func testClaimInstructionsPresetResolution() {
        let pro = TryDevinFormatters.resolveClaimInstructions("preset:pro")
        XCTAssertTrue(pro.contains("Devin Pro"))
        let max = TryDevinFormatters.resolveClaimInstructions("preset:max")
        XCTAssertTrue(max.contains("Devin Max"))
        let custom = TryDevinFormatters.resolveClaimInstructions("Custom steps here")
        XCTAssertEqual(custom, "Custom steps here")
    }

    // MARK: - Offline Code Store

    func testOfflineCodeStoreRoundTrip() {
        let store = OfflineCodeStore()
        let item = MyCodeItem(
            id: "code-1",
            code: "DEVIN-TEST-2026",
            codeType: "Pro",
            claimedAt: 1_750_000_000_000,
            expiresAt: nil,
            terms: nil,
            event: MyCodeEventInfo(
                id: "evt-1",
                name: "Test Event",
                slug: "test-event",
                creditAmount: "$500",
                eventDate: "2026-06-01",
                eventEndDate: nil
            )
        )
        store.save(codes: [item], forUserId: "user_test_123")
        let loaded = store.load(forUserId: "user_test_123")
        XCTAssertEqual(loaded?.codes.count, 1)
        XCTAssertEqual(loaded?.codes.first?.code, "DEVIN-TEST-2026")
        XCTAssertNil(store.load(forUserId: "different_user"))
        store.clear()
        XCTAssertNil(store.load(forUserId: "user_test_123"))
    }
}
