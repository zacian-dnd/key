import AppKit
import KeyCore
import SceneKit

/// Colours, text and motion shared by the three map scenes.
enum SceneStyle {
    static let background = NSColor(calibratedRed: 0.018, green: 0.022, blue: 0.035, alpha: 1)
    static let sunColor = NSColor(calibratedRed: 1.0, green: 0.88, blue: 0.66, alpha: 1)
    static let selection = NSColor(white: 1, alpha: 0.85)

    static func color(_ planet: Planet) -> NSColor {
        switch planet {
        case .read: .systemBlue
        case .search: .systemTeal
        case .write: .systemOrange
        case .exec: .systemGreen
        case .fetch: .systemIndigo
        case .mcp: .systemPurple
        case .other: .systemGray
        }
    }

    static func color(_ state: FileNode.State) -> NSColor {
        switch state {
        case .seen: NSColor(white: 0.55, alpha: 1)
        case .read: .systemBlue
        case .written: .systemOrange
        }
    }

    static func color(_ provider: ProviderID?) -> NSColor {
        switch provider {
        case .anthropic?, .claudePlan?: NSColor(calibratedRed: 0.85, green: 0.47, blue: 0.34, alpha: 1)
        case .openai?, .chatgpt?: NSColor(calibratedRed: 0.3, green: 0.75, blue: 0.62, alpha: 1)
        case .deepseek?: NSColor(calibratedRed: 0.35, green: 0.5, blue: 0.95, alpha: 1)
        case .local?: NSColor(calibratedRed: 0.7, green: 0.7, blue: 0.75, alpha: 1)
        case nil: NSColor(white: 0.85, alpha: 1)
        }
    }
}

enum SceneMotion {
    /// A critically damped spring as an SCNAction timing curve: fast start, no overshoot.
    static let spring: SCNActionTimingFunction = { t in
        if t >= 1 { return 1 }
        let x = t * 9.2
        return 1 - (1 + x) * exp(-x)
    }

    /// Move a node, from wherever it is right now, so a new target never jumps.
    static func move(_ node: SCNNode, to target: SCNVector3, duration: TimeInterval = 0.7, key: String = "move", then: (() -> Void)? = nil) {
        node.removeAction(forKey: key)
        if Motion.reduce {
            node.position = target
            then?()
            return
        }
        let move = SCNAction.move(to: target, duration: duration)
        move.timingFunction = spring
        if let then {
            node.runAction(.sequence([move, .run { _ in DispatchQueue.main.async(execute: then) }]), forKey: key)
        } else {
            node.runAction(move, forKey: key)
        }
    }

    /// A short swell for something that just did work.
    static func pulse(_ node: SCNNode, scale: CGFloat = 1.3) {
        guard !Motion.reduce else { return }
        node.removeAction(forKey: "pulse")
        let up = SCNAction.scale(to: scale, duration: 0.12)
        up.timingMode = .easeOut
        let down = SCNAction.scale(to: 1, duration: 0.5)
        down.timingFunction = spring
        node.runAction(.sequence([up, down]), forKey: "pulse")
    }

    /// Let an emissive glow fade back down after activity.
    static func flash(_ material: SCNMaterial, color: NSColor, rest: NSColor = .black, duration: TimeInterval = 1.6) {
        SCNTransaction.begin()
        SCNTransaction.animationDuration = 0
        material.emission.contents = color
        SCNTransaction.commit()
        SCNTransaction.begin()
        SCNTransaction.animationDuration = Motion.reduce ? 0.3 : duration
        material.emission.contents = rest
        SCNTransaction.commit()
    }
}

/// FNV-1a, so a file keeps its place in the belt across launches.
func stableHash(_ s: String) -> UInt64 {
    var h: UInt64 = 0xcbf2_9ce4_8422_2325
    for b in s.utf8 {
        h ^= UInt64(b)
        h = h &* 0x100_0000_01b3
    }
    return h
}

/// A unit fraction (0..<1) from a hash, taking a different slice per `salt`.
func fraction(_ h: UInt64, _ salt: UInt64) -> CGFloat {
    CGFloat((h >> (salt * 10)) & 0x3FF) / 1024
}

extension SCNVector3 {
    static func + (a: SCNVector3, b: SCNVector3) -> SCNVector3 { SCNVector3(a.x + b.x, a.y + b.y, a.z + b.z) }
    static func - (a: SCNVector3, b: SCNVector3) -> SCNVector3 { SCNVector3(a.x - b.x, a.y - b.y, a.z - b.z) }
    static func * (a: SCNVector3, s: CGFloat) -> SCNVector3 { SCNVector3(a.x * s, a.y * s, a.z * s) }
    var length: CGFloat { sqrt(x * x + y * y + z * z) }
    func distance(to b: SCNVector3) -> CGFloat { (self - b).length }
}

// MARK: - Nodes

enum SceneNodes {
    /// Nodes that can be clicked carry the default mask; decoration doesn't, so
    /// a glow or an orbit line never swallows a click.
    static let selectable = 1
    static let decoration = 2

    /// A material that ignores lighting (labels, glows, the sun).
    static func flat(_ color: NSColor, transparent: Bool = false) -> SCNMaterial {
        let m = SCNMaterial()
        m.lightingModel = .constant
        m.diffuse.contents = color
        m.isDoubleSided = true
        if transparent {
            m.writesToDepthBuffer = false
            m.blendMode = .alpha
        }
        return m
    }

    static func lit(_ color: NSColor, roughness: CGFloat = 0.6, metalness: CGFloat = 0.05) -> SCNMaterial {
        let m = SCNMaterial()
        m.lightingModel = .physicallyBased
        m.diffuse.contents = color
        m.roughness.contents = roughness
        m.metalness.contents = metalness
        m.emission.contents = NSColor.black
        return m
    }

    /// Thousands of faint stars on a far sphere. Deterministic, so it never shuffles.
    static func starfield(count: Int = 1600, radius: CGFloat = 90) -> SCNNode {
        var rng = SplitMix(seed: 7)
        var points: [SCNVector3] = []
        var colors: [Float] = []
        points.reserveCapacity(count)
        for _ in 0..<count {
            let u = CGFloat(rng.next()) * 2 - 1
            let a = CGFloat(rng.next()) * 2 * .pi
            let r = sqrt(1 - u * u)
            points.append(SCNVector3(radius * r * cos(a), radius * u, radius * r * sin(a)))
            let b = Float(0.25 + rng.next() * 0.55)
            colors += [b, b, min(1, b * 1.08), 1]
        }
        let source = SCNGeometrySource(vertices: points)
        let colorData = colors.withUnsafeBufferPointer { Data(buffer: $0) }
        let colorSource = SCNGeometrySource(data: colorData, semantic: .color, vectorCount: count, usesFloatComponents: true,
                                            componentsPerVector: 4, bytesPerComponent: MemoryLayout<Float>.size,
                                            dataOffset: 0, dataStride: MemoryLayout<Float>.size * 4)
        let indices = (0..<Int32(count)).map { $0 }
        let element = SCNGeometryElement(indices: indices, primitiveType: .point)
        element.pointSize = 2
        element.minimumPointScreenSpaceRadius = 0.6
        element.maximumPointScreenSpaceRadius = 1.6
        let geo = SCNGeometry(sources: [source, colorSource], elements: [element])
        let m = SCNMaterial()
        m.lightingModel = .constant
        m.diffuse.contents = NSColor.white
        geo.materials = [m]
        let node = SCNNode(geometry: geo)
        node.name = "starfield"
        node.categoryBitMask = decoration
        return node
    }

    /// A soft round glow, drawn once and reused.
    static let glowImage: NSImage = {
        let size = 128
        let img = NSImage(size: NSSize(width: size, height: size))
        img.lockFocus()
        let g = NSGradient(colors: [NSColor(white: 1, alpha: 0.9), NSColor(white: 1, alpha: 0.25), NSColor(white: 1, alpha: 0)],
                           atLocations: [0, 0.25, 1], colorSpace: .sRGB)
        g?.draw(in: NSRect(x: 0, y: 0, width: size, height: size), relativeCenterPosition: .zero)
        img.unlockFocus()
        return img
    }()

    static func glow(color: NSColor, size: CGFloat) -> SCNNode {
        let plane = SCNPlane(width: size, height: size)
        let m = SCNMaterial()
        m.lightingModel = .constant
        m.diffuse.contents = glowImage
        m.multiply.contents = color
        m.blendMode = .add
        m.writesToDepthBuffer = false
        m.isDoubleSided = true
        plane.materials = [m]
        let node = SCNNode(geometry: plane)
        node.constraints = [SCNBillboardConstraint()]
        node.renderingOrder = -1
        node.categoryBitMask = decoration
        return node
    }

    static func ring(radius: CGFloat, pipe: CGFloat = 0.006, color: NSColor) -> SCNNode {
        let t = SCNTorus(ringRadius: radius, pipeRadius: pipe)
        t.ringSegmentCount = 160
        t.pipeSegmentCount = 8
        t.materials = [flat(color, transparent: true)]
        let node = SCNNode(geometry: t)
        node.categoryBitMask = decoration
        return node
    }
}

/// A camera-facing text label. Re-renders only when its text changes.
final class LabelNode: SCNNode {
    private(set) var text = ""
    private var secondary = ""
    private let fontSize: CGFloat
    private let worldPerPoint: CGFloat

    init(fontSize: CGFloat = 13, worldPerPoint: CGFloat = 0.012) {
        self.fontSize = fontSize
        self.worldPerPoint = worldPerPoint
        super.init()
        constraints = [SCNBillboardConstraint()]
        renderingOrder = 10
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func set(_ text: String, secondary: String = "") {
        guard text != self.text || secondary != self.secondary else { return }
        self.text = text
        self.secondary = secondary
        let s = NSMutableAttributedString(string: text, attributes: [
            .font: NSFont.systemFont(ofSize: fontSize, weight: .semibold),
            .foregroundColor: NSColor(white: 1, alpha: 0.95),
        ])
        if !secondary.isEmpty {
            s.append(NSAttributedString(string: "  " + secondary, attributes: [
                .font: NSFont.monospacedDigitSystemFont(ofSize: fontSize - 1, weight: .regular),
                .foregroundColor: NSColor(white: 1, alpha: 0.6),
            ]))
        }
        let shadow = NSShadow()
        shadow.shadowColor = NSColor(white: 0, alpha: 0.8)
        shadow.shadowBlurRadius = 3
        s.addAttribute(.shadow, value: shadow, range: NSRange(location: 0, length: s.length))

        let bounds = s.boundingRect(with: NSSize(width: 600, height: 100), options: [.usesLineFragmentOrigin])
        let size = NSSize(width: ceil(bounds.width) + 10, height: ceil(bounds.height) + 6)
        let scale: CGFloat = 3
        guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * scale), pixelsHigh: Int(size.height * scale),
                                         bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                         colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return }
        rep.size = size
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        s.draw(with: NSRect(x: 5, y: 3, width: bounds.width, height: bounds.height), options: [.usesLineFragmentOrigin])
        NSGraphicsContext.restoreGraphicsState()
        let image = NSImage(size: size)
        image.addRepresentation(rep)

        let plane = SCNPlane(width: size.width * worldPerPoint, height: size.height * worldPerPoint)
        let m = SceneNodes.flat(.white, transparent: true)
        m.diffuse.contents = image
        m.readsFromDepthBuffer = false
        plane.materials = [m]
        geometry = plane
    }
}

/// A tiny deterministic random generator.
struct SplitMix {
    private var state: UInt64
    init(seed: UInt64) { state = seed }
    mutating func next() -> Double {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        z ^= z >> 31
        return Double(z >> 11) / Double(1 << 53)
    }
}
