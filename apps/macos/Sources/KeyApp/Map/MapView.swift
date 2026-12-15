import KeyCore
import SceneKit
import SwiftUI

/// The three scenes live as long as the window, so switching views is instant
/// and nothing is rebuilt when SwiftUI re-creates a view.
@MainActor
final class MapScenes {
    let system = SystemScene()
    let galaxy = GalaxyScene()
    let crew = CrewScene()
}

struct MapView: View {
    @Environment(AppModel.self) private var model
    @State private var holder = MapScenesHolder()

    var body: some View {
        let scenes = holder.value
        ZStack {
            switch model.mapMode {
            case .system:
                SceneHost(scene: scenes.system.scene, camera: scenes.system.camera) { node in
                    select(scenes.system.selection(for: node))
                }
                .accessibilityLabel("Map of \(model.state.map.projectName). Planets are kinds of tools, the belt holds files, ships are models at work.")
            case .galaxy:
                SceneHost(scene: scenes.galaxy.scene, camera: scenes.galaxy.camera) { node in
                    if let id = scenes.galaxy.projectID(for: node) { Task { await model.selectProject(id) } }
                }
                .accessibilityLabel("All projects as stars. The brightest is the open project.")
            case .crew:
                SceneHost(scene: scenes.crew.scene, camera: scenes.crew.camera) { _ in }
                    .accessibilityLabel("The crew, one seat per model. The lead sits in the middle.")
            }
        }
        .background(Color(nsColor: SceneStyle.background))
        .overlay(alignment: .bottomLeading) { legend }
        .overlay(alignment: .bottomTrailing) {
            Button {
                switch model.mapMode {
                case .system: scenes.system.resetCamera()
                case .galaxy: scenes.galaxy.resetCamera()
                case .crew: scenes.crew.resetCamera()
                }
            } label: {
                Label("Reset View", systemImage: "scope")
            }
            .labelStyle(.iconOnly)
            .buttonStyle(.borderless)
            .padding(8)
            .background { Circle().fill(.regularMaterial) }
            .padding(12)
            .help("Reset the camera")
        }
        .overlay {
            if model.mapMode == .galaxy && (model.settings?.projects.isEmpty ?? true) {
                ContentUnavailableView("No Projects Yet", systemImage: "sparkles",
                                       description: Text("Each project you add appears here as a star."))
                    .foregroundStyle(.white)
            }
        }
        .onChange(of: systemKey, initial: true) { scenes.system.sync(model.state.map) }
        .onChange(of: model.selection, initial: true) { _, s in scenes.system.select(s) }
        .onChange(of: galaxyKey, initial: true) {
            scenes.galaxy.sync(projects: model.settings?.projects ?? [], activeId: model.settings?.activeProjectId ?? "",
                               busy: model.live.status.isBusy)
        }
        .onChange(of: crewKey, initial: true) {
            scenes.crew.sync(crew: model.state.crew, leadId: model.state.lead?.member.id)
        }
        .environment(\.colorScheme, .dark)
    }

    private func select(_ s: MapSelection?) {
        withAnimation(Motion.standard) {
            model.selection = s
            if s != nil { model.showInspector = true }
        }
    }

    // Change keys: the scenes sync only when what they show has changed.

    private var systemKey: String {
        "\(model.replay?.summary.id ?? "live")|\(model.state.map.revision)|\(model.state.map.projectPath)"
    }

    private var galaxyKey: String {
        let projects = model.settings?.projects.map { "\($0.id):\($0.name):\($0.lastUsed)" }.joined(separator: ",") ?? ""
        return "\(projects)|\(model.settings?.activeProjectId ?? "")|\(model.live.status.isBusy)"
    }

    private var crewKey: String {
        model.state.crew.map { "\($0.member.id):\($0.state.rawValue):\($0.ready):\($0.member.enabled):\($0.name)" }.joined(separator: ",")
            + "|\(model.state.lead?.member.id ?? "")"
    }

    @ViewBuilder private var legend: some View {
        if model.mapMode == .system {
            HStack(spacing: 14) {
                LegendDot(color: SceneStyle.color(FileNode.State.seen), title: "Found")
                LegendDot(color: SceneStyle.color(FileNode.State.read), title: "Read")
                LegendDot(color: SceneStyle.color(FileNode.State.written), title: "Edited")
            }
            .font(.caption)
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .background { Capsule().fill(.regularMaterial) }
            .padding(12)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("File colours: grey found, blue read, orange edited")
        }
    }
}

/// Holds the scenes in @State without rebuilding them each time the view is
/// re-created (a @State default is evaluated on every init; this one is cheap).
final class MapScenesHolder {
    private var made: MapScenes?
    @MainActor var value: MapScenes {
        if let made { return made }
        let s = MapScenes()
        made = s
        return s
    }
}

private struct LegendDot: View {
    let color: NSColor
    let title: String
    var body: some View {
        HStack(spacing: 5) {
            Circle().fill(Color(nsColor: color)).frame(width: 7, height: 7)
            Text(title)
        }
    }
}

/// An SCNView with orbit and zoom on the trackpad, and click-to-select.
struct SceneHost: NSViewRepresentable {
    let scene: SCNScene
    let camera: SCNNode
    var onClick: (SCNNode?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onClick: onClick) }

    func makeNSView(context: Context) -> SCNView {
        let v = SCNView(frame: .zero)
        v.scene = scene
        v.pointOfView = camera
        v.backgroundColor = SceneStyle.background
        v.antialiasingMode = .multisampling4X
        v.isPlaying = true
        v.preferredFramesPerSecond = 60
        v.allowsCameraControl = true
        v.defaultCameraController.interactionMode = .orbitTurntable
        v.defaultCameraController.inertiaEnabled = !Motion.reduce
        v.defaultCameraController.maximumVerticalAngle = 85
        v.defaultCameraController.minimumVerticalAngle = -10
        let click = NSClickGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.click(_:)))
        v.addGestureRecognizer(click)
        context.coordinator.view = v
        return v
    }

    func updateNSView(_ v: SCNView, context: Context) {
        context.coordinator.onClick = onClick
        if v.scene !== scene {
            v.scene = scene
            v.pointOfView = camera
        }
    }

    final class Coordinator: NSObject {
        var onClick: (SCNNode?) -> Void
        weak var view: SCNView?

        init(onClick: @escaping (SCNNode?) -> Void) { self.onClick = onClick }

        @objc func click(_ g: NSClickGestureRecognizer) {
            guard let v = view else { return }
            let hits = v.hitTest(g.location(in: v), options: [
                .searchMode: SCNHitTestSearchMode.closest.rawValue,
                .categoryBitMask: SceneNodes.selectable,
                .ignoreHiddenNodes: true,
            ])
            onClick(hits.first?.node)
        }
    }
}
