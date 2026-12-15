import Foundation
import KeyCore
import Security

/// Finds and starts the KEY engine (the Node sidecar).
///
/// In a built app everything lives in the bundle:
///
///     KEY.app/Contents/Resources/engine/node          the Node.js runtime
///     KEY.app/Contents/Resources/engine/sidecar.mjs   the engine
///     KEY.app/Contents/Resources/engine/node_modules  the agent SDKs
///     KEY.app/Contents/Resources/engine/remote        the phone remote's web page
///
/// During development (`swift run KEY` in apps/macos) it uses the repo's
/// `dist/engine/sidecar.mjs` (run `npm run build` first) and the Node.js on
/// this Mac. `KEY_ENGINE_DIR` and `KEY_NODE` override both.
enum EngineLauncher {
    struct Located {
        var node: URL
        var script: URL
        var remoteAssets: URL?
    }

    enum LaunchError: LocalizedError {
        case noEngine
        case noNode

        var errorDescription: String? {
            switch self {
            case .noEngine: "The KEY engine wasn’t found. In a development build, run “npm run build” in the repository first."
            case .noNode: "Node.js wasn’t found. Install it from nodejs.org or with Homebrew, then reopen KEY."
            }
        }
    }

    static func locate() throws -> Located {
        let fm = FileManager.default
        let env = ProcessInfo.processInfo.environment

        // 1. Inside the app bundle
        if let res = Bundle.main.resourceURL?.appendingPathComponent("engine", isDirectory: true),
           fm.fileExists(atPath: res.appendingPathComponent("sidecar.mjs").path) {
            let bundledNode = res.appendingPathComponent("node")
            let node = fm.isExecutableFile(atPath: bundledNode.path) ? bundledNode : try findNode()
            let remote = res.appendingPathComponent("remote", isDirectory: true)
            return Located(node: node, script: res.appendingPathComponent("sidecar.mjs"),
                           remoteAssets: fm.fileExists(atPath: remote.path) ? remote : nil)
        }

        // 2. An explicit engine folder
        if let dir = env["KEY_ENGINE_DIR"], !dir.isEmpty {
            let script = URL(fileURLWithPath: dir).appendingPathComponent("sidecar.mjs")
            guard fm.fileExists(atPath: script.path) else { throw LaunchError.noEngine }
            return Located(node: try findNode(), script: script, remoteAssets: nil)
        }

        // 3. The repository this was built from: up from the executable (`swift run`),
        //    then up from this source file (Xcode builds into DerivedData).
        let starts = [Bundle.main.executableURL?.deletingLastPathComponent(), URL(fileURLWithPath: #filePath).deletingLastPathComponent()]
        for start in starts.compactMap({ $0 }) {
            var dir: URL? = start
            for _ in 0..<10 {
                guard let d = dir else { break }
                let script = d.appendingPathComponent("dist/engine/sidecar.mjs")
                if fm.fileExists(atPath: script.path) {
                    return Located(node: try findNode(), script: script, remoteAssets: nil)
                }
                dir = d.path == "/" ? nil : d.deletingLastPathComponent()
            }
        }
        throw LaunchError.noEngine
    }

    /// Apps opened from Finder get a minimal PATH, so look where Node usually lives.
    static func findNode() throws -> URL {
        let fm = FileManager.default
        let env = ProcessInfo.processInfo.environment
        if let n = env["KEY_NODE"], fm.isExecutableFile(atPath: n) { return URL(fileURLWithPath: n) }
        let home = fm.homeDirectoryForCurrentUser.path
        var candidates = (env["PATH"] ?? "").split(separator: ":").map { "\($0)/node" }
        candidates += ["/opt/homebrew/bin/node", "/usr/local/bin/node", "\(home)/.volta/bin/node", "\(home)/.local/bin/node"]
        // nvm: newest installed version
        let nvm = "\(home)/.nvm/versions/node"
        if let versions = try? fm.contentsOfDirectory(atPath: nvm) {
            for v in versions.sorted(by: { $0.compare($1, options: .numeric) == .orderedDescending }) {
                candidates.append("\(nvm)/\(v)/bin/node")
            }
        }
        if let hit = candidates.first(where: { fm.isExecutableFile(atPath: $0) }) { return URL(fileURLWithPath: hit) }
        throw LaunchError.noNode
    }

    /// Start the engine and connect to it.
    static func launch(log: @escaping @Sendable (String) -> Void) throws -> (EngineClient, ProcessTransport) {
        let found = try locate()
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.0.0"
        var env: [String: String] = [
            "KEY_VERSION": version,
            "KEY_SECRET": try Keychain.engineSecret(),
            "KEY_CHECK_UPDATES": Bundle.main.bundleIdentifier == nil ? "0" : "1",
        ]
        if let r = found.remoteAssets { env["KEY_REMOTE_ASSETS"] = r.path }
        if ProcessInfo.processInfo.environment["KEY_VERBOSE"] == "1" { env["KEY_VERBOSE"] = "1" }
        let transport = try ProcessTransport(node: found.node, script: found.script, environment: env, log: log)
        return (EngineClient(transport: transport), transport)
    }
}

/// The 32-byte key the engine seals API keys with, kept in the login Keychain.
enum Keychain {
    private static let service = "KEY Engine"
    private static let account = "settings-key"

    enum KeychainError: LocalizedError {
        case status(OSStatus)
        var errorDescription: String? {
            if case .status(let s) = self {
                let msg = SecCopyErrorMessageString(s, nil) as String? ?? "error \(s)"
                return "KEY couldn’t read its key from the Keychain: \(msg)"
            }
            return nil
        }
    }

    /// Base64 of the key; created on first launch.
    static func engineSecret() throws -> String {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &out)
        if status == errSecSuccess, let data = out as? Data, data.count == 32 {
            return data.base64EncodedString()
        }
        guard status == errSecItemNotFound || status == errSecSuccess else { throw KeychainError.status(status) }

        var bytes = [UInt8](repeating: 0, count: 32)
        let rc = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        guard rc == errSecSuccess else { throw KeychainError.status(rc) }
        let data = Data(bytes)
        _ = SecItemDelete([kSecClass as String: kSecClassGenericPassword,
                       kSecAttrService as String: service,
                       kSecAttrAccount as String: account] as CFDictionary)
        let add: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrLabel as String: "KEY settings key",
            kSecValueData as String: data,
        ]
        let added = SecItemAdd(add as CFDictionary, nil)
        guard added == errSecSuccess else { throw KeychainError.status(added) }
        return data.base64EncodedString()
    }
}
