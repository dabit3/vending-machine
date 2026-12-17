import SwiftUI

struct EventQRView: View {
    let slug: String
    let eventName: String

    @Environment(AppState.self) private var appState
    @State private var copied: Bool = false

    private var eventURL: URL {
        AppConfig.current.appURL.appendingPathComponent(slug)
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                VStack(spacing: 6) {
                    EyebrowText(text: "Scan to claim")
                    Text(eventName)
                        .font(.title.weight(.semibold))
                        .multilineTextAlignment(.center)
                        .foregroundStyle(PaperTheme.foreground)
                }
                .padding(.top, 16)

                ZStack {
                    DotGridBackground()
                        .frame(height: 330)

                    VStack(spacing: 14) {
                        QRCodeView(content: eventURL.absoluteString, size: 220)
                        Text(eventURL.absoluteString.replacingOccurrences(of: "https://", with: ""))
                            .font(.system(size: 13, weight: .medium, design: .monospaced))
                            .foregroundStyle(PaperTheme.mutedForeground)
                    }
                    .padding(22)
                    .background(PaperTheme.card)
                    .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 20, style: .continuous)
                            .strokeBorder(PaperTheme.border, lineWidth: 1)
                    )
                }

                HStack(spacing: 12) {
                    Button {
                        UIPasteboard.general.string = eventURL.absoluteString
                        copied = true
                        appState.showToast("Event link copied", kind: .success)
                        Task {
                            try? await Task.sleep(for: .seconds(2))
                            copied = false
                        }
                    } label: {
                        Label(copied ? "Copied" : "Copy link", systemImage: copied ? "checkmark" : "doc.on.doc")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(OutlinePaperButtonStyle())

                    ShareLink(item: eventURL) {
                        Label("Share", systemImage: "square.and.arrow.up")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(BrandButtonStyle())
                }
            }
            .padding(20)
        }
        .background(PaperTheme.background)
        .navigationTitle("Event QR")
        .navigationBarTitleDisplayMode(.inline)
    }
}
