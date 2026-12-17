import SwiftUI

/// Matches web `ProfileMenu`: avatar header, theme switcher (System/Light/Dark),
/// legal links, and sign out.
struct ProfileMenuSheet: View {
    @Environment(AppState.self) private var appState
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        @Bindable var state = appState
        NavigationStack {
            List {
                if let user = appState.auth.user {
                    Section {
                        HStack(spacing: 14) {
                            ZStack {
                                Circle()
                                    .fill(PaperTheme.primary)
                                    .frame(width: 44, height: 44)
                                Text(user.initials)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(PaperTheme.primaryForeground)
                            }
                            VStack(alignment: .leading, spacing: 2) {
                                Text(user.displayName)
                                    .font(.headline)
                                    .foregroundStyle(PaperTheme.foreground)
                                if let email = user.email {
                                    Text(email)
                                        .font(.caption)
                                        .foregroundStyle(PaperTheme.mutedForeground)
                                }
                                if appState.adminAccess.isGlobalAdmin {
                                    PaperBadge(text: "System admin", variant: .outline)
                                        .padding(.top, 2)
                                } else if appState.adminAccess.hasEventAccess {
                                    PaperBadge(text: "Event organizer", variant: .outline)
                                        .padding(.top, 2)
                                }
                            }
                        }
                        .padding(.vertical, 4)
                    }
                }

                Section("Appearance") {
                    Picker("Theme", selection: $state.themePreference) {
                        ForEach(ThemePreference.allCases) { pref in
                            Label(pref.label, systemImage: pref.iconName).tag(pref)
                        }
                    }
                    .pickerStyle(.segmented)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 6, leading: 0, bottom: 6, trailing: 0))
                }

                Section("About") {
                    Button {
                        dismiss()
                        appState.handleDeepLink(.privacy)
                    } label: {
                        Label("Privacy Policy", systemImage: "hand.raised")
                    }
                    Button {
                        dismiss()
                        appState.handleDeepLink(.terms)
                    } label: {
                        Label("Terms of Service", systemImage: "doc.text")
                    }
                    Link(destination: URL(string: "mailto:\(AppConfig.defaultSupportEmail)")!) {
                        Label("Support (\(AppConfig.defaultSupportEmail))", systemImage: "envelope")
                    }
                }

                if appState.auth.isSignedIn {
                    Section {
                        Button(role: .destructive) {
                            Task { await appState.signOut() }
                        } label: {
                            Label("Sign out", systemImage: "rectangle.portrait.and.arrow.right")
                        }
                    }
                } else {
                    Section {
                        Button {
                            dismiss()
                            appState.showSignInSheet = true
                        } label: {
                            Label("Sign in", systemImage: "person.badge.key")
                        }
                    }
                }
            }
            .navigationTitle("Account")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}
