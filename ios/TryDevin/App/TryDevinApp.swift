import SwiftUI

@main
struct TryDevinApp: App {
    @State private var appState = AppState()

    var body: some Scene {
        WindowGroup {
            RootTabView()
                .environment(appState)
                .preferredColorScheme(appState.themePreference.colorScheme)
                .tint(PaperTheme.brand)
                .task {
                    await appState.bootstrap()
                }
                .onOpenURL { url in
                    if let link = DeepLink.parse(url: url) {
                        appState.handleDeepLink(link)
                    }
                }
        }
    }
}
