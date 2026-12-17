import SwiftUI

struct WalkUpConsoleView: View {
    let slug: String

    enum Mode: String, CaseIterable {
        case qr = "Show QR"
        case dispense = "Dispense directly"
    }

    @Environment(AppState.self) private var appState

    @State private var event: AdminWalkUpEvent?
    @State private var loading: Bool = true
    @State private var mode: Mode = .qr
    @State private var selectedCodeType: String?

    // QR Self-Claim state
    @State private var activeToken: String?
    @State private var tokenExpiresAt: Double?
    @State private var tokenStatus: WalkUpTokenStatusResult?
    @State private var now: Date = Date()

    // Direct dispense state
    @State private var identityInput: String = ""
    @State private var nameInput: String = ""
    @State private var dispenseResult: WalkUpDispenseResult?

    @State private var busy: Bool = false
    @State private var errorMessage: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                if loading {
                    ProgressView("Loading walk-up console…")
                        .frame(maxWidth: .infinity)
                        .padding(.top, 60)
                } else if let event {
                    VStack(alignment: .leading, spacing: 6) {
                        EyebrowText(text: "Walk-up console")
                        Text(event.name)
                            .font(.title.weight(.semibold))
                            .foregroundStyle(PaperTheme.foreground)
                        if event.soldOut {
                            PaperBadge(text: "Sold out", variant: .destructive)
                        }
                    }

                    if event.claimMode == .one && event.codeTypes.count > 1 {
                        VStack(alignment: .leading, spacing: 8) {
                            EyebrowText(text: "Code block")
                            Picker("Code block", selection: $selectedCodeType) {
                                ForEach(event.codeTypes, id: \.self) { type in
                                    Text(type).tag(Optional(type))
                                }
                            }
                            .pickerStyle(.segmented)
                        }
                    }

                    Picker("Walk-up mode", selection: $mode) {
                        ForEach(Mode.allCases, id: \.self) { m in
                            Text(m.rawValue).tag(m)
                        }
                    }
                    .pickerStyle(.segmented)

                    if mode == .qr {
                        qrSelfClaimSection(event)
                    } else {
                        directDispenseSection(event)
                    }

                    if let errorMessage {
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(PaperTheme.destructive)
                    }
                } else {
                    Text("Event not found or you don't have organizer access.")
                        .font(.subheadline)
                        .foregroundStyle(PaperTheme.mutedForeground)
                        .paperCard()
                }
            }
            .padding(20)
        }
        .background(PaperTheme.background)
        .navigationTitle("Walk-up")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await loadEvent()
        }
        .task(id: activeToken) {
            await pollTokenLoop()
        }
    }

    // MARK: - QR Self-Claim

    private func qrSelfClaimSection(_ event: AdminWalkUpEvent) -> some View {
        VStack(spacing: 16) {
            if let token = activeToken {
                let claimURL = AppConfig.current.appURL.appendingPathComponent("claim").appendingPathComponent(token)
                let status = tokenStatus?.status ?? "active"

                if status == "claimed" {
                    VStack(spacing: 10) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.system(size: 40))
                            .foregroundStyle(PaperTheme.success)
                        Text("Claimed!")
                            .font(.title3.weight(.semibold))
                        if let by = tokenStatus?.claimedBy {
                            Text("Claimed by \(by)")
                                .font(.subheadline)
                                .foregroundStyle(PaperTheme.mutedForeground)
                        }
                        Button("Generate next QR") {
                            Task { await createToken(event) }
                        }
                        .buttonStyle(BrandButtonStyle())
                    }
                    .frame(maxWidth: .infinity)
                    .paperCard()
                } else {
                    VStack(spacing: 14) {
                        QRCodeView(content: claimURL.absoluteString, size: 220)
                        if let exp = tokenExpiresAt {
                            let remaining = max(0, Int((exp / 1000) - now.timeIntervalSince1970))
                            Text(remaining > 0 ? "Expires in \(remaining / 60)m \(remaining % 60)s" : "Expired")
                                .font(.system(size: 13, weight: .medium, design: .monospaced))
                                .foregroundStyle(remaining > 0 ? PaperTheme.mutedForeground : PaperTheme.destructive)
                        }
                        HStack(spacing: 10) {
                            Button("Revoke") {
                                Task { await revokeToken(token) }
                            }
                            .buttonStyle(OutlinePaperButtonStyle(compact: true))
                            .frame(maxWidth: .infinity)

                            Button("New QR") {
                                Task { await createToken(event) }
                            }
                            .buttonStyle(BrandButtonStyle())
                            .frame(maxWidth: .infinity)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .paperCard()
                }
            } else {
                VStack(spacing: 12) {
                    Text("Generate a single-use QR code for an attendee standing at the desk. They scan it and claim without signing in.")
                        .font(.subheadline)
                        .foregroundStyle(PaperTheme.mutedForeground)
                    Button {
                        Task { await createToken(event) }
                    } label: {
                        if busy {
                            ProgressView().tint(PaperTheme.brandForeground)
                        } else {
                            Label("Generate self-claim QR", systemImage: "qrcode")
                        }
                    }
                    .buttonStyle(BrandButtonStyle())
                    .disabled(busy || event.soldOut)
                }
                .paperCard()
            }
        }
    }

    // MARK: - Direct Dispense

    private func directDispenseSection(_ event: AdminWalkUpEvent) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Attendee \(event.identity.noun)")
                    .font(.footnote.weight(.medium))
                TextField(event.identity.placeholder, text: $identityInput)
                    .keyboardType(event.identity == .email ? .emailAddress : .default)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .padding(12)
                    .background(PaperTheme.surface)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(PaperTheme.borderStrong, lineWidth: 1))
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("Attendee name (optional)")
                    .font(.footnote.weight(.medium))
                TextField("Full name", text: $nameInput)
                    .padding(12)
                    .background(PaperTheme.surface)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(PaperTheme.borderStrong, lineWidth: 1))
            }

            Button {
                Task { await dispenseDirect(event) }
            } label: {
                if busy {
                    ProgressView().tint(PaperTheme.brandForeground)
                } else {
                    Text("Dispense code")
                }
            }
            .buttonStyle(BrandButtonStyle())
            .disabled(busy || identityInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

            if let res = dispenseResult, res.ok {
                Divider().overlay(PaperTheme.border)
                VStack(spacing: 12) {
                    Text(res.alreadyClaimed == true ? "Already claimed — pickup link ready" : "Dispensed to \(res.email ?? identityInput)")
                        .font(.headline)
                    if let token = res.pickupToken {
                        let url = AppConfig.current.appURL.appendingPathComponent("pickup").appendingPathComponent(token)
                        QRCodeView(content: url.absoluteString, size: 190)
                        ShareLink(item: url) {
                            Label("Share pickup link", systemImage: "square.and.arrow.up")
                        }
                        .buttonStyle(OutlinePaperButtonStyle(compact: true))
                    }
                }
                .frame(maxWidth: .infinity)
            }
        }
        .paperCard()
    }

    // MARK: - Actions

    private func loadEvent() async {
        loading = true
        defer { loading = false }
        event = try? await appState.convex.query(
            "events:getForWalkUp",
            args: ["slug": .string(slug)]
        )
        if let first = event?.codeTypes.first {
            selectedCodeType = first
        }
    }

    private func createToken(_ event: AdminWalkUpEvent) async {
        busy = true
        errorMessage = nil
        defer { busy = false }
        var args: [String: JSONValue] = ["eventId": .string(event.id)]
        if let type = selectedCodeType, event.claimMode == .one {
            args["codeType"] = .string(type)
        }
        do {
            let res: CreateWalkUpTokenResult = try await appState.convex.mutation("claims:createWalkUpToken", args: args)
            if res.ok, let token = res.token {
                activeToken = token
                tokenExpiresAt = res.expiresAt
                tokenStatus = WalkUpTokenStatusResult(status: "active", claimedBy: nil, expiresAt: res.expiresAt)
            } else {
                errorMessage = res.error ?? "Could not generate QR."
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func revokeToken(_ token: String) async {
        try? await appState.convex.mutationVoid("claims:revokeWalkUpToken", args: ["token": .string(token)])
        activeToken = nil
        tokenStatus = nil
    }

    private func pollTokenLoop() async {
        guard let token = activeToken else { return }
        while !Task.isCancelled && activeToken == token {
            now = Date()
            if let st: WalkUpTokenStatusResult = try? await appState.convex.query(
                "claims:walkUpTokenStatus",
                args: ["token": .string(token)]
            ) {
                tokenStatus = st
                if st.status != "active" { break }
            }
            try? await Task.sleep(for: .seconds(2))
        }
    }

    private func dispenseDirect(_ event: AdminWalkUpEvent) async {
        busy = true
        errorMessage = nil
        defer { busy = false }
        var args: [String: JSONValue] = [
            "eventId": .string(event.id),
            "email": .string(identityInput.trimmingCharacters(in: .whitespacesAndNewlines)),
        ]
        let trimmedName = nameInput.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedName.isEmpty { args["name"] = .string(trimmedName) }
        if let type = selectedCodeType, event.claimMode == .one {
            args["codeType"] = .string(type)
        }
        do {
            let res: WalkUpDispenseResult = try await appState.convex.mutation("claims:walkUpDispense", args: args)
            if res.ok {
                dispenseResult = res
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            } else {
                errorMessage = res.error ?? "Could not dispense code."
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
