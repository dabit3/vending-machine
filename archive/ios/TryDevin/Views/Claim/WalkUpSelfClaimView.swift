import SwiftUI

struct WalkUpSelfClaimView: View {
    let token: String

    @Environment(AppState.self) private var appState

    @State private var info: WalkUpTokenInfo?
    @State private var loading: Bool = true
    @State private var identityInput: String = ""
    @State private var nameInput: String = ""
    @State private var submitting: Bool = false
    @State private var errorMessage: String?
    @State private var receipt: PickupReceiptData?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                if loading {
                    ProgressView("Checking QR code…")
                        .frame(maxWidth: .infinity)
                        .padding(.top, 60)
                } else if let receipt {
                    VStack(alignment: .leading, spacing: 6) {
                        EyebrowText(text: "Code claimed")
                        Text(receipt.eventName)
                            .font(.largeTitle.weight(.semibold))
                            .foregroundStyle(PaperTheme.foreground)
                    }

                    ReceiptCardView(
                        eventName: receipt.eventName,
                        eventSlug: receipt.eventSlug,
                        codes: receipt.codes,
                        emailedTo: receipt.emailedTo,
                        instructions: receipt.instructions,
                        contactEmail: receipt.contactEmail,
                        oneTimeHint: "Save or copy your code now. You can also sign in with \(receipt.email) anytime to view it in My codes.",
                        onCopy: { _ in appState.showToast("Code copied", kind: .success) }
                    )
                } else if let info, info.status == "ready" || info.status == "active" {
                    let identity = info.identity ?? .email
                    VStack(alignment: .leading, spacing: 8) {
                        EyebrowText(text: "Walk-up claim")
                        Text(info.eventName ?? "Claim your code")
                            .font(.largeTitle.weight(.semibold))
                            .foregroundStyle(PaperTheme.foreground)
                        if let type = info.codeType, !type.isEmpty {
                            PaperBadge(text: type, variant: .secondary)
                        }
                        if let credit = info.creditAmount, !credit.isEmpty {
                            Text(TryDevinFormatters.formatBlockValue(credit))
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(PaperTheme.mutedForeground)
                        }
                    }

                    VStack(alignment: .leading, spacing: 14) {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Your \(identity.noun)")
                                .font(.footnote.weight(.medium))
                            TextField(identity.placeholder, text: $identityInput)
                                .keyboardType(identity == .email ? .emailAddress : .default)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .padding(12)
                                .background(PaperTheme.surface)
                                .clipShape(RoundedRectangle(cornerRadius: 10))
                                .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(PaperTheme.borderStrong, lineWidth: 1))
                        }

                        VStack(alignment: .leading, spacing: 6) {
                            Text("Your name (optional)")
                                .font(.footnote.weight(.medium))
                            TextField("Full name", text: $nameInput)
                                .textContentType(.name)
                                .padding(12)
                                .background(PaperTheme.surface)
                                .clipShape(RoundedRectangle(cornerRadius: 10))
                                .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(PaperTheme.borderStrong, lineWidth: 1))
                        }

                        if let errorMessage {
                            Text(errorMessage)
                                .font(.footnote)
                                .foregroundStyle(PaperTheme.destructive)
                        }

                        Button {
                            Task { await redeem() }
                        } label: {
                            if submitting {
                                ProgressView().tint(PaperTheme.brandForeground)
                            } else {
                                Text("Claim my code")
                            }
                        }
                        .buttonStyle(BrandButtonStyle())
                        .disabled(submitting || identityInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                    .paperCard()
                } else {
                    VStack(alignment: .leading, spacing: 10) {
                        EyebrowText(text: "QR unavailable")
                        Text(statusHeadline(info?.status))
                            .font(.title3.weight(.semibold))
                        Text("Ask the event organizer at the desk to generate a fresh QR code.")
                            .font(.subheadline)
                            .foregroundStyle(PaperTheme.mutedForeground)
                    }
                    .paperCard()
                }
            }
            .padding(20)
        }
        .background(PaperTheme.background)
        .navigationTitle("Walk-up Claim")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await loadInfo()
        }
    }

    private func statusHeadline(_ status: String?) -> String {
        switch status {
        case "claimed": "This QR code has already been claimed"
        case "expired": "This QR code has expired"
        case "revoked": "This QR code was cancelled"
        default: "Invalid walk-up QR code"
        }
    }

    private func loadInfo() async {
        loading = true
        defer { loading = false }
        info = try? await appState.convex.query(
            "claims:getWalkUpToken",
            args: ["token": .string(token)]
        )
    }

    private func redeem() async {
        submitting = true
        errorMessage = nil
        defer { submitting = false }

        var args: [String: JSONValue] = [
            "token": .string(token),
            "email": .string(identityInput.trimmingCharacters(in: .whitespacesAndNewlines)),
        ]
        let trimmedName = nameInput.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedName.isEmpty {
            args["name"] = .string(trimmedName)
        }

        do {
            let res: WalkUpRedeemResult = try await appState.convex.mutation("claims:redeemWalkUpToken", args: args)
            if let data = res.receiptData {
                receipt = data
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            } else {
                errorMessage = res.error ?? statusHeadline(res.reason)
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
