import SwiftUI
import UIKit

/// Exact port of TryDevin's "Paper" monochromatic light/dark design system (`app/globals.css`).
enum PaperTheme {
    static let background = adaptive(light: 0xFAFAFA, dark: 0x121212)
    static let card = adaptive(light: 0xFFFFFF, dark: 0x161616)
    static let surface = adaptive(light: 0xF1F1F1, dark: 0x1A1A1A)
    static let surfaceHover = adaptive(light: 0xE8E8E8, dark: 0x303030)
    static let border = adaptive(light: 0xDCDCDC, dark: 0x333333)
    static let borderStrong = adaptive(light: 0xB8B8B8, dark: 0x4A4A4A)
    static let foreground = adaptive(light: 0x202020, dark: 0xF2F2F2)
    static let mutedForeground = adaptive(light: 0x5E5E5E, dark: 0x9B9B9B)
    static let mutedDim = adaptive(light: 0x666666, dark: 0x9B9B9B)
    static let primary = adaptive(light: 0x202020, dark: 0xF2F2F2)
    static let primaryForeground = adaptive(light: 0xF2F2F2, dark: 0x121212)
    static let secondary = adaptive(light: 0xEEEEEE, dark: 0x262626)

    /// Brand blue is reserved for primary claim actions and active accents.
    static let brand = Color(hex: 0x467BF7)
    static let brandHover = Color(hex: 0x628FF9)
    static let brandForeground = Color(hex: 0x121212)
    static let link = adaptive(light: 0x2D60CF, dark: 0x467BF7)

    static let destructive = adaptive(light: 0xDC2626, dark: 0xEF4444)
    static let warning = adaptive(light: 0xB45309, dark: 0xFBBF24)
    static let success = adaptive(light: 0x15803D, dark: 0x4ADE80)

    static func adaptive(light: UInt32, dark: UInt32) -> Color {
        Color(UIColor { traits in
            traits.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light)
        })
    }
}

extension Color {
    init(hex: UInt32, alpha: Double = 1.0) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255.0,
            green: Double((hex >> 8) & 0xFF) / 255.0,
            blue: Double(hex & 0xFF) / 255.0,
            opacity: alpha
        )
    }
}

extension UIColor {
    convenience init(hex: UInt32, alpha: CGFloat = 1.0) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255.0,
            green: CGFloat((hex >> 8) & 0xFF) / 255.0,
            blue: CGFloat(hex & 0xFF) / 255.0,
            alpha: alpha
        )
    }
}

// MARK: - Layout Tokens

enum PaperLayout {
    static let screenPadding: CGFloat = 20
    static let sectionSpacing: CGFloat = 24
    static let cardPadding: CGFloat = 18
    static let cardRadius: CGFloat = 14
    static let controlRadius: CGFloat = 11
    static let compactControlRadius: CGFloat = 9
    static let controlHeight: CGFloat = 46
    static let compactControlHeight: CGFloat = 36
}

// MARK: - Typography & View Modifiers

struct EyebrowText: View {
    let text: String
    var color: Color = PaperTheme.mutedForeground

    var body: some View {
        Text(text.uppercased())
            .font(.system(size: 11, weight: .semibold, design: .monospaced))
            .tracking(1.4)
            .foregroundStyle(color)
    }
}

struct PaperCardModifier: ViewModifier {
    @Environment(\.colorScheme) private var colorScheme
    var padding: CGFloat = PaperLayout.cardPadding
    var cornerRadius: CGFloat = PaperLayout.cardRadius
    var background: Color = PaperTheme.card

    func body(content: Content) -> some View {
        content
            .padding(padding)
            .background(background)
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(PaperTheme.border, lineWidth: colorScheme == .dark ? 0.75 : 1)
            )
            .shadow(
                color: colorScheme == .light ? Color(hex: 0x22211E, alpha: 0.045) : .clear,
                radius: 8,
                x: 0,
                y: 2
            )
    }
}

extension View {
    func paperCard(
        padding: CGFloat = PaperLayout.cardPadding,
        cornerRadius: CGFloat = PaperLayout.cardRadius,
        background: Color = PaperTheme.card
    ) -> some View {
        modifier(PaperCardModifier(padding: padding, cornerRadius: cornerRadius, background: background))
    }
}

// MARK: - Button Styles

struct BrandButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    var compact: Bool = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: compact ? 13 : 15, weight: .semibold))
            .foregroundStyle(PaperTheme.brandForeground)
            .frame(maxWidth: compact ? nil : .infinity, minHeight: compact ? PaperLayout.compactControlHeight : PaperLayout.controlHeight)
            .padding(.horizontal, compact ? 14 : 18)
            .background(configuration.isPressed ? PaperTheme.brandHover : PaperTheme.brand)
            .clipShape(RoundedRectangle(cornerRadius: compact ? PaperLayout.compactControlRadius : PaperLayout.controlRadius, style: .continuous))
            .opacity(isEnabled ? 1.0 : 0.5)
            .scaleEffect(configuration.isPressed ? 0.985 : 1.0)
            .animation(.easeOut(duration: 0.14), value: configuration.isPressed)
    }
}

struct PrimaryPaperButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(PaperTheme.primaryForeground)
            .frame(maxWidth: .infinity, minHeight: PaperLayout.controlHeight)
            .padding(.horizontal, 18)
            .background(PaperTheme.primary)
            .clipShape(RoundedRectangle(cornerRadius: PaperLayout.controlRadius, style: .continuous))
            .opacity(isEnabled ? (configuration.isPressed ? 0.85 : 1.0) : 0.45)
            .scaleEffect(configuration.isPressed ? 0.985 : 1.0)
            .animation(.easeOut(duration: 0.14), value: configuration.isPressed)
    }
}

struct OutlinePaperButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    var compact: Bool = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: compact ? 13 : 15, weight: .semibold))
            .foregroundStyle(PaperTheme.foreground)
            .frame(minHeight: compact ? PaperLayout.compactControlHeight : PaperLayout.controlHeight)
            .padding(.horizontal, compact ? 13 : 16)
            .background(configuration.isPressed ? PaperTheme.surfaceHover : PaperTheme.card)
            .clipShape(RoundedRectangle(cornerRadius: compact ? PaperLayout.compactControlRadius : PaperLayout.controlRadius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: compact ? PaperLayout.compactControlRadius : PaperLayout.controlRadius, style: .continuous)
                    .strokeBorder(PaperTheme.borderStrong, lineWidth: 1)
            )
            .opacity(isEnabled ? 1.0 : 0.45)
    }
}

// MARK: - Badges

struct PaperBadge: View {
    enum Variant {
        case outline, secondary, solid, warning, destructive, brand
    }

    let text: String
    var variant: Variant = .secondary
    var mono: Bool = false

    var body: some View {
        Text(text)
            .font(mono ? .system(size: 11, weight: .semibold, design: .monospaced) : .system(size: 11, weight: .semibold))
            .monospacedDigit()
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
            .padding(.horizontal, 9)
            .padding(.vertical, 4)
            .foregroundStyle(foregroundColor)
            .background(backgroundColor)
            .clipShape(Capsule())
            .overlay(
                Capsule()
                    .strokeBorder(borderColor, lineWidth: variant == .outline || variant == .warning ? 1 : 0)
            )
    }

    private var foregroundColor: Color {
        switch variant {
        case .outline: PaperTheme.foreground
        case .secondary: PaperTheme.foreground
        case .solid: PaperTheme.primaryForeground
        case .warning: PaperTheme.warning
        case .destructive: .white
        case .brand: PaperTheme.brandForeground
        }
    }

    private var backgroundColor: Color {
        switch variant {
        case .outline: .clear
        case .secondary: PaperTheme.secondary
        case .solid: PaperTheme.primary
        case .warning: PaperTheme.warning.opacity(0.12)
        case .destructive: PaperTheme.destructive
        case .brand: PaperTheme.brand
        }
    }

    private var borderColor: Color {
        switch variant {
        case .outline: PaperTheme.borderStrong
        case .warning: PaperTheme.warning.opacity(0.4)
        default: .clear
        }
    }
}

// MARK: - Paper Segmented & Tab Controls

/// Equal-width Paper segmented control for 2-3 options (replaces cramped native segmented pickers).
struct PaperSegmentedControl<Option: Hashable>: View {
    @Environment(\.colorScheme) private var colorScheme
    let options: [Option]
    @Binding var selection: Option
    let label: (Option) -> String
    var icon: ((Option) -> String)? = nil

    var body: some View {
        HStack(spacing: 4) {
            ForEach(options, id: \.self) { option in
                let isSelected = selection == option
                Button {
                    withAnimation(.easeInOut(duration: 0.18)) {
                        selection = option
                    }
                } label: {
                    HStack(spacing: 5) {
                        if let iconName = icon?(option) {
                            Image(systemName: iconName)
                                .font(.system(size: 12, weight: .semibold))
                        }
                        Text(label(option))
                            .font(.system(size: 13, weight: isSelected ? .semibold : .medium))
                            .lineLimit(1)
                            .minimumScaleFactor(0.85)
                    }
                    .foregroundStyle(isSelected ? PaperTheme.foreground : PaperTheme.mutedForeground)
                    .frame(maxWidth: .infinity)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 9)
                    .background(isSelected ? PaperTheme.card : .clear)
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .strokeBorder(isSelected ? PaperTheme.border : .clear, lineWidth: 0.75)
                    )
                    .shadow(
                        color: isSelected && colorScheme == .light ? Color(hex: 0x22211E, alpha: 0.06) : .clear,
                        radius: 3,
                        x: 0,
                        y: 1
                    )
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isSelected ? .isSelected : [])
            }
        }
        .padding(4)
        .background(PaperTheme.surface)
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .strokeBorder(PaperTheme.border.opacity(0.85), lineWidth: 0.75)
        )
    }
}

/// Horizontally scrollable Paper tab strip with generous, uniform per-tab padding (ideal for 4-5+ sections).
struct PaperTabStrip<Option: Hashable>: View {
    @Environment(\.colorScheme) private var colorScheme
    let options: [Option]
    @Binding var selection: Option
    let label: (Option) -> String

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 2) {
                ForEach(options, id: \.self) { option in
                    let isSelected = selection == option
                    Button {
                        withAnimation(.easeInOut(duration: 0.18)) {
                            selection = option
                        }
                    } label: {
                        Text(label(option))
                            .font(.system(size: 13, weight: isSelected ? .semibold : .medium))
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                            .foregroundStyle(isSelected ? PaperTheme.foreground : PaperTheme.mutedForeground)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 8)
                            .background(isSelected ? PaperTheme.card : .clear)
                            .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 9, style: .continuous)
                                    .strokeBorder(isSelected ? PaperTheme.border : .clear, lineWidth: 0.75)
                            )
                            .shadow(
                                color: isSelected && colorScheme == .light ? Color(hex: 0x22211E, alpha: 0.06) : .clear,
                                radius: 3,
                                x: 0,
                                y: 1
                            )
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                }
            }
            .padding(4)
        }
        .background(PaperTheme.surface)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(PaperTheme.border.opacity(0.85), lineWidth: 0.75)
        )
    }
}

/// Consistent Paper text-field container styling.
struct PaperInputModifier: ViewModifier {
    func body(content: Content) -> some View {
        content
            .font(.subheadline)
            .foregroundStyle(PaperTheme.foreground)
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .background(PaperTheme.card)
            .clipShape(RoundedRectangle(cornerRadius: PaperLayout.controlRadius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: PaperLayout.controlRadius, style: .continuous)
                    .strokeBorder(PaperTheme.borderStrong, lineWidth: 1)
            )
    }
}

extension View {
    func paperInput() -> some View {
        modifier(PaperInputModifier())
    }
}

// MARK: - Dot Grid Backdrop & Scalloped Receipt Edge

struct DotGridBackground: View {
    var spacing: CGFloat = 24
    var dotRadius: CGFloat = 1.0

    var body: some View {
        Canvas { context, size in
            let cols = Int(size.width / spacing) + 1
            let rows = Int(size.height / spacing) + 1
            for r in 0..<rows {
                for c in 0..<cols {
                    let pt = CGPoint(x: CGFloat(c) * spacing, y: CGFloat(r) * spacing)
                    let rect = CGRect(
                        x: pt.x - dotRadius,
                        y: pt.y - dotRadius,
                        width: dotRadius * 2,
                        height: dotRadius * 2
                    )
                    context.fill(Path(ellipseIn: rect), with: .color(PaperTheme.border.opacity(0.75)))
                }
            }
        }
        .mask(
            RadialGradient(
                gradient: Gradient(colors: [.black, .black.opacity(0.4), .clear]),
                center: .center,
                startRadius: 20,
                endRadius: 260
            )
        )
        .allowsHitTesting(false)
    }
}

/// Scalloped receipt tear-off bottom edge matching `.receipt-edge` in `globals.css`.
struct ScallopedReceiptShape: Shape {
    var cornerRadius: CGFloat = 14
    var scallopRadius: CGFloat = 5
    var scallopSpacing: CGFloat = 16

    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX, y: rect.minY + cornerRadius))
        path.addArc(
            center: CGPoint(x: rect.minX + cornerRadius, y: rect.minY + cornerRadius),
            radius: cornerRadius,
            startAngle: .degrees(180),
            endAngle: .degrees(270),
            clockwise: false
        )
        path.addLine(to: CGPoint(x: rect.maxX - cornerRadius, y: rect.minY))
        path.addArc(
            center: CGPoint(x: rect.maxX - cornerRadius, y: rect.minY + cornerRadius),
            radius: cornerRadius,
            startAngle: .degrees(270),
            endAngle: .degrees(0),
            clockwise: false
        )
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))

        let count = max(1, Int(rect.width / scallopSpacing))
        let step = rect.width / CGFloat(count)
        for i in stride(from: count - 1, through: 0, by: -1) {
            let rightX = rect.minX + CGFloat(i + 1) * step
            let centerX = rect.minX + (CGFloat(i) + 0.5) * step
            let leftX = rect.minX + CGFloat(i) * step
            let r = min(scallopRadius, step * 0.35)
            path.addLine(to: CGPoint(x: centerX + r, y: rect.maxY))
            path.addArc(
                center: CGPoint(x: centerX, y: rect.maxY),
                radius: r,
                startAngle: .degrees(0),
                endAngle: .degrees(180),
                clockwise: true
            )
            path.addLine(to: CGPoint(x: leftX, y: rect.maxY))
            _ = rightX
        }

        path.closeSubpath()
        return path
    }
}
