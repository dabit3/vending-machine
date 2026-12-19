import SwiftUI

struct SystemAdminsView: View {
    @Environment(AppState.self) private var appState

    @State private var admins: [AdminUser] = []
    @State private var newEmail: String = ""
    @State private var loading: Bool = true
    @State private var saving: Bool = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                VStack(alignment: .leading, spacing: 10) {
                    EyebrowText(text: "Add system admin")
                    TextField("admin@company.com", text: $newEmail)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .padding(12)
                        .background(PaperTheme.surface)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(PaperTheme.borderStrong, lineWidth: 1))

                    Button {
                        Task { await addAdmin() }
                    } label: {
                        if saving {
                            ProgressView().tint(PaperTheme.brandForeground)
                        } else {
                            Text("Grant system admin")
                        }
                    }
                    .buttonStyle(BrandButtonStyle())
                    .disabled(saving || newEmail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
                .paperCard()

                VStack(alignment: .leading, spacing: 10) {
                    EyebrowText(text: "System admins (\(admins.count))")
                    if loading && admins.isEmpty {
                        ProgressView()
                    } else {
                        ForEach(admins) { admin in
                            HStack {
                                Text(admin.email)
                                    .font(.subheadline.weight(.medium))
                                if admin.isSelf == true {
                                    PaperBadge(text: "You", variant: .outline)
                                }
                                Spacer()
                                if admin.isSelf != true {
                                    Button(role: .destructive) {
                                        Task { await removeAdmin(admin) }
                                    } label: {
                                        Image(systemName: "trash")
                                            .font(.caption)
                                    }
                                }
                            }
                            .paperCard(padding: 12)
                        }
                    }
                }
            }
            .padding(20)
        }
        .background(PaperTheme.background)
        .refreshable { await load() }
        .navigationTitle("System Admins")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        admins = (try? await appState.convex.query("admins:list")) ?? []
    }

    private func addAdmin() async {
        saving = true
        defer { saving = false }
        do {
            try await appState.convex.mutationVoid(
                "admins:add",
                args: ["email": .string(newEmail.trimmingCharacters(in: .whitespacesAndNewlines))]
            )
            newEmail = ""
            appState.showToast("Admin added", kind: .success)
            await load()
        } catch {
            appState.showToast(error.localizedDescription, kind: .error)
        }
    }

    private func removeAdmin(_ admin: AdminUser) async {
        do {
            try await appState.convex.mutationVoid(
                "admins:remove",
                args: ["id": .string(admin.id)]
            )
            appState.showToast("Admin removed", kind: .info)
            await load()
        } catch {
            appState.showToast(error.localizedDescription, kind: .error)
        }
    }
}
