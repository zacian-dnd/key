import AppKit
import KeyCore
import Observation
import SwiftUI
import UniformTypeIdentifiers

enum InspectorTab: String, CaseIterable, Identifiable {
    case changes, checkpoints
    var id: String { rawValue }

    var title: String {
        switch self {
        case .changes: "Changes"
        case .checkpoints: "Checkpoints"
        }
    }
}

enum SheetKind: String, Identifiable {
    case skills, importProjects, phoneLink, replays
    var id: String { rawValue }
}

struct AppAlert: Identifiable {
    let id = UUID()
    var title: String
    var message: String
}

/// The app's state: the engine connection, the live mission and what's on screen.
@MainActor
@Observable
final class AppModel {
    enum Phase: Equatable {
        case starting
        case ready
        case failed(String)
    }

    var phase: Phase = .starting
    /// The live mission, built from engine events.
    var live = MissionState()
    var settings: PublicSettings?
    var remote: RemoteInfo?
    var showInspector = true
    var inspectorTab: InspectorTab = .changes
    /// The checkpoint picked on the rail or in the inspector; nil shows all changes.
    var selectedCheckpoint: String?
    /// The diff the inspector shows (the selected checkpoint's, or the whole mission's).
    var diff: UnifiedDiff?
    /// Which selection `diff` belongs to: a checkpoint's sha, or "all".
    var diffSource: String?
    var diffLoading = false
    var selectedFile: String?
    /// A checkpoint waiting for "Restore to Here" to be confirmed.
    var restoreTarget: Checkpoint?
    var confirmingUndoAll = false
    /// Bumped to move keyboard focus to the composer.
    var composerFocusRequest = 0
    var replay: ReplayPlayer?
    var sheet: SheetKind?
    var alert: AppAlert?
    var draft = ""
    var demoRunning = false
    var confirmingDiscard = false
    /// Recent engine output, shown when the engine fails to start.
    var engineLog: [String] = []

    @ObservationIgnored private var engine: EngineClient?
    @ObservationIgnored private var transport: ProcessTransport?
    @ObservationIgnored private var pump: Task<Void, Never>?
    @ObservationIgnored private var diffRequest = 0

    /// What the window shows: a replay while one is open, otherwise the live mission.
    var state: MissionState { replay?.state ?? live }
    var isReplaying: Bool { replay != nil }
    var activeProject: ProjectInfo? { settings?.activeProject }
    var canRun: Bool { phase == .ready && !live.status.isBusy && !isReplaying && activeProject != nil }
    var canSend: Bool { canRun && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// The live mission is still on its branch, waiting for Apply or Discard.
    var missionIsOpen: Bool { live.mission?.status.isOpen ?? false }

    /// The live mission has something to apply.
    var hasChanges: Bool {
        guard let m = live.mission, m.status.isOpen else { return false }
        return !(m.files ?? []).isEmpty || !m.checkpoints.isEmpty
    }

    var canApply: Bool { hasChanges && !live.status.isBusy && !isReplaying }
    var canDiscard: Bool { missionIsOpen && !live.status.isBusy && !isReplaying }
    var canUndoAll: Bool { canDiscard && !(live.mission?.checkpoints.isEmpty ?? true) }

    /// The shown mission's checkpoints, oldest first.
    var checkpoints: [Checkpoint] {
        (state.mission?.checkpoints ?? []).sorted { $0.time < $1.time }
    }

    /// `diff` matches what is selected now (not a previous checkpoint's).
    var diffIsCurrent: Bool { diff != nil && diffSource == (selectedCheckpoint ?? "all") }
    /// Loading the current selection's diff finished without one.
    var diffFailed: Bool { diff == nil && !diffLoading && diffSource == (selectedCheckpoint ?? "all") }

    var selectedCheckpointInfo: Checkpoint? {
        guard let sha = selectedCheckpoint else { return nil }
        return checkpoints.first { $0.sha == sha }
    }

    /// Changes whenever the inspector's diff should be fetched again.
    var diffKey: String {
        let m = live.mission
        return [selectedCheckpoint ?? "all", m?.id ?? "", m?.status.rawValue ?? "", m?.checkpoints.last?.sha ?? "",
                "\(m?.checkpoints.count ?? 0)", isReplaying ? "replay" : "live"].joined(separator: "|")
    }

    // MARK: - Engine lifecycle

    func start() async {
        guard engine == nil else { return }
        phase = .starting
        do {
            let (client, transport) = try EngineLauncher.launch { [weak self] text in
                Task { @MainActor in self?.appendLog(text) }
            }
            self.engine = client
            self.transport = transport
            await client.setHostHandler { req in await HostBridge.handle(req) }
            pump = Task { [weak self] in
                for await event in client.events {
                    self?.receive(event)
                }
                self?.engineStopped(client)
            }
            _ = try await client.waitUntilReady()
            try await reloadSettings()
            phase = .ready
            try? await client.perform("appReady")
            await refreshMission()
            remote = await call("getRemoteInfo", as: RemoteInfo.self)
        } catch {
            phase = .failed(error.localizedDescription)
            transport?.terminate()
            engine = nil
            transport = nil
        }
    }

    func restartEngine() async {
        pump?.cancel()
        transport?.terminate()
        engine = nil
        transport = nil
        live = MissionState()
        await start()
    }

    /// Close the engine's input so it stops the crew and exits, then wait a moment for it.
    func shutdown() {
        guard let transport else { return }
        transport.close()
        let deadline = Date().addingTimeInterval(2)
        while transport.isRunning && Date() < deadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.05))
        }
        transport.terminate()
    }

    private func engineStopped(_ client: EngineClient) {
        // Only for the engine we're still connected to (not one replaced by a restart).
        guard engine === client else { return }
        engine = nil
        if phase == .ready {
            phase = .failed("The KEY engine stopped unexpectedly. Restart it to continue; your project and settings are safe.")
        }
    }

    private func appendLog(_ text: String) {
        for line in text.split(separator: "\n", omittingEmptySubsequences: true) {
            engineLog.append(String(line))
        }
        if engineLog.count > 500 { engineLog.removeFirst(engineLog.count - 500) }
    }

    // MARK: - Calls

    func call<R: Decodable & Sendable>(_ method: String, _ params: [JSONValue] = [], as: R.Type = R.self) async -> R? {
        guard let engine else { return nil }
        do {
            return try await engine.call(method, params, as: R.self)
        } catch {
            show("Something Went Wrong", error.localizedDescription)
            return nil
        }
    }

    func perform(_ method: String, _ params: [JSONValue] = []) async {
        guard let engine else { return }
        do {
            try await engine.perform(method, params)
        } catch {
            show("Something Went Wrong", error.localizedDescription)
        }
    }

    func show(_ title: String, _ message: String) {
        alert = AppAlert(title: title, message: message)
    }

    // MARK: - Events

    private func receive(_ event: HudEvent) {
        switch event {
        case .project:
            // The phone switched projects: follow it.
            Task { try? await reloadSettings(resetMission: true) }
        case .status(let s, _) where s == .idle || s == .error:
            if demoRunning { demoRunning = false }
        case .remote:
            Task { remote = await call("getRemoteInfo", as: RemoteInfo.self) }
        case .loginURL(let url):
            // ChatGPT sign-in: finish it in the browser.
            if let u = URL(string: url) { NSWorkspace.shared.open(u) }
        default:
            break
        }
        live.apply(event)
        if case .mission = event { checkpointStillValid() }
    }

    /// Forget a selected checkpoint that a rollback (or a new mission) removed.
    private func checkpointStillValid() {
        guard let sha = selectedCheckpoint else { return }
        let exists = live.mission?.checkpoints.contains(where: { $0.sha == sha }) ?? false
        if !exists { selectedCheckpoint = nil }
    }

    // MARK: - Settings and projects

    func reloadSettings(resetMission: Bool = false) async throws {
        guard let engine else { throw EngineError.notRunning }
        let s = try await engine.call("getSettings", as: PublicSettings.self)
        let changed = s.activeProjectId != settings?.activeProjectId
        settings = s
        if changed || resetMission { enterProject(s) }
    }

    private func enterProject(_ s: PublicSettings) {
        replay = nil
        clearDiff()
        live.reset()
        live.projectId = s.activeProjectId
        if let p = s.activeProject {
            live.setProject(name: p.name, path: p.cwd)
        } else {
            live.setProject(name: "", path: "")
        }
        Task { await refreshMission() }
    }

    func save(_ patch: SettingsPatch) async {
        guard let p = try? JSONValue(encoding: patch) else { return }
        if let s = await call("saveSettings", [p], as: PublicSettings.self) { settings = s }
    }

    func selectProject(_ id: String) async {
        guard id != settings?.activeProjectId else { return }
        guard let s = await call("selectProject", [.string(id)], as: PublicSettings.self) else { return }
        settings = s
        if s.activeProjectId == id { enterProject(s) }
    }

    func addProject(path: String? = nil) async {
        let params: [JSONValue] = path.map { [.string($0)] } ?? []
        guard let result = await call("addProject", params, as: PublicSettings?.self), let s = result else { return }
        settings = s
        enterProject(s)
    }

    func removeProject(_ id: String) async {
        if let s = await call("removeProject", [.string(id)], as: PublicSettings.self) {
            let changed = s.activeProjectId != settings?.activeProjectId
            settings = s
            if changed { enterProject(s) }
        }
    }

    // MARK: - Missions

    func run() async {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, canRun else { return }
        draft = ""
        await perform("runTask", [.string(text)])
    }

    func stop() async { await perform("stop") }

    func newSession() async {
        await perform("newSession")
        live.reset()
        clearDiff()
    }

    /// File › New Task: a fresh session with the composer ready to type in.
    func newTask() async {
        if isReplaying { closeReplay() }
        await newSession()
        composerFocusRequest += 1
    }

    func startDemo() async {
        replay = nil
        live.reset()
        if let ok = await call("startDemo", as: Bool.self), ok {
            demoRunning = true
        }
    }

    func respond(_ request: PermissionRequest, _ decision: PermissionDecision) async {
        await perform("respondPermission", [.string(request.requestId), .string(decision.rawValue)])
    }

    func refreshMission() async {
        guard engine != nil else { return }
        let m = await call("getMission", as: MissionInfo?.self)
        live.setMission(m ?? nil)
    }

    func applyMission() async {
        if let r = await call("applyMission", as: OKMessage.self) {
            if !r.ok { show("Couldn’t Apply Changes", r.message) }
            await refreshMission()
        }
    }

    func discardMission() async {
        await perform("discardMission")
        await refreshMission()
    }

    /// Go back to a checkpoint; "start" undoes everything the mission did.
    func rollback(to sha: String) async {
        await perform("rollbackMission", [.string(sha)])
        if sha == "start" { selectedCheckpoint = nil }
        await refreshMission()
        checkpointStillValid()
    }

    func undoAll() async { await rollback(to: "start") }

    func setCrewMode(_ mode: CrewMode) async {
        await save(SettingsPatch(crewMode: mode))
    }

    // MARK: - Checkpoints and diffs

    /// Pick a checkpoint on the rail; picking it again goes back to all changes.
    func toggleCheckpoint(_ sha: String) {
        selectedCheckpoint = selectedCheckpoint == sha ? nil : sha
        if selectedCheckpoint != nil {
            inspectorTab = .changes
            showInspector = true
        }
    }

    /// Move the checkpoint selection along the rail (−1 earlier, +1 later).
    func stepCheckpoint(_ delta: Int) {
        let list = checkpoints
        guard !list.isEmpty else { return }
        let current = selectedCheckpoint.flatMap { sha in list.firstIndex { $0.sha == sha } }
        let next: Int
        if let current {
            next = min(max(current + delta, 0), list.count - 1)
        } else {
            next = delta < 0 ? list.count - 1 : 0
        }
        selectedCheckpoint = list[next].sha
    }

    /// Show the selected checkpoint's (or the mission's) changes in the inspector.
    func openChanges() {
        inspectorTab = .changes
        showInspector = true
    }

    func loadDiff() async {
        diffRequest += 1
        let request = diffRequest
        guard let engine, !isReplaying, live.mission != nil else {
            diff = nil
            diffSource = nil
            diffLoading = false
            return
        }
        let sha = selectedCheckpoint
        diffLoading = true
        var parsed: UnifiedDiff?
        do {
            let result: DiffResult?
            if let sha {
                result = try await engine.checkpointDiff(sha)
            } else {
                result = try await engine.missionDiff()
            }
            parsed = result.map { UnifiedDiff(parsing: $0.diff) }
        } catch {
            parsed = nil
        }
        // A newer request (another checkpoint picked meanwhile) wins.
        guard request == diffRequest else { return }
        diff = parsed
        diffSource = sha ?? "all"
        diffLoading = false
        if parsed?.file(selectedFile) == nil { selectedFile = parsed?.files.first?.path }
    }

    private func clearDiff() {
        selectedCheckpoint = nil
        selectedFile = nil
        diff = nil
        diffSource = nil
        restoreTarget = nil
    }

    func initGit() async {
        if let r = await call("initGit", as: OKMessage.self) {
            if !r.ok { show("Couldn’t Turn On Checkpoints", r.message) }
            await refreshMission()
        }
    }

    func refreshUsage() async { await perform("refreshUsage") }

    // MARK: - Replays

    func openReplay(_ id: String) async {
        guard let loaded = await call("loadReplay", [.string(id)], as: ReplayData?.self), let data = loaded else {
            show("Replay Unavailable", "This recording couldn’t be opened. It may have been removed.")
            return
        }
        let player = ReplayPlayer(data: data, project: activeProject)
        replay = player
        selectedCheckpoint = nil
        sheet = nil
        player.play()
    }

    func closeReplay() {
        replay?.pause()
        replay = nil
        selectedCheckpoint = nil
    }

    // MARK: - Phone Link

    func setRemote(_ on: Bool) async {
        if let r = await call("setRemote", [.bool(on)], as: RemoteInfo.self) { remote = r }
        try? await reloadSettings()
    }
}

// MARK: - Motion

/// One motion vocabulary for the whole app: critically damped springs (no
/// bounce: nothing here is flicked or thrown), and cuts or cross-fades when
/// Reduce Motion is on. Views read Reduce Motion from the environment.
enum Motion {
    /// The one spring: critically damped.
    static let spring = Animation.spring(response: 0.35, dampingFraction: 1)
    /// Moving and inserting things; a cut under Reduce Motion.
    static func move(reduceMotion: Bool) -> Animation? { reduceMotion ? nil : spring }
    /// Swapping content in place (the inspector when a checkpoint is picked).
    static let crossFade = Animation.easeInOut(duration: 0.15)
}

// MARK: - Host requests

/// Answers the engine's requests for open panels and Finder.
enum HostBridge {
    static func handle(_ req: HostRequest) async -> JSONValue {
        switch req {
        case .pick(let p):
            let urls = await pick(p)
            return urls.map { .array($0.map { .string($0.path) }) } ?? .null
        case .reveal(let path):
            await MainActor.run { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)]) }
            return .null
        case .openFolder(let path):
            _ = await MainActor.run { NSWorkspace.shared.open(URL(fileURLWithPath: path, isDirectory: true)) }
            return .null
        case .other:
            return .null
        }
    }

    @MainActor
    static func pick(_ p: PickRequest) async -> [URL]? {
        let panel = NSOpenPanel()
        panel.message = p.title
        panel.prompt = p.kind == .folder ? "Choose" : "Open"
        panel.canChooseDirectories = p.kind == .folder
        panel.canChooseFiles = p.kind == .file
        panel.canCreateDirectories = p.kind == .folder
        panel.allowsMultipleSelection = p.multiple ?? false
        if let exts = p.extensions, !exts.isEmpty {
            panel.allowedContentTypes = exts.compactMap { UTType(filenameExtension: $0) }
        }
        if let d = p.defaultPath, !d.isEmpty { panel.directoryURL = URL(fileURLWithPath: d) }
        NSApp.activate(ignoringOtherApps: true)
        let response: NSApplication.ModalResponse = await withCheckedContinuation { cont in
            if let window = NSApp.keyWindow ?? NSApp.mainWindow {
                panel.beginSheetModal(for: window) { cont.resume(returning: $0) }
            } else {
                panel.begin { cont.resume(returning: $0) }
            }
        }
        return response == .OK ? panel.urls : nil
    }
}
