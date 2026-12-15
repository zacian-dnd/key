import AppKit
import KeyCore
import SwiftUI

struct ContentView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        switch model.phase {
        case .starting:
            ProgressView("Starting KEY…")
                .controlSize(.large)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .failed(let message):
            EngineFailedView(message: message)
        case .ready:
            MainView()
        }
    }
}

private struct EngineFailedView: View {
    @Environment(AppModel.self) private var model
    let message: String
    @State private var showLog = false

    var body: some View {
        ContentUnavailableView {
            Label("KEY Couldn’t Start", systemImage: "exclamationmark.triangle")
        } description: {
            Text(message)
        } actions: {
            Button("Try Again") { Task { await model.restartEngine() } }
                .keyboardShortcut(.defaultAction)
            if !model.engineLog.isEmpty {
                Button(showLog ? "Hide Details" : "Show Details") { showLog.toggle() }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay(alignment: .bottom) {
            if showLog {
                ScrollView {
                    Text(model.engineLog.suffix(80).joined(separator: "\n"))
                        .font(.caption.monospaced())
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding()
                }
                .frame(height: 220)
                .background(.background.secondary)
            }
        }
    }
}

// MARK: - Main window

/// Two columns (projects and crew, then the activity) plus the system inspector.
private struct MainView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        NavigationSplitView {
            SidebarView()
                .navigationSplitViewColumnWidth(min: 200, ideal: 232, max: 320)
        } detail: {
            ActivityView()
                .inspector(isPresented: $model.showInspector) {
                    InspectorView()
                        .inspectorColumnWidth(min: 280, ideal: 340, max: 460)
                }
        }
        .navigationTitle(model.activeProject?.name ?? "KEY")
        .navigationSubtitle(subtitle)
        .toolbar { MainToolbar() }
        .sheet(item: $model.sheet) { kind in
            switch kind {
            case .skills: SkillsView()
            case .importProjects: ImportProjectsView()
            case .phoneLink: PhoneLinkView()
            case .replays: ReplaysView()
            }
        }
        .sheet(item: approvalBinding) { request in
            ApprovalSheet(request: request, pending: model.live.approvals.count)
                .interactiveDismissDisabled()
        }
        .alert(model.alert?.title ?? "", isPresented: alertShown, presenting: model.alert) { _ in
            Button("OK") {}
        } message: { a in
            Text(a.message)
        }
        .confirmationDialog("Discard the changes from this mission?", isPresented: $model.confirmingDiscard) {
            Button("Discard Changes", role: .destructive) { Task { await model.discardMission() } }
        } message: {
            Text("The mission’s branch and checkpoints are deleted. Your project goes back to how it was before the mission. This can’t be undone.")
        }
        .confirmationDialog("Undo everything this mission did?", isPresented: $model.confirmingUndoAll) {
            Button("Undo All", role: .destructive) { Task { await model.undoAll() } }
        } message: {
            Text("Every checkpoint is removed and the mission’s branch goes back to where it started. Your project folder isn’t touched. This can’t be undone.")
        }
        .confirmationDialog(restoreTitle, isPresented: restoreShown, presenting: model.restoreTarget) { c in
            Button("Restore to Here", role: .destructive) { Task { await model.rollback(to: c.sha) } }
        } message: { _ in
            Text("Every change the crew made after this checkpoint is removed from the mission’s branch, along with the later checkpoints. Your project folder isn’t touched. This can’t be undone.")
        }
    }

    private var subtitle: String {
        if let r = model.replay { return "Replay · \(r.summary.title)" }
        let s = model.live
        if s.status == .running, let who = s.thinking { return "\(s.status.title) · \(who) is thinking" }
        if let note = s.statusNote, s.status.isBusy || s.status == .error { return "\(s.status.title) · \(note)" }
        if let lead = s.lead, s.status.isBusy { return "\(s.status.title) · \(shortName(lead.name))" }
        if model.hasChanges, let m = s.mission { return m.status.title }
        return s.status.title
    }

    private var restoreTitle: String {
        guard let c = model.restoreTarget else { return "Restore to this checkpoint?" }
        return "Restore to “\(c.message)”?"
    }

    private var restoreShown: Binding<Bool> {
        Binding(get: { model.restoreTarget != nil }, set: { if !$0 { model.restoreTarget = nil } })
    }

    /// The first waiting approval, never during a replay.
    private var approvalBinding: Binding<PermissionRequest?> {
        Binding(
            get: { model.isReplaying ? nil : model.live.approvals.first },
            set: { _ in } // dismissed only by answering
        )
    }

    private var alertShown: Binding<Bool> {
        Binding(get: { model.alert != nil }, set: { if !$0 { model.alert = nil } })
    }
}

/// "Claude Opus 5.5 · Claude plan" → "Claude Opus 5.5"
func shortName(_ full: String) -> String {
    String(full.split(separator: "·").first ?? Substring(full)).trimmingCharacters(in: .whitespaces)
}

// MARK: - Toolbar

/// Trailing items only: crew mode, Run or Stop, Apply (when there is something
/// to apply), a menu of the rest, and the inspector.
private struct MainToolbar: ToolbarContent {
    @Environment(AppModel.self) private var model

    var body: some ToolbarContent {
        ToolbarItem(placement: .primaryAction) {
            Picker("Crew Mode", selection: crewMode) {
                ForEach(CrewMode.allCases) { mode in
                    Text(mode.title).tag(mode)
                }
            }
            .pickerStyle(.menu)
            .fixedSize()
            .help("How the crew splits the work")
            .disabled(model.live.status.isBusy || model.settings == nil)
        }

        ToolbarItem(placement: .primaryAction) {
            if model.live.status.isBusy {
                Button { Task { await model.stop() } } label: {
                    Label("Stop", systemImage: "stop.fill")
                }
                .help("Stop the mission (⌘.)")
            } else {
                Button { Task { await model.run() } } label: {
                    Label("Run", systemImage: "play.fill")
                }
                .help("Run the task you described (⌘Return)")
                .disabled(!model.canSend)
            }
        }

        if model.hasChanges && !model.isReplaying {
            ToolbarItem(placement: .primaryAction) {
                Button("Apply") { Task { await model.applyMission() } }
                    .buttonStyle(.borderedProminent)
                    .help("Apply this mission’s changes to your project (⇧⌘A)")
                    .disabled(!model.canApply)
            }
        }

        ToolbarItem(placement: .primaryAction) {
            Menu {
                Button("Discard Changes…") { model.confirmingDiscard = true }
                    .disabled(!model.canDiscard)
                Button("Undo All…") { model.confirmingUndoAll = true }
                    .disabled(!model.canUndoAll)
                Divider()
                Button("Replays…") { model.sheet = .replays }
                    .disabled(model.activeProject == nil)
                Button(phoneLinkTitle) { model.sheet = .phoneLink }
                Button("Skills…") { model.sheet = .skills }
            } label: {
                Label("More", systemImage: "ellipsis.circle")
            }
            .help("More actions")
        }

        ToolbarItem(placement: .primaryAction) {
            Button { model.showInspector.toggle() } label: {
                Label(model.showInspector ? "Hide Inspector" : "Show Inspector", systemImage: "sidebar.trailing")
            }
            .help(model.showInspector ? "Hide the inspector" : "Show the inspector")
        }
    }

    private var phoneLinkTitle: String {
        let n = model.live.phoneClients
        return n > 0 ? "Phone Link (\(n) Connected)…" : "Phone Link…"
    }

    private var crewMode: Binding<CrewMode> {
        Binding(get: { model.settings?.crewMode ?? .single },
                set: { mode in Task { await model.setCrewMode(mode) } })
    }
}

// MARK: - Sidebar

private struct SidebarView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        List(selection: selection) {
            Section {
                ForEach(projects) { p in
                    ProjectRow(project: p, isActive: p.id == model.settings?.activeProjectId)
                        .tag(p.id)
                        .contextMenu {
                            Button("Reveal in Finder") {
                                NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: p.cwd)])
                            }
                            Divider()
                            Button("Remove from KEY", role: .destructive) {
                                Task { await model.removeProject(p.id) }
                            }
                            .disabled(model.live.status.isBusy)
                        }
                }
            } header: {
                HStack {
                    Text("Projects")
                    Spacer()
                    Button { Task { await model.addProject() } } label: {
                        Label("Add Project", systemImage: "plus")
                            .labelStyle(.iconOnly)
                            .frame(width: 20, height: 20)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                    .help("Add a project (⌘O)")
                    .disabled(model.live.status.isBusy)
                }
            }

            Section("Crew") {
                if model.state.crew.isEmpty {
                    SettingsLink {
                        Text("Add Models in Settings…")
                    }
                }
                ForEach(model.state.crew) { m in
                    CrewRow(member: m,
                            isLead: m.member.id == model.state.lead?.member.id,
                            isWorking: model.state.status.isBusy && m.state == .working)
                }
            }
        }
        .listStyle(.sidebar)
    }

    private var projects: [ProjectInfo] {
        (model.settings?.projects ?? []).sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    private var selection: Binding<String?> {
        Binding(
            get: { model.settings?.activeProjectId },
            set: { id in
                guard let id else { return }
                Task { await model.selectProject(id) }
            }
        )
    }
}

private struct ProjectRow: View {
    @Environment(AppModel.self) private var model
    let project: ProjectInfo
    let isActive: Bool

    var body: some View {
        HStack {
            Label(project.name, systemImage: "folder")
            Spacer(minLength: 4)
            if isActive && model.live.status.isBusy {
                ProgressView()
                    .controlSize(.mini)
                    .accessibilityLabel(model.live.status.title)
            } else if isActive && model.hasChanges {
                Circle()
                    .fill(.tint)
                    .frame(width: 6, height: 6)
                    .accessibilityLabel("Changes ready to apply")
            }
        }
        .help(project.cwd)
    }
}

private struct CrewRow: View {
    let member: CrewStatus
    let isLead: Bool
    let isWorking: Bool

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            StatusDot(color: member.member.provider.tint, hollow: !available, pulsing: isWorking)
                .alignmentGuide(.firstTextBaseline) { d in d[VerticalAlignment.center] + 4 }
            VStack(alignment: .leading, spacing: 1) {
                Text(shortName(member.name))
                    .lineLimit(1)
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
        .help(Format.usage(member.member.provider, member.usage))
        .accessibilityElement(children: .combine)
        .accessibilityValue(Text(isWorking ? "Working" : ""))
    }

    private var available: Bool {
        member.member.enabled && member.ready && member.state != .exhausted && member.state != .offline
    }

    private var subtitle: String {
        if !member.member.enabled { return "Off" }
        switch member.state {
        case .exhausted: return "Out of usage"
        case .offline: return "Offline"
        case .idle, .working: break
        }
        if !member.ready { return "Not set up" }
        if member.role == .advisor { return "Advisor" }
        if isLead { return "Lead" }
        if let pct = member.usage.leftPct { return "\(Int(pct.rounded()))% left" }
        return Format.usage(member.member.provider, member.usage)
    }
}

/// An 8 pt provider dot. Hollow when the member can't work right now (the row
/// says why in words); gently pulses while it works, unless Reduce Motion is on.
struct StatusDot: View {
    let color: Color
    let hollow: Bool
    let pulsing: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let animate = pulsing && !reduceMotion
        TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: !animate)) { context in
            dot.opacity(animate ? Self.pulse(at: context.date) : 1)
        }
        .frame(width: 8, height: 8)
        .accessibilityHidden(true)
    }

    @ViewBuilder private var dot: some View {
        if hollow {
            Circle().strokeBorder(color, lineWidth: 1.5)
        } else {
            Circle().fill(color)
        }
    }

    /// 0.4 ↔ 1 over 1.2 s.
    static func pulse(at date: Date) -> Double {
        let phase = date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.2) / 1.2
        return 0.7 + 0.3 * cos(phase * 2 * .pi)
    }
}

extension ProviderID {
    /// The only colour in the window besides status: which company runs a member.
    var tint: Color {
        switch self {
        case .anthropic, .claudePlan: .orange
        case .openai, .chatgpt: .teal
        case .deepseek: .indigo
        case .local: .gray
        }
    }
}
