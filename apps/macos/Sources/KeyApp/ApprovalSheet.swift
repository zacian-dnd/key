import KeyCore
import SwiftUI

/// A model wants to do something that needs your OK.
struct ApprovalSheet: View {
    @Environment(AppModel.self) private var model
    let request: PermissionRequest
    let pending: Int

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: symbol)
                    .font(.system(size: 28))
                    .foregroundStyle(.tint)
                    .frame(width: 36)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).font(.headline)
                    Text(request.description ?? "The crew needs your permission to continue.")
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            let summary = Format.inputSummary(tool: request.toolName, input: request.input)
            ScrollView {
                Text(summary.isEmpty ? request.input.pretty() : summary)
                    .font(.system(.body, design: .monospaced))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
            }
            .frame(minHeight: 44, maxHeight: 200)
            .fixedSize(horizontal: false, vertical: true)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(.quaternary.opacity(0.6)))

            if pending > 1 {
                Text("\(pending - 1) more waiting after this one.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            HStack {
                Button("Deny", role: .cancel) { answer(.deny) }
                    .keyboardShortcut(.cancelAction)
                Spacer()
                if request.canRemember {
                    Button("Allow for This Session") { answer(.allowAlways) }
                        .help("Don’t ask again for this kind of action until the session ends")
                }
                Button("Allow") { answer(.allow) }
                    .keyboardShortcut(.defaultAction)
            }
        }
        .padding(20)
        .frame(width: 480)
    }

    private var title: String {
        if let t = request.title, !t.isEmpty { return t }
        return "Allow \(ToolRow.displayName(request.toolName))?"
    }

    private var symbol: String {
        switch request.toolName {
        case "Bash", "PowerShell": "terminal"
        case "Write", "Edit", "MultiEdit", "NotebookEdit": "pencil"
        case "WebFetch", "WebSearch": "globe"
        default: request.toolName.hasPrefix("mcp__") ? "puzzlepiece.extension" : "hand.raised"
        }
    }

    private func answer(_ d: PermissionDecision) {
        Task { await model.respond(request, d) }
    }
}
