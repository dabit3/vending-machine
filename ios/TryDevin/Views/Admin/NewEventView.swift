import SwiftUI

struct NewEventView: View {
    @Environment(AppState.self) private var appState
    @Environment(\.dismiss) private var dismiss

    @State private var name: String = ""
    @State private var slug: String = ""
    @State private var slugManuallyEdited: Bool = false
    @State private var eventDate: Date = Date()
    @State private var hasEndDate: Bool = false
    @State private var eventEndDate: Date = Date()
    @State private var description: String = ""
    @State private var adminNote: String = ""
    @State private var identity: EventIdentity = .email
    @State private var claimMode: ClaimMode = .one
    @State private var countDuplicateEntries = false
    @State private var dynamic: Bool = false
    @State private var allowedDomainsText: String = ""
    @State private var instructionPreset: String = "pro"
    @State private var customInstructions: String = ""
    @State private var contactEmail: String = ""

    @State private var saving: Bool = false
    @State private var errorMessage: String?

    private static let isoDateFormatter: DateFormatter = {
        let df = DateFormatter()
        df.dateFormat = "yyyy-MM-dd"
        return df
    }()

    private var listOnly: Bool {
        !dynamic && (identity == .x || allowedDomainsText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    private var perEntry: Bool {
        appState.adminAccess.isGlobalAdmin && listOnly && countDuplicateEntries
    }

    var body: some View {
        Form {
            Section("Event details") {
                TextField("Event name", text: $name)
                    .onChange(of: name) { _, newValue in
                        if !slugManuallyEdited {
                            slug = TryDevinFormatters.slugify(newValue)
                        }
                    }

                HStack {
                    Text("/")
                        .foregroundStyle(PaperTheme.mutedDim)
                    TextField("event-slug", text: $slug)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .onChange(of: slug) { _, _ in
                            slugManuallyEdited = true
                        }
                }

                DatePicker("Start date", selection: $eventDate, displayedComponents: .date)
                Toggle("Multi-day event", isOn: $hasEndDate)
                if hasEndDate {
                    DatePicker("End date", selection: $eventEndDate, in: eventDate..., displayedComponents: .date)
                }

                TextField("Description (Markdown supported)", text: $description, axis: .vertical)
                    .lineLimit(3...6)
                TextField("Internal admin note", text: $adminNote)
                TextField("Contact email", text: $contactEmail)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
            }

            Section("Eligibility & claiming") {
                Picker("Attendee identity", selection: $identity) {
                    Text("Email address").tag(EventIdentity.email)
                    Text("X handle").tag(EventIdentity.x)
                }

                if appState.adminAccess.isGlobalAdmin && listOnly {
                    Toggle("Give one code per list entry", isOn: $countDuplicateEntries)
                }
                if perEntry {
                    Text("Each repeated email or X handle earns another code in the same claim.")
                } else {
                    Picker("Claim mode", selection: $claimMode) {
                        Text("One code per attendee").tag(ClaimMode.one)
                        Text("All code blocks").tag(ClaimMode.all)
                    }
                }

                Toggle("Dynamic (anyone can self-claim)", isOn: $dynamic)

                if identity == .email {
                    TextField("Allowed domains (comma-separated, optional)", text: $allowedDomainsText)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
            }

            Section("Claim instructions") {
                Picker("Preset", selection: $instructionPreset) {
                    Text("Devin Pro").tag("pro")
                    Text("Devin Max").tag("max")
                    Text("Custom Markdown").tag("custom")
                    Text("None").tag("none")
                }
                if instructionPreset == "custom" {
                    TextField("Custom Markdown instructions", text: $customInstructions, axis: .vertical)
                        .lineLimit(4...8)
                }
            }

            if let errorMessage {
                Section {
                    Text(errorMessage)
                        .foregroundStyle(PaperTheme.destructive)
                        .font(.footnote)
                }
            }

            Section {
                Button {
                    Task { await createEvent() }
                } label: {
                    if saving {
                        ProgressView()
                            .frame(maxWidth: .infinity)
                    } else {
                        Text("Create event")
                            .frame(maxWidth: .infinity)
                            .fontWeight(.semibold)
                    }
                }
                .disabled(saving || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || slug.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .navigationTitle("New Event")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func createEvent() async {
        saving = true
        errorMessage = nil
        defer { saving = false }

        var args: [String: JSONValue] = [
            "name": .string(name.trimmingCharacters(in: .whitespacesAndNewlines)),
            "slug": .string(TryDevinFormatters.slugify(slug)),
            "eventDate": .string(Self.isoDateFormatter.string(from: eventDate)),
            "identity": .string(identity.rawValue),
            "claimMode": .string(perEntry ? ClaimMode.one.rawValue : claimMode.rawValue),
            "dynamic": .bool(dynamic),
        ]

        if perEntry { args["countDuplicateEntries"] = .bool(true) }
        if hasEndDate {
            args["eventEndDate"] = .string(Self.isoDateFormatter.string(from: eventEndDate))
        }
        let desc = description.trimmingCharacters(in: .whitespacesAndNewlines)
        if !desc.isEmpty { args["description"] = .string(desc) }
        let note = adminNote.trimmingCharacters(in: .whitespacesAndNewlines)
        if !note.isEmpty { args["adminNote"] = .string(note) }
        let contact = contactEmail.trimmingCharacters(in: .whitespacesAndNewlines)
        if !contact.isEmpty { args["contactEmail"] = .string(contact) }

        let domains = allowedDomainsText
            .split(separator: ",")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
            .filter { !$0.isEmpty }
        if identity == .email && !domains.isEmpty {
            args["allowedDomains"] = .array(domains.map { .string($0) })
        }

        switch instructionPreset {
        case "pro": args["claimInstructions"] = .string(TryDevinFormatters.claimInstructionPresetText(planLabel: "Pro"))
        case "max": args["claimInstructions"] = .string(TryDevinFormatters.claimInstructionPresetText(planLabel: "Max"))
        case "custom":
            let custom = customInstructions.trimmingCharacters(in: .whitespacesAndNewlines)
            if !custom.isEmpty { args["claimInstructions"] = .string(custom) }
        default: break
        }

        struct CreateEventResponse: Decodable {
            let id: String
            let slug: String
        }

        do {
            let created: CreateEventResponse = try await appState.convex.mutation("events:create", args: args)
            appState.showToast("Event created", kind: .success)
            if !appState.adminPath.isEmpty {
                appState.adminPath.removeLast()
            }
            appState.adminPath.append(AppRoute.adminManageEvent(id: created.id))
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
