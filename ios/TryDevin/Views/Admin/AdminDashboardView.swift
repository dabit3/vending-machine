import SwiftUI

struct AdminDashboardView: View {
    @Environment(AppState.self) private var appState

    @State private var events: [ManagedEventItem] = []
    @State private var stats: [String: DashboardEventStats] = [:]
    @State private var loading: Bool = true
    @State private var searchText: String = ""
    @State private var attendeeResult: AttendeeSearchResult?
    @State private var searchingAttendee: Bool = false
    @State private var syncingAll: Bool = false

    @State private var showOlder: Bool = false
    @State private var showArchived: Bool = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                headerSection
                quickLinksBar
                searchBar

                if let attendeeResult {
                    attendeeSearchSection(attendeeResult)
                } else if loading && events.isEmpty {
                    ProgressView("Loading events…")
                        .frame(maxWidth: .infinity)
                        .padding(.top, 40)
                } else {
                    eventGroupsSection
                }
            }
            .padding(.horizontal, PaperLayout.screenPadding)
            .padding(.top, 16)
            .padding(.bottom, 36)
        }
        .background(PaperTheme.background)
        .refreshable {
            await loadDashboard()
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            BrandToolbarItem()
            ToolbarItemGroup(placement: .topBarTrailing) {
                if appState.adminAccess.isGlobalAdmin {
                    NavigationLink(value: AppRoute.adminNewEvent) {
                        Image(systemName: "plus")
                    }
                    .accessibilityLabel("New event")
                }
                Button {
                    appState.showProfileSheet = true
                } label: {
                    Image(systemName: appState.auth.user == nil ? "person.circle" : "person.crop.circle.fill")
                        .foregroundStyle(PaperTheme.foreground)
                }
                .accessibilityLabel("Account and theme")
            }
        }
        .task {
            await loadDashboard()
        }
        .onChange(of: searchText) { _, newValue in
            Task { await handleSearchChange(newValue) }
        }
    }

    private var headerSection: some View {
        HStack(alignment: .bottom) {
            VStack(alignment: .leading, spacing: 4) {
                EyebrowText(text: "Admin")
                Text("Events")
                    .font(.system(size: 32, weight: .bold))
                    .tracking(-0.7)
                    .foregroundStyle(PaperTheme.foreground)
            }
            Spacer()
            if appState.adminAccess.isGlobalAdmin {
                Button {
                    Task { await syncAllRedemptions() }
                } label: {
                    if syncingAll {
                        ProgressView().controlSize(.small)
                    } else {
                        Label("Sync Stripe", systemImage: "arrow.triangle.2.circlepath")
                    }
                }
                .buttonStyle(OutlinePaperButtonStyle(compact: true))
                .disabled(syncingAll)
            }
        }
    }

    private var quickLinksBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                if appState.adminAccess.isGlobalAdmin {
                    NavigationLink(value: AppRoute.adminNewEvent) {
                        Label("New event", systemImage: "plus")
                            .font(.system(size: 13, weight: .semibold))
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 9)
                            .background(PaperTheme.brand)
                            .foregroundStyle(PaperTheme.brandForeground)
                            .clipShape(Capsule())
                    }
                    NavigationLink(value: AppRoute.adminCodes) {
                        quickChip("Code library", icon: "creditcard")
                    }
                    NavigationLink(value: AppRoute.adminBlacklist) {
                        quickChip("Blacklist", icon: "hand.raised")
                    }
                    NavigationLink(value: AppRoute.adminAdmins) {
                        quickChip("Admins", icon: "person.2")
                    }
                }
            }
        }
    }

    private func quickChip(_ title: String, icon: String) -> some View {
        Label(title, systemImage: icon)
            .font(.system(size: 13, weight: .medium))
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
            .background(PaperTheme.card)
            .foregroundStyle(PaperTheme.foreground)
            .clipShape(Capsule())
            .overlay(Capsule().strokeBorder(PaperTheme.borderStrong, lineWidth: 1))
    }

    private var searchBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.subheadline)
                .foregroundStyle(PaperTheme.mutedForeground)
            TextField("Search events or attendee email / @handle", text: $searchText)
                .font(.subheadline)
                .foregroundStyle(PaperTheme.foreground)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            if !searchText.isEmpty {
                Button {
                    searchText = ""
                    attendeeResult = nil
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(PaperTheme.mutedForeground)
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(PaperTheme.card)
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(PaperTheme.borderStrong, lineWidth: 1))
    }

    private func attendeeSearchSection(_ res: AttendeeSearchResult) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            EyebrowText(text: "Attendee lookup: \(res.key)")
            if res.results.isEmpty {
                Text("No events matched this attendee.")
                    .font(.subheadline)
                    .foregroundStyle(PaperTheme.mutedForeground)
                    .paperCard()
            } else {
                ForEach(res.results) { match in
                    NavigationLink(value: AppRoute.adminManageEvent(id: match.id)) {
                        HStack {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(match.name)
                                    .font(.headline)
                                    .foregroundStyle(PaperTheme.foreground)
                                HStack(spacing: 6) {
                                    if match.claimed == true {
                                        PaperBadge(text: "Claimed", variant: .brand)
                                    } else if match.listed == true {
                                        PaperBadge(text: "Listed", variant: .secondary)
                                    }
                                    if match.flagged == true {
                                        PaperBadge(text: "Flagged", variant: .warning)
                                    }
                                    if match.blocked == true || match.blacklistHit == true {
                                        PaperBadge(text: "Blocked", variant: .destructive)
                                    }
                                    if let req = match.requestStatus {
                                        PaperBadge(text: "Request: \(req)", variant: .outline)
                                    }
                                }
                            }
                            Spacer()
                            Image(systemName: "chevron.right")
                                .font(.caption)
                                .foregroundStyle(PaperTheme.mutedDim)
                        }
                        .paperCard(padding: 14)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    @ViewBuilder
    private var eventGroupsSection: some View {
        let query = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let filtered = query.isEmpty ? events : events.filter {
            $0.name.lowercased().contains(query) || $0.slug.lowercased().contains(query)
        }

        let archived = filtered.filter { $0.archived == true }
        let unarchived = filtered.filter { $0.archived != true }

        let active = unarchived.filter { ev in
            guard let d = ev.eventDate else { return true }
            return TryDevinFormatters.daysSinceEventEnded(d, end: ev.eventEndDate) <= 0
        }
        let recentPast = unarchived.filter { ev in
            guard let d = ev.eventDate else { return false }
            let days = TryDevinFormatters.daysSinceEventEnded(d, end: ev.eventEndDate)
            return days > 0 && days <= 14
        }
        let older = unarchived.filter { ev in
            guard let d = ev.eventDate else { return false }
            return TryDevinFormatters.daysSinceEventEnded(d, end: ev.eventEndDate) > 14
        }

        if filtered.isEmpty {
            Text("No matching events.")
                .font(.subheadline)
                .foregroundStyle(PaperTheme.mutedForeground)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 32)
        } else {
            if !active.isEmpty {
                groupBlock(title: "Active & Upcoming (\(active.count))", items: active)
            }
            if !recentPast.isEmpty {
                groupBlock(title: "Recent Past (\(recentPast.count))", items: recentPast)
            }
            if !older.isEmpty {
                DisclosureGroup("Older (\(older.count))", isExpanded: $showOlder) {
                    VStack(spacing: 10) {
                        ForEach(older) { eventRow($0) }
                    }
                    .padding(.top, 8)
                }
                .font(.subheadline.weight(.medium))
                .foregroundStyle(PaperTheme.mutedForeground)
            }
            if !archived.isEmpty {
                DisclosureGroup("Archived (\(archived.count))", isExpanded: $showArchived) {
                    VStack(spacing: 10) {
                        ForEach(archived) { eventRow($0) }
                    }
                    .padding(.top, 8)
                }
                .font(.subheadline.weight(.medium))
                .foregroundStyle(PaperTheme.mutedForeground)
            }
        }
    }

    private func groupBlock(title: String, items: [ManagedEventItem]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            EyebrowText(text: title)
            ForEach(items) { eventRow($0) }
        }
    }

    private func eventRow(_ ev: ManagedEventItem) -> some View {
        let st = stats[ev.id]
        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 10) {
                NavigationLink(value: AppRoute.adminManageEvent(id: ev.id)) {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            Text(ev.name)
                                .font(.headline)
                                .foregroundStyle(PaperTheme.foreground)
                                .lineLimit(1)
                            if ev.unpublished == true {
                                PaperBadge(text: "Draft", variant: .outline)
                            }
                            if ev.archived == true {
                                PaperBadge(text: "Archived", variant: .secondary)
                            }
                        }
                        HStack(spacing: 6) {
                            Text("/\(ev.slug)")
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundStyle(PaperTheme.mutedDim)
                            if let d = ev.eventDate {
                                Text("· \(TryDevinFormatters.formatEventDateRange(d, end: ev.eventEndDate))")
                                    .font(.caption)
                                    .foregroundStyle(PaperTheme.mutedDim)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)

                Button {
                    Task { await toggleFavorite(ev) }
                } label: {
                    Image(systemName: ev.favorite == true ? "star.fill" : "star")
                        .foregroundStyle(ev.favorite == true ? PaperTheme.warning : PaperTheme.mutedDim)
                }
                .buttonStyle(.plain)
            }

            if let st {
                HStack(spacing: 8) {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            let stock = TryDevinFormatters.stockStatus(totalCodes: st.totalCodes, remainingCodes: st.remainingCodes)
                            PaperBadge(
                                text: "\(st.remainingCodes)/\(st.totalCodes) left",
                                variant: stock == .empty ? .destructive : (stock == .low ? .warning : .secondary)
                            )
                            if st.pendingRequests > 0 {
                                PaperBadge(text: "\(st.pendingRequests) req", variant: .brand)
                            }
                            if st.flaggedCount > 0 {
                                PaperBadge(text: "\(st.flaggedCount) flagged", variant: .warning)
                            }
                            if st.stripeClaimedCodes > 0 {
                                PaperBadge(text: "\(st.stripeRedeemedCodes)/\(st.stripeClaimedCodes) redeemed", variant: .outline)
                            }
                        }
                    }
                    NavigationLink(value: AppRoute.walkUpAdmin(slug: ev.slug)) {
                        Image(systemName: "person.badge.plus")
                            .font(.caption)
                            .foregroundStyle(PaperTheme.mutedForeground)
                    }
                    .fixedSize()
                }
            }
        }
        .paperCard(padding: 14)
    }

    // MARK: - Data

    private func loadDashboard() async {
        loading = true
        defer { loading = false }

        let fetchedEvents: [ManagedEventItem] = (try? await appState.convex.query("events:listManaged")) ?? []
        events = fetchedEvents
        if fetchedEvents.isEmpty {
            stats = [:]
        } else {
            let ids = fetchedEvents.map { JSONValue.string($0.id) }
            let fetchedStats: [String: DashboardEventStats]? = try? await appState.convex.query(
                "events:dashboardStats",
                args: ["eventIds": .array(ids)]
            )
            stats = fetchedStats ?? [:]
        }
    }

    private func handleSearchChange(_ value: String) async {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard TryDevinFormatters.looksLikeAttendeeQuery(trimmed) else {
            attendeeResult = nil
            return
        }
        searchingAttendee = true
        defer { searchingAttendee = false }
        attendeeResult = try? await appState.convex.query(
            "events:searchByAttendee",
            args: ["query": .string(trimmed)]
        )
    }

    private func toggleFavorite(_ ev: ManagedEventItem) async {
        let next = !(ev.favorite ?? false)
        try? await appState.convex.mutationVoid(
            "favorites:set",
            args: ["eventId": .string(ev.id), "favorite": .bool(next)]
        )
        await loadDashboard()
    }

    private func syncAllRedemptions() async {
        syncingAll = true
        defer { syncingAll = false }
        do {
            let ids = events.map { JSONValue.string($0.id) }
            var totalCodes = 0
            var totalEvents = 0
            let chunkSize = 25
            for start in stride(from: 0, to: ids.count, by: chunkSize) {
                let end = min(start + chunkSize, ids.count)
                let slice = Array(ids[start..<end])
                let res: SyncAllRedemptionsResult = try await appState.convex.mutation(
                    "codes:syncAllStripeRedemptions",
                    args: ["eventIds": .array(slice)]
                )
                totalCodes += res.stripeCodes
                totalEvents += res.eventsStarted
            }
            appState.showToast("Syncing \(totalCodes) codes across \(totalEvents) events", kind: .success)
            await loadDashboard()
        } catch {
            appState.showToast(error.localizedDescription, kind: .error)
        }
    }
}
