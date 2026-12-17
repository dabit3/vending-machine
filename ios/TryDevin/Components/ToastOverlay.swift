import SwiftUI

struct ToastOverlay: View {
    let toast: ToastMessage?

    var body: some View {
        VStack {
            Spacer()
            if let toast {
                HStack(spacing: 10) {
                    Image(systemName: iconName(for: toast.kind))
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(iconColor(for: toast.kind))
                    Text(toast.text)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(PaperTheme.foreground)
                        .lineLimit(2)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .background(PaperTheme.card)
                .clipShape(Capsule())
                .overlay(
                    Capsule().strokeBorder(PaperTheme.borderStrong, lineWidth: 1)
                )
                .shadow(color: .black.opacity(0.12), radius: 12, y: 4)
                .padding(.horizontal, 20)
                .padding(.bottom, 76)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .allowsHitTesting(false)
    }

    private func iconName(for kind: ToastMessage.Kind) -> String {
        switch kind {
        case .success: "checkmark.circle.fill"
        case .error: "exclamationmark.triangle.fill"
        case .info: "info.circle.fill"
        }
    }

    private func iconColor(for kind: ToastMessage.Kind) -> Color {
        switch kind {
        case .success: PaperTheme.success
        case .error: PaperTheme.destructive
        case .info: PaperTheme.brand
        }
    }
}
