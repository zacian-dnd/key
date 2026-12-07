import AppKit
import KeyCore
import SceneKit

/// One project as a solar system: the project is the sun, each kind of tool is
/// a planet, files the crew finds form a belt, and each model flies a ship
/// out to the planet (and file) it is working on.
@MainActor
final class SystemScene {
    let scene = SCNScene()
    let camera = SCNNode()

    private let root = SCNNode()
    private let sun = SCNNode()
    private let sunLabel = LabelNode(fontSize: 15)
    private var planets: [Planet: SCNNode] = [:]
    private var planetLabels: [Planet: LabelNode] = [:]
    private var planetActive: [Planet: Date] = [:]
    private var files: [String: SCNNode] = [:]
    private var fileState: [String: FileNode.State] = [:]
    private var fileActive: [String: Date] = [:]
    private var ships: [String: SCNNode] = [:]
    private var shipTarget: [String: SCNVector3] = [:]
    private var shipLabels: [String: LabelNode] = [:]
    private var beams: [String: SCNNode] = [:]
    private let selectionRing = SceneNodes.ring(radius: 1, pipe: 0.015, color: SceneStyle.selection)

    private static let maxFiles = 900
    private static let dockRadius: CGFloat = 1.35
    private static let homeCamera = SCNVector3(0, 8.5, 13.5)

    init() {
        scene.background.contents = SceneStyle.background
        scene.rootNode.addChildNode(SceneNodes.starfield())
        scene.rootNode.addChildNode(root)

        let cam = SCNCamera()
        cam.fieldOfView = 38
        cam.zNear = 0.1
        cam.zFar = 400
        cam.wantsHDR = true
        cam.bloomIntensity = 0.6
        cam.bloomThreshold = 0.85
        cam.bloomBlurRadius = 10
        cam.wantsExposureAdaptation = false
        camera.camera = cam
        scene.rootNode.addChildNode(camera)
        resetCamera(animated: false)

        let ambient = SCNNode()
        ambient.light = SCNLight()
        ambient.light!.type = .ambient
        ambient.light!.intensity = 160
        scene.rootNode.addChildNode(ambient)

        // The sun: the project itself, and the light everything else is lit by.
        let sphere = SCNSphere(radius: 0.85)
        sphere.segmentCount = 64
        sphere.materials = [SceneNodes.flat(SceneStyle.sunColor)]
        sun.geometry = sphere
        sun.name = "sel:sun"
        let light = SCNLight()
        light.type = .omni
        light.intensity = 1400
        light.color = SceneStyle.sunColor
        sun.light = light
        sun.addChildNode(SceneNodes.glow(color: SceneStyle.sunColor, size: 5.2))
        sunLabel.position = SCNVector3(0, -1.25, 0)
        sunLabel.name = "sel:sun"
        sun.addChildNode(sunLabel)
        root.addChildNode(sun)

        // Planets on their orbits, spaced by the golden angle so none line up.
        for (i, p) in Planet.allCases.enumerated() {
            let r = Self.orbitRadius(i)
            root.addChildNode(SceneNodes.ring(radius: r, color: NSColor(white: 1, alpha: 0.07)))

            let node = SCNNode(geometry: {
                let s = SCNSphere(radius: 0.3)
                s.segmentCount = 48
                s.materials = [SceneNodes.lit(SceneStyle.color(p), roughness: 0.45)]
                return s
            }())
            node.name = "sel:planet:\(p.rawValue)"
            node.position = Self.planetPosition(i)
            let label = LabelNode()
            label.position = SCNVector3(0, -0.6, 0)
            label.name = node.name
            label.set(p.title)
            node.addChildNode(label)
            root.addChildNode(node)
            planets[p] = node
            planetLabels[p] = label
        }

        selectionRing.isHidden = true

        if !Motion.reduce {
            // One slow turn every ten minutes: alive, never distracting.
            root.runAction(.repeatForever(.rotateBy(x: 0, y: .pi * 2, z: 0, duration: 600)), forKey: "turn")
        }
    }

    static func orbitRadius(_ i: Int) -> CGFloat { 3.3 + CGFloat(i) * 0.85 }

    static func planetPosition(_ i: Int) -> SCNVector3 {
        let a = CGFloat(i) * 2.39996 + 0.6
        let r = orbitRadius(i)
        return SCNVector3(r * cos(a), 0, r * sin(a))
    }

    func resetCamera(animated: Bool = true) {
        SCNTransaction.begin()
        SCNTransaction.animationDuration = animated && !Motion.reduce ? 0.6 : 0
        SCNTransaction.animationTimingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        camera.position = Self.homeCamera
        camera.look(at: SCNVector3(0, -0.4, 0))
        SCNTransaction.commit()
    }

    // MARK: Sync

    func sync(_ map: MapState) {
        sunLabel.set(map.projectName.isEmpty ? "No Project" : map.projectName,
                     secondary: map.filesSeen > 0 ? "\(map.filesSeen) files" : "")
        syncPlanets(map)
        syncFiles(map)
        syncShips(map)
    }

    private func syncPlanets(_ map: MapState) {
        for p in Planet.allCases {
            let act = map.planets[p]
            let n = act?.counts.values.reduce(0, +) ?? 0
            planetLabels[p]?.set(p.title, secondary: n > 0 ? "\(n)" : "")
            if let t = act?.lastActive, t != planetActive[p] {
                planetActive[p] = t
                if let node = planets[p], let m = node.geometry?.firstMaterial {
                    SceneMotion.pulse(node, scale: 1.22)
                    SceneMotion.flash(m, color: SceneStyle.color(p).withAlphaComponent(1).blended(withFraction: 0.3, of: .white) ?? .white)
                }
            } else if act == nil {
                planetActive[p] = nil
            }
        }
    }

    private func syncFiles(_ map: MapState) {
        // Keep the belt readable: edited and read files first, then the rest.
        var shown = map.files.values.sorted { a, b in
            a.state != b.state ? a.state > b.state : (a.lastActive ?? .distantPast) > (b.lastActive ?? .distantPast)
        }
        if shown.count > Self.maxFiles { shown = Array(shown.prefix(Self.maxFiles)) }
        let keep = Set(shown.map(\.key))

        for (k, node) in files where !keep.contains(k) {
            node.removeFromParentNode()
            files[k] = nil
            fileState[k] = nil
            fileActive[k] = nil
        }

        for f in shown {
            let node: SCNNode
            if let existing = files[f.key] {
                node = existing
            } else {
                let geo: SCNGeometry = f.isDir ? SCNBox(width: 0.09, height: 0.09, length: 0.09, chamferRadius: 0.015) : SCNSphere(radius: 0.05)
                geo.materials = [SceneNodes.lit(SceneStyle.color(f.state), roughness: 0.7)]
                node = SCNNode(geometry: geo)
                node.name = "sel:file:\(f.key)"
                node.position = Self.beltPosition(f.key)
                node.opacity = 0
                root.addChildNode(node)
                node.runAction(.fadeIn(duration: Motion.reduce ? 0.1 : 0.35))
                files[f.key] = node
            }
            if fileState[f.key] != f.state {
                fileState[f.key] = f.state
                node.geometry?.firstMaterial?.diffuse.contents = SceneStyle.color(f.state)
            }
            if let t = f.lastActive, t != fileActive[f.key] {
                fileActive[f.key] = t
                SceneMotion.pulse(node, scale: 1.8)
                if let m = node.geometry?.firstMaterial { SceneMotion.flash(m, color: SceneStyle.color(f.state)) }
            }
        }
    }

    static func beltPosition(_ key: String) -> SCNVector3 {
        let h = stableHash(key)
        let a = fraction(h, 0) * 2 * .pi
        let r = 1.85 + fraction(h, 1) * 0.75
        let y = (fraction(h, 2) - 0.5) * 0.3
        return SCNVector3(r * cos(a), y, r * sin(a))
    }

    private func dockPosition(_ index: Int) -> SCNVector3 {
        let a = CGFloat(index) * 0.9 - .pi / 2
        return SCNVector3(Self.dockRadius * cos(a), 0.55, Self.dockRadius * sin(a))
    }

    private func syncShips(_ map: MapState) {
        let ordered = map.ships.values.sorted { a, b in a.isLead != b.isLead ? a.isLead : a.id < b.id }

        // Finished workers leave; ships no longer in the map vanish.
        for (id, node) in ships where map.ships[id] == nil || map.ships[id]?.phase == .done {
            removeBeam(id)
            ships[id] = nil
            shipTarget[id] = nil
            shipLabels[id] = nil
            node.removeAllActions()
            node.runAction(.sequence([.fadeOut(duration: Motion.reduce ? 0.1 : 0.5), .removeFromParentNode()]))
        }

        for (i, s) in ordered.enumerated() where s.phase != .done {
            let node = ships[s.id] ?? makeShip(s, at: dockPosition(i))
            shipLabels[s.id]?.set(s.name)
            if let body = node.childNode(withName: "body", recursively: false) {
                body.geometry?.firstMaterial?.emission.contents = s.failed ? NSColor.systemRed.withAlphaComponent(0.6) : SceneStyle.color(s.provider).withAlphaComponent(0.35)
            }

            let target: SCNVector3
            switch s.phase {
            case .outbound, .working:
                if let p = s.planet, let i = Planet.allCases.firstIndex(of: p) {
                    let pos = Self.planetPosition(i)
                    // Hover just above the planet, on the sun-facing side.
                    let toSun = pos * (-0.55 / max(pos.length, 0.01))
                    target = pos + toSun + SCNVector3(0, 0.45, 0)
                } else {
                    target = dockPosition(i)
                }
            case .docked, .returning, .done:
                target = dockPosition(i)
            }

            if shipTarget[s.id].map({ $0.distance(to: target) > 0.01 }) ?? true {
                shipTarget[s.id] = target
                removeBeam(s.id)
                node.look(at: root.convertPosition(target, to: nil), up: SCNVector3(0, 1, 0), localFront: SCNVector3(0, 0, 1))
                let fileKey = s.fileKey
                let id = s.id
                SceneMotion.move(node, to: target, duration: 0.8) { [weak self] in
                    guard let self, let fileKey else { return }
                    self.beam(from: id, to: fileKey)
                }
            } else if s.fileKey == nil {
                removeBeam(s.id)
            } else if beams[s.id] == nil, let k = s.fileKey, node.action(forKey: "move") == nil {
                beam(from: s.id, to: k)
            }
        }
    }

    private func makeShip(_ s: Ship, at pos: SCNVector3) -> SCNNode {
        let node = SCNNode()
        node.name = "sel:ship:\(s.id)"
        node.position = pos

        let size: CGFloat = s.isLead ? 1.0 : 0.75
        let hull = SCNCapsule(capRadius: 0.07 * size, height: 0.3 * size)
        hull.materials = [SceneNodes.lit(SceneStyle.color(s.provider), roughness: 0.3, metalness: 0.4)]
        let body = SCNNode(geometry: hull)
        body.name = "body"
        body.eulerAngles.x = .pi / 2 // lie along the direction of travel
        node.addChildNode(body)

        let engine = SceneNodes.glow(color: SceneStyle.color(s.provider), size: 0.35 * size)
        engine.position = SCNVector3(0, 0, -0.17 * size)
        node.addChildNode(engine)

        let label = LabelNode(fontSize: 11)
        label.position = SCNVector3(0, 0.25, 0)
        label.name = node.name
        label.set(s.name)
        node.addChildNode(label)

        node.opacity = 0
        root.addChildNode(node)
        node.runAction(.fadeIn(duration: Motion.reduce ? 0.1 : 0.4))
        ships[s.id] = node
        shipLabels[s.id] = label
        return node
    }

    // MARK: Beams

    private func beam(from shipID: String, to fileKey: String) {
        guard let ship = ships[shipID], let file = files[fileKey] else { return }
        removeBeam(shipID)
        let a = ship.position, b = file.position
        let len = a.distance(to: b)
        guard len > 0.05 else { return }
        let cyl = SCNCylinder(radius: 0.008, height: len)
        cyl.materials = [SceneNodes.flat(NSColor(white: 1, alpha: 0.55), transparent: true)]
        let node = SCNNode(geometry: cyl)
        node.position = (a + b) * 0.5
        node.categoryBitMask = SceneNodes.decoration
        root.addChildNode(node) // first, so look(at:) sees its place in the turning system
        // The roll of a thin cylinder is invisible; any up that is rarely parallel will do.
        node.look(at: root.convertPosition(b, to: nil), up: SCNVector3(0.267, 0.534, 0.802), localFront: SCNVector3(0, 1, 0))
        node.opacity = 0
        node.runAction(.fadeIn(duration: 0.2))
        beams[shipID] = node
    }

    private func removeBeam(_ shipID: String) {
        guard let b = beams.removeValue(forKey: shipID) else { return }
        b.runAction(.sequence([.fadeOut(duration: 0.2), .removeFromParentNode()]))
    }

    // MARK: Selection

    func selection(for node: SCNNode?) -> MapSelection? {
        var n = node
        while let cur = n {
            if let name = cur.name, name.hasPrefix("sel:") {
                let rest = name.dropFirst(4)
                if rest == "sun" { return .sun }
                if rest.hasPrefix("planet:"), let p = Planet(rawValue: String(rest.dropFirst(7))) { return .planet(p) }
                if rest.hasPrefix("file:") { return .file(String(rest.dropFirst(5))) }
                if rest.hasPrefix("ship:") { return .ship(String(rest.dropFirst(5))) }
            }
            n = cur.parent
        }
        return nil
    }

    func select(_ s: MapSelection?) {
        let target: SCNNode?
        let radius: CGFloat
        switch s {
        case .sun?: target = sun; radius = 1.15
        case .planet(let p)?: target = planets[p]; radius = 0.5
        case .file(let k)?: target = files[k]; radius = 0.16
        case .ship(let id)?: target = ships[id]; radius = 0.3
        case nil: target = nil; radius = 1
        }
        selectionRing.removeFromParentNode()
        guard let target else {
            selectionRing.isHidden = true
            return
        }
        selectionRing.isHidden = false
        selectionRing.scale = SCNVector3(radius, radius, radius)
        target.addChildNode(selectionRing)
        selectionRing.opacity = 0
        selectionRing.runAction(.fadeIn(duration: Motion.reduce ? 0.1 : 0.25))
    }
}
