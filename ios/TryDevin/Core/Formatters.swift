import Foundation

// MARK: - Block Values & Code Terms (lib/block-value.ts)

struct CodeTerms: Codable, Equatable, Hashable, Sendable {
    let redemptions: Int
    let months: Int
}

struct ValueSummary: Equatable, Sendable {
    let headline: String
    let detail: String?
}

enum TryDevinFormatters {
    /// Mirrors `convex/blockValues.ts` `blockKey` for ASCII storage keys in `codeTypeValues`.
    static func blockKey(_ type: String) -> String {
        guard !type.isEmpty else { return "" }
        let isAsciiPrintable = type.unicodeScalars.allSatisfy { $0.value >= 0x20 && $0.value <= 0x7E }
        if isAsciiPrintable && !type.hasPrefix("u:") {
            return type
        }
        let encoded = Data(type.utf8).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        return "u:\(encoded)"
    }

    static func dollars(_ amount: Double) -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .decimal
        formatter.locale = Locale(identifier: "en_US")
        formatter.minimumFractionDigits = amount.rounded() == amount ? 0 : 2
        formatter.maximumFractionDigits = 2
        let formatted = formatter.string(from: NSNumber(value: amount)) ?? "\(amount)"
        return "$\(formatted)"
    }

    /// Numeric block values are dollar credits ("20" -> "$20", "5000" -> "$5,000");
    /// anything else ("Team plan", "$200") is shown as entered.
    static func formatBlockValue(_ value: String) -> String {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let first = trimmed.first, first.isNumber else { return trimmed }
        if let range = trimmed.range(of: #"^\d+(?![\d,])"#, options: .regularExpression) {
            let numStr = String(trimmed[range])
            let stripped = numStr.replacingOccurrences(of: #"^0+(?=\d)"#, with: "", options: .regularExpression)
            if let intVal = Int(stripped) {
                let nf = NumberFormatter()
                nf.numberStyle = .decimal
                nf.locale = Locale(identifier: "en_US")
                let grouped = nf.string(from: NSNumber(value: intVal)) ?? stripped
                let suffix = String(trimmed[range.upperBound...])
                return "$\(grouped)\(suffix)"
            }
        }
        return "$\(trimmed)"
    }

    static func codeValueSummary(_ value: String, terms: CodeTerms?) -> ValueSummary {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        let startsWithDigit = trimmed.first?.isNumber == true
        let credits = startsWithDigit ? "\(formatBlockValue(trimmed)) in credits" : trimmed
        guard let terms, (terms.redemptions > 1 || terms.months > 1) else {
            return ValueSummary(headline: credits, detail: nil)
        }
        let isPureNumeric = trimmed.range(of: #"^\d+(\.\d+)?$"#, options: .regularExpression) != nil
        guard isPureNumeric, let numeric = Double(trimmed) else {
            return ValueSummary(headline: credits, detail: attendeeTermsPhrase(perRedemption: nil, terms: terms))
        }
        let total = dollars(numeric * Double(terms.redemptions) * Double(terms.months))
        return ValueSummary(
            headline: "\(total) in credits total",
            detail: attendeeTermsPhrase(perRedemption: dollars(numeric), terms: terms)
        )
    }

    private static func attendeeTermsPhrase(perRedemption: String?, terms: CodeTerms) -> String {
        let repeatPart = terms.redemptions > 1 ? "redeemable \(terms.redemptions) times" : nil
        guard let perRedemption else {
            let parts = [terms.months > 1 ? "applies for \(terms.months) months" : nil, repeatPart].compactMap { $0 }
            let joined = parts.joined(separator: ", ")
            return joined.prefix(1).uppercased() + joined.dropFirst()
        }
        if terms.months > 1 {
            let suffix = repeatPart.map { ", \($0)" } ?? ""
            return "\(perRedemption) a month for \(terms.months) months\(suffix)"
        }
        return "\(perRedemption) each time, \(repeatPart ?? "")"
    }

    // MARK: - Event Dates (lib/event-date.ts)

    static func parseYMD(_ ymd: String) -> Date? {
        let parts = ymd.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        var comps = DateComponents()
        comps.year = parts[0]
        comps.month = parts[1]
        comps.day = parts[2]
        comps.hour = 12
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone.current
        return cal.date(from: comps)
    }

    static func formatEventDateRange(_ start: String, end: String? = nil) -> String {
        guard let startDate = parseYMD(start) else { return start }
        let cal = Calendar(identifier: .gregorian)
        let startComps = cal.dateComponents([.year, .month, .day], from: startDate)

        if let end, !end.isEmpty, end > start, let endDate = parseYMD(end) {
            let endComps = cal.dateComponents([.year, .month, .day], from: endDate)
            let monthFormatter = DateFormatter()
            monthFormatter.locale = Locale(identifier: "en_US")
            monthFormatter.dateFormat = "MMM"

            if startComps.year == endComps.year && startComps.month == endComps.month {
                let m = monthFormatter.string(from: startDate)
                return "\(m) \(startComps.day ?? 1)–\(endComps.day ?? 1), \(startComps.year ?? 2026)"
            } else if startComps.year == endComps.year {
                let m1 = monthFormatter.string(from: startDate)
                let m2 = monthFormatter.string(from: endDate)
                return "\(m1) \(startComps.day ?? 1) – \(m2) \(endComps.day ?? 1), \(startComps.year ?? 2026)"
            } else {
                let full = DateFormatter()
                full.locale = Locale(identifier: "en_US")
                full.dateFormat = "MMM d, yyyy"
                return "\(full.string(from: startDate)) – \(full.string(from: endDate))"
            }
        }

        let df = DateFormatter()
        df.locale = Locale(identifier: "en_US")
        df.dateFormat = "MMM d, yyyy"
        return df.string(from: startDate)
    }

    static func eventLastDay(_ start: String, end: String? = nil) -> String {
        if let end, !end.isEmpty, end > start { return end }
        return start
    }

    static func daysSinceEventEnded(_ start: String, end: String? = nil, now: Date = Date()) -> Int {
        let last = eventLastDay(start, end: end)
        guard let lastDate = parseYMD(last) else { return 0 }
        let cal = Calendar(identifier: .gregorian)
        let todayStart = cal.startOfDay(for: now)
        let lastStart = cal.startOfDay(for: lastDate)
        return cal.dateComponents([.day], from: lastStart, to: todayStart).day ?? 0
    }

    static func isEventLive(_ start: String, end: String? = nil, now: Date = Date()) -> Bool {
        guard let startDate = parseYMD(start),
              let endDate = parseYMD(eventLastDay(start, end: end)) else { return false }
        let cal = Calendar(identifier: .gregorian)
        let today = cal.startOfDay(for: now)
        return today >= cal.startOfDay(for: startDate) && today <= cal.startOfDay(for: endDate)
    }

    static func eventCountdownLabel(_ start: String, end: String? = nil, now: Date = Date()) -> String? {
        guard let startDate = parseYMD(start) else { return nil }
        let cal = Calendar(identifier: .gregorian)
        let today = cal.startOfDay(for: now)
        let startDay = cal.startOfDay(for: startDate)
        if isEventLive(start, end: end, now: now) {
            return "Live today"
        }
        let daysUntil = cal.dateComponents([.day], from: today, to: startDay).day ?? 0
        if daysUntil == 1 { return "Starts tomorrow" }
        if daysUntil > 1 { return "In \(daysUntil) days" }
        return nil
    }

    // MARK: - Code Expiry (lib/code-expiry.ts)

    struct CodeExpiryInfo: Equatable, Sendable {
        let label: String
        let expired: Bool
    }

    static func codeExpiry(_ expiresAtMs: Double?, now: Date = Date()) -> CodeExpiryInfo? {
        guard let expiresAtMs else { return nil }
        let expiryDate = Date(timeIntervalSince1970: expiresAtMs / 1000.0)
        let df = DateFormatter()
        df.locale = Locale(identifier: "en_US")
        df.dateFormat = "MMM d, yyyy"
        let formatted = df.string(from: expiryDate)
        let expired = expiryDate <= now
        return CodeExpiryInfo(
            label: expired ? "Expired \(formatted)" : "Redeem by \(formatted)",
            expired: expired
        )
    }

    static func formatClaimDate(_ timestampMs: Double) -> String {
        let date = Date(timeIntervalSince1970: timestampMs / 1000.0)
        let df = DateFormatter()
        df.locale = Locale(identifier: "en_US")
        df.dateFormat = "MMM d, yyyy"
        return df.string(from: date)
    }

    // MARK: - Identity Normalization (lib/attendee-identity.ts)

    static func normalizeEmail(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard trimmed.range(of: #"^[^\s@]+@[^\s@]+\.[^\s@]+$"#, options: .regularExpression) != nil else {
            return nil
        }
        return trimmed
    }

    static func normalizeXHandle(_ raw: String) -> String? {
        var cleaned = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if let urlRange = cleaned.range(of: #"^(?:https?://)?(?:www\.)?(?:x|twitter)\.com/"#, options: .regularExpression) {
            cleaned = String(cleaned[urlRange.upperBound...])
            if let slash = cleaned.firstIndex(of: "/") {
                cleaned = String(cleaned[..<slash])
            }
            if let query = cleaned.firstIndex(of: "?") {
                cleaned = String(cleaned[..<query])
            }
        }
        if cleaned.hasPrefix("@") {
            cleaned.removeFirst()
        }
        guard cleaned.range(of: #"^[a-z0-9_]{1,15}$"#, options: .regularExpression) != nil else {
            return nil
        }
        return "@\(cleaned)"
    }

    static func normalizeIdentityKey(identity: EventIdentity, raw: String) -> String? {
        switch identity {
        case .email: normalizeEmail(raw)
        case .x: normalizeXHandle(raw)
        }
    }

    static func looksLikeAttendeeQuery(_ raw: String) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return false }
        if trimmed.hasPrefix("@") { return normalizeXHandle(trimmed) != nil }
        if trimmed.contains("@") { return normalizeEmail(trimmed) != nil }
        return false
    }

    static func slugify(_ name: String) -> String {
        let lower = name.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        let stripped = lower.replacingOccurrences(of: #"[^a-z0-9\s-]"#, with: "", options: .regularExpression)
        let dashed = stripped.replacingOccurrences(of: #"[\s_]+"#, with: "-", options: .regularExpression)
        let collapsed = dashed.replacingOccurrences(of: #"-+"#, with: "-", options: .regularExpression)
        return collapsed.trimmingCharacters(in: CharacterSet(charactersIn: "-"))
    }

    // MARK: - Claim Instructions Presets (lib/claim-instructions.ts)

    static func claimInstructionPresetText(planLabel: String) -> String {
        let onDemand = "Using the code for on-demand credits? Redeem it at checkout on your current account. You don't need any of the steps below."
        let existing = [
            "If you already have a Devin subscription and want to use this code for a free Devin \(planLabel) plan, redeem it in one of these three ways:",
            "1. Cancel your current subscription, once the expiration date arrives sign up again with this code.",
            "2. Create a new account in your current org",
            "   - Click on the account name in the admin settings",
            "   - Click Switch account",
            "   - Click \"Create new account\"",
            "3. Sign up with a completely new email address",
        ].joined(separator: "\n")
        let windsurf = "If you had a previous Windsurf account and your code does not work (you may see \"Exafunction\" in the top left corner of the billing page), try using a new email address."
        return "Redeem at checkout for a free Devin \(planLabel) plan or on-demand credits at https://app.devin.ai/.\n\n\(onDemand)\n\n\(existing)\n\n\(windsurf)"
    }

    static func resolveClaimInstructions(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return raw }
        if trimmed == "preset:pro" || (trimmed.contains("Redeem at checkout for a free Devin Pro plan") && trimmed.contains("Windsurf account")) {
            return claimInstructionPresetText(planLabel: "Pro")
        }
        if trimmed == "preset:max" || (trimmed.contains("Redeem at checkout for a free Devin Max plan") && trimmed.contains("Windsurf account")) {
            return claimInstructionPresetText(planLabel: "Max")
        }
        return raw
    }

    // MARK: - Markdown to Plain Text (lib/markdown-plain.ts)

    static func markdownToPlainText(_ markdown: String) -> String {
        var s = markdown
        s = s.replacingOccurrences(of: #"\[([^\]]+)\]\(([^)\s]+)\)"#, with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(of: #"(\*\*|__)(.+?)\1"#, with: "$2", options: .regularExpression)
        s = s.replacingOccurrences(of: #"[`*_~]"#, with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    // MARK: - Share Text (lib/share-code.ts)

    static func formatShareCodeText(
        eventName: String,
        eventSlug: String?,
        codes: [ClaimedCode]
    ) -> String {
        var lines: [String] = [eventName]
        for item in codes {
            var line = item.code
            if let type = item.codeType, !type.isEmpty {
                line = "\(type): \(item.code)"
            }
            lines.append(line)
            if let amount = item.creditAmount, !amount.isEmpty {
                let summary = codeValueSummary(amount, terms: item.terms)
                lines.append(summary.headline)
            }
            if let exp = codeExpiry(item.expiresAt) {
                lines.append(exp.label)
            }
        }
        if let slug = eventSlug, !slug.isEmpty {
            lines.append("\(AppConfig.current.appURL.absoluteString)/\(slug)")
        }
        return lines.joined(separator: "\n")
    }

    // MARK: - Event Stock Health (lib/event-health.ts)

    enum StockStatus: Equatable, Sendable {
        case none, empty, low, healthy
    }

    static func stockStatus(totalCodes: Int, remainingCodes: Int) -> StockStatus {
        guard totalCodes > 0 else { return .none }
        if remainingCodes <= 0 { return .empty }
        let ratio = Double(remainingCodes) / Double(totalCodes)
        if remainingCodes <= 5 || ratio <= 0.1 {
            return .low
        }
        return .healthy
    }
}
