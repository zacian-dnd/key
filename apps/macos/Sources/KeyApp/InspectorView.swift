import KeyCore
import SwiftUI

/// The inspector: what the mission changed, and its checkpoints.
struct InspectorView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        VStack(spacing: 0) {
            Picker("Inspector", selection: $model.inspectorTab) {
                ForEach(InspectorTab.allCases) { tab in
                    Text(tab.title).tag(tab)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            Divider()
            switch model.inspectorTab {
            case .changes:
                ChangesPane()
            case .checkpoints:
                CheckpointsPane()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .task(id: model.diffKey) { await model.loadDiff() }
    }
}

// MARK: - Changes

private struct ChangesPane: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            if model.isReplaying {
                ContentUnavailableView("No Changes in Replays", systemImage: "play.rectangle",
                                       description: Text("A replay shows what the crew did. Its changes were applied or discarded when the mission ended."))
            } else if let mission = model.live.mission {
                VStack(alignment: .leading, spacing: 0) {
                    ChangesHeader(mission: mission)
                    Divider()
                    if model.diffIsCurrent, let diff = model.diff {
                        if diff.files.isEmpty {
                            ContentUnavailableView("No Changes", systemImage: "doc.text.magnifyingglass",
                                                   description: Text(model.selectedCheckpoint == nil ? "The crew hasn’t changed any files yet." : "This checkpoint didn’t change any files."))
                        } else {
                            FileList(diff: diff)
                            Divider()
                            if let file = diff.file(model.selectedFile) {
                                FileDiffView(file: file, truncated: diff.truncated)
                            } else {
                                Spacer()
                            }
                        }
                    } else if model.diffFailed {
                        ContentUnavailableView("Changes Unavailable", systemImage: "doc.text.magnifyingglass",
                                               description: Text("KEY couldn’t read this mission’s changes."))
                    } else {
                        ProgressView()
                            .controlSize(.small)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
                .id(model.selectedCheckpoint ?? "all")
                .transition(.opacity)
            } else {
                ContentUnavailableView("No Changes Yet", systemImage: "doc.text.magnifyingglass",
                                       description: Text(noMissionText))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .animation(Motion.crossFade, value: model.selectedCheckpoint)
    }

    private var noMissionText: String {
        if model.activeProject?.mission.checkpoints ?? true {
            return "Each mission works on its own branch with checkpoints. Its changes show here, ready to review before anything reaches your project."
        }
        return "Checkpoints are off for this project, so the crew edits your files directly. Turn them on in Settings to review changes here first."
    }
}

private struct ChangesHeader: View {
    @Environment(AppModel.self) private var model
    let mission: MissionInfo

    var body: some View {
        let checkpoint = model.selectedCheckpointInfo
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(checkpoint?.message ?? "All Changes")
                    .font(.headline)
                    .lineLimit(2)
                Spacer(minLength: 8)
                if model.selectedCheckpoint != nil {
                    Button("All Changes") { model.selectedCheckpoint = nil }
                        .buttonStyle(.link)
                        .font(.callout)
                        .help("Show everything the mission changed")
                }
            }
            Text(detail(checkpoint))
                .font(.callout)
                .foregroundStyle(.secondary)
                .monospacedDigit()
            if let note = statusNote {
                Text(note.text)
                    .font(.callout)
                    .foregroundStyle(note.problem ? AnyShapeStyle(Color.orange) : AnyShapeStyle(.secondary))
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let checkpoint, model.canDiscard {
                Button("Restore to Here…") { model.restoreTarget = checkpoint }
                    .controlSize(.small)
                    .padding(.top, 2)
                    .help("Go back to this checkpoint")
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// "3 files · +42 −7", then who and when for a checkpoint.
    private func detail(_ checkpoint: Checkpoint?) -> String {
        var bits: [String] = []
        if model.diffIsCurrent, let d = model.diff {
            bits.append("\(d.files.count) file\(d.files.count == 1 ? "" : "s") · +\(d.additions) −\(d.deletions)")
        }
        if let checkpoint {
            bits.append("\(checkpoint.timeText) · \(checkpoint.authorName)")
        } else {
            bits.append(mission.status.title)
        }
        return bits.joined(separator: " · ")
    }

    private var statusNote: (text: String, problem: Bool)? {
        switch mission.status {
        case .conflict:
            return (mission.message ?? "These changes conflict with your project. Resolve them, then apply again.", true)
        case .rejected:
            return ("Changes requested" + (mission.review.map { " by \($0.reviewer)" } ?? "") + ".", true)
        case .applied, .discarded:
            if let m = mission.message { return (m, false) }
            return nil
        case .active, .pending:
            if let r = mission.review, r.approved { return ("Review approved by \(r.reviewer).", false) }
            if model.diffIsCurrent, model.diff?.truncated == true { return ("Very large: only the start of the diff is shown.", false) }
            return nil
        }
    }
}

private struct FileList: View {
    @Environment(AppModel.self) private var model
    let diff: UnifiedDiff

    var body: some View {
        @Bindable var model = model
        List(diff.files, selection: $model.selectedFile) { file in
            FileRow(file: file)
        }
        .listStyle(.plain)
        .frame(height: min(CGFloat(diff.files.count) * 26 + 12, 200))
    }
}

private struct FileRow: View {
    let file: UnifiedDiff.File

    var body: some View {
        HStack(spacing: 8) {
            Text(file.status.letter)
                .foregroundStyle(.secondary)
                .frame(width: 12)
            Text(file.path)
                .font(.callout.monospaced())
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer(minLength: 4)
            if file.additions > 0 {
                Text("+\(file.additions)").foregroundStyle(.green)
            }
            if file.deletions > 0 {
                Text("−\(file.deletions)").foregroundStyle(.red)
            }
        }
        .font(.caption.monospaced())
        .help(file.oldPath.map { "\($0) → \(file.path)" } ?? file.path)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("\(file.status.title): \(file.path), \(file.additions) added, \(file.deletions) removed"))
    }
}

/// One file's unified diff: monospaced, added lines on green, removed on red.
private struct FileDiffView: View {
    let file: UnifiedDiff.File
    let truncated: Bool

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(Array(file.notes.enumerated()), id: \.offset) { _, note in
                    Text(note)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                }
                if file.hunks.isEmpty && file.notes.isEmpty {
                    Text(noContentText)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .padding(10)
                }
                ForEach(file.hunks) { hunk in
                    Text(hunk.header)
                        .font(.caption.monospaced())
                        .foregroundStyle(.tertiary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .padding(.horizontal, 10)
                        .padding(.top, 8)
                        .padding(.bottom, 2)
                        .accessibilityHidden(true)
                    ForEach(hunk.lines) { line in
                        DiffLineView(line: line)
                    }
                }
                if truncated {
                    Text("The diff was cut short here.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .padding(10)
                }
            }
            .padding(.vertical, 6)
            .textSelection(.enabled)
        }
    }
}

private extension FileDiffView {
    var noContentText: String {
        if file.status == .renamed, let old = file.oldPath { return "Renamed from \(old). No content changes." }
        return "No content changes."
    }
}

private struct DiffLineView: View {
    let line: UnifiedDiff.Line

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(number)
                .foregroundStyle(.tertiary)
                .frame(width: 34, alignment: .trailing)
                .accessibilityHidden(true)
            Text(sign + line.text)
                .foregroundStyle(line.kind == .note ? AnyShapeStyle(.secondary) : AnyShapeStyle(.primary))
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.callout.monospaced())
        .padding(.horizontal, 6)
        .padding(.vertical, 1)
        .background(tint)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(spoken))
    }

    private var number: String {
        (line.newNumber ?? line.oldNumber).map { String($0) } ?? ""
    }

    private var sign: String {
        switch line.kind {
        case .add: "+"
        case .del: "-"
        case .context: " "
        case .note: ""
        }
    }

    private var tint: Color {
        switch line.kind {
        case .add: Color.green.opacity(0.12)
        case .del: Color.red.opacity(0.12)
        case .context, .note: Color.clear
        }
    }

    private var spoken: String {
        switch line.kind {
        case .add: "Added: \(line.text)"
        case .del: "Removed: \(line.text)"
        case .context, .note: line.text
        }
    }
}

// MARK: - Checkpoints

private struct CheckpointsPane: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let list = Array(model.checkpoints.reversed())
        Group {
            if list.isEmpty {
                ContentUnavailableView("No Checkpoints Yet", systemImage: "diamond",
                                       description: Text("The crew saves a checkpoint after each step of a mission. You can look at what each one changed, or go back to it."))
            } else {
                List(list, selection: selection) { c in
                    CheckpointListRow(checkpoint: c, canRestore: model.canDiscard)
                }
                .contextMenu(forSelectionType: String.self) { ids in
                    if let sha = ids.first, let c = list.first(where: { $0.sha == sha }) {
                        Button("Show Changes") { show(sha) }
                            .disabled(model.isReplaying)
                        Button("Restore to Here…") { model.restoreTarget = c }
                            .disabled(!model.canDiscard)
                    }
                } primaryAction: { ids in
                    if let sha = ids.first { show(sha) }
                }
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    HStack {
                        Button("Show All Changes") {
                            model.selectedCheckpoint = nil
                            model.openChanges()
                        }
                        .disabled(model.isReplaying)
                        Spacer()
                        Button("Undo All…") { model.confirmingUndoAll = true }
                            .disabled(!model.canUndoAll)
                    }
                    .controlSize(.small)
                    .padding(10)
                    .background(.bar)
                    .overlay(alignment: .top) { Divider() }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }

    private var selection: Binding<String?> {
        Binding(get: { model.selectedCheckpoint },
                set: { sha in withAnimation(Motion.crossFade) { model.selectedCheckpoint = sha } })
    }

    private func show(_ sha: String) {
        model.selectedCheckpoint = sha
        model.openChanges()
    }
}

private struct CheckpointListRow: View {
    @Environment(AppModel.self) private var model
    let checkpoint: Checkpoint
    let canRestore: Bool

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "diamond")
                .font(.caption)
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(checkpoint.message)
                    .lineLimit(2)
                Text("\(checkpoint.timeText) · \(checkpoint.authorName)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 4)
            if canRestore {
                Button { model.restoreTarget = checkpoint } label: {
                    Label("Restore to Here", systemImage: "arrow.uturn.backward")
                        .labelStyle(.iconOnly)
                        .frame(width: 20, height: 20)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .help("Restore to Here…")
            }
        }
        .padding(.vertical, 3)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("Checkpoint: \(checkpoint.message), \(checkpoint.timeText), by \(checkpoint.authorName)"))
    }
}
