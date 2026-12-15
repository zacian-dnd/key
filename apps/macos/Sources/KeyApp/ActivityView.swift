import KeyCore
import SwiftUI

/// The conversation with the crew: tasks, messages, every tool call, results.
struct ActivityView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let state = model.state
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    ForEach(state.feed) { item in
                        FeedRow(item: item, cwd: state.cwd)
                            .id(item.id)
                    }
                    if let who = state.thinking, state.status.isBusy {
                        ThinkingRow(name: who).id(-1)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
            .defaultScrollAnchor(.bottom)
            .onChange(of: state.feed.last?.id) { _, last in
                guard let last else { return }
                withAnimation(Motion.standard) { proxy.scrollTo(last, anchor: .bottom) }
            }
        }
        .overlay {
            if state.feed.isEmpty && !state.status.isBusy { EmptyFeed() }
        }
        .safeAreaInset(edge: .top, spacing: 0) { Banners() }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if model.isReplaying { ReplayBar() } else { Composer() }
        }
    }
}

private struct EmptyFeed: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if model.activeProject == nil {
            ContentUnavailableView {
                Label("Add a Project", systemImage: "folder.badge.plus")
            } description: {
                Text("Choose a folder on your Mac. KEY’s crew works inside it, and every change can be reviewed before it’s applied.")
            } actions: {
                Button("Add Project…") { Task { await model.addProject() } }
                    .buttonStyle(.borderedProminent)
                Button("Watch a Demo") { Task { await model.startDemo() } }
            }
        } else {
            ContentUnavailableView {
                Label("What Should KEY Do?", systemImage: "text.bubble")
            } description: {
                Text("Describe a task below. The crew plans it, works through it, and shows every step here and on the map.")
            } actions: {
                Button("Watch a Demo") { Task { await model.startDemo() } }
            }
        }
    }
}

// MARK: - Banners

private struct Banners: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(spacing: 0) {
            if !model.isReplaying, let m = model.live.mission, m.status == .pending || m.status == .rejected || m.status == .conflict {
                ChangesBanner(mission: m)
            }
            if let u = model.live.update {
                Banner(symbol: "arrow.down.circle", tint: .accentColor, text: "KEY \(u.version) is available.") {
                    Button("Download") { if let url = URL(string: u.url) { NSWorkspace.shared.open(url) } }
                    Button("Later") { model.live.dismissUpdate() }
                }
            }
        }
        .animation(Motion.appear, value: model.live.mission?.status)
    }
}

private struct ChangesBanner: View {
    @Environment(AppModel.self) private var model
    let mission: MissionInfo

    var body: some View {
        let files = mission.files?.count ?? 0
        let text: String = switch mission.status {
        case .rejected: "The reviewer asked for changes before applying."
        case .conflict: mission.message ?? "These changes conflict with your project. Resolve them, then apply again."
        default: files > 0 ? "\(files) file\(files == 1 ? "" : "s") changed. Review, then apply them to your project." : "Changes are ready to apply to your project."
        }
        Banner(symbol: mission.status == .conflict ? "exclamationmark.triangle" : "checkmark.circle", tint: mission.status == .conflict ? .orange : .accentColor, text: text) {
            Button("Discard…") { model.confirmingDiscard = true }
            Button("Apply Changes") { Task { await model.applyMission() } }
                .buttonStyle(.borderedProminent)
        }
        .disabled(model.live.status.isBusy)
    }
}

private struct Banner<Actions: View>: View {
    let symbol: String
    let tint: Color
    let text: String
    @ViewBuilder var actions: Actions

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: symbol)
                .foregroundStyle(tint)
                .imageScale(.large)
            Text(text)
                .font(.callout)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            actions.controlSize(.small)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(.bar)
        .overlay(alignment: .bottom) { Divider() }
        .transition(.move(edge: .top).combined(with: .opacity))
    }
}

// MARK: - Composer

private struct Composer: View {
    @Environment(AppModel.self) private var model
    @FocusState private var focused: Bool

    var body: some View {
        @Bindable var model = model
        let busy = model.live.status.isBusy
        HStack(alignment: .bottom, spacing: 8) {
            TextField(placeholder, text: $model.draft, axis: .vertical)
                .textFieldStyle(.plain)
                .lineLimit(1...8)
                .focused($focused)
                .onSubmit { Task { await model.run() } }
                .disabled(model.activeProject == nil)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(.background))
                .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(.separator))
            if busy {
                Button { Task { await model.stop() } } label: {
                    Image(systemName: "stop.circle.fill").font(.system(size: 26))
                }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .help("Stop (⌘.)")
                .accessibilityLabel("Stop")
            } else {
                Button { Task { await model.run() } } label: {
                    Image(systemName: "arrow.up.circle.fill").font(.system(size: 26))
                }
                .buttonStyle(.plain)
                .foregroundStyle(canSend ? Color.accentColor : Color.secondary.opacity(0.5))
                .disabled(!canSend)
                .help("Run Task (Return)")
                .accessibilityLabel("Run Task")
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(.bar)
        .overlay(alignment: .top) { Divider() }
        .onAppear { focused = true }
    }

    private var canSend: Bool {
        model.canRun && !model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var placeholder: String {
        if model.live.status.isBusy { return "The crew is working…" }
        if let p = model.activeProject { return "Describe a task for \(p.name)" }
        return "Add a project to get started"
    }
}

// MARK: - Replay bar

private struct ReplayBar: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let r = model.replay {
            HStack(spacing: 12) {
                Button { r.toggle() } label: {
                    Image(systemName: r.isPlaying ? "pause.fill" : "play.fill")
                        .frame(width: 16)
                }
                .buttonStyle(.borderless)
                .keyboardShortcut(.space, modifiers: [])
                .accessibilityLabel(r.isPlaying ? "Pause" : "Play")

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
        HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text("\(name) is thinking…")
                .font(.callout)
                .foregroundStyle(.secondary)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

struct FeedRow: View {
    let item: FeedItem
    let cwd: String

    var body: some View {
        Group {
            switch item.kind {
            case let .task(text, source):
                TaskBubble(text: text, source: source)
            case let .message(agent, text, isWorker):
                MessageRow(agent: agent, text: text, isWorker: isWorker)
            case let .tool(row):
                ToolCallRow(row: row, cwd: cwd)
            case let .report(success, details):
                ReportRow(success: success, details: details)
            case let .error(text):
                Label { Text(text).textSelection(.enabled) } icon: {
                    Image(systemName: "exclamationmark.octagon.fill").foregroundStyle(.red)
                }
                .font(.callout)
            case let .notice(text):
                Text(text)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity)
                    .multilineTextAlignment(.center)
            case let .event(title, text, symbol):
                EventRow(symbol: symbol, title: title, text: text, tint: .secondary)
            case let .review(approved, title, findings):
                EventRow(symbol: approved == true ? "checkmark.seal.fill" : "exclamationmark.bubble.fill",
                         title: title, text: findings, tint: approved == true ? .green : .orange)
            }
        }
        .padding(.leading, item.isWorker ? 18 : 0)
        .overlay(alignment: .leading) {
            if item.isWorker {
                RoundedRectangle(cornerRadius: 1).fill(.quaternary).frame(width: 2).padding(.leading, 6)
            }
        }
    }
}

private struct TaskBubble: View {
    let text: String
    let source: String

    var body: some View {
        VStack(alignment: .trailing, spacing: 3) {
            Text(text)
                .textSelection(.enabled)
                .foregroundStyle(.white)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color.accentColor))
            if source == "phone" {
                Label("From your phone", systemImage: "iphone")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 40)
        .padding(.top, 6)
    }
}

private struct MessageRow: View {
    let agent: String
    let text: String
    let isWorker: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(agent)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            Text(markdown)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var markdown: AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
    }
}

private struct ToolCallRow: View {
    let row: ToolRow
    let cwd: String
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { withAnimation(Motion.standard) { expanded.toggle() } } label: {
                HStack(spacing: 8) {
                    Image(systemName: row.op.symbol)
                        .foregroundStyle(.secondary)
                        .frame(width: 16)
                    Text(row.displayName)
                        .fontWeight(.medium)
                    Text(row.summary)
                        .font(.system(.callout, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Spacer(minLength: 4)
                    status
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(expanded ? "Hides details" : "Shows details")

            if expanded {
                VStack(alignment: .leading, spacing: 8) {
                    DetailBlock(title: "Input", text: row.input.pretty(limit: 4000))
                    if !row.output.isEmpty { DetailBlock(title: "Result", text: row.output) }
                }
                .padding(.leading, 24)
                .transition(.opacity)
            }
        }
        .font(.callout)
    }

    @ViewBuilder private var status: some View {
        switch row.status {
        case .running:
            ProgressView().controlSize(.mini).accessibilityLabel("Running")
        case .succeeded:
            Image(systemName: "checkmark").foregroundStyle(.tertiary).accessibilityLabel("Done")
        case .failed:
            Image(systemName: "xmark").foregroundStyle(.red).accessibilityLabel("Failed")
        }
    }
}

private struct DetailBlock: View {
    let title: String
    let text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            ScrollView(.vertical) {
                Text(text)
                    .font(.system(.caption, design: .monospaced))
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

private struct ReportRow: View {
    let success: Bool
    let details: String

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: success ? "checkmark.circle.fill" : "xmark.circle.fill")
                .foregroundStyle(success ? .green : .red)
            Text(success ? "Finished" : "Stopped")
                .fontWeight(.semibold)
            Text(details)
                .foregroundStyle(.secondary)
                .font(.callout.monospacedDigit())
        }
        .font(.callout)
        .padding(.vertical, 4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .top) { Divider().offset(y: -6) }
        .padding(.top, 6)
        .accessibilityElement(children: .combine)
    }
}

private struct EventRow: View {
    let symbol: String
    let title: String
    let text: String
    let tint: Color

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: symbol).foregroundStyle(tint).frame(width: 16)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).fontWeight(.semibold)
                if !text.isEmpty {
                    Text(text)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .font(.callout)
    }
}
