import SwiftUI

struct LegalView: View {
    enum Kind {
        case privacy, terms

        var title: String {
            switch self {
            case .privacy: "Privacy Policy"
            case .terms: "Terms of Service"
            }
        }

        var url: URL {
            switch self {
            case .privacy: AppConfig.current.appURL.appendingPathComponent("privacy")
            case .terms: AppConfig.current.appURL.appendingPathComponent("terms")
            }
        }
    }

    let kind: Kind

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                EyebrowText(text: "Legal")
                Text(kind.title)
                    .font(.largeTitle.weight(.semibold))
                    .foregroundStyle(PaperTheme.foreground)

                if kind == .privacy {
                    Text("Try Devin collects only the verified email address or X handle required to confirm your eligibility for an event and dispense credit codes. Codes you claim are stored in your account and optionally cached on-device for offline access.")
                        .font(.subheadline)
                        .foregroundStyle(PaperTheme.mutedForeground)
                } else {
                    Text("Credit codes dispensed through Try Devin are intended for eligible event attendees. Cross-event claim cooldowns, participant eligibility checks, and organizer policies apply. Codes are subject to expiration dates and Stripe promotion terms.")
                        .font(.subheadline)
                        .foregroundStyle(PaperTheme.mutedForeground)
                }

                Link(destination: kind.url) {
                    Label("Read full \(kind.title) on trydevin.ai", systemImage: "arrow.up.right")
                }
                .buttonStyle(OutlinePaperButtonStyle())
                .padding(.top, 8)
            }
            .padding(20)
        }
        .background(PaperTheme.background)
        .navigationTitle(kind.title)
        .navigationBarTitleDisplayMode(.inline)
    }
}
