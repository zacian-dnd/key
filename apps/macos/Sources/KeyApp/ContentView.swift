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
                        .font(.system(.caption, design: .monospaced))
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

private struct MainView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        NavigationSplitView {
            SidebarView()
                .navigationSplitViewColumnWidth(min: 190, ideal: 220, max: 300)
        } content: {
            ActivityView()
                .navigationSplitViewColumnWidth(min: 340, ideal: 420, max: 620)
        } detail: {
            MapView()
                .inspector(isPresented: $model.showInspector) {
                    InspectorView()
                        .inspectorColumnWidth(min: 260, ideal: 300, max: 420)
                }
        }
        .navigationTitle(title)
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
    }

    private var title: String {
        if model.mapMode == .galaxy { return "All Projects" }
        return model.activeProject?.name ?? "KEY"
    }

    private var subtitle: String {
        if let r = model.replay { return "Replay · \(r.summary.title)" }
        let s = model.live
        if s.status == .running, let who = s.thinking { return "\(who) is thinking…" }
        if let note = s.statusNote, s.status.isBusy || s.status == .error { return "\(s.status.title) · \(note)" }
        if let lead = s.lead { return "\(s.status.title) · \(lead.name)" }
        return s.status.title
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

private struct MainToolbar: ToolbarContent {
    @Environment(AppModel.self) private var model

    var body: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            Picker("View", selection: mapMode) {
                ForEach(MapMode.allCases) { mode in
                    Label(mode.title, systemImage: mode.symbol).tag(mode)
                }
            }
            .pickerStyle(.segmented)
            .labelStyle(.titleOnly)
            .help("Switch between all projects, this project’s map and the crew")
        }
        ToolbarItemGroup(placement: .primaryAction) {
            if model.live.status.isBusy {
                Button { Task { await model.stop() } } label: {
                    Label("Stop", systemImage: "stop.fill")
                }
                .help("Stop the mission (⌘.)")
            } else {
                Button { Task { await model.newSession() } } label: {
                    Label("New Session", systemImage: "square.and.pencil")
                }
                .help("Start a fresh session in this project (⌘N)")
                .disabled(model.isReplaying)
            }
            Button { model.sheet = .phoneLink } label: {
                Label("Phone Link", systemImage: model.live.phoneClients > 0 ? "iphone.radiowaves.left.and.right" : "iphone")
            }
            .help(model.live.phoneClients > 0 ? "Phone Link · \(model.live.phoneClients) connected" : "Phone Link")
            Button { withAnimation(Motion.standard) { model.showInspector.toggle() } } label: {
                Label("Inspector", systemImage: "sidebar.trailing")
            }
            .help("Show or hide the inspector (⌥⌘I)")
        }
    }

    private var mapMode: Binding<MapMode> {
        Binding(get: { model.mapMode }, set: { m in withAnimation(Motion.standard) { model.mapMode = m } })
    }
}

// MARK: - Sidebar

private enum SidebarItem: Hashable {
    case galaxy
    case project(String)
}

private struct SidebarView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        List(selection: selection) {
            Label("All Projects", systemImage: "sparkles")
                .tag(SidebarItem.galaxy)
            Section("Projects") {
                ForEach(projects) { p in
                    ProjectRow(project: p, isActive: p.id == model.settings?.activeProjectId)
                        .tag(SidebarItem.project(p.id))
                        .contextMenu {
                            Button("Show in Finder") {
                                NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: p.cwd)])
                            }
                            Divider()
                            Button("Remove from KEY", role: .destructive) {
                                Task { await model.removeProject(p.id) }
                            }
                            .disabled(model.live.status.isBusy)
                        }
                }
            }
        }
        .listStyle(.sidebar)
        .overlay {
            if projects.isEmpty {
                ContentUnavailableView {
                    Label("No Projects", systemImage: "folder")
                } description: {
                    Text("Add a folder to give KEY something to work on.")
                } actions: {
                    Button("Add Project…") { Task { await model.addProject() } }
                }
            }
        }
        .toolbar {
            ToolbarItem {
                Menu {
                    Button("Add Project…") { Task { await model.addProject() } }
                    Button("Import from Other Tools…") { model.sheet = .importProjects }
                } label: {
                    Label("Add Project", systemImage: "plus")
                }
                .help("Add a project")
                .disabled(model.live.status.isBusy)
            }
        }
    }

    private var projects: [ProjectInfo] {
        (model.settings?.projects ?? []).sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    private var selection: Binding<SidebarItem?> {
        Binding(
            get: {
                if model.mapMode == .galaxy { return .galaxy }
                return model.settings.map { .project($0.activeProjectId) }
            },
            set: { item in
                switch item {
                case .galaxy:
                    withAnimation(Motion.standard) { model.mapMode = .galaxy }
                case .project(let id):
                    Task { await model.selectProject(id) }
                case nil:
                    break
                }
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
                ProgressView().controlSize(.mini)
                    .accessibilityLabel(model.live.status.title)
            } else if isActive, model.live.mission?.status == .pending {
                Image(systemName: "circle.fill")
                    .font(.system(size: 7))
                    .foregroundStyle(.tint)
                    .accessibilityLabel("Changes ready to apply")
            }
        }
        .help(project.cwd)
    }
}
