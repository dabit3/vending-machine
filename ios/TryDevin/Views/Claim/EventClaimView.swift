import SwiftUI

struct EventClaimView: View {
    let slug: String
    let preview: Bool

    @Environment(AppState.self) private var appState

    @State private var event: EventBySlug?
    @State private var loadingEvent: Bool = true
    @State private var notFound: Bool = false

    @State private var eligibility: EligibilityResult?
    @State private var waitlistStatus: WaitlistStatus?

    @State private var selectedCodeType: String?
    @State private var dynamicName: String = ""
    @State private var instructionsAck: Bool = false
    @State private var domainEmail: String = ""
    @State private var domainEmailSentTo: String?
    @State private var waitlistNote: String = ""

    @State private var busy: Bool = false
    @State private var errorMessage: String?
    @State private var receiptCodes: [ClaimedCode]?
    @State private var receiptEmailedTo: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                if loadingEvent {
                    ProgressView()
                        .frame(maxWidth: .infinity)
                        .padding(.top, 60)
                } else if notFound {
                    notFoundView
                } else if event == nil, let errorMessage {
                    VStack(spacing: 12) {
                        Image(systemName: "exclamationmark.triangle")
                            .font(.largeTitle)
                            .foregroundStyle(PaperTheme.destructive)
                        Text("Could not load event")
                            .font(.title3.weight(.semibold))
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(PaperTheme.mutedForeground)
                            .multilineTextAlignment(.center)
                        Button("Try again") {
                            Task { await loadAll() }
                        }
                        .buttonStyle(OutlinePaperButtonStyle(compact: true))
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 48)
                } else if event == nil {
                    notFoundView
                } else if let event {
                    eventHeader(event)

                    if preview && event.viewerIsAdmin {
                        previewBanner
                    }

                    if event.unpublished {
                        unpublishedBanner
                    }

                    if !appState.auth.isSignedIn {
                        signedOutSection(event)
                    } else if let codes = receiptCodes, !codes.isEmpty {
                        ReceiptCardView(
                            eventName: event.name,
                            eventSlug: event.slug,
                            codes: codes,
                            emailedTo: receiptEmailedTo,
                            instructions: event.claimInstructions,
                            contactEmail: event.contactEmail,
                            onCopy: { _ in appState.showToast("Code copied", kind: .success) }
                        )
                    } else if let eligibility {
                        eligibilityContent(event: event, eligibility: eligibility)
                    } else {
                        ProgressView("Checking eligibility…")
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 32)
                    }

                    if let errorMessage {
                        HStack(alignment: .top, spacing: 8) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .foregroundStyle(PaperTheme.destructive)
                            Text(errorMessage)
                                .font(.footnote)
                                .foregroundStyle(PaperTheme.destructive)
                        }
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(PaperTheme.destructive.opacity(0.08))
                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                }
            }
            .padding(.horizontal, PaperLayout.screenPadding)
            .padding(.top, 16)
            .padding(.bottom, 36)
        }
        .background(PaperTheme.background)
        .refreshable {
            await loadAll()
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let event {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    NavigationLink(value: AppRoute.eventQR(slug: event.slug, eventName: event.name)) {
                        Image(systemName: "qrcode")
                    }
                    if event.viewerIsAdmin {
                        NavigationLink(value: AppRoute.adminManageEvent(id: event.id)) {
                            Text("Manage")
                                .font(.subheadline.weight(.medium))
                        }
                    }
                }
            }
        }
        .task(id: "\(slug)-\(appState.auth.user?.id ?? "anon")") {
            await loadAll()
        }
    }

    // MARK: - Event Header

    private func eventHeader(_ event: EventBySlug) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                if let date = event.eventDate {
                    if TryDevinFormatters.isEventLive(date, end: event.eventEndDate) {
                        PaperBadge(text: "Live", variant: .brand)
                    } else if let countdown = TryDevinFormatters.eventCountdownLabel(date) {
                        PaperBadge(text: countdown, variant: .outline)
                    }
                    Text(TryDevinFormatters.formatEventDateRange(date, end: event.eventEndDate))
                        .font(.caption)
                        .foregroundStyle(PaperTheme.mutedDim)
                }
            }

            Text(event.name)
                .font(.system(size: 30, weight: .bold))
                .tracking(-0.6)
                .lineSpacing(2)
                .foregroundStyle(PaperTheme.foreground)

            if let desc = event.description, !desc.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                MarkdownTextView(text: desc)
            }

            if let value = event.creditAmount, !value.isEmpty, event.codeTypes.count <= 1 {
                let firstTerms = event.codeTypes.first.flatMap { event.codeTypeTerms?[$0] }
                    ?? event.codeTypeTerms?[""]
                let summary = TryDevinFormatters.codeValueSummary(value, terms: firstTerms)
                VStack(alignment: .leading, spacing: 2) {
                    Text(summary.headline)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(PaperTheme.foreground)
                    if let detail = summary.detail {
                        Text(detail)
                            .font(.caption)
                            .foregroundStyle(PaperTheme.mutedForeground)
                    }
                }
                .padding(.top, 2)
            }
        }
    }

    private var previewBanner: some View {
        HStack(spacing: 8) {
            Image(systemName: "eye")
                .foregroundStyle(PaperTheme.brand)
            Text("Admin preview mode — claims here are simulated and won't consume real codes.")
                .font(.caption)
                .foregroundStyle(PaperTheme.foreground)
        }
        .paperCard(padding: 12, cornerRadius: 10, background: PaperTheme.surface)
    }

    private var unpublishedBanner: some View {
        HStack(spacing: 8) {
            Image(systemName: "eye.slash")
                .foregroundStyle(PaperTheme.warning)
            Text("This event is unpublished and only visible to organizers.")
                .font(.caption)
                .foregroundStyle(PaperTheme.foreground)
        }
        .paperCard(padding: 12, cornerRadius: 10, background: PaperTheme.surface)
    }

    // MARK: - Signed Out

    private func signedOutSection(_ event: EventBySlug) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            EyebrowText(text: "Sign in to claim")
            if let msg = event.signInMessage, !msg.isEmpty {
                MarkdownTextView(text: msg)
            } else {
                Text(event.identity == .x
                     ? "Sign in with your X account to check eligibility and claim your credit code."
                     : "Sign in with the email address you registered with to claim your credit code.")
                    .font(.subheadline)
                    .foregroundStyle(PaperTheme.mutedForeground)
            }

            Button {
                appState.showSignInSheet = true
            } label: {
                Label("Sign in to claim", systemImage: "person.badge.key")
            }
            .buttonStyle(BrandButtonStyle())
        }
        .paperCard()
    }

    // MARK: - Eligibility State Machine

    @ViewBuilder
    private func eligibilityContent(event: EventBySlug, eligibility: EligibilityResult) -> some View {
        let existingCodes = eligibility.allClaimedCodes

        if !existingCodes.isEmpty {
            VStack(alignment: .leading, spacing: 16) {
                ReceiptCardView(
                    eventName: event.name,
                    eventSlug: event.slug,
                    codes: existingCodes,
                    instructions: event.claimInstructions,
                    contactEmail: event.contactEmail,
                    onCopy: { _ in appState.showToast("Code copied", kind: .success) }
                )

                let pending = eligibility.pendingTypes ?? []
                let extra = eligibility.pendingEntries ?? 0
                if extra > 0 || !pending.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        EyebrowText(text: "More codes available")
                        if !pending.isEmpty {
                            Text("New code blocks were added to this event: \(pending.joined(separator: ", ")).")
                                .font(.subheadline)
                                .foregroundStyle(PaperTheme.mutedForeground)
                        }
                        Button {
                            Task { await performClaim(event: event) }
                        } label: {
                            if busy {
                                ProgressView().tint(PaperTheme.brandForeground)
                            } else if extra > 0 {
                                Text("Claim \(extra) more \(extra == 1 ? "code" : "codes")")
                            } else {
                                Text("Claim remaining codes")
                            }
                        }
                        .buttonStyle(BrandButtonStyle())
                        .disabled(busy)
                    }
                    .paperCard()
                }
            }
        } else if eligibility.eligible {
            claimReadyView(event: event, eligibility: eligibility)
        } else {
            ineligibleView(event: event, eligibility: eligibility)
        }
    }

    private func claimReadyView(event: EventBySlug, eligibility: EligibilityResult) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            if let claimMessage = event.claimMessage, !claimMessage.isEmpty {
                MarkdownTextView(text: claimMessage)
                    .paperCard(padding: 14, cornerRadius: 12, background: PaperTheme.surface)
            }

            if let cooldown = eligibility.cooldown, !preview {
                cooldownCard(cooldown: cooldown)
            } else if event.soldOut && !preview {
                VStack(alignment: .leading, spacing: 8) {
                    EyebrowText(text: "Out of stock")
                    Text("All codes for this event have been claimed.")
                        .font(.headline)
                    Text("Check back with the event organizer if more codes are being added.")
                        .font(.subheadline)
                        .foregroundStyle(PaperTheme.mutedForeground)
                }
                .paperCard()
            } else {
                // Step 1: Instructions read-gate (if instructions exist and not yet viewed)
                let needsInstructions = (event.claimInstructions?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false)
                let viewed = (eligibility.instructionsViewed ?? false) || instructionsAck

                if needsInstructions, let raw = event.claimInstructions {
                    VStack(alignment: .leading, spacing: 10) {
                        EyebrowText(text: "Before you claim")
                        ClaimInstructionsView(rawInstructions: raw)
                        if !viewed {
                            Button {
                                Task { await markInstructionsViewed(event: event) }
                            } label: {
                                Label("I've read the instructions", systemImage: "checkmark.circle")
                            }
                            .buttonStyle(OutlinePaperButtonStyle())
                        }
                    }
                }

                // Step 2: Code type picker (when claimMode == .one and >1 types)
                if event.claimMode == .one && event.codeTypes.count > 1 {
                    VStack(alignment: .leading, spacing: 10) {
                        EyebrowText(text: "Choose your code")
                        ForEach(event.codeTypes, id: \.self) { type in
                            let isSelected = selectedCodeType == type
                            let value = event.codeTypeValues?[type] ?? event.creditAmount
                            let terms = event.codeTypeTerms?[type]
                            Button {
                                selectedCodeType = type
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(type)
                                            .font(.headline)
                                            .foregroundStyle(PaperTheme.foreground)
                                        if let value, !value.isEmpty {
                                            let summary = TryDevinFormatters.codeValueSummary(value, terms: terms)
                                            Text(summary.headline)
                                                .font(.caption)
                                                .foregroundStyle(PaperTheme.mutedForeground)
                                        }
                                    }
                                    Spacer()
                                    Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                                        .font(.title3)
                                        .foregroundStyle(isSelected ? PaperTheme.brand : PaperTheme.mutedDim)
                                }
                                .padding(14)
                                .background(isSelected ? PaperTheme.brand.opacity(0.08) : PaperTheme.card)
                                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                                        .strokeBorder(isSelected ? PaperTheme.brand : PaperTheme.border, lineWidth: isSelected ? 1.5 : 1)
                                )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                } else if event.claimMode == .all && event.codeTypes.count > 1 {
                    VStack(alignment: .leading, spacing: 8) {
                        EyebrowText(text: "Included in this claim")
                        ForEach(event.codeTypes, id: \.self) { type in
                            HStack {
                                Image(systemName: "ticket")
                                    .foregroundStyle(PaperTheme.brand)
                                Text(type)
                                    .font(.subheadline.weight(.medium))
                                Spacer()
                                if let val = event.codeTypeValues?[type] {
                                    Text(TryDevinFormatters.formatBlockValue(val))
                                        .font(.caption)
                                        .foregroundStyle(PaperTheme.mutedForeground)
                                }
                            }
                        }
                    }
                    .paperCard(padding: 14, cornerRadius: 12, background: PaperTheme.surface)
                }

                // Step 3: Self-enrolling event name input (dynamic or company-domain events)
                let requiresSelfEnrollName = event.dynamic || !(event.allowedDomains ?? []).isEmpty
                if requiresSelfEnrollName {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Your name")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(PaperTheme.foreground)
                        TextField("Full name", text: $dynamicName)
                            .textContentType(.name)
                            .padding(12)
                            .background(PaperTheme.card)
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(PaperTheme.borderStrong, lineWidth: 1))
                    }
                }

                let canClaim = (!needsInstructions || viewed)
                    && (event.claimMode == .all || event.codeTypes.count <= 1 || selectedCodeType != nil)
                    && (!requiresSelfEnrollName || !dynamicName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                Button {
                    Task { await performClaim(event: event) }
                } label: {
                    if busy {
                        ProgressView().tint(PaperTheme.brandForeground)
                    } else if let entries = eligibility.entryCount, entries > 1 {
                        Label("Claim \(entries) codes", systemImage: "sparkles")
                    } else {
                        Label(
                            event.claimMode == .all && event.codeTypes.count > 1 ? "Claim all codes" : "Claim your code",
                            systemImage: "sparkles"
                        )
                    }
                }
                .buttonStyle(BrandButtonStyle())
                .disabled(busy || !canClaim)
            }
        }
    }

    @ViewBuilder
    private func ineligibleView(event: EventBySlug, eligibility: EligibilityResult) -> some View {
        switch eligibility.reason {
        case "wrong_domain", "domain_mismatch":
            domainMismatchCard(event: event, allowedDomains: eligibility.allowedDomains ?? event.allowedDomains ?? [])
        case "cooldown":
            cooldownCard(cooldown: eligibility.cooldown)
        case "not_listed":
            waitlistCard(event: event, identity: eligibility.identity)
        case "no_x_handle":
            VStack(alignment: .leading, spacing: 10) {
                EyebrowText(text: "X account required")
                Text("This event verifies eligibility via X.")
                    .font(.headline)
                Text("Sign out and sign back in with your X account to claim.")
                    .font(.subheadline)
                    .foregroundStyle(PaperTheme.mutedForeground)
            }
            .paperCard()
        case "blocked", "blacklisted":
            VStack(alignment: .leading, spacing: 10) {
                EyebrowText(text: "Not eligible")
                Text("Your account isn't eligible to claim credits for this event.")
                    .font(.headline)
                if let contact = event.contactEmail {
                    Text("Contact \(contact) if you believe this is a mistake.")
                        .font(.subheadline)
                        .foregroundStyle(PaperTheme.mutedForeground)
                }
            }
            .paperCard()
        default:
            VStack(alignment: .leading, spacing: 10) {
                EyebrowText(text: "Unavailable")
                Text("You aren't currently eligible for this event.")
                    .font(.headline)
                if let reason = eligibility.reason {
                    Text("Reason: \(reason)")
                        .font(.caption)
                        .foregroundStyle(PaperTheme.mutedDim)
                }
            }
            .paperCard()
        }
    }

    private func domainMismatchCard(event: EventBySlug, allowedDomains: [String]) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            EyebrowText(text: "Domain verification")
            Text("Enter your eligible email")
                .font(.headline)
            if !allowedDomains.isEmpty {
                Text("This event is restricted to: \(allowedDomains.map { "@\($0)" }.joined(separator: ", ")).")
                    .font(.subheadline)
                    .foregroundStyle(PaperTheme.mutedForeground)
            }

            if let sent = domainEmailSentTo {
                HStack(spacing: 8) {
                    Image(systemName: "envelope.badge.fill")
                        .foregroundStyle(PaperTheme.success)
                    Text("Your code has been sent to \(sent). Check your inbox!")
                        .font(.subheadline.weight(.medium))
                }
                .padding(12)
                .background(PaperTheme.success.opacity(0.1))
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            } else {
                if event.claimMode == .one && event.codeTypes.count > 1 {
                    VStack(alignment: .leading, spacing: 8) {
                        EyebrowText(text: "Choose your code")
                        ForEach(event.codeTypes, id: \.self) { type in
                            let isSelected = selectedCodeType == type
                            Button {
                                selectedCodeType = type
                            } label: {
                                HStack {
                                    Text(type)
                                        .font(.subheadline.weight(.medium))
                                        .foregroundStyle(PaperTheme.foreground)
                                    Spacer()
                                    Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                                        .foregroundStyle(isSelected ? PaperTheme.brand : PaperTheme.mutedDim)
                                }
                                .padding(12)
                                .background(isSelected ? PaperTheme.brand.opacity(0.08) : PaperTheme.surface)
                                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .strokeBorder(isSelected ? PaperTheme.brand : PaperTheme.border, lineWidth: isSelected ? 1.5 : 1)
                                )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }

                TextField("you@\(allowedDomains.first ?? "company.com")", text: $domainEmail)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .padding(12)
                    .background(PaperTheme.surface)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(PaperTheme.borderStrong, lineWidth: 1))

                let needsCodeChoice = event.claimMode == .one && event.codeTypes.count > 1 && selectedCodeType == nil
                Button {
                    Task { await submitDomainClaim(event: event) }
                } label: {
                    if busy {
                        ProgressView().tint(PaperTheme.brandForeground)
                    } else {
                        Text("Send code to my work email")
                    }
                }
                .buttonStyle(BrandButtonStyle())
                .disabled(busy || needsCodeChoice || domainEmail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .paperCard()
    }

    private func cooldownCard(cooldown: CooldownInfo?) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            EyebrowText(text: "Cooldown active")
            Text("You've recently claimed credits at another event")
                .font(.headline)
            if let cooldown {
                let date = Date(timeIntervalSince1970: cooldown.eligibleAt / 1000)
                Text("You'll be eligible to claim again on \(date.formatted(date: .abbreviated, time: .omitted)).")
                    .font(.subheadline)
                    .foregroundStyle(PaperTheme.mutedForeground)
                if cooldown.recent > 0 {
                    Text("\(cooldown.recent) recent \(cooldown.recent == 1 ? "claim" : "claims") in the cooldown window.")
                        .font(.caption)
                        .foregroundStyle(PaperTheme.mutedDim)
                }
            }
        }
        .paperCard()
    }

    private func waitlistCard(event: EventBySlug, identity: String?) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            EyebrowText(text: "Not on the list")
            Text("You're not on the invite list for \(event.name)")
                .font(.headline)
            if let identity {
                Text("Signed in as \(identity).")
                    .font(.caption)
                    .foregroundStyle(PaperTheme.mutedDim)
            }

            if let status = waitlistStatus {
                switch status.status {
                case "pending":
                    HStack(spacing: 8) {
                        Image(systemName: "clock.fill")
                            .foregroundStyle(PaperTheme.warning)
                        Text("Access request pending organizer review.")
                            .font(.subheadline.weight(.medium))
                    }
                    .padding(12)
                    .background(PaperTheme.surface)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                case "denied":
                    Text("Your access request was declined by the organizer.")
                        .font(.subheadline)
                        .foregroundStyle(PaperTheme.destructive)
                default:
                    Text("Status: \(status.status)")
                        .font(.subheadline)
                }
            } else {
                Text("Attending this event? Request access and the organizer will review your request.")
                    .font(.subheadline)
                    .foregroundStyle(PaperTheme.mutedForeground)

                TextField("Optional note (e.g. team name or ticket #)", text: $waitlistNote)
                    .padding(12)
                    .background(PaperTheme.surface)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(PaperTheme.borderStrong, lineWidth: 1))

                Button {
                    Task { await requestAccess(event: event) }
                } label: {
                    if busy {
                        ProgressView().tint(PaperTheme.brandForeground)
                    } else {
                        Text("Request access")
                    }
                }
                .buttonStyle(BrandButtonStyle())
                .disabled(busy)
            }
        }
        .paperCard()
    }

    private var notFoundView: some View {
        VStack(spacing: 12) {
            Image(systemName: "questionmark.circle")
                .font(.system(size: 36, weight: .light))
                .foregroundStyle(PaperTheme.mutedForeground)
            Text("Event not found")
                .font(.title3.weight(.semibold))
            Text("Check the URL or scan the QR code from your event organizer.")
                .font(.subheadline)
                .foregroundStyle(PaperTheme.mutedForeground)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 60)
    }

    // MARK: - Actions

    private func loadAll() async {
        loadingEvent = true
        errorMessage = nil
        do {
            let fetched: EventBySlug? = try await appState.convex.query(
                "events:getBySlug",
                args: ["slug": .string(slug)]
            )
            event = fetched
            notFound = (fetched == nil)
            loadingEvent = false

            guard let fetched else { return }
            if selectedCodeType == nil, fetched.codeTypes.count == 1 {
                selectedCodeType = fetched.codeTypes.first
            }

            guard appState.auth.isSignedIn else {
                eligibility = nil
                waitlistStatus = nil
                return
            }

            var eligArgs: [String: JSONValue] = ["slug": .string(slug)]
            if preview { eligArgs["preview"] = .bool(true) }

            let elig: EligibilityResult = try await appState.convex.query("claims:eligibility", args: eligArgs)
            eligibility = elig
            if !preview {
                receiptCodes = nil
                receiptEmailedTo = nil
            }

            if elig.reason == "not_listed" {
                waitlistStatus = try? await appState.convex.query(
                    "waitlist:myRequest",
                    args: ["slug": .string(slug)]
                )
            }
        } catch {
            loadingEvent = false
            errorMessage = error.localizedDescription
        }
    }

    private func markInstructionsViewed(event: EventBySlug) async {
        instructionsAck = true
        try? await appState.convex.mutationVoid(
            "claims:markInstructionsRead",
            args: ["slug": .string(event.slug)]
        )
    }

    private func performClaim(event: EventBySlug) async {
        if preview {
            let simulated = (event.codeTypes.isEmpty ? [""] : (event.claimMode == .all ? event.codeTypes : [selectedCodeType ?? event.codeTypes[0]]))
                .map { type in
                    ClaimedCode(
                        code: "PREVIEW-\(Int.random(in: 1000...9999))",
                        codeType: type.isEmpty ? nil : type,
                        creditAmount: event.codeTypeValues?[type] ?? event.creditAmount,
                        terms: event.codeTypeTerms?[type],
                        expiresAt: nil
                    )
                }
            receiptCodes = simulated
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            return
        }

        busy = true
        errorMessage = nil
        defer { busy = false }

        var args: [String: JSONValue] = ["slug": .string(event.slug)]
        if let type = selectedCodeType, event.claimMode == .one, !type.isEmpty, (eligibility?.pendingEntries ?? 0) == 0 {
            args["codeType"] = .string(type)
        }
        let trimmedName = dynamicName.trimmingCharacters(in: .whitespacesAndNewlines)
        if (event.dynamic || !(event.allowedDomains ?? []).isEmpty) && !trimmedName.isEmpty {
            args["name"] = .string(trimmedName)
        }
        if instructionsAck {
            args["instructionsRead"] = .bool(true)
        }

        do {
            let res: ClaimMutationResult = try await appState.convex.mutation("claims:claim", args: args)
            if res.ok {
                receiptCodes = res.allCodes
                receiptEmailedTo = res.emailedTo
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                appState.showToast(res.allCodes.count > 1 ? "Codes claimed!" : "Code claimed!", kind: .success)
            } else {
                errorMessage = res.error ?? "Could not claim code."
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func submitDomainClaim(event: EventBySlug) async {
        busy = true
        errorMessage = nil
        defer { busy = false }

        var args: [String: JSONValue] = [
            "slug": .string(event.slug),
            "email": .string(domainEmail.trimmingCharacters(in: .whitespacesAndNewlines)),
        ]
        if let type = selectedCodeType, event.claimMode == .one, !type.isEmpty {
            args["codeType"] = .string(type)
        }
        do {
            let res: DomainClaimMutationResult = try await appState.convex.mutation("claims:claimByDomainEmail", args: args)
            if res.ok {
                domainEmailSentTo = res.email ?? domainEmail
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            } else {
                errorMessage = res.error ?? "Could not send code."
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func requestAccess(event: EventBySlug) async {
        busy = true
        errorMessage = nil
        defer { busy = false }

        var args: [String: JSONValue] = ["slug": .string(event.slug)]
        let trimmedNote = waitlistNote.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedNote.isEmpty {
            args["note"] = .string(trimmedNote)
        }
        do {
            let res: RequestAccessResult = try await appState.convex.mutation("waitlist:requestAccess", args: args)
            if res.ok {
                waitlistStatus = WaitlistStatus(status: res.status ?? "pending", requestedAt: nil, decidedAt: nil)
                appState.showToast("Access requested", kind: .success)
            } else {
                errorMessage = res.error ?? "Could not request access."
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
