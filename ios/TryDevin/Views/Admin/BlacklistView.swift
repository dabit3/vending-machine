import SwiftUI

struct BlacklistView: View {
    @Environment(AppState.self) private var appState

    @State private var entries: [BlacklistEntry] = []
    @State private var newInput: String = ""
    @State private var searchQuery: String = ""
    @State private var history: AttendeeHistorySearch?
    @State private var loading: Bool = true
    @State private var saving: Bool = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                VStack(alignment: .leading, spacing: 10) {
                    EyebrowText(text: "Add to global blacklist")
                    TextField("Emails or @handles (comma or newline separated)", text: $newInput, axis: .vertical)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .lineLimit(2...5)
                        .padding(12)
                        .background(PaperTheme.surface)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(PaperTheme.borderStrong, lineWidth: 1))

                    Button {
                        Task { await addEntries() }
                    } label: {
                        if saving {
                            ProgressView().tint(PaperTheme.brandForeground)
                        } else {
                            Text("Block listed accounts")
                        }
                    }
                    .buttonStyle(BrandButtonStyle())
                    .disabled(saving || newInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
                .paperCard()

                VStack(alignment: .leading, spacing: 10) {
                    EyebrowText(text: "Search attendee history")
                    HStack {
                        TextField("Filter email or @handle", text: $searchQuery)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        Button("Search") {
                            Task { await searchHistory() }
                        }
                        .buttonStyle(OutlinePaperButtonStyle(compact: true))
                    }
                    .padding(10)
                    .background(PaperTheme.card)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(PaperTheme.borderStrong, lineWidth: 1))

                    if let history, !history.attendees.isEmpty {
                        ForEach(history.attendees) { att in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(att.email)
                                    .font(.subheadline.weight(.medium))
                                Text("\(att.events.count) event(s): \(att.events.map(\.name).joined(separator: ", "))")
                                    .font(.caption)
                                    .foregroundStyle(PaperTheme.mutedForeground)
                            }
                            .paperCard(padding: 12)
                        }
                    }
                }

                VStack(alignment: .leading, spacing: 10) {
                    EyebrowText(text: "Blocked accounts (\(entries.count))")
                    if loading && entries.isEmpty {
                        ProgressView()
                    } else if entries.isEmpty {
                        Text("No blacklisted accounts.")
                            .font(.subheadline)
                            .foregroundStyle(PaperTheme.mutedForeground)
                            .paperCard()
                    } else {
                        ForEach(entries) { entry in
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(entry.email)
                                        .font(.subheadline.weight(.medium))
                                    if let by = entry.addedBy {
                                        Text("Added by \(by)")
                                            .font(.caption2)
                                            .foregroundStyle(PaperTheme.mutedDim)
                                    }
                                }
                                Spacer()
                                Button(role: .destructive) {
                                    Task { await removeEntry(entry) }
                                } label: {
                                    Image(systemName: "trash")
                                        .font(.caption)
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
        .navigationTitle("Blacklist")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        entries = (try? await appState.convex.query("blacklist:list")) ?? []
    }

    private func addEntries() async {
        saving = true
        defer { saving = false }
        let items = newInput
            .components(separatedBy: CharacterSet(charactersIn: ",\n"))
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        do {
            let res: BulkAddResult = try await appState.convex.mutation(
                "blacklist:add",
                args: ["emails": .array(items.map { .string($0) })]
            )
            newInput = ""
            appState.showToast("Added \(res.added), skipped \(res.skipped)", kind: .success)
            await load()
        } catch {
            appState.showToast(error.localizedDescription, kind: .error)
        }
    }

    private func removeEntry(_ entry: BlacklistEntry) async {
        try? await appState.convex.mutationVoid(
            "blacklist:remove",
            args: ["id": .string(entry.id)]
        )
        await load()
    }

    private func searchHistory() async {
        history = try? await appState.convex.query(
            "blacklist:searchAttendees",
            args: ["search": .string(searchQuery.trimmingCharacters(in: .whitespacesAndNewlines))]
        )
    }
}
