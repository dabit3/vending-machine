import SwiftUI

struct GetStartedView: View {
    @Environment(AppState.self) private var appState
    @State private var copiedCLI: Bool = false

    private let steps: [(Int, String)] = [
        (1, "Sign in at app.devin.ai with the account you want the credits on."),
        (2, "Go to Settings → Plans and choose the plan your code is for."),
        (3, "Enter your code at checkout before you confirm."),
    ]

    private let surfaces: [(icon: String, name: String, body: String, cta: String, url: String, command: String?)] = [
        (
            "cloud",
            "Devin",
            "The cloud agent. Hand it a task in the web app and it works in its own machine: writes and runs code, tests it, and opens a pull request.",
            "Devin intro",
            "https://docs.devin.ai/get-started/devin-intro",
            nil
        ),
        (
            "terminal",
            "Devin CLI",
            "A local agent in your terminal, working on your files. Run devin in a project folder; /handoff sends longer tasks to the cloud.",
            "CLI quickstart",
            "https://docs.devin.ai/cli",
            AppConfig.cliInstallCommand
        ),
        (
            "desktopcomputer",
            "Devin Desktop",
            "An AI code editor for macOS, Windows and Linux, with the same agent built in.",
            "Install Desktop",
            "https://docs.devin.ai/desktop/getting-started",
            nil
        ),
    ]

    private let tips: [(String, String)] = [
        ("Start in Ask mode.", "Plan the change with Devin first, then switch to Agent mode to build it."),
        ("Say what done looks like.", "Clear completion criteria, like passing tests or a working page, give the best results."),
        ("Keep tasks scoped.", "Split big projects into steps Devin can finish and you can check."),
    ]

    private let docs: [(String, String)] = [
        ("Your first session", "https://docs.devin.ai/get-started/first-run"),
        ("Instructing Devin effectively", "https://docs.devin.ai/essential-guidelines/instructing-devin-effectively"),
        ("When to use Devin", "https://docs.devin.ai/essential-guidelines/when-to-use-devin"),
        ("Testing and recordings", "https://docs.devin.ai/work-with-devin/testing-and-recordings"),
        ("Plans and usage", "https://docs.devin.ai/admin/billing/self-serve"),
        ("Release notes", "https://docs.devin.ai/release-notes/overview"),
    ]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                VStack(alignment: .leading, spacing: 8) {
                    EyebrowText(text: "After you claim")
                    Text("Get started with Devin")
                        .font(.system(size: 32, weight: .bold))
                        .tracking(-0.7)
                        .foregroundStyle(PaperTheme.foreground)
                    Text("Apply your code, then pick where you want to work. Your codes are always in My codes.")
                        .font(.subheadline)
                        .lineSpacing(2)
                        .foregroundStyle(PaperTheme.mutedForeground)
                }
                .padding(.top, 6)

                // Step 1
                VStack(alignment: .leading, spacing: 14) {
                    Divider().overlay(PaperTheme.border)
                    EyebrowText(text: "Step 1")
                    Text("Apply your code")
                        .font(.title3.weight(.semibold))
                        .foregroundStyle(PaperTheme.foreground)

                    VStack(alignment: .leading, spacing: 12) {
                        ForEach(steps, id: \.0) { num, text in
                            HStack(alignment: .top, spacing: 12) {
                                Text("\(num)")
                                    .font(.system(size: 11, weight: .medium, design: .monospaced))
                                    .frame(width: 24, height: 24)
                                    .overlay(Circle().strokeBorder(PaperTheme.borderStrong, lineWidth: 1))
                                Text(text)
                                    .font(.subheadline)
                                    .foregroundStyle(PaperTheme.mutedForeground)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }

                    Text("Already on a paid plan? Follow the redemption steps on your event's claim page; they cover existing subscriptions.")
                        .font(.footnote)
                        .foregroundStyle(PaperTheme.mutedForeground)
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(PaperTheme.surface)
                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(PaperTheme.border, lineWidth: 1))

                    Link(destination: AppConfig.plansURL) {
                        Label("Open Plans", systemImage: "arrow.up.right")
                    }
                    .buttonStyle(BrandButtonStyle())
                }

                // Step 2
                VStack(alignment: .leading, spacing: 14) {
                    Divider().overlay(PaperTheme.border)
                    EyebrowText(text: "Step 2")
                    Text("Pick where you work")
                        .font(.title3.weight(.semibold))
                        .foregroundStyle(PaperTheme.foreground)
                    Text("Pro and Max usage covers all three.")
                        .font(.subheadline)
                        .foregroundStyle(PaperTheme.mutedForeground)

                    ForEach(surfaces, id: \.name) { s in
                        VStack(alignment: .leading, spacing: 10) {
                            Image(systemName: s.icon)
                                .font(.title3)
                                .foregroundStyle(PaperTheme.mutedForeground)
                            Text(s.name)
                                .font(.headline)
                                .foregroundStyle(PaperTheme.foreground)
                            Text(s.body)
                                .font(.subheadline)
                                .foregroundStyle(PaperTheme.mutedForeground)

                            if let cmd = s.command {
                                HStack(spacing: 8) {
                                    Text(cmd)
                                        .font(.system(size: 11, design: .monospaced))
                                        .foregroundStyle(PaperTheme.foreground)
                                        .lineLimit(2)
                                        .textSelection(.enabled)
                                    Spacer()
                                    Button {
                                        UIPasteboard.general.string = cmd
                                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                                        copiedCLI = true
                                        appState.showToast("Install command copied", kind: .success)
                                        Task {
                                            try? await Task.sleep(for: .seconds(2))
                                            copiedCLI = false
                                        }
                                    } label: {
                                        Image(systemName: copiedCLI ? "checkmark" : "doc.on.doc")
                                            .font(.caption)
                                    }
                                    .buttonStyle(OutlinePaperButtonStyle(compact: true))
                                }
                                .padding(10)
                                .background(PaperTheme.surface)
                                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                            }

                            if let url = URL(string: s.url) {
                                Link(destination: url) {
                                    HStack(spacing: 4) {
                                        Text(s.cta)
                                            .font(.subheadline.weight(.medium))
                                        Image(systemName: "arrow.up.right")
                                            .font(.caption)
                                    }
                                    .foregroundStyle(PaperTheme.foreground)
                                }
                            }
                        }
                        .paperCard()
                    }
                }

                // Tips
                VStack(alignment: .leading, spacing: 12) {
                    Divider().overlay(PaperTheme.border)
                    EyebrowText(text: "Tips")
                    Text("Get good results")
                        .font(.title3.weight(.semibold))
                    ForEach(tips, id: \.0) { title, detail in
                        HStack(alignment: .top, spacing: 8) {
                            Text("•")
                                .foregroundStyle(PaperTheme.mutedForeground)
                            Text("**\(title)** \(detail)")
                                .font(.subheadline)
                                .foregroundStyle(PaperTheme.mutedForeground)
                        }
                    }
                }

                // Docs
                VStack(alignment: .leading, spacing: 12) {
                    Divider().overlay(PaperTheme.border)
                    EyebrowText(text: "Docs")
                    Text("Keep reading")
                        .font(.title3.weight(.semibold))

                    VStack(spacing: 0) {
                        ForEach(docs, id: \.0) { label, href in
                            if let url = URL(string: href) {
                                Link(destination: url) {
                                    HStack {
                                        Text(label)
                                            .font(.subheadline)
                                            .foregroundStyle(PaperTheme.mutedForeground)
                                        Spacer()
                                        Image(systemName: "arrow.up.right")
                                            .font(.caption)
                                            .foregroundStyle(PaperTheme.mutedDim)
                                    }
                                    .padding(.vertical, 12)
                                }
                                Divider().overlay(PaperTheme.border)
                            }
                        }
                    }

                    if let mail = URL(string: "mailto:\(AppConfig.defaultSupportEmail)") {
                        Link(destination: mail) {
                            Text("Questions about your account? Email \(AppConfig.defaultSupportEmail)")
                                .font(.footnote)
                                .foregroundStyle(PaperTheme.mutedForeground)
                        }
                        .padding(.top, 6)
                    }
                }
            }
            .padding(.horizontal, PaperLayout.screenPadding)
            .padding(.top, 16)
            .padding(.bottom, 36)
        }
        .background(PaperTheme.background)
        .navigationBarTitleDisplayMode(.inline)
    }
}
