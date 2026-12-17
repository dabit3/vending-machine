import SwiftUI

/// Renders admin-authored Markdown (links, emphasis, bare URLs, paragraphs, lists) safely.
struct MarkdownTextView: View {
    let text: String
    var font: Font = .subheadline
    var color: Color = PaperTheme.mutedForeground

    var body: some View {
        let blocks = text.components(separatedBy: "\n\n").filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                let lines = block.components(separatedBy: "\n")
                VStack(alignment: .leading, spacing: 5) {
                    ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                        renderedLine(line)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func renderedLine(_ raw: String) -> some View {
        let leadingSpaces = raw.prefix(while: { $0 == " " }).count
        let trimmed = raw.trimmingCharacters(in: .whitespaces)
        if let attributed = try? AttributedString(
            markdown: linkifyBareURLs(trimmed),
            options: AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        ) {
            Text(attributed)
                .font(font)
                .lineSpacing(3.5)
                .foregroundStyle(color)
                .tint(PaperTheme.link)
                .padding(.leading, leadingSpaces >= 2 ? 16 : 0)
                .fixedSize(horizontal: false, vertical: true)
        } else {
            Text(trimmed)
                .font(font)
                .lineSpacing(3.5)
                .foregroundStyle(color)
                .padding(.leading, leadingSpaces >= 2 ? 16 : 0)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func linkifyBareURLs(_ line: String) -> String {
        // Avoid double-wrapping markdown links `[text](url)`
        guard !line.contains("](") else { return line }
        return line.replacingOccurrences(
            of: #"(https?://[^\s\)\],]+)"#,
            with: "[$1]($1)",
            options: .regularExpression
        )
    }
}

struct ClaimInstructionsView: View {
    let rawInstructions: String

    var body: some View {
        let resolved = TryDevinFormatters.resolveClaimInstructions(rawInstructions)
        MarkdownTextView(text: resolved, font: .subheadline, color: PaperTheme.foreground.opacity(0.88))
            .paperCard(padding: 16, cornerRadius: 12, background: PaperTheme.card)
    }
}
