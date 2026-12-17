import SwiftUI

struct BrandMarkView: View {
    var showWordmark: Bool = true

    var body: some View {
        HStack(spacing: 8) {
            ZStack {
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(PaperTheme.primary)
                    .frame(width: 24, height: 24)
                Image(systemName: "ticket.fill")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(PaperTheme.primaryForeground)
            }
            if showWordmark {
                Text(AppConfig.appName)
                    .font(.system(size: 16, weight: .semibold))
                    .tracking(-0.3)
                    .foregroundStyle(PaperTheme.foreground)
                    .lineLimit(1)
                    .fixedSize()
            }
        }
        .fixedSize()
    }
}

/// Top-left toolbar brand mark without the iOS 26+ Liquid Glass button capsule.
struct BrandToolbarItem: ToolbarContent {
    var body: some ToolbarContent {
        if #available(iOS 26.0, *) {
            ToolbarItem(placement: .topBarLeading) {
                BrandMarkView()
                    .padding(.horizontal, 4)
            }
            .sharedBackgroundVisibility(.hidden)
        } else {
            ToolbarItem(placement: .topBarLeading) {
                BrandMarkView()
            }
        }
    }
}
