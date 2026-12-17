import SwiftUI

struct PickupView: View {
    let token: String

    @Environment(AppState.self) private var appState
    @State private var receipt: PickupReceiptData?
    @State private var failureReason: String?
    @State private var loading: Bool = true

    private static var cache: [String: PickupReceiptData] = [:]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                if loading {
                    ProgressView("Redeeming pickup link…")
                        .frame(maxWidth: .infinity)
                        .padding(.top, 60)
                } else if let receipt {
                    VStack(alignment: .leading, spacing: 6) {
                        EyebrowText(text: "Code pickup")
                        Text(receipt.eventName)
                            .font(.largeTitle.weight(.semibold))
                            .foregroundStyle(PaperTheme.foreground)
                        Text("Dispensed for \(receipt.email)")
                            .font(.subheadline)
                            .foregroundStyle(PaperTheme.mutedForeground)
                    }

                    ReceiptCardView(
                        eventName: receipt.eventName,
                        eventSlug: receipt.eventSlug,
                        codes: receipt.codes,
                        emailedTo: receipt.emailedTo,
                        instructions: receipt.instructions,
                        contactEmail: receipt.contactEmail,
                        oneTimeHint: "This was a one-time link. Copy or save your code now — you can also find it anytime by signing in to My codes.",
                        onCopy: { _ in appState.showToast("Code copied", kind: .success) }
                    )
                } else {
                    VStack(alignment: .leading, spacing: 10) {
                        EyebrowText(text: "Link unavailable")
                        Text(failureTitle)
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(PaperTheme.foreground)
                        Text(failureDetail)
                            .font(.subheadline)
                            .foregroundStyle(PaperTheme.mutedForeground)
                    }
                    .paperCard()
                }
            }
            .padding(20)
        }
        .background(PaperTheme.background)
        .navigationTitle("Code Pickup")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await redeem()
        }
    }

    private var failureTitle: String {
        switch failureReason {
        case "used": "This pickup link was already opened"
        case "expired": "This pickup link has expired"
        default: "Invalid pickup link"
        }
    }

    private var failureDetail: String {
        switch failureReason {
        case "used": "Sign in to Try Devin with your email or X handle to view your code in My codes."
        case "expired": "Ask your event organizer for a new pickup link or sign in to My codes."
        default: "Check the link you received or ask the event organizer for help."
        }
    }

    private func redeem() async {
        if let cached = Self.cache[token] {
            receipt = cached
            loading = false
            return
        }
        do {
            let res: PickupRedeemResult = try await appState.convex.mutation(
                "claims:redeemPickupToken",
                args: ["token": .string(token)]
            )
            if let data = res.receiptData {
                Self.cache[token] = data
                receipt = data
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            } else {
                failureReason = res.reason ?? "invalid"
            }
        } catch {
            failureReason = "invalid"
        }
        loading = false
    }
}
