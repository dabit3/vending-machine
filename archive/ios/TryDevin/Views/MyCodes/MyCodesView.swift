import SwiftUI

struct MyCodesView: View {
    @Environment(AppState.self) private var appState

    @State private var codes: [MyCodeItem]?
    @State private var loading: Bool = false
    @State private var showingOfflineCopy: Bool = false
    @State private var offlineSavedAt: Date?
    @State private var copiedId: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("My codes")
                        .font(.system(size: 32, weight: .bold))
                        .tracking(-0.7)
                        .foregroundStyle(PaperTheme.foreground)
                    Text("All the credit codes you've claimed across events.")
                        .font(.subheadline)
                        .lineSpacing(2)
                        .foregroundStyle(PaperTheme.mutedForeground)
                }
                .padding(.top, 6)

                if showingOfflineCopy, let savedAt = offlineSavedAt {
                    HStack(spacing: 8) {
                        Image(systemName: "wifi.slash")
                            .foregroundStyle(PaperTheme.warning)
                        Text("Showing offline copy saved \(savedAt.formatted(.relative(presentation: .named))).")
                            .font(.caption)
                            .foregroundStyle(PaperTheme.mutedForeground)
                    }
                    .paperCard(padding: 12, cornerRadius: 10, background: PaperTheme.surface)
                }

                if !appState.auth.authReady {
                    skeletonList
                } else if !appState.auth.isSignedIn {
                    signedOutCard
                } else if loading && codes == nil {
                    skeletonList
                } else if let codes, codes.isEmpty {
                    emptyView
                } else if let codes {
                    LazyVStack(spacing: 14) {
                        ForEach(codes) { item in
                            codeCard(item)
                        }
                    }
                }
            }
            .padding(.horizontal, PaperLayout.screenPadding)
            .padding(.top, 16)
            .padding(.bottom, 36)
        }
        .background(PaperTheme.background)
        .refreshable {
            await loadCodes()
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    appState.selectedTab = .guide
                } label: {
                    Label("Guide", systemImage: "arrow.right.circle")
                        .font(.subheadline)
                }
            }
        }
        .task(id: appState.auth.user?.id) {
            await loadCodes()
        }
    }

    private var signedOutCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Sign in to see your codes")
                .font(.headline)
                .foregroundStyle(PaperTheme.foreground)
            Text("Codes are tied to your verified email address or X account.")
                .font(.subheadline)
                .foregroundStyle(PaperTheme.mutedForeground)
            Button {
                appState.showSignInSheet = true
            } label: {
                Label("Sign in", systemImage: "person.badge.key")
            }
            .buttonStyle(BrandButtonStyle())
        }
        .paperCard()
    }

    private var emptyView: some View {
        VStack(spacing: 10) {
            Image(systemName: "ticket")
                .font(.system(size: 30, weight: .light))
                .foregroundStyle(PaperTheme.mutedForeground)
            Text("No codes yet")
                .font(.headline)
                .foregroundStyle(PaperTheme.foreground)
            Text("Codes you claim will appear here and are cached automatically for offline access.")
                .font(.footnote)
                .foregroundStyle(PaperTheme.mutedForeground)
                .multilineTextAlignment(.center)
            Button("See your events") {
                appState.selectedTab = .home
            }
            .buttonStyle(OutlinePaperButtonStyle(compact: true))
            .padding(.top, 4)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 40)
        .padding(.horizontal, 20)
        .background(PaperTheme.surface.opacity(0.6))
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(PaperTheme.borderStrong, style: StrokeStyle(lineWidth: 1, dash: [6, 4]))
        )
    }

    private var skeletonList: some View {
        VStack(spacing: 12) {
            ForEach(0..<3, id: \.self) { _ in
                RoundedRectangle(cornerRadius: 14)
                    .fill(PaperTheme.surface)
                    .frame(height: 150)
            }
        }
    }

    private func codeCard(_ item: MyCodeItem) -> some View {
        let expiry = TryDevinFormatters.codeExpiry(item.expiresAt)
        let valueSummary = item.event?.creditAmount.map {
            TryDevinFormatters.codeValueSummary($0, terms: item.terms)
        }

        return VStack(alignment: .leading, spacing: 12) {
            if let event = item.event {
                Button {
                    appState.myCodesPath.append(AppRoute.eventClaim(slug: event.slug, preview: false))
                } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(event.name)
                                .font(.headline)
                                .foregroundStyle(PaperTheme.foreground)
                                .multilineTextAlignment(.leading)
                            if let date = event.eventDate {
                                Text(TryDevinFormatters.formatEventDateRange(date, end: event.eventEndDate))
                                    .font(.caption)
                                    .foregroundStyle(PaperTheme.mutedDim)
                            }
                        }
                        Spacer()
                        Image(systemName: "arrow.up.right")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(PaperTheme.mutedDim)
                    }
                }
                .buttonStyle(.plain)
            } else {
                Text("Unknown event")
                    .font(.headline)
                    .foregroundStyle(PaperTheme.foreground)
            }

            if let valueSummary {
                VStack(alignment: .leading, spacing: 2) {
                    Text(valueSummary.headline)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(PaperTheme.foreground)
                    if let detail = valueSummary.detail {
                        Text(detail)
                            .font(.caption)
                            .foregroundStyle(PaperTheme.mutedForeground)
                    }
                }
            }

            if let type = item.codeType, !type.isEmpty {
                PaperBadge(text: type, variant: .secondary)
            }

            Text(item.code)
                .font(.system(size: 19, weight: .semibold, design: .monospaced))
                .tracking(0.6)
                .foregroundStyle(PaperTheme.foreground)
                .lineLimit(1)
                .minimumScaleFactor(0.65)
                .textSelection(.enabled)
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(PaperTheme.surface)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(PaperTheme.border.opacity(0.75), lineWidth: 0.75)
                )

            if let expiry {
                Text(expiry.label)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(expiry.expired ? PaperTheme.destructive : PaperTheme.mutedForeground)
            }

            HStack(spacing: 10) {
                let shareText = TryDevinFormatters.formatShareCodeText(
                    eventName: item.event?.name ?? AppConfig.appName,
                    eventSlug: item.event?.slug,
                    codes: [
                        ClaimedCode(
                            code: item.code,
                            codeType: item.codeType,
                            creditAmount: item.event?.creditAmount,
                            terms: item.terms,
                            expiresAt: item.expiresAt
                        )
                    ]
                )
                ShareLink(item: shareText) {
                    Label("Share", systemImage: "square.and.arrow.up")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(OutlinePaperButtonStyle(compact: true))

                Button {
                    UIPasteboard.general.string = item.code
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    copiedId = item.id
                    appState.showToast("Code copied to clipboard", kind: .success)
                    Task {
                        try? await Task.sleep(for: .seconds(2))
                        if copiedId == item.id { copiedId = nil }
                    }
                } label: {
                    Label(copiedId == item.id ? "Copied" : "Copy", systemImage: copiedId == item.id ? "checkmark" : "doc.on.doc")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(OutlinePaperButtonStyle(compact: true))
            }
        }
        .paperCard()
    }

    private func loadCodes() async {
        guard let userId = appState.auth.user?.id else {
            codes = nil
            showingOfflineCopy = false
            return
        }
        loading = true
        defer { loading = false }

        // Require a valid Clerk-issued Convex token before querying so an offline
        // cached session never fetches an anonymous empty list and overwrites saved codes.
        guard await appState.auth.getConvexToken() != nil else {
            if let snapshot = appState.offlineStore.load(forUserId: userId) {
                codes = snapshot.codes
                showingOfflineCopy = true
                offlineSavedAt = snapshot.savedAt
            }
            return
        }

        do {
            let fetched: [MyCodeItem]? = try await appState.convex.query("codes:mine")
            let list = fetched ?? []
            codes = list
            showingOfflineCopy = false
            offlineSavedAt = nil
            appState.offlineStore.save(codes: list, forUserId: userId)
        } catch {
            if let snapshot = appState.offlineStore.load(forUserId: userId) {
                codes = snapshot.codes
                showingOfflineCopy = true
                offlineSavedAt = snapshot.savedAt
            } else {
                appState.showToast(error.localizedDescription, kind: .error)
            }
        }
    }
}
