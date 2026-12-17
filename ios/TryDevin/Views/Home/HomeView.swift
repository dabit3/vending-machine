import SwiftUI

struct HomeView: View {
    @Environment(AppState.self) private var appState

    @State private var myEvents: [HomeEventItem]?
    @State private var starredEvents: [StarredEventItem] = []
    @State private var latestManaged: [LatestManagedItem] = []
    @State private var loadingEvents: Bool = false
    @State private var showAllEvents: Bool = false
    @State private var unverifiedAccount: Bool = false

    private let recentCount = 3

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                heroSection

                if appState.auth.isSignedIn {
                    signedInEventsSection
                } else if appState.auth.authReady {
                    signedOutPreviewCard
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 16)
            .padding(.bottom, 36)
        }
        .background(PaperTheme.background)
        .refreshable {
            await loadData()
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                BrandMarkView()
            }
            ToolbarItem(placement: .topBarTrailing) {
                HStack(spacing: 12) {
                    Button {
                        appState.showQRScanner = true
                    } label: {
                        Image(systemName: "qrcode.viewfinder")
                            .foregroundStyle(PaperTheme.foreground)
                    }
                    .accessibilityLabel("Scan QR or open event link")

                    Button {
                        appState.showProfileSheet = true
                    } label: {
                        if let user = appState.auth.user {
                            ZStack {
                                Circle()
                                    .fill(PaperTheme.primary)
                                    .frame(width: 28, height: 28)
                                Text(user.initials)
                                    .font(.system(size: 11, weight: .semibold))
                                    .foregroundStyle(PaperTheme.primaryForeground)
                            }
                        } else {
                            Image(systemName: "person.circle")
                                .font(.system(size: 20))
                                .foregroundStyle(PaperTheme.foreground)
                        }
                    }
                    .accessibilityLabel("Account and theme")
                }
            }
        }
        .task(id: appState.auth.user?.id) {
            await loadData()
        }
    }

    // MARK: - Hero Section

    private var heroSection: some View {
        VStack(alignment: .leading, spacing: 14) {
            EyebrowText(text: "Devin Event Credit Distribution")

            Text(AppConfig.appName)
                .font(.system(size: 44, weight: .semibold))
                .tracking(-1.3)
                .foregroundStyle(PaperTheme.foreground)

            if !appState.auth.authReady {
                ProgressView()
                    .padding(.vertical, 8)
            } else if appState.auth.isSignedIn {
                Text("Welcome back. You're eligible for the events listed below.")
                    .font(.subheadline)
                    .foregroundStyle(PaperTheme.mutedForeground)

                HStack(spacing: 10) {
                    Button {
                        appState.selectedTab = .myCodes
                    } label: {
                        Label("My codes", systemImage: "ticket")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(OutlinePaperButtonStyle())

                    Button {
                        appState.showQRScanner = true
                    } label: {
                        Label("Scan QR", systemImage: "qrcode.viewfinder")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(BrandButtonStyle())
                }
                .padding(.top, 4)

                Text("Not seeing your event? Contact the event organizer.")
                    .font(.caption)
                    .foregroundStyle(PaperTheme.mutedDim)
            } else {
                Text("Sign in to claim your credits, or scan your event's QR code at the venue.")
                    .font(.subheadline)
                    .foregroundStyle(PaperTheme.mutedForeground)

                VStack(spacing: 10) {
                    Button {
                        appState.showSignInSheet = true
                    } label: {
                        Label("Sign in", systemImage: "person.badge.key")
                    }
                    .buttonStyle(BrandButtonStyle())

                    Button {
                        appState.showQRScanner = true
                    } label: {
                        Label("Scan event QR or enter slug", systemImage: "qrcode.viewfinder")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(OutlinePaperButtonStyle())
                }
                .padding(.top, 4)
            }
        }
        .padding(.top, 8)
    }

    // MARK: - Signed-Out QR Card

    private var signedOutPreviewCard: some View {
        ZStack {
            DotGridBackground()
                .frame(height: 320)

            VStack(spacing: 14) {
                QRCodeView(content: AppConfig.current.appURL.absoluteString, size: 176)
                EyebrowText(text: "Scan to claim")
                Text("Your event's QR code, at the venue")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PaperTheme.foreground)
            }
            .padding(22)
            .background(PaperTheme.card)
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(PaperTheme.border, lineWidth: 1)
            )
        }
        .frame(maxWidth: .infinity)
    }

    // MARK: - Signed-In Event Lists

    @ViewBuilder
    private var signedInEventsSection: some View {
        if loadingEvents && myEvents == nil {
            VStack(spacing: 12) {
                ForEach(0..<3, id: \.self) { _ in
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(PaperTheme.surface)
                        .frame(height: 76)
                }
            }
        } else if unverifiedAccount {
            HStack(spacing: 10) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundStyle(PaperTheme.destructive)
                Text("Your account needs a verified email address to see your events.")
                    .font(.subheadline)
                    .foregroundStyle(PaperTheme.foreground)
            }
            .paperCard()
        } else {
            let pinnedIds = Set(starredEvents.map(\.id))
            let managedUnpinned = latestManaged.filter { !pinnedIds.contains($0.id) }
            let unpinnedAttendee = (myEvents ?? []).filter { !pinnedIds.contains($0.id) }
            let claimedIds = Set((myEvents ?? []).filter(\.claimed).map(\.id))

            if starredEvents.isEmpty && managedUnpinned.isEmpty && unpinnedAttendee.isEmpty {
                VStack(spacing: 10) {
                    Image(systemName: "ticket")
                        .font(.system(size: 28, weight: .light))
                        .foregroundStyle(PaperTheme.mutedForeground)
                    Text("No events yet")
                        .font(.headline)
                        .foregroundStyle(PaperTheme.foreground)
                    Text("Events you're eligible for will show up here. Open the link or scan the QR code from your organizer to get started.")
                        .font(.footnote)
                        .foregroundStyle(PaperTheme.mutedForeground)
                        .multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 36)
                .padding(.horizontal, 20)
                .background(PaperTheme.surface.opacity(0.6))
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .strokeBorder(PaperTheme.borderStrong, style: StrokeStyle(lineWidth: 1, dash: [6, 4]))
                )
            } else {
                VStack(alignment: .leading, spacing: 22) {
                    if !starredEvents.isEmpty {
                        sectionHeader(title: "Starred")
                        VStack(spacing: 10) {
                            ForEach(starredEvents) { event in
                                eventCard(
                                    id: event.id,
                                    name: event.name,
                                    slug: event.slug,
                                    description: event.description,
                                    eventDate: event.eventDate,
                                    eventEndDate: event.eventEndDate,
                                    claimed: claimedIds.contains(event.id),
                                    favorite: true,
                                    manages: event.manages
                                )
                            }
                        }
                    }

                    if !managedUnpinned.isEmpty {
                        HStack {
                            sectionHeader(title: "Latest events you manage")
                            Spacer()
                            Button("All admin events") {
                                appState.selectedTab = .admin
                            }
                            .font(.caption.weight(.medium))
                            .foregroundStyle(PaperTheme.mutedDim)
                        }
                        VStack(spacing: 10) {
                            ForEach(managedUnpinned) { event in
                                eventCard(
                                    id: event.id,
                                    name: event.name,
                                    slug: event.slug,
                                    description: event.description,
                                    eventDate: event.eventDate,
                                    eventEndDate: event.eventEndDate,
                                    claimed: false,
                                    favorite: false,
                                    manages: true
                                )
                            }
                        }
                    }

                    if !unpinnedAttendee.isEmpty {
                        sectionHeader(title: "Your events")
                        let visible = showAllEvents ? unpinnedAttendee : Array(unpinnedAttendee.prefix(recentCount))
                        VStack(spacing: 10) {
                            ForEach(visible) { event in
                                eventCard(
                                    id: event.id,
                                    name: event.name,
                                    slug: event.slug,
                                    description: event.description,
                                    eventDate: event.eventDate,
                                    eventEndDate: event.eventEndDate,
                                    claimed: event.claimed,
                                    favorite: event.favorite ?? false,
                                    manages: false
                                )
                            }
                        }
                        if unpinnedAttendee.count > recentCount {
                            Button(showAllEvents ? "Show fewer" : "View all \(unpinnedAttendee.count) events") {
                                withAnimation { showAllEvents.toggle() }
                            }
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(PaperTheme.mutedForeground)
                            .frame(maxWidth: .infinity)
                            .padding(.top, 4)
                        }
                    }
                }
            }
        }
    }

    private func sectionHeader(title: String) -> some View {
        Text(title)
            .font(.subheadline.weight(.medium))
            .foregroundStyle(PaperTheme.mutedForeground)
            .padding(.horizontal, 2)
    }

    private func eventCard(
        id: String,
        name: String,
        slug: String,
        description: String?,
        eventDate: String?,
        eventEndDate: String?,
        claimed: Bool,
        favorite: Bool,
        manages: Bool
    ) -> some View {
        let isPast = eventDate.map { TryDevinFormatters.daysSinceEventEnded($0, end: eventEndDate) > 0 } ?? false

        return VStack(spacing: 0) {
            HStack(spacing: 10) {
                Button {
                    if manages {
                        appState.homePath.append(AppRoute.adminManageEvent(id: id))
                    } else {
                        appState.homePath.append(AppRoute.eventClaim(slug: slug, preview: false))
                    }
                } label: {
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(name)
                                .font(.headline)
                                .foregroundStyle(PaperTheme.foreground)
                                .lineLimit(1)

                            let metaParts: [String] = [
                                eventDate.map { TryDevinFormatters.formatEventDateRange($0, end: eventEndDate) },
                                description.map { TryDevinFormatters.markdownToPlainText($0) },
                            ].compactMap { $0 }.filter { !$0.isEmpty }

                            if !metaParts.isEmpty {
                                Text(metaParts.joined(separator: " · "))
                                    .font(.caption)
                                    .foregroundStyle(PaperTheme.mutedDim)
                                    .lineLimit(1)
                            }
                        }

                        Spacer(minLength: 4)

                        if manages {
                            PaperBadge(text: "Manage", variant: .outline)
                        } else if claimed {
                            PaperBadge(text: "Claimed", variant: .secondary)
                        } else {
                            Image(systemName: "arrow.up.right")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(PaperTheme.mutedDim)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                Button {
                    Task { await toggleFavorite(eventId: id, newValue: !favorite) }
                } label: {
                    Image(systemName: favorite ? "star.fill" : "star")
                        .font(.system(size: 16))
                        .foregroundStyle(favorite ? PaperTheme.warning : PaperTheme.mutedDim)
                        .padding(6)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(favorite ? "Unstar \(name)" : "Star \(name)")
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 14)

            if manages {
                Divider().overlay(PaperTheme.border)
                Button {
                    appState.homePath.append(AppRoute.walkUpAdmin(slug: slug))
                } label: {
                    HStack {
                        Label("Walk-up claim", systemImage: "person.badge.plus")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(PaperTheme.mutedForeground)
                        Spacer()
                        Image(systemName: "arrow.up.right")
                            .font(.caption2)
                            .foregroundStyle(PaperTheme.mutedDim)
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .background(PaperTheme.card)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(PaperTheme.border, lineWidth: 1)
        )
        .opacity(isPast ? 0.72 : 1.0)
    }

    // MARK: - Data Loading

    private func loadData() async {
        guard appState.auth.isSignedIn else {
            myEvents = nil
            starredEvents = []
            latestManaged = []
            unverifiedAccount = false
            return
        }
        loadingEvents = true
        defer { loadingEvents = false }

        async let mineTask: [HomeEventItem]? = try? appState.convex.query("events:mine")
        async let starredTask: [StarredEventItem]? = try? appState.convex.query("favorites:mine")
        async let managedTask: [LatestManagedItem]? = try? appState.convex.query("events:latestManaged")

        let (mine, starred, managed) = await (mineTask, starredTask, managedTask)
        if mine == nil && appState.auth.user?.emailVerified == false {
            unverifiedAccount = true
        } else {
            unverifiedAccount = false
        }
        myEvents = mine ?? []
        starredEvents = starred ?? []
        latestManaged = managed ?? []
    }

    private func toggleFavorite(eventId: String, newValue: Bool) async {
        do {
            try await appState.convex.mutationVoid(
                "favorites:set",
                args: ["eventId": .string(eventId), "favorite": .bool(newValue)]
            )
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            await loadData()
        } catch {
            appState.showToast(error.localizedDescription, kind: .error)
        }
    }
}
