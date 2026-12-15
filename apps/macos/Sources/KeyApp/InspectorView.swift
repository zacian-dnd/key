import KeyCore
import SwiftUI

struct InspectorView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let state = model.state
        Form {
            if let sel = model.selection {
                SelectionSection(selection: sel, state: state)
            }
            CrewSection(state: state)
            if !state.todos.isEmpty {
                PlanSection(todos: state.todos)
            }
            if !model.isReplaying {
                ChangesSection(mission: model.live.mission)
            }
            StatsSection(state: state, live: !model.isReplaying)
        }
        .formStyle(.grouped)
        .animation(Motion.standard, value: model.selection)
    }
}

// MARK: - Selection

private struct SelectionSection: View {
    @Environment(AppModel.self) private var model
    let selection: MapSelection
    let state: MissionState

    var body: some View {
        Section {
            if let detail { Text(detail).foregroundStyle(.secondary) }
            let history = state.history(of: selection)
            if history.isEmpty {
                Text("Nothing has happened here yet.").foregroundStyle(.secondary)
            } else {
                ForEach(history.prefix(12)) { h in
                    HistoryRow(entry: h)
                }
            }
        } header: {
            HStack {
                Label(title, systemImage: symbol)
                Spacer()
                Button { model.selection = nil } label: { Image(systemName: "xmark.circle.fill") }
                    .buttonStyle(.plain)
                    .foregroundStyle(.secondary)
                    .accessibilityLabel("Clear Selection")
            }
        }
    }

    private var title: String {
        switch selection {
        case .sun: state.map.projectName.isEmpty ? "Project" : state.map.projectName
        case .planet(let p): p.title
        case .file(let k): state.map.files[k]?.name ?? k
        case .ship(let id): state.map.ships[id]?.name ?? "Ship"
        }
    }

    private var symbol: String {
        switch selection {
        case .sun: "sun.max"
        case .planet(let p): p.symbol
        case .file(let k): state.map.files[k]?.isDir == true ? "folder" : "doc"
        case .ship(let id): state.map.ships[id]?.isLead == true ? "star.circle" : "person.crop.circle"
        }
    }

    private var detail: String? {
        switch selection {
        case .sun:
            return "\(state.map.filesSeen) files found · \(state.map.filesRead) read · \(state.map.filesWritten) edited"
        case .planet(let p):
            let n = state.map.planets[p]?.counts.values.reduce(0, +) ?? 0
            return "\(p.tools) · \(n) call\(n == 1 ? "" : "s")"
        case .file(let k):
            guard let f = state.map.files[k] else { return nil }
            let st: String
            switch f.state {
            case .seen: st = "Found"
            case .read: st = "Read"
            case .written: st = "Edited"
            }
            return "\(k) · \(st)"
        case .ship(let id):
            guard let s = state.map.ships[id] else { return nil }
            return s.isLead ? "Leading the mission" : "Delegated work"
        }
    }
}

private struct HistoryRow: View {
    let entry: HistoryEntry

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Image(systemName: entry.op.symbol).foregroundStyle(.secondary).frame(width: 14)
                Text(entry.tool).fontWeight(.medium)
                Spacer()
                switch entry.status {
                case .running: ProgressView().controlSize(.mini)
                case .succeeded: Image(systemName: "checkmark").foregroundStyle(.tertiary)
                case .failed: Image(systemName: "xmark").foregroundStyle(.red)
                }
            }
            Text(entry.detail)
                .font(.system(.caption, design: .monospaced))
                .foregroundStyle(.secondary)
                .lineLimit(2)
                .truncationMode(.middle)
            Text(entry.agent).font(.caption2).foregroundStyle(.tertiary)
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Crew

private struct CrewSection: View {
    @Environment(AppModel.self) private var model
    let state: MissionState

    var body: some View {
        Section {
            if state.crew.isEmpty {
                Text("No crew yet. Add models in Settings.").foregroundStyle(.secondary)
                SettingsLink { Text("Open Settings…") }
            }
            ForEach(state.crew) { m in
                CrewRow(member: m, isLead: m.member.id == state.lead?.member.id)
            }
        } header: {
            HStack {
                Text("Crew")
                Spacer()
                if !state.crew.isEmpty {
                    Text(state.crewMode.title).foregroundStyle(.secondary).font(.caption)
                }
            }
        }
    }
}

private struct CrewRow: View {
    let member: CrewStatus
    let isLead: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Circle().fill(dot).frame(width: 7, height: 7)
                    .accessibilityHidden(true)
                Text(member.name).fontWeight(isLead ? .semibold : .regular).lineLimit(1)
                Spacer(minLength: 4)
                if member.role == .advisor {
                    Text("Advisor").font(.caption).foregroundStyle(.secondary)
                } else if isLead {
                    Text("Lead").font(.caption).foregroundStyle(.secondary)
                }
            }
            if let pct = member.usage.leftPct {
                Gauge(value: max(0, min(100, pct)), in: 0...100) { EmptyView() }
                    .gaugeStyle(.accessoryLinearCapacity)
                    .tint(pct < 15 ? .orange : .accentColor)
                    .controlSize(.mini)
            }
            Text(Format.usage(member.member.provider, member.usage))
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .opacity(member.member.enabled ? 1 : 0.5)
        .accessibilityElement(children: .combine)
        .accessibilityValue(stateText)
    }

    private var dot: Color {
        switch member.state {
        case .working: .accentColor
        case .exhausted: .orange
        case .offline: .gray
        case .idle: member.ready ? .green : .gray
        }
    }

    private var stateText: String {
        switch member.state {
        case .working: "Working"
        case .exhausted: "Out of usage"
        case .offline: "Offline"
        case .idle: member.ready ? "Ready" : "Not set up"
        }
    }
}

// MARK: - Plan

private struct PlanSection: View {
    let todos: [TodoItem]

    var body: some View {
        Section {
            ForEach(Array(todos.enumerated()), id: \.offset) { _, t in
                Label {
                    Text(t.displayText)
                        .strikethrough(t.status == .completed, color: .secondary)
                        .foregroundStyle(t.status == .completed ? .secondary : .primary)
                } icon: {
                    switch t.status {
                    case .completed: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                    case .inProgress: Image(systemName: "circle.dotted.circle").foregroundStyle(.tint)
                    case .pending: Image(systemName: "circle").foregroundStyle(.tertiary)
                    }
                }
            }
        } header: {
            HStack {
                Text("Plan")
                Spacer()
                let done = todos.filter { $0.status == .completed }.count
                Text("\(done) of \(todos.count)").foregroundStyle(.secondary).font(.caption.monospacedDigit())
            }
        }
    }
}

// MARK: - Changes

private struct ChangesSection: View {
    @Environment(AppModel.self) private var model
    let mission: MissionInfo?

    var body: some View {
        Section("Changes") {
            if let m = mission {
                LabeledContent("Status", value: m.status.title)
                LabeledContent("Branch") {
                    Text(m.branch).font(.system(.body, design: .monospaced)).lineLimit(1).truncationMode(.middle)
                }
                if let r = m.review {
                    LabeledContent("Review", value: r.approved ? "Approved by \(r.reviewer)" : "Changes requested by \(r.reviewer)")
                }
                if !m.checkpoints.isEmpty {
                    DisclosureGroup("Checkpoints (\(m.checkpoints.count))") {
                        ForEach(Array(m.checkpoints.reversed())) { c in
                            HStack {
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(c.message).lineLimit(2)
                                    Text(Date(timeIntervalSince1970: c.time / 1000), style: .time)
                                        .font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                if m.status.isOpen {
                                    Button("Restore") { Task { await model.rollback(to: c.sha) } }
                                        .controlSize(.small)
                                        .disabled(model.live.status.isBusy)
                                        .help("Go back to this checkpoint")
                                }
                            }
                        }
                    }
                }
                if m.status.isOpen {
                    HStack {
                        Button("Discard…") { model.confirmingDiscard = true }
                        Spacer()
                        Button("Apply Changes") { Task { await model.applyMission() } }
                            .buttonStyle(.borderedProminent)
                    }
                    .disabled(model.live.status.isBusy)
                }
            } else if model.settings?.activeProject?.mission.checkpoints ?? true {
                Text("Each mission works on its own branch with checkpoints, so you can review before anything reaches your project.")
                    .foregroundStyle(.secondary)
            } else {
                Text("Checkpoints are off. The crew edits your project directly.")
                    .foregroundStyle(.secondary)
            }
        }
    }
}

// MARK: - Stats

private struct StatsSection: View {
    let state: MissionState
    let live: Bool

    var body: some View {
        let s = state.stats
        Section("Mission") {
            if live && state.status.isBusy {
                TimelineView(.periodic(from: .now, by: 1)) { ctx in
                    LabeledContent("Elapsed", value: Format.duration(ms: s.elapsed(now: ctx.date) * 1000))
                }
            } else {
                LabeledContent("Elapsed", value: Format.duration(ms: s.elapsed() * 1000))
            }
            LabeledContent("Tool Calls", value: "\(s.toolCalls)")
            LabeledContent("Tokens", value: Format.tokens(s.tokens))
            if let spend = s.spend {
                LabeledContent("Spent", value: Format.money(spend, currency: s.spendCurrency))
            } else if s.costUsd > 0 {
                LabeledContent("Cost", value: Format.money(s.costUsd))
            }
            LabeledContent("Files", value: "\(state.map.filesRead) read · \(state.map.filesWritten) edited")
        }
        .monospacedDigit()
    }
}
