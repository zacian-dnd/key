import AppKit
import KeyCore
import Observation
import SwiftUI
import UniformTypeIdentifiers

enum MapMode: String, CaseIterable, Identifiable {
    case galaxy, system, crew
    var id: String { rawValue }

    var title: String {
        switch self {
        case .galaxy: "All Projects"
        case .system: "Project"
        case .crew: "Crew"
        }
    }

    var symbol: String {
        switch self {
        case .galaxy: "sparkles"
        case .system: "circle.circle"
        case .crew: "person.3"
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
    var mapMode: MapMode = .system
    var selection: MapSelection?
    var showInspector = true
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

    /// What the window shows: a replay while one is open, otherwise the live mission.
    var state: MissionState { replay?.state ?? live }
    var isReplaying: Bool { replay != nil }
    var activeProject: ProjectInfo? { settings?.activeProject }
    var canRun: Bool { phase == .ready && !live.status.isBusy && !isReplaying && activeProject != nil }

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
        if case .mission = event { selectionStillValid() }
    }

    private func selectionStillValid() {
        guard let s = selection else { return }
        switch s {
        case .file(let k) where state.map.files[k] == nil: selection = nil
        case .ship(let id) where state.map.ships[id] == nil: selection = nil
        default: break
        }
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
        selection = nil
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
        guard id != settings?.activeProjectId else {
            mapMode = .system
            return
        }
        guard let s = await call("selectProject", [.string(id)], as: PublicSettings.self) else { return }
        settings = s
        if s.activeProjectId == id {
            enterProject(s)
            withAnimation(Motion.standard) { mapMode = .system }
        }
    }

    func addProject(path: String? = nil) async {
        let params: [JSONValue] = path.map { [.string($0)] } ?? []
        guard let result = await call("addProject", params, as: PublicSettings?.self), let s = result else { return }
        settings = s
        enterProject(s)
        withAnimation(Motion.standard) { mapMode = .system }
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
        selection = nil
    }

    func startDemo() async {
        replay = nil
        live.reset()
        if let ok = await call("startDemo", as: Bool.self), ok {
            demoRunning = true
            withAnimation(Motion.standard) { mapMode = .system }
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

    func rollback(to sha: String) async {
        await perform("rollbackMission", [.string(sha)])
        await refreshMission()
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
        selection = nil
        sheet = nil
        withAnimation(Motion.standard) { mapMode = .system }
        player.play()
    }

    func closeReplay() {
        replay?.pause()
        replay = nil
        selection = nil
    }

    // MARK: - Phone Link

    func setRemote(_ on: Bool) async {
        if let r = await call("setRemote", [.bool(on)], as: RemoteInfo.self) { remote = r }
        try? await reloadSettings()
    }
}

// MARK: - Motion

/// One motion vocabulary for the whole app: critically damped springs, and
/// nothing at all when Reduce Motion is on.
enum Motion {
    static var reduce: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }
    /// Moving and resizing things.
    static var standard: Animation? { reduce ? nil : .spring(response: 0.35, dampingFraction: 1) }
    /// Things appearing; a cross-fade under Reduce Motion.
    static var appear: Animation { reduce ? .easeInOut(duration: 0.15) : .spring(response: 0.3, dampingFraction: 1) }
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
