// swift-tools-version: 6.0
// KEY for macOS: a native SwiftUI + SceneKit app on top of the KEY engine
// (Node sidecar, see src/engine/sidecar.ts).
//
//   KeyCore  — models, the engine client and the mission state. Foundation
//              only, so it builds and is tested on Linux CI too.
//   KeyApp   — the macOS app (SwiftUI, SceneKit, AppKit). macOS only.
import PackageDescription

var products: [Product] = [.library(name: "KeyCore", targets: ["KeyCore"])]
var targets: [Target] = [
    .target(name: "KeyCore", path: "Sources/KeyCore"),
    .testTarget(
        name: "KeyCoreTests",
        dependencies: ["KeyCore"],
        path: "Tests/KeyCoreTests",
        resources: [.copy("Fixtures")]
    ),
]

#if os(macOS)
products.append(.executable(name: "KEY", targets: ["KeyApp"]))
targets.append(
    .executableTarget(
        name: "KeyApp",
        dependencies: ["KeyCore"],
        path: "Sources/KeyApp",
        resources: [.process("Resources")],
        swiftSettings: [.swiftLanguageMode(.v5)]
    )
)
#endif

let package = Package(
    name: "KEY",
    platforms: [.macOS(.v14)],
    products: products,
    targets: targets
)
