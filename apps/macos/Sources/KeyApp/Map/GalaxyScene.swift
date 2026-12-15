import AppKit
import KeyCore
import SceneKit

/// Every project as a star. The one you're in shines brightest; click a star to go there.
@MainActor
final class GalaxyScene {
    let scene = SCNScene()
    let camera = SCNNode()

    private let root = SCNNode()
    private var stars: [String: SCNNode] = [:]
    private var labels: [String: LabelNode] = [:]
    private let selectionRing = SceneNodes.ring(radius: 0.55, pipe: 0.014, color: SceneStyle.selection)
    private var activeId = ""
    private var busy = false

    init() {
        scene.background.contents = SceneStyle.background
        scene.rootNode.addChildNode(SceneNodes.starfield(count: 2400))
        scene.rootNode.addChildNode(root)

        let cam = SCNCamera()
        cam.fieldOfView = 40
        cam.zNear = 0.1
        cam.zFar = 400
        cam.wantsHDR = true
        cam.bloomIntensity = 0.7
        cam.bloomThreshold = 0.8
        cam.bloomBlurRadius = 12
        cam.wantsExposureAdaptation = false
        camera.camera = cam
        scene.rootNode.addChildNode(camera)
        resetCamera(animated: false)

        // A faint core so the spiral has a centre.
        let core = SceneNodes.glow(color: NSColor(calibratedRed: 0.75, green: 0.7, blue: 1, alpha: 0.5), size: 7)
        root.addChildNode(core)

        if !Motion.reduce {
            root.runAction(.repeatForever(.rotateBy(x: 0, y: .pi * 2, z: 0, duration: 900)), forKey: "turn")
        }
    }

    func resetCamera(animated: Bool = true) {
        SCNTransaction.begin()
        SCNTransaction.animationDuration = animated && !Motion.reduce ? 0.6 : 0
        SCNTransaction.animationTimingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        camera.position = SCNVector3(0, 9, 12)
        camera.look(at: SCNVector3(0, 0, 0))
        SCNTransaction.commit()
    }

    /// Places on a two-armed spiral, most recently used nearest the centre.
    private static func position(_ index: Int, id: String) -> SCNVector3 {
        let arm = CGFloat(index % 2) * .pi
        let step = CGFloat(index / 2)
        let r = 1.4 + sqrt(step + 1) * 1.55
        let a = arm + step * 0.75
        let y = (fraction(stableHash(id), 0) - 0.5) * 0.5
        return SCNVector3(r * cos(a), y, r * sin(a))
    }

    func sync(projects: [ProjectInfo], activeId: String, busy: Bool) {
        let ordered = projects.sorted { $0.lastUsed > $1.lastUsed }
        let ids = Set(ordered.map(\.id))
        for (id, node) in stars where !ids.contains(id) {
            node.runAction(.sequence([.fadeOut(duration: 0.3), .removeFromParentNode()]))
            stars[id] = nil
            labels[id] = nil
        }

        for (i, p) in ordered.enumerated() {
            let node = stars[p.id] ?? makeStar(p)
            labels[p.id]?.set(p.name)
            SceneMotion.move(node, to: Self.position(i, id: p.id), duration: 0.9)

            let isActive = p.id == activeId
            let star = node.childNode(withName: "star", recursively: false)
            let glow = node.childNode(withName: "glow", recursively: false)
            let s: CGFloat = isActive ? 1.5 : 1
            star?.scale = SCNVector3(s, s, s)
            glow?.opacity = isActive ? 1 : 0.55
            star?.removeAction(forKey: "breathe")
            if isActive && busy && !Motion.reduce {
                let up = SCNAction.scale(to: s * 1.18, duration: 0.9)
                up.timingMode = .easeInEaseOut
                let down = SCNAction.scale(to: s, duration: 0.9)
                down.timingMode = .easeInEaseOut
                star?.runAction(.repeatForever(.sequence([up, down])), forKey: "breathe")
            }
        }
        self.activeId = activeId
        self.busy = busy
        if let n = stars[activeId] {
            selectionRing.removeFromParentNode()
            n.addChildNode(selectionRing)
        } else {
            selectionRing.removeFromParentNode()
        }
    }

    private func makeStar(_ p: ProjectInfo) -> SCNNode {
        let node = SCNNode()
        node.name = "sel:project:\(p.id)"
        let tint = NSColor(calibratedRed: 0.86, green: 0.9, blue: 1, alpha: 1)

        let sphere = SCNSphere(radius: 0.16)
        sphere.segmentCount = 32
        sphere.materials = [SceneNodes.flat(tint)]
        let star = SCNNode(geometry: sphere)
        star.name = "star"
        node.addChildNode(star)

        let glow = SceneNodes.glow(color: tint, size: 1.3)
        glow.name = "glow"
        node.addChildNode(glow)

        let label = LabelNode(fontSize: 13)
        label.position = SCNVector3(0, -0.45, 0)
        label.name = node.name
        node.addChildNode(label)
        labels[p.id] = label

        node.opacity = 0
        root.addChildNode(node)
        node.runAction(.fadeIn(duration: Motion.reduce ? 0.1 : 0.4))
        stars[p.id] = node
        return node
    }

    /// The project a click landed on.
    func projectID(for node: SCNNode?) -> String? {
        var n = node
        while let cur = n {
            if let name = cur.name, name.hasPrefix("sel:project:") { return String(name.dropFirst(12)) }
            n = cur.parent
        }
        return nil
    }
}

/// The crew on the bridge: one seat per model, the lead in the middle.
@MainActor
final class CrewScene {
    let scene = SCNScene()
    let camera = SCNNode()

    private var seats: [String: SCNNode] = [:]
    private var labels: [String: LabelNode] = [:]
    private var states: [String: CrewStatus.State] = [:]

    init() {
        scene.background.contents = SceneStyle.background
        scene.rootNode.addChildNode(SceneNodes.starfield())

        let cam = SCNCamera()
        cam.fieldOfView = 36
        cam.zNear = 0.1
        cam.zFar = 400
        cam.wantsHDR = true
        cam.bloomIntensity = 0.5
        cam.bloomThreshold = 0.85
        cam.bloomBlurRadius = 8
        cam.wantsExposureAdaptation = false
        camera.camera = cam
        scene.rootNode.addChildNode(camera)
        resetCamera(animated: false)

        let key = SCNNode()
        key.light = SCNLight()
        key.light!.type = .directional
        key.light!.intensity = 900
        key.eulerAngles = SCNVector3(-0.9, 0.4, 0)
        scene.rootNode.addChildNode(key)
        let ambient = SCNNode()
        ambient.light = SCNLight()
        ambient.light!.type = .ambient
        ambient.light!.intensity = 260
        scene.rootNode.addChildNode(ambient)

        // The deck: a dark disc with a soft edge.
        let deck = SCNCylinder(radius: 5.2, height: 0.04)
        deck.radialSegmentCount = 96
        deck.materials = [SceneNodes.lit(NSColor(white: 0.12, alpha: 1), roughness: 0.35, metalness: 0.5)]
        let deckNode = SCNNode(geometry: deck)
        deckNode.position = SCNVector3(0, -0.02, 0)
        deckNode.categoryBitMask = SceneNodes.decoration
        scene.rootNode.addChildNode(deckNode)
        let edge = SceneNodes.ring(radius: 5.2, pipe: 0.012, color: NSColor(white: 1, alpha: 0.12))
        scene.rootNode.addChildNode(edge)
    }

    func resetCamera(animated: Bool = true) {
        SCNTransaction.begin()
        SCNTransaction.animationDuration = animated && !Motion.reduce ? 0.6 : 0
        SCNTransaction.animationTimingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        camera.position = SCNVector3(0, 4.2, 8.5)
        camera.look(at: SCNVector3(0, 0.6, 0))
        SCNTransaction.commit()
    }

    private static func seatPosition(_ i: Int, of n: Int) -> SCNVector3 {
        // The lead (index 0) sits in the middle; others fan out left and right.
        let side = i == 0 ? 0 : (i % 2 == 1 ? -1 : 1)
        let rank = (i + 1) / 2
        let spread: CGFloat = n <= 3 ? 0.62 : min(0.62, 2.4 / CGFloat(max(1, n - 1)))
        let a = CGFloat(side * rank) * spread
        let r: CGFloat = 3.2
        return SCNVector3(r * sin(a), 0, -r * cos(a) + 2.6)
    }

    func sync(crew: [CrewStatus], leadId: String?) {
        // The lead first, then the rest in their saved order.
        let ordered = crew.filter { $0.member.id == leadId } + crew.filter { $0.member.id != leadId }
        let ids = Set(ordered.map(\.member.id))
        for (id, node) in seats where !ids.contains(id) {
            node.runAction(.sequence([.fadeOut(duration: 0.3), .removeFromParentNode()]))
            seats[id] = nil
            labels[id] = nil
            states[id] = nil
        }

        for (i, m) in ordered.enumerated() {
            let id = m.member.id
            let node = seats[id] ?? makeSeat(m)
            let shortName = m.name.split(separator: "·").first.map { $0.trimmingCharacters(in: .whitespaces) } ?? m.name
            labels[id]?.set(shortName, secondary: id == leadId ? "Lead" : m.role == .advisor ? "Advisor" : "")
            SceneMotion.move(node, to: Self.seatPosition(i, of: ordered.count), duration: 0.8)
            node.opacity = m.member.enabled ? 1 : 0.35

            if states[id] != m.state {
                states[id] = m.state
                let light = node.childNode(withName: "status", recursively: true)
                let color: NSColor = switch m.state {
                case .working: .controlAccentColor
                case .exhausted: .systemOrange
                case .offline: .systemGray
                case .idle: m.ready ? .systemGreen : .systemGray
                }
                light?.geometry?.firstMaterial?.diffuse.contents = color
                light?.removeAction(forKey: "breathe")
                if m.state == .working && !Motion.reduce {
                    let dim = SCNAction.fadeOpacity(to: 0.35, duration: 0.8)
                    dim.timingMode = .easeInEaseOut
                    let lit = SCNAction.fadeOpacity(to: 1, duration: 0.8)
                    lit.timingMode = .easeInEaseOut
                    light?.runAction(.repeatForever(.sequence([dim, lit])), forKey: "breathe")
                } else {
                    light?.opacity = 1
                }
            }
        }
    }

    private func makeSeat(_ m: CrewStatus) -> SCNNode {
        let node = SCNNode()
        node.name = "seat:\(m.member.id)"

        let base = SCNCylinder(radius: 0.5, height: 0.1)
        base.radialSegmentCount = 48
        base.materials = [SceneNodes.lit(NSColor(white: 0.3, alpha: 1), roughness: 0.3, metalness: 0.7)]
        let baseNode = SCNNode(geometry: base)
        baseNode.position = SCNVector3(0, 0.05, 0)
        node.addChildNode(baseNode)

        let figure = SCNCapsule(capRadius: 0.24, height: 0.95)
        figure.materials = [SceneNodes.lit(SceneStyle.color(m.member.provider), roughness: 0.4, metalness: 0.2)]
        let figureNode = SCNNode(geometry: figure)
        figureNode.position = SCNVector3(0, 0.6, 0)
        node.addChildNode(figureNode)

        let status = SCNTorus(ringRadius: 0.56, pipeRadius: 0.02)
        status.ringSegmentCount = 64
        status.materials = [SceneNodes.flat(.systemGray)]
        let statusNode = SCNNode(geometry: status)
        statusNode.name = "status"
        statusNode.position = SCNVector3(0, 0.11, 0)
        node.addChildNode(statusNode)

        let label = LabelNode(fontSize: 13)
        label.position = SCNVector3(0, 1.45, 0)
        node.addChildNode(label)
        labels[m.member.id] = label

        node.opacity = 0
        scene.rootNode.addChildNode(node)
        node.runAction(.fadeIn(duration: Motion.reduce ? 0.1 : 0.4))
        seats[m.member.id] = node
        return node
    }
}
