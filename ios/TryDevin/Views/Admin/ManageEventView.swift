import SwiftUI

struct ManageEventView: View {
    let eventId: String

    enum SectionTab: String, CaseIterable {
        case overview = "Overview"
        case participants = "People"
        case codes = "Codes"
        case queue = "Queue"
        case log = "Log"
    }

    @Environment(AppState.self) private var appState
    @Environment(\.dismiss) private var dismiss

    @State private var event: ManagedEventDetail?
    @State private var emailsSummary: EventEmailsSummary?
    @State private var codesSummary: CodesSummary?
    @State private var participants: [ParticipantRow] = []
    @State private var codes: [CodeRow] = []
    @State private var requests: [AccessRequestItem] = []
    @State private var flagged: [FlaggedEmailItem] = []
    @State private var blacklistHits: [BlacklistHit] = []
    @State private var organizers: [AdminUser] = []
    @State private var auditLog: [AuditLogEntry] = []

    @State private var tab: SectionTab = .overview
    @State private var loading: Bool = true

    // Add sheets / inputs
    @State private var addEmailsInput: String = ""
    @State private var addCodesInput: String = ""
    @State private var addCodesType: String = ""
    @State private var addOrganizerEmail: String = ""
    @State private var showEditEvent: Bool = false
    @State private var showDeleteConfirm: Bool = false
    @State private var busy: Bool = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if loading && event == nil {
                    ProgressView("Loading event…")
                        .frame(maxWidth: .infinity)
                        .padding(.top, 60)
                } else if let event {
                    headerCard(event)

                    PaperTabStrip(
                        options: SectionTab.allCases,
                        selection: $tab,
                        label: \.rawValue
                    )

                    switch tab {
                    case .overview:
                        overviewSection(event)
                    case .participants:
                        participantsSection(event)
                    case .codes:
                        codesSection(event)
                    case .queue:
                        queueSection(event)
                    case .log:
                        logSection
                    }
                } else {
                    Text("Event not found or access denied.")
                        .font(.subheadline)
                        .foregroundStyle(PaperTheme.mutedForeground)
                        .paperCard()
                }
            }
            .padding(.horizontal, PaperLayout.screenPadding)
            .padding(.top, 16)
            .padding(.bottom, 36)
        }
        .background(PaperTheme.background)
        .refreshable { await loadAll() }
        .navigationTitle(event?.name ?? "Manage Event")
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("Delete this event permanently?", isPresented: $showDeleteConfirm, titleVisibility: .visible) {
            Button("Delete event", role: .destructive) {
                Task { await deleteEvent() }
            }
            Button("Cancel", role: .cancel) {}
        }
        .sheet(isPresented: $showEditEvent) {
            if let event {
                EditEventSheet(event: event) {
                    Task { await loadAll() }
                }
                .preferredColorScheme(appState.themePreference.colorScheme)
            }
        }
        .task { await loadAll() }
    }

    // MARK: - Header

    private func headerCard(_ event: ManagedEventDetail) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(event.name)
                        .font(.title2.weight(.semibold))
                    Text("/\(event.slug)")
                        .font(.system(size: 12, design: .monospaced))
                        .foregroundStyle(PaperTheme.mutedDim)
                }
                Spacer()
                if event.unpublishedAt != nil {
                    PaperBadge(text: "Draft", variant: .outline)
                }
                if event.archivedAt != nil {
                    PaperBadge(text: "Archived", variant: .secondary)
                }
            }

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    Button {
                        showEditEvent = true
                    } label: {
                        actionPill("Edit", icon: "pencil")
                    }
                    .buttonStyle(.plain)
                    NavigationLink(value: AppRoute.eventClaim(slug: event.slug, preview: true)) {
                        actionPill("Preview claim", icon: "eye")
                    }
                    NavigationLink(value: AppRoute.eventQR(slug: event.slug, eventName: event.name)) {
                        actionPill("Event QR", icon: "qrcode")
                    }
                    NavigationLink(value: AppRoute.walkUpAdmin(slug: event.slug)) {
                        actionPill("Walk-up", icon: "person.badge.plus")
                    }
                }
            }

            if let cs = codesSummary, let es = emailsSummary {
                HStack(spacing: 12) {
                    statBox(title: "Codes left", value: "\(cs.dispensable)/\(cs.total)")
                    statBox(title: "Claimed", value: "\(cs.claimed)")
                    statBox(title: "Listed", value: "\(es.total)")
                }
            }
        }
        .paperCard()
    }

    private func actionPill(_ title: String, icon: String) -> some View {
        Label(title, systemImage: icon)
            .font(.system(size: 13, weight: .medium))
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
            .padding(.horizontal, 13)
            .padding(.vertical, 8)
            .background(PaperTheme.surface)
            .foregroundStyle(PaperTheme.foreground)
            .clipShape(Capsule())
            .overlay(Capsule().strokeBorder(PaperTheme.borderStrong, lineWidth: 1))
    }

    private func statBox(title: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(value)
                .font(.system(size: 19, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(PaperTheme.foreground)
            Text(title)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(PaperTheme.mutedForeground)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 12)
        .padding(.vertical, 11)
        .background(PaperTheme.surface)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(PaperTheme.border.opacity(0.6), lineWidth: 0.75)
        )
    }

    // MARK: - Overview

    private func overviewSection(_ event: ManagedEventDetail) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 10) {
                EyebrowText(text: "Settings & visibility")
                HStack {
                    Text("Published")
                        .font(.subheadline)
                    Spacer()
                    Button(event.unpublishedAt == nil ? "Unpublish" : "Publish") {
                        Task { await togglePublish(event) }
                    }
                    .buttonStyle(OutlinePaperButtonStyle(compact: true))
                }
                Divider().overlay(PaperTheme.border)
                HStack {
                    Text("Archive")
                        .font(.subheadline)
                    Spacer()
                    Button(event.archivedAt == nil ? "Archive" : "Unarchive") {
                        Task { await toggleArchive(event) }
                    }
                    .buttonStyle(OutlinePaperButtonStyle(compact: true))
                }
                if appState.adminAccess.isGlobalAdmin {
                    Divider().overlay(PaperTheme.border)
                    HStack {
                        Text("Danger zone")
                            .font(.subheadline)
                            .foregroundStyle(PaperTheme.destructive)
                        Spacer()
                        Button("Delete event", role: .destructive) {
                            showDeleteConfirm = true
                        }
                        .font(.footnote.weight(.medium))
                    }
                }
            }
            .paperCard()

            // Organizers
            VStack(alignment: .leading, spacing: 10) {
                EyebrowText(text: "Event organizers (\(organizers.count))")
                HStack(spacing: 8) {
                    TextField("organizer@company.com", text: $addOrganizerEmail)
                        .font(.subheadline)
                        .foregroundStyle(PaperTheme.foreground)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Button("Add") {
                        Task { await addOrganizer() }
                    }
                    .buttonStyle(OutlinePaperButtonStyle(compact: true))
                    .disabled(addOrganizerEmail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(PaperTheme.surface)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(PaperTheme.border, lineWidth: 0.75)
                )

                ForEach(organizers) { org in
                    HStack {
                        Text(org.email).font(.subheadline)
                        Spacer()
                        Button(role: .destructive) {
                            Task { await removeOrganizer(org) }
                        } label: {
                            Image(systemName: "trash").font(.caption)
                        }
                    }
                    .padding(.vertical, 4)
                }
            }
            .paperCard()
        }
    }

    // MARK: - Participants

    private func participantsSection(_ event: ManagedEventDetail) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 10) {
                EyebrowText(text: "Add eligible \(event.identity == .x ? "X handles" : "emails")")
                if event.countDuplicateEntries == true {
                    Text("Each repeated entry earns another code. Adding the same list again adds more entries.")
                        .font(.footnote)
                }
                TextField("One per line or comma-separated", text: $addEmailsInput, axis: .vertical)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .lineLimit(2...5)
                    .padding(10)
                    .background(PaperTheme.surface)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                Button("Add participants") {
                    Task { await addParticipants() }
                }
                .buttonStyle(BrandButtonStyle())
                .disabled(busy || addEmailsInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .paperCard()

            EyebrowText(text: "Listed participants (\(participants.count))")
            ForEach(participants) { row in
                HStack {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(row.email)
                            .font(.subheadline.weight(.medium))
                        HStack(spacing: 6) {
                            if let count = row.entryCount, count > 1 {
                                PaperBadge(text: "\(count) entries", variant: .brand)
                            }
                            if let name = row.name, !name.isEmpty {
                                Text(name).font(.caption).foregroundStyle(PaperTheme.mutedDim)
                            }
                            if row.claimedCode != nil {
                                PaperBadge(text: "Claimed", variant: .brand)
                            }
                            if row.blockedAt != nil {
                                PaperBadge(text: "Blocked", variant: .destructive)
                            }
                        }
                    }
                    Spacer()
                    Button(role: .destructive) {
                        Task { await removeParticipant(row) }
                    } label: {
                        Image(systemName: "trash").font(.caption)
                    }
                }
                .paperCard(padding: 12)
            }
        }
    }

    // MARK: - Codes

    private func codesSection(_ event: ManagedEventDetail) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 10) {
                EyebrowText(text: "Add credit codes")
                TextField("Optional block label (e.g. Pro, Max)", text: $addCodesType)
                    .padding(10)
                    .background(PaperTheme.surface)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                TextField("Paste codes (one per line)", text: $addCodesInput, axis: .vertical)
                    .font(.system(size: 13, design: .monospaced))
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .lineLimit(3...6)
                    .padding(10)
                    .background(PaperTheme.surface)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                Button("Add codes") {
                    Task { await addCodes() }
                }
                .buttonStyle(BrandButtonStyle())
                .disabled(busy || addCodesInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .paperCard()

            if let blocks = codesSummary?.blocks, !blocks.isEmpty {
                EyebrowText(text: "Code blocks")
                ForEach(blocks) { block in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(block.type.isEmpty ? "Default" : block.type)
                                .font(.subheadline.weight(.semibold))
                            if let v = block.value {
                                Text(TryDevinFormatters.formatBlockValue(v))
                                    .font(.caption)
                                    .foregroundStyle(PaperTheme.mutedForeground)
                            }
                        }
                        Spacer()
                        PaperBadge(text: "\(block.unclaimed)/\(block.total) left", variant: .secondary)
                    }
                    .paperCard(padding: 12)
                }
            }

            EyebrowText(text: "Recent codes (\(codes.count))")
            ForEach(codes) { code in
                HStack {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(code.code)
                            .font(.system(size: 14, weight: .semibold, design: .monospaced))
                        if let by = code.claimedBy {
                            Text("Claimed by \(by)")
                                .font(.caption)
                                .foregroundStyle(PaperTheme.mutedForeground)
                        } else {
                            Text("Unclaimed")
                                .font(.caption)
                                .foregroundStyle(PaperTheme.mutedDim)
                        }
                    }
                    Spacer()
                    if let type = code.codeType, !type.isEmpty {
                        PaperBadge(text: type, variant: .outline)
                    }
                }
                .paperCard(padding: 12)
            }
        }
    }

    // MARK: - Queue (Access Requests, Flagged, Blacklist Hits)

    private func queueSection(_ event: ManagedEventDetail) -> some View {
        VStack(alignment: .leading, spacing: 18) {
            let pending = requests.filter { $0.status == "pending" }
            VStack(alignment: .leading, spacing: 10) {
                EyebrowText(text: "Access requests (\(pending.count) pending)")
                if pending.isEmpty {
                    Text("No pending access requests.")
                        .font(.subheadline)
                        .foregroundStyle(PaperTheme.mutedForeground)
                        .paperCard(padding: 12)
                } else {
                    ForEach(pending) { req in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(req.email)
                                .font(.subheadline.weight(.semibold))
                            if let note = req.note, !note.isEmpty {
                                Text(note)
                                    .font(.caption)
                                    .foregroundStyle(PaperTheme.mutedForeground)
                            }
                            HStack(spacing: 8) {
                                Button("Approve") {
                                    Task { await decideRequest(req.id, approve: true) }
                                }
                                .buttonStyle(BrandButtonStyle(compact: true))
                                Button("Deny") {
                                    Task { await decideRequest(req.id, approve: false) }
                                }
                                .buttonStyle(OutlinePaperButtonStyle(compact: true))
                                Spacer()
                            }
                        }
                        .paperCard(padding: 12)
                    }
                }
            }

            VStack(alignment: .leading, spacing: 10) {
                EyebrowText(text: "Flagged duplicates (\(flagged.count))")
                if flagged.isEmpty {
                    Text("No flagged duplicates.")
                        .font(.subheadline)
                        .foregroundStyle(PaperTheme.mutedForeground)
                        .paperCard(padding: 12)
                } else {
                    ForEach(flagged) { item in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(item.email)
                                .font(.subheadline.weight(.semibold))
                            if let count = item.entryCount, count > 1 {
                                PaperBadge(text: "\(count) entries", variant: .brand)
                            }
                            if let matched = item.matchedEvents, !matched.isEmpty {
                                Text("Previous: \(matched.map(\.name).joined(separator: ", "))")
                                    .font(.caption)
                                    .foregroundStyle(PaperTheme.mutedForeground)
                            }
                            HStack(spacing: 8) {
                                Button("Approve anyway") {
                                    Task { await decideFlagged(item.id, approve: true) }
                                }
                                .buttonStyle(BrandButtonStyle(compact: true))
                                Button("Dismiss") {
                                    Task { await decideFlagged(item.id, approve: false) }
                                }
                                .buttonStyle(OutlinePaperButtonStyle(compact: true))
                                Spacer()
                            }
                        }
                        .paperCard(padding: 12)
                    }
                }
            }

            if !blacklistHits.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    EyebrowText(text: "Blacklist hits (\(blacklistHits.count))")
                    ForEach(blacklistHits) { hit in
                        HStack {
                            Text(hit.email).font(.subheadline)
                            Spacer()
                            PaperBadge(text: "Blacklisted", variant: .destructive)
                        }
                        .paperCard(padding: 12)
                    }
                }
            }
        }
    }

    // MARK: - Audit Log

    private var logSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            EyebrowText(text: "Recent audit log")
            if auditLog.isEmpty {
                Text("No audit entries yet.")
                    .font(.subheadline)
                    .foregroundStyle(PaperTheme.mutedForeground)
                    .paperCard(padding: 12)
            } else {
                ForEach(auditLog) { entry in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(entry.action)
                                .font(.subheadline.weight(.semibold))
                            Spacer()
                            Text(TryDevinFormatters.formatClaimDate(entry.creationTime))
                                .font(.caption2)
                                .foregroundStyle(PaperTheme.mutedDim)
                        }
                        if let actor = entry.actorEmail {
                            Text("By \(actor)\(entry.subjectEmail.map { " → \($0)" } ?? "")")
                                .font(.caption)
                                .foregroundStyle(PaperTheme.mutedForeground)
                        }
                        if let details = entry.details, !details.isEmpty {
                            Text(details)
                                .font(.caption2)
                                .foregroundStyle(PaperTheme.mutedDim)
                        }
                    }
                    .paperCard(padding: 12)
                }
            }
        }
    }

    // MARK: - Data & Mutations

    private func loadAll() async {
        loading = true
        defer { loading = false }

        let idArg: [String: JSONValue] = ["eventId": .string(eventId)]
        let pagedArg: [String: JSONValue] = [
            "eventId": .string(eventId),
            "paginationOpts": .object(["numItems": .int(50), "cursor": .null]),
        ]

        struct FlaggedListResponse: Decodable {
            let entries: [FlaggedEmailItem]
            let hasMore: Bool?
        }

        async let evTask: ManagedEventDetail? = try? appState.convex.query("events:get", args: ["id": .string(eventId)])
        async let eSumTask: EventEmailsSummary? = try? appState.convex.query("emails:summary", args: idArg)
        async let cSumTask: CodesSummary? = try? appState.convex.query("codes:summary", args: idArg)
        async let pTask: [ParticipantRow]? = try? appState.convex.query("emails:list", args: idArg)
        async let cTask: [CodeRow]? = try? appState.convex.query("codes:list", args: idArg)
        async let rTask: PaginatedResult<AccessRequestItem>? = try? appState.convex.query("waitlist:listRequests", args: pagedArg)
        async let fTask: FlaggedListResponse? = try? appState.convex.query("emails:listFlagged", args: idArg)
        async let bTask: [BlacklistHit]? = try? appState.convex.query("blacklist:listHits", args: idArg)
        async let oTask: [AdminUser]? = try? appState.convex.query("eventAdmins:list", args: idArg)
        async let lTask: [AuditLogEntry]? = try? appState.convex.query("auditLog:list", args: idArg)

        event = await evTask
        emailsSummary = await eSumTask
        codesSummary = await cSumTask
        participants = await pTask ?? []
        codes = await cTask ?? []
        requests = (await rTask)?.page ?? []
        flagged = (await fTask)?.entries ?? []
        blacklistHits = await bTask ?? []
        organizers = await oTask ?? []
        auditLog = await lTask ?? []
    }

    private func togglePublish(_ ev: ManagedEventDetail) async {
        let shouldPublish = ev.unpublishedAt != nil
        do {
            try await appState.convex.mutationVoid(
                "events:setPublished",
                args: ["id": .string(ev.id), "published": .bool(shouldPublish)]
            )
            appState.showToast(shouldPublish ? "Event published" : "Event unpublished", kind: .success)
            await loadAll()
        } catch {
            appState.showToast(error.localizedDescription, kind: .error)
        }
    }

    private func toggleArchive(_ ev: ManagedEventDetail) async {
        let shouldArchive = ev.archivedAt == nil
        do {
            try await appState.convex.mutationVoid(
                "events:setArchived",
                args: ["id": .string(ev.id), "archived": .bool(shouldArchive)]
            )
            appState.showToast(shouldArchive ? "Event archived" : "Event unarchived", kind: .info)
            await loadAll()
        } catch {
            appState.showToast(error.localizedDescription, kind: .error)
        }
    }

    private func deleteEvent() async {
        do {
            try await appState.convex.mutationVoid("events:remove", args: ["id": .string(eventId)])
            appState.showToast("Event deleted", kind: .info)
            dismiss()
        } catch {
            appState.showToast(error.localizedDescription, kind: .error)
        }
    }

    private func addOrganizer() async {
        do {
            try await appState.convex.mutationVoid(
                "eventAdmins:add",
                args: ["eventId": .string(eventId), "email": .string(addOrganizerEmail.trimmingCharacters(in: .whitespacesAndNewlines))]
            )
            addOrganizerEmail = ""
            appState.showToast("Organizer added", kind: .success)
            await loadAll()
        } catch {
            appState.showToast(error.localizedDescription, kind: .error)
        }
    }

    private func removeOrganizer(_ org: AdminUser) async {
        try? await appState.convex.mutationVoid("eventAdmins:remove", args: ["id": .string(org.id)])
        await loadAll()
    }

    private func addParticipants() async {
        busy = true
        defer { busy = false }
        let list = addEmailsInput
            .components(separatedBy: CharacterSet(charactersIn: ",\n"))
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        do {
            let res: AddEmailsResult = try await appState.convex.mutation(
                "emails:add",
                args: ["eventId": .string(eventId), "emails": .array(list.map { .string($0) })]
            )
            addEmailsInput = ""
            let unit = event?.countDuplicateEntries == true ? "entries" : "participant(s)"
            appState.showToast("Added \(res.added) \(unit)", kind: .success)
            await loadAll()
        } catch {
            appState.showToast(error.localizedDescription, kind: .error)
        }
    }

    private func removeParticipant(_ row: ParticipantRow) async {
        try? await appState.convex.mutationVoid("emails:remove", args: ["id": .string(row.id)])
        await loadAll()
    }

    private func addCodes() async {
        busy = true
        defer { busy = false }
        let list = addCodesInput
            .components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        var args: [String: JSONValue] = [
            "eventId": .string(eventId),
            "codes": .array(list.map { .string($0) }),
        ]
        let typeTrimmed = addCodesType.trimmingCharacters(in: .whitespacesAndNewlines)
        if !typeTrimmed.isEmpty { args["codeType"] = .string(typeTrimmed) }
        do {
            let res: BulkAddResult = try await appState.convex.mutation("codes:add", args: args)
            addCodesInput = ""
            appState.showToast("Added \(res.added) code(s)", kind: .success)
            await loadAll()
        } catch {
            appState.showToast(error.localizedDescription, kind: .error)
        }
    }

    private func decideRequest(_ id: String, approve: Bool) async {
        do {
            try await appState.convex.mutationVoid(
                approve ? "waitlist:approve" : "waitlist:deny",
                args: ["requestId": .string(id)]
            )
            appState.showToast(approve ? "Request approved" : "Request denied", kind: .info)
            await loadAll()
        } catch {
            appState.showToast(error.localizedDescription, kind: .error)
        }
    }

    private func decideFlagged(_ id: String, approve: Bool) async {
        do {
            try await appState.convex.mutationVoid(
                approve ? "emails:approveFlagged" : "emails:rejectFlagged",
                args: ["id": .string(id)]
            )
            appState.showToast(approve ? "Participant approved" : "Participant rejected", kind: .info)
            await loadAll()
        } catch {
            appState.showToast(error.localizedDescription, kind: .error)
        }
    }
}

private struct EditEventSheet: View {
    let event: ManagedEventDetail
    let onSaved: () -> Void

    @Environment(AppState.self) private var appState
    @Environment(\.dismiss) private var dismiss

    @State private var name: String
    @State private var slug: String
    @State private var description: String
    @State private var adminNote: String
    @State private var contactEmail: String
    @State private var dynamic: Bool
    @State private var allowedDomainsText: String
    @State private var claimInstructions: String
    @State private var saving: Bool = false
    @State private var errorMessage: String?

    init(event: ManagedEventDetail, onSaved: @escaping () -> Void) {
        self.event = event
        self.onSaved = onSaved
        _name = State(initialValue: event.name)
        _slug = State(initialValue: event.slug)
        _description = State(initialValue: event.description ?? "")
        _adminNote = State(initialValue: event.adminNote ?? "")
        _contactEmail = State(initialValue: event.contactEmail ?? "")
        _dynamic = State(initialValue: event.dynamic ?? false)
        _allowedDomainsText = State(initialValue: (event.allowedDomains ?? []).joined(separator: ", "))
        _claimInstructions = State(initialValue: event.claimInstructions ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Event details") {
                    TextField("Event name", text: $name)
                    HStack {
                        Text("/")
                            .foregroundStyle(PaperTheme.mutedDim)
                        TextField("event-slug", text: $slug)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    }
                    TextField("Description (Markdown)", text: $description, axis: .vertical)
                        .lineLimit(3...6)
                    TextField("Internal admin note", text: $adminNote)
                    TextField("Contact email", text: $contactEmail)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                }

                Section("Eligibility") {
                    if event.countDuplicateEntries == true {
                        Text("One code per list entry")
                    } else {
                        Toggle("Dynamic (anyone can self-claim)", isOn: $dynamic)
                    }
                    if event.countDuplicateEntries != true && event.identity == .email && !dynamic {
                        TextField("Allowed domains (comma-separated)", text: $allowedDomainsText)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    }
                }

                Section("Claim instructions") {
                    TextField("Markdown instructions", text: $claimInstructions, axis: .vertical)
                        .lineLimit(3...6)
                }

                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .foregroundStyle(PaperTheme.destructive)
                            .font(.footnote)
                    }
                }
            }
            .navigationTitle("Edit Event")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        Task { await save() }
                    }
                    .disabled(saving || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || slug.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }

    private func save() async {
        saving = true
        errorMessage = nil
        defer { saving = false }

        var args: [String: JSONValue] = [
            "id": .string(event.id),
            "name": .string(name.trimmingCharacters(in: .whitespacesAndNewlines)),
            "slug": .string(TryDevinFormatters.slugify(slug)),
            "dynamic": .bool(dynamic),
        ]
        if let date = event.eventDate { args["eventDate"] = .string(date) }
        if let endDate = event.eventEndDate { args["eventEndDate"] = .string(endDate) }

        args["description"] = .string(description.trimmingCharacters(in: .whitespacesAndNewlines))
        args["adminNote"] = .string(adminNote.trimmingCharacters(in: .whitespacesAndNewlines))
        args["contactEmail"] = .string(contactEmail.trimmingCharacters(in: .whitespacesAndNewlines))
        args["claimInstructions"] = .string(claimInstructions.trimmingCharacters(in: .whitespacesAndNewlines))

        if event.identity == .email {
            if dynamic {
                args["allowedDomains"] = .array([])
            } else {
                let domains = allowedDomainsText
                    .split(separator: ",")
                    .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
                    .filter { !$0.isEmpty }
                args["allowedDomains"] = .array(domains.map { .string($0) })
            }
        }

        do {
            try await appState.convex.mutationVoid("events:update", args: args)
            appState.showToast("Event updated", kind: .success)
            onSaved()
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
