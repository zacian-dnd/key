import AppKit
import KeyCore
import SwiftUI

@main
struct KeyApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var model = AppModel()

    var body: some Scene {
        Window("KEY", id: "main") {
            ContentView()
                .environment(model)
                .frame(minWidth: 960, minHeight: 600)
                .task {
                    delegate.model = model
                    await model.start()
                }
        }
        .defaultSize(width: 1360, height: 840)
        .commands { KeyCommands(model: model) }

        Settings {
            SettingsView()
                .environment(model)
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    weak var model: AppModel?

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Also when started with `swift run`, outside an app bundle.
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) {
        MainActor.assumeIsolated { model?.shutdown() }
    }
}

/// Every command lives in the menu bar, with the standard shortcuts; the
/// toolbar only repeats the most used ones.
struct KeyCommands: Commands {
    let model: AppModel

    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button("New Task") { Task { await model.newTask() } }
                .keyboardShortcut("n")
                .disabled(model.phase != .ready || model.live.status.isBusy)
            Divider()
            Button("Add Project…") { Task { await model.addProject() } }
                .keyboardShortcut("o")
                .disabled(model.phase != .ready || model.live.status.isBusy)
            Button("Import Projects…") { model.sheet = .importProjects }
                .disabled(model.phase != .ready)
        }

        SidebarCommands()
        InspectorCommands()

        CommandMenu("Mission") {
            Button("Run") { Task { await model.run() } }
                .keyboardShortcut(.return, modifiers: .command)
                .disabled(!model.canSend)
            Button("Stop") { Task { await model.stop() } }
                .keyboardShortcut(".", modifiers: .command)
                .disabled(!model.live.status.isBusy)
            Divider()
            Button("Apply Changes") { Task { await model.applyMission() } }
                .keyboardShortcut("a", modifiers: [.command, .shift])
                .disabled(!model.canApply)
            Button("Discard Changes…") { model.confirmingDiscard = true }
                .disabled(!model.canDiscard)
            Button("Undo All…") { model.confirmingUndoAll = true }
                .disabled(!model.canUndoAll)
            Divider()
            Picker("Crew Mode", selection: crewMode) {
                ForEach(CrewMode.allCases) { mode in
                    Text(mode.title).tag(mode)
                }
            }
            .disabled(model.settings == nil || model.live.status.isBusy)
            Divider()
            Button("Show All Changes") {
                model.selectedCheckpoint = nil
                model.openChanges()
            }
            .disabled(model.live.mission == nil || model.isReplaying)
            Button("Show Checkpoints") {
                model.inspectorTab = .checkpoints
                model.showInspector = true
            }
            .disabled(model.live.mission == nil)
            Divider()
            Button("Watch a Demo") { Task { await model.startDemo() } }
                .disabled(model.phase != .ready || model.live.status.isBusy)
            Button("Refresh Usage") { Task { await model.refreshUsage() } }
                .disabled(model.phase != .ready)
        }

        CommandGroup(before: .windowList) {
            Button("Replays…") { model.sheet = .replays }
                .keyboardShortcut("r", modifiers: [.command, .shift])
                .disabled(model.phase != .ready || model.activeProject == nil)
            Button("Skills…") { model.sheet = .skills }
                .keyboardShortcut("k", modifiers: [.command, .shift])
                .disabled(model.phase != .ready)
            Button("Phone Link…") { model.sheet = .phoneLink }
                .keyboardShortcut("l", modifiers: [.command, .shift])
                .disabled(model.phase != .ready)
            Divider()
        }
    }

    private var crewMode: Binding<CrewMode> {
        Binding(get: { model.settings?.crewMode ?? .single },
                set: { mode in Task { await model.setCrewMode(mode) } })
    }
}
