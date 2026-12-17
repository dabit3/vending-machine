import SwiftUI

struct SignInSheetView: View {
    enum Mode: String, CaseIterable {
        case signIn = "Sign in"
        case signUp = "Create account"
    }

    enum AuthMethod: String, CaseIterable {
        case emailCode = "Email code"
        case password = "Password"
    }

    @Environment(AppState.self) private var appState
    @Environment(\.dismiss) private var dismiss

    @State private var mode: Mode = .signIn
    @State private var authMethod: AuthMethod = .emailCode
    @State private var email: String = ""
    @State private var password: String = ""
    @State private var firstName: String = ""
    @State private var verificationCode: String = ""
    @State private var awaitingCode: Bool = false
    @State private var loading: Bool = false
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    VStack(alignment: .leading, spacing: 6) {
                        EyebrowText(text: "Try Devin Account")
                        Text(mode == .signIn ? "Sign in to claim credits" : "Create your account")
                            .font(.title2.weight(.semibold))
                            .tracking(-0.4)
                            .foregroundStyle(PaperTheme.foreground)
                        Text("Codes are tied to your verified email address or X account.")
                            .font(.footnote)
                            .foregroundStyle(PaperTheme.mutedForeground)
                    }

                    Picker("Mode", selection: $mode) {
                        ForEach(Mode.allCases, id: \.self) { m in
                            Text(m.rawValue).tag(m)
                        }
                    }
                    .pickerStyle(.segmented)
                    .onChange(of: mode) { _, _ in
                        awaitingCode = false
                        errorMessage = nil
                    }

                    // OAuth Providers
                    VStack(spacing: 10) {
                        ForEach(ClerkOAuthProvider.allCases, id: \.self) { provider in
                            Button {
                                Task { await runOAuth(provider) }
                            } label: {
                                HStack(spacing: 8) {
                                    Image(systemName: provider == .google ? "globe" : "at")
                                    Text(provider.label)
                                }
                                .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(OutlinePaperButtonStyle())
                            .disabled(loading)
                        }
                    }

                    HStack {
                        Rectangle().fill(PaperTheme.border).frame(height: 1)
                        EyebrowText(text: "or with email")
                        Rectangle().fill(PaperTheme.border).frame(height: 1)
                    }

                    if awaitingCode {
                        verificationSection
                    } else if mode == .signIn {
                        signInForm
                    } else {
                        signUpForm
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
                .padding(20)
            }
            .background(PaperTheme.background)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
    }

    private var signInForm: some View {
        VStack(alignment: .leading, spacing: 14) {
            Picker("Method", selection: $authMethod) {
                ForEach(AuthMethod.allCases, id: \.self) { method in
                    Text(method.rawValue).tag(method)
                }
            }
            .pickerStyle(.segmented)

            VStack(alignment: .leading, spacing: 6) {
                Text("Email address")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PaperTheme.foreground)
                TextField("name@example.com", text: $email)
                    .textContentType(.emailAddress)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .padding(12)
                    .background(PaperTheme.card)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(PaperTheme.borderStrong, lineWidth: 1))
            }

            if authMethod == .password {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Password")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(PaperTheme.foreground)
                    SecureField("Password", text: $password)
                        .textContentType(.password)
                        .padding(12)
                        .background(PaperTheme.card)
                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(PaperTheme.borderStrong, lineWidth: 1))
                }
            }

            Button {
                Task { await submitSignIn() }
            } label: {
                if loading {
                    ProgressView().tint(PaperTheme.brandForeground)
                } else {
                    Text(authMethod == .emailCode ? "Send verification code" : "Sign in")
                }
            }
            .buttonStyle(BrandButtonStyle())
            .disabled(loading || email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || (authMethod == .password && password.isEmpty))
        }
    }

    private var signUpForm: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 6) {
                Text("First name (optional)")
                    .font(.footnote.weight(.medium))
                TextField("Alex", text: $firstName)
                    .textContentType(.givenName)
                    .padding(12)
                    .background(PaperTheme.card)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(PaperTheme.borderStrong, lineWidth: 1))
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("Email address")
                    .font(.footnote.weight(.medium))
                TextField("name@example.com", text: $email)
                    .textContentType(.emailAddress)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .padding(12)
                    .background(PaperTheme.card)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(PaperTheme.borderStrong, lineWidth: 1))
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("Password")
                    .font(.footnote.weight(.medium))
                SecureField("At least 8 characters", text: $password)
                    .textContentType(.newPassword)
                    .padding(12)
                    .background(PaperTheme.card)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(PaperTheme.borderStrong, lineWidth: 1))
            }

            Button {
                Task { await submitSignUp() }
            } label: {
                if loading {
                    ProgressView().tint(PaperTheme.brandForeground)
                } else {
                    Text("Continue")
                }
            }
            .buttonStyle(BrandButtonStyle())
            .disabled(loading || email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || password.count < 8)
        }
    }

    private var verificationSection: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Enter the 6-digit code sent to \(email.trimmingCharacters(in: .whitespacesAndNewlines))")
                .font(.subheadline)
                .foregroundStyle(PaperTheme.mutedForeground)

            TextField("123456", text: $verificationCode)
                .keyboardType(.numberPad)
                .textContentType(.oneTimeCode)
                .font(.system(size: 22, weight: .semibold, design: .monospaced))
                .multilineTextAlignment(.center)
                .padding(14)
                .background(PaperTheme.card)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(PaperTheme.borderStrong, lineWidth: 1))

            Button {
                Task { await submitVerification() }
            } label: {
                if loading {
                    ProgressView().tint(PaperTheme.brandForeground)
                } else {
                    Text("Verify & continue")
                }
            }
            .buttonStyle(BrandButtonStyle())
            .disabled(loading || verificationCode.trimmingCharacters(in: .whitespacesAndNewlines).count < 6)

            Button("Use a different email") {
                awaitingCode = false
                verificationCode = ""
                errorMessage = nil
            }
            .font(.footnote)
            .foregroundStyle(PaperTheme.mutedForeground)
            .frame(maxWidth: .infinity)
        }
    }

    private func runOAuth(_ provider: ClerkOAuthProvider) async {
        loading = true
        errorMessage = nil
        defer { loading = false }
        do {
            try await appState.auth.signInWithOAuth(provider: provider)
            if appState.auth.isSignedIn {
                await appState.handleSignInCompleted()
                dismiss()
            }
        } catch ClerkAuthError.oauthCancelled {
            // Ignore user cancel
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func submitSignIn() async {
        loading = true
        errorMessage = nil
        defer { loading = false }
        do {
            if authMethod == .emailCode {
                try await appState.auth.startEmailCodeSignIn(email: email)
                awaitingCode = true
            } else {
                try await appState.auth.signInWithPassword(email: email, password: password)
                if appState.auth.isSignedIn {
                    await appState.handleSignInCompleted()
                    dismiss()
                }
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func submitSignUp() async {
        loading = true
        errorMessage = nil
        defer { loading = false }
        do {
            try await appState.auth.startSignUp(email: email, password: password, firstName: firstName)
            awaitingCode = true
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func submitVerification() async {
        loading = true
        errorMessage = nil
        defer { loading = false }
        do {
            if mode == .signIn {
                try await appState.auth.verifyEmailCodeSignIn(code: verificationCode)
            } else {
                try await appState.auth.verifySignUp(code: verificationCode)
            }
            if appState.auth.isSignedIn {
                await appState.handleSignInCompleted()
                dismiss()
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
