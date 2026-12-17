import SwiftUI

/// Scalloped receipt stub matching TryDevin's `.receipt-edge` + `.receipt-print` animation.
struct ReceiptCardView: View {
    let eventName: String
    let eventSlug: String?
    let codes: [ClaimedCode]
    var emailedTo: String? = nil
    var instructions: String? = nil
    var contactEmail: String? = nil
    var oneTimeHint: String? = nil
    var onCopy: ((String) -> Void)? = nil

    @State private var copiedCode: String?
    @State private var revealed: Bool = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 16) {
                HStack(alignment: .center) {
                    EyebrowText(text: codes.count == 1 ? "Your credit code" : "Your credit codes")
                    Spacer()
                    Image(systemName: "checkmark.seal.fill")
                        .font(.system(size: 16))
                        .foregroundStyle(PaperTheme.brand)
                }

                ForEach(Array(codes.enumerated()), id: \.element.code) { idx, item in
                    if idx > 0 {
                        Divider().overlay(PaperTheme.border)
                    }
                    codeRow(item)
                }

                if let emailedTo, !emailedTo.isEmpty {
                    HStack(spacing: 8) {
                        Image(systemName: "envelope.badge.fill")
                            .font(.caption)
                            .foregroundStyle(PaperTheme.mutedForeground)
                        Text("Copy sent to \(emailedTo)")
                            .font(.caption)
                            .foregroundStyle(PaperTheme.mutedForeground)
                    }
                    .padding(.top, 2)
                }

                if let oneTimeHint {
                    Text(oneTimeHint)
                        .font(.caption)
                        .foregroundStyle(PaperTheme.mutedForeground)
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(PaperTheme.card)
                        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                }

                Rectangle()
                    .stroke(style: StrokeStyle(lineWidth: 1, dash: [4, 4]))
                    .foregroundStyle(PaperTheme.border)
                    .frame(height: 1)
                    .padding(.vertical, 2)

                HStack(spacing: 10) {
                    let shareText = TryDevinFormatters.formatShareCodeText(
                        eventName: eventName,
                        eventSlug: eventSlug,
                        codes: codes
                    )
                    ShareLink(item: shareText) {
                        Label("Share", systemImage: "square.and.arrow.up")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(OutlinePaperButtonStyle())

                    Link(destination: AppConfig.plansURL) {
                        Label("Redeem", systemImage: "arrow.up.right")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(BrandButtonStyle())
                }
            }
            .padding(20)
            .padding(.bottom, 16)
            .background(PaperTheme.surface)
            .clipShape(ScallopedReceiptShape())
            .overlay(
                ScallopedReceiptShape()
                    .stroke(PaperTheme.border, lineWidth: 1)
            )
            .scaleEffect(y: revealed ? 1.0 : 0.92, anchor: .top)
            .opacity(revealed ? 1.0 : 0.0)
            .onAppear {
                withAnimation(.timingCurve(0.32, 0.72, 0, 1, duration: 0.55)) {
                    revealed = true
                }
            }

            if let instructions, !instructions.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    EyebrowText(text: "Redemption instructions")
                    ClaimInstructionsView(rawInstructions: instructions)
                }
                .padding(.top, 18)
            }

            if let contactEmail, !contactEmail.isEmpty,
               let mailURL = URL(string: "mailto:\(contactEmail)") {
                Link(destination: mailURL) {
                    Label("Get in touch (\(contactEmail))", systemImage: "envelope")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(PaperTheme.mutedForeground)
                }
                .padding(.top, 14)
            }
        }
    }

    @ViewBuilder
    private func codeRow(_ item: ClaimedCode) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let type = item.codeType, !type.isEmpty {
                PaperBadge(text: type, variant: .outline)
            }

            if let amount = item.creditAmount, !amount.isEmpty {
                let summary = TryDevinFormatters.codeValueSummary(amount, terms: item.terms)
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
            }

            HStack(spacing: 10) {
                Text(item.code)
                    .font(.system(size: 19, weight: .semibold, design: .monospaced))
                    .tracking(0.6)
                    .foregroundStyle(PaperTheme.foreground)
                    .textSelection(.enabled)
                    .lineLimit(1)
                    .minimumScaleFactor(0.65)
                    .frame(maxWidth: .infinity, alignment: .leading)

                Button {
                    UIPasteboard.general.string = item.code
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    copiedCode = item.code
                    onCopy?(item.code)
                    Task {
                        try? await Task.sleep(for: .seconds(2))
                        if copiedCode == item.code {
                            copiedCode = nil
                        }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: copiedCode == item.code ? "checkmark" : "doc.on.doc")
                        Text(copiedCode == item.code ? "Copied" : "Copy")
                    }
                }
                .buttonStyle(OutlinePaperButtonStyle(compact: true))
                .fixedSize()
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .background(PaperTheme.card)
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(PaperTheme.border, lineWidth: 1)
            )

            if let expiry = TryDevinFormatters.codeExpiry(item.expiresAt) {
                HStack(spacing: 6) {
                    Image(systemName: "calendar.badge.clock")
                        .font(.caption)
                    Text(expiry.label)
                        .font(.footnote.weight(.medium))
                }
                .foregroundStyle(expiry.expired ? PaperTheme.destructive : PaperTheme.mutedForeground)
            }
        }
    }
}
