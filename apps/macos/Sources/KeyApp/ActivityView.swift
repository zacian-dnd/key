import AppKit
import KeyCore
import SwiftUI

// MARK: - Feed model

/// One line of the activity feed: an engine event, or a checkpoint on the rail.
enum FeedEntry: Identifiable {
    /// `showsAuthor`: the first of a run of rows by the same crew member.
    /// `startsTurn`: a new task after earlier activity (gets a hairline above).
    case item(FeedItem, showsAuthor: Bool, startsTurn: Bool)
    case checkpoint(Checkpoint)

    var id: String {
        switch self {
        case .item(let item, _, _): "i\(item.id)"
        case .checkpoint(let c): FeedEntry.checkpointID(c.sha)
        }
    }

    static func checkpointID(_ sha: String) -> String { "c" + sha }

    /// Interleave checkpoints (by time) with the feed and group rows by author.
    static func build(feed: [FeedItem], checkpoints: [Checkpoint]) -> [FeedEntry] {
        var out: [FeedEntry] = []
        out.reserveCapacity(feed.count + checkpoints.count)
        var next = 0
        var lastAuthor: String?
        for item in feed {
            while next < checkpoints.count, checkpoints[next].date <= item.time {
                out.append(.checkpoint(checkpoints[next]))
                next += 1
                lastAuthor = nil
            }
            var startsTurn = false
            if case .task = item.kind { startsTurn = !out.isEmpty }
            let author = item.author
            out.append(.item(item, showsAuthor: author != nil && author != lastAuthor, startsTurn: startsTurn))
            lastAuthor = author
        }
        while next < checkpoints.count {
            out.append(.checkpoint(checkpoints[next]))
            next += 1
        }
        return out
    }
}

extension Checkpoint {
    var date: Date { Date(timeIntervalSince1970: time / 1000) }

    /// "KEY · Claude Opus 5.5" → "Claude Opus 5.5"
    var authorName: String {
        author.hasPrefix("KEY · ") ? String(author.dropFirst(6)) : author
    }

    var timeText: String { date.formatted(date: .omitted, time: .shortened) }
}

/// The checkpoint rail's geometry: a 1 pt line down the leading edge.
private enum Rail {
    /// Where the line sits.
    static let x: CGFloat = 12
    /// Where row content starts.
    static let inset: CGFloat = 32
    static let diamondColumn: CGFloat = 25
}

// MARK: - Activity

/// What the crew is doing, top to bottom, with the checkpoint rail along the
/// leading edge and the composer pinned at the bottom.
struct ActivityView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var atBottom = true

    var body: some View {
        let state = model.state
        let entries = FeedEntry.build(feed: state.feed, checkpoints: model.checkpoints)
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 6) {
                    ForEach(entries) { entry in
                        EntryView(entry: entry)
                            .id(entry.id)
                            .transition(rowTransition)
                    }
                    if let who = state.thinking, state.status.isBusy {
                        ThinkingRow(name: who)
                            .padding(.leading, Rail.inset)
                            .id("thinking")
                            .transition(.opacity)
                    }
                    Color.clear
                        .frame(height: 1)
                        .id("bottom")
                        .onAppear { atBottom = true }
                        .onDisappear { atBottom = false }
                }
                .padding(.trailing, 20)
                .padding(.vertical, 16)
                .background(alignment: .leading) {
                    if !entries.isEmpty {
                        Rectangle()
                            .fill(.separator)
                            .frame(width: 1)
                            .padding(.leading, Rail.x)
                            .padding(.vertical, 16)
                            .accessibilityHidden(true)
                    }
                }
                .animation(Motion.move(reduceMotion: reduceMotion), value: entries.count)
            }
            .defaultScrollAnchor(.bottom)
            .onChange(of: state.feed.last?.id) { _, _ in
                // Follow along while live, unless the person scrolled up to read.
                guard atBottom else { return }
                withAnimation(Motion.move(reduceMotion: reduceMotion)) { proxy.scrollTo("bottom", anchor: .bottom) }
            }
            .focusable()
            .focusEffectDisabled()
            .onKeyPress(.upArrow) { step(-1, proxy) }
            .onKeyPress(.downArrow) { step(1, proxy) }
            .onKeyPress(.return) {
                guard model.selectedCheckpoint != nil else { return .ignored }
                model.openChanges()
                return .handled
            }
        }
        .overlay {
            if entries.isEmpty && !state.status.isBusy { EmptyFeed() }
        }
        .safeAreaInset(edge: .top, spacing: 0) { UpdateBanner() }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if model.isReplaying { ReplayBar() } else { Composer() }
        }
    }

    private var rowTransition: AnyTransition {
        reduceMotion ? .opacity : .opacity.combined(with: .move(edge: .bottom))
    }

    /// ↑/↓ walk the rail's checkpoints and keep the picked one in view.
    private func step(_ delta: Int, _ proxy: ScrollViewProxy) -> KeyPress.Result {
        guard !model.checkpoints.isEmpty else { return .ignored }
        withAnimation(Motion.crossFade) { model.stepCheckpoint(delta) }
        if let sha = model.selectedCheckpoint {
            withAnimation(Motion.move(reduceMotion: reduceMotion)) {
                proxy.scrollTo(FeedEntry.checkpointID(sha), anchor: .center)
            }
        }
        return .handled
    }
}

private struct EntryView: View {
    let entry: FeedEntry

    var body: some View {
        switch entry {
        case let .item(item, showsAuthor, startsTurn):
            ItemView(item: item, showsAuthor: showsAuthor, startsTurn: startsTurn)
                .padding(.leading, Rail.inset)
        case let .checkpoint(c):
            CheckpointRow(checkpoint: c)
        }
    }
}

// MARK: - Empty states and banners

private struct EmptyFeed: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if model.activeProject == nil {
            ContentUnavailableView {
                Label("Add a Project", systemImage: "folder.badge.plus")
            } description: {
                Text("Choose a folder on your Mac. The crew works inside it, and you review every change before it’s applied.")
            } actions: {
                Button("Add Project…") { Task { await model.addProject() } }
                    .buttonStyle(.borderedProminent)
                Button("Import from Other Tools…") { model.sheet = .importProjects }
            }
        } else {
            ContentUnavailableView {
                Label("Describe a Task Below", systemImage: "text.cursor")
            } description: {
                Text("The crew plans it, works through it step by step, and saves a checkpoint after each step.")
            } actions: {
                Button("Watch a Demo") { Task { await model.startDemo() } }
            }
        }
    }
}

private struct UpdateBanner: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let u = model.live.update {
            HStack(spacing: 10) {
                Image(systemName: "arrow.down.circle")
                    .foregroundStyle(.tint)
                    .accessibilityHidden(true)
                Text("KEY \(u.version) is available.")
                    .font(.callout)
                Spacer(minLength: 8)
                Button("Later") { model.live.dismissUpdate() }
                Button("Download") {
                    if let url = URL(string: u.url) { NSWorkspace.shared.open(url) }
                }
            }
            .controlSize(.small)
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .background(.bar)
            .overlay(alignment: .bottom) { Divider() }
        }
    }
}

// MARK: - Composer

private struct Composer: View {
    @Environment(AppModel.self) private var model
    @FocusState private var focused: Bool

    var body: some View {
        @Bindable var model = model
        HStack(alignment: .bottom, spacing: 8) {
            TextField(placeholder, text: $model.draft, axis: .vertical)
                .textFieldStyle(.plain)
                .lineLimit(1...6)
                .focused($focused)
                .onSubmit { Task { await model.run() } }
                .disabled(model.activeProject == nil)
                .padding(.vertical, 4)
                .accessibilityLabel("Task")
            if model.live.status.isBusy {
                Button("Stop") { Task { await model.stop() } }
                    .help("Stop the mission (⌘.)")
            } else {
                Button("Run") { Task { await model.run() } }
                    .buttonStyle(.borderedProminent)
                    .disabled(!model.canSend)
                    .help("Run the task (⌘Return)")
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .modifier(ComposerBackground())
        .padding(.horizontal, 16)
        .padding(.top, 6)
        .padding(.bottom, 14)
        .onAppear { focused = true }
        .onChange(of: model.composerFocusRequest) { _, _ in focused = true }
    }

    private var placeholder: String {
        if model.live.status.isBusy { return "The crew is working…" }
        if model.activeProject == nil { return "Add a project to get started" }
        return "Describe a task…"
    }
}

/// The composer floats on the functional layer: Liquid Glass on macOS 26, the
/// bar material before it, and an opaque fill under Reduce Transparency.
private struct ComposerBackground: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    @ViewBuilder
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        if reduceTransparency {
            content
                .background(Color(nsColor: .windowBackgroundColor), in: shape)
                .overlay(shape.strokeBorder(.separator))
        } else {
            #if compiler(>=6.2)
            if #available(macOS 26.0, *) {
                content.glassEffect(.regular, in: shape)
            } else {
                content
                    .background(.bar, in: shape)
                    .overlay(shape.strokeBorder(.separator))
            }
            #else
            content
                .background(.bar, in: shape)
                .overlay(shape.strokeBorder(.separator))
            #endif
        }
    }
}

// MARK: - Replay bar

private struct ReplayBar: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let r = model.replay {
            HStack(spacing: 12) {
                Button { r.toggle() } label: {
                    Label(r.isPlaying ? "Pause" : "Play", systemImage: r.isPlaying ? "pause.fill" : "play.fill")
                        .labelStyle(.iconOnly)
                        .frame(width: 20, height: 20)
                }
                .buttonStyle(.borderless)
                .keyboardShortcut(.space, modifiers: [])
                .help(r.isPlaying ? "Pause" : "Play")

                Slider(value: Binding(get: { r.clock }, set: { r.seek(to: $0) }), in: 0...max(r.duration, 1))
                    .accessibilityLabel("Position")

                Text(Format.duration(ms: r.clock))
                    .font(.callout.monospacedDigit())
                    .foregroundStyle(.secondary)

                Picker("Speed", selection: Binding(get: { r.speed }, set: { r.speed = $0 })) {
                    ForEach(ReplayPlayer.speeds, id: \.self) { s in Text("\(Int(s))×").tag(s) }
                }
                .labelsHidden()
                .fixedSize()

                Button("Done") { model.closeReplay() }
            }
            .controlSize(.small)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(.bar)
            .overlay(alignment: .top) { Divider() }
        }
    }
}

// MARK: - Rows

private struct ThinkingRow: View {
    let name: String

    var body: some View {
        HStack(spacing: 6) {
            ProgressView().controlSize(.mini)
            Text("\(name) is thinking…")
                .font(.callout)
                .foregroundStyle(.secondary)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

/// A checkpoint on the rail: a diamond you can click, like a commit in a graph.
private struct CheckpointRow: View {
    @Environment(AppModel.self) private var model
    let checkpoint: Checkpoint

    var body: some View {
        let selected = model.selectedCheckpoint == checkpoint.sha
        Button {
            withAnimation(Motion.crossFade) { model.toggleCheckpoint(checkpoint.sha) }
        } label: {
            HStack(spacing: 0) {
                Diamond(selected: selected)
                    .frame(width: Rail.diamondColumn)
                    .padding(.trailing, Rail.inset - Rail.diamondColumn)
                Text(checkpoint.message)
                    .fontWeight(selected ? .semibold : .medium)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: 8)
                Text("\(checkpoint.timeText)  \(checkpoint.authorName)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .frame(minHeight: 28)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.vertical, 2)
        .help(selected ? "Show all changes" : "Show this checkpoint’s changes")
        .accessibilityLabel(Text("Checkpoint: \(checkpoint.message), \(checkpoint.timeText), by \(checkpoint.authorName)"))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .contextMenu {
            Button("Show Changes") {
                model.selectedCheckpoint = checkpoint.sha
                model.openChanges()
            }
            .disabled(model.isReplaying)
            Button("Restore to Here…") { model.restoreTarget = checkpoint }
                .disabled(!model.canDiscard)
        }
    }
}

private struct Diamond: View {
    let selected: Bool

    var body: some View {
        ZStack {
            // Masks the rail line behind a hollow diamond.
            Image(systemName: "diamond.fill")
                .foregroundStyle(.background)
            Image(systemName: selected ? "diamond.fill" : "diamond")
                .foregroundStyle(selected ? Color.accentColor : Color.secondary)
        }
        .font(.callout)
        .accessibilityHidden(true)
    }
}

/// A feed item, under its author's name when it starts a run of their rows.
private struct ItemView: View {
    let item: FeedItem
    let showsAuthor: Bool
    let startsTurn: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if startsTurn {
                Divider().padding(.vertical, 8)
            }
            if showsAuthor, let author = item.author {
                AuthorLine(name: author, time: item.time)
                    .padding(.top, 6)
            }
            content
                .padding(.leading, item.author == nil ? 0 : 12)
        }
    }

    @ViewBuilder private var content: some View {
        switch item.kind {
        case let .task(text, source):
            TaskLine(text: text, source: source)
        case let .message(_, text, _):
            MessageText(text: text)
        case let .tool(row):
            ToolLine(row: row)
        case let .report(success, details):
            ReportLine(success: success, details: details)
        case let .error(text):
            Label {
                Text(text).textSelection(.enabled)
            } icon: {
                Image(systemName: "exclamationmark.octagon.fill").foregroundStyle(.red)
            }
            .font(.callout)
        case let .notice(text):
            Text(text)
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        case let .event(title, text, symbol):
            EventLine(symbol: symbol, title: title, text: text)
        case let .review(approved, title, findings):
            ReviewLine(approved: approved, title: title, findings: findings)
        }
    }
}

private struct AuthorLine: View {
    let name: String
    let time: Date

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(name)
                .font(.subheadline.weight(.semibold))
            Text(time, format: .dateTime.hour().minute())
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

private struct TaskLine: View {
    let text: String
    let source: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(text)
                .font(.headline)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
            if source == "phone" {
                Label("From your phone", systemImage: "iphone")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.bottom, 4)
        .accessibilityAddTraits(.isHeader)
    }
}

private struct MessageText: View {
    let text: String

    var body: some View {
        Text(markdown)
            .font(.body)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var markdown: AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
    }
}

/// One line per tool call: symbol, verb, target. Click for the input and result.
private struct ToolLine: View {
    let row: ToolRow
    @State private var expanded = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                withAnimation(Motion.move(reduceMotion: reduceMotion)) { expanded.toggle() }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: row.op.symbol)
                        .frame(width: 16)
                        .accessibilityHidden(true)
                    Text(verb)
                    if row.op != .plan && !row.summary.isEmpty {
                        Text(row.summary)
                            .monospaced()
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    Spacer(minLength: 4)
                    status
                }
                .frame(minHeight: 20)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .font(.callout)
            .foregroundStyle(.secondary)
            .help(row.summary)
            .accessibilityLabel(Text(verb + " " + row.summary))
            .accessibilityValue(Text(statusText))
            .accessibilityHint(Text(expanded ? "Hides details" : "Shows details"))

            if expanded {
                VStack(alignment: .leading, spacing: 8) {
                    DetailBlock(title: "Input", text: row.input.pretty(limit: 4000))
                    if !row.output.isEmpty { DetailBlock(title: "Result", text: row.output) }
                }
                .padding(.leading, 22)
                .transition(.opacity)
            }
        }
    }

    private var verb: String {
        let done = row.status != .running
        switch row.op {
        case .read: return done ? "Read" : "Reading"
        case .write: return done ? "Edited" : "Editing"
        case .search: return done ? "Searched" : "Searching"
        case .exec: return done ? "Ran" : "Running"
        case .fetch: return done ? "Fetched" : "Fetching"
        case .plan: return "Updated the plan"
        case .spawn: return done ? "Delegated" : "Delegating"
        case .other: return row.displayName
        }
    }

    private var statusText: String {
        switch row.status {
        case .running: "Running"
        case .succeeded: "Done"
        case .failed: "Failed"
        }
    }

    @ViewBuilder private var status: some View {
        switch row.status {
        case .running:
            ProgressView().controlSize(.mini)
        case .succeeded:
            EmptyView()
        case .failed:
            Image(systemName: "xmark").foregroundStyle(.red)
        }
    }
}

private struct DetailBlock: View {
    let title: String
    let text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption).foregroundStyle(.secondary)
            ScrollView(.vertical) {
                Text(text)
                    .font(.caption.monospaced())
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(8)
            }
            .frame(maxHeight: 220)
            .fixedSize(horizontal: false, vertical: true)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(.quaternary.opacity(0.5)))
        }
    }
}

/// The mission's quiet footer: time · turns · tokens · cost.
private struct ReportLine: View {
    let success: Bool
    let details: String

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: success ? "checkmark.circle.fill" : "xmark.circle.fill")
                .foregroundStyle(success ? .green : .red)
                .accessibilityHidden(true)
            Text((success ? "Finished" : "Stopped") + " · " + details)
                .foregroundStyle(.secondary)
                .monospacedDigit()
        }
        .font(.caption)
        .padding(.top, 6)
        .accessibilityElement(children: .combine)
    }
}

private struct EventLine: View {
    let symbol: String
    let title: String
    let text: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: symbol)
                .frame(width: 16)
                .accessibilityHidden(true)
            Text(text.isEmpty ? title : title + " · " + text)
                .lineLimit(2)
                .textSelection(.enabled)
        }
        .font(.callout)
        .foregroundStyle(.secondary)
        .help(text)
    }
}

/// "Review approved · Opus" on one line; red only when changes were requested.
private struct ReviewLine: View {
    let approved: Bool?
    let title: String
    let findings: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Image(systemName: approved == false ? "xmark.seal" : "checkmark.seal")
                    .frame(width: 16)
                    .accessibilityHidden(true)
                Text(title)
            }
            .font(.callout)
            .foregroundStyle(approved == false ? AnyShapeStyle(Color.red) : AnyShapeStyle(.secondary))
            if showsFindings {
                DisclosureGroup("Findings") {
                    Text(findings)
                        .font(.callout)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .font(.callout)
                .foregroundStyle(.secondary)
                .padding(.leading, 22)
            }
        }
    }

    private var showsFindings: Bool {
        !findings.isEmpty && findings != "No problems found."
    }
}
