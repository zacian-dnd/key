import Foundation

// Display helpers ported from src/shared (crew.ts, events.ts, format.ts), so
// the native app says exactly what the engine and the phone remote say.

public enum Catalog {
    public struct Model: Sendable, Hashable, Identifiable {
        public var id: String
        public var label: String
    }

    public static let claudeModels: [Model] = [
        Model(id: "claude-opus-5-5", label: "Claude Opus 5.5"),
        Model(id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5"),
        Model(id: "claude-haiku-5-5", label: "Claude Haiku 5.5"),
        Model(id: "claude-fable-5-2", label: "Claude Fable 5.2"),
    ]

    public static let deepseekModels = ["deepseek-v4-pro", "deepseek-v4-flash"]

    public struct LocalPreset: Sendable, Hashable, Identifiable {
        public var id: String
        public var label: String
        public var url: String
    }

    public static let localPresets: [LocalPreset] = [
        LocalPreset(id: "ollama", label: "Ollama", url: "http://localhost:11434"),
        LocalPreset(id: "lmstudio", label: "LM Studio", url: "http://localhost:1234"),
        LocalPreset(id: "llamacpp", label: "llama.cpp", url: "http://localhost:8080"),
    ]

    public static func modelLabel(_ id: String) -> String {
        claudeModels.first { $0.id == id }?.label ?? id
    }

    /// Model suggestions for a provider (the field also accepts any name).
    public static func suggestions(for provider: ProviderID) -> [String] {
        switch provider {
        case .anthropic, .claudePlan: claudeModels.map(\.id)
        case .deepseek: deepseekModels
        default: []
        }
    }

    /// A starting description for a new crew member.
    public static func defaultSkills(_ provider: ProviderID, model: String = "") -> String {
        let m = model.lowercased()
        if m.range(of: #"haiku|flash|mini|nano"#, options: .regularExpression) != nil {
            return "Fast and cheap: simple edits, scripts, boilerplate, bulk work."
        }
        if m.range(of: #"opus|fable|mythos|pro\b"#, options: .regularExpression) != nil {
            return "Strongest reasoning: planning, architecture, hard bugs, reviews."
        }
        switch provider {
        case .claudePlan, .anthropic: return "Strong all-round coder and planner."
        case .chatgpt, .openai: return "Strong coder; good second opinion."
        case .deepseek: return "Very low cost per token: bulk coding, refactors, tests."
        case .local: return "Free and private: small, well-defined tasks."
        }
    }
}

extension PublicSettings {
    /// The model a member runs, after its provider's default.
    public func model(of m: CrewMember) -> String {
        if !m.model.isEmpty { return m.model }
        switch m.provider {
        case .openai, .chatgpt: return openaiModel.isEmpty ? "Codex default" : openaiModel
        case .deepseek: return deepseekModel
        case .local: return localModel
        case .anthropic, .claudePlan: return model
        }
    }

    /// "Claude Opus 5.5 · Claude plan"
    public func name(of m: CrewMember) -> String {
        let label = Catalog.modelLabel(model(of: m))
        let via: String
        switch m.provider {
        case .anthropic: via = "API"
        case .claudePlan: via = "Claude plan"
        case .openai: via = "OpenAI API"
        case .chatgpt: via = "ChatGPT plan"
        case .deepseek: via = "DeepSeek"
        case .local: via = "local"
        }
        return "\(label.isEmpty ? "default model" : label) · \(via)"
    }

    /// Whether a provider has what it needs to run.
    public func isReady(_ p: ProviderID, model: String = "") -> Bool {
        switch p {
        case .anthropic: return hasApiKey || envApiKey
        case .claudePlan, .chatgpt: return true
        case .openai: return hasOpenaiKey
        case .deepseek: return hasDeepseekKey && !(model.isEmpty ? deepseekModel : model).isEmpty
        case .local: return !localBaseUrl.isEmpty && !(model.isEmpty ? localModel : model).isEmpty
        }
    }
}

public enum Format {
    /// "02:15" or "1:02:15"
    public static func duration(ms: Double) -> String {
        let s = Int(max(0, ms) / 1000)
        let (h, m, sec) = (s / 3600, (s / 60) % 60, s % 60)
        return h > 0 ? String(format: "%d:%02d:%02d", h, m, sec) : String(format: "%02d:%02d", m, sec)
    }

    /// "184.2k", "1.20M"
    public static func tokens(_ n: Int) -> String {
        if n >= 1_000_000 { return String(format: "%.2fM", Double(n) / 1e6) }
        if n >= 1_000 { return String(format: "%.1fk", Double(n) / 1e3) }
        return String(n)
    }

    public static func money(_ amount: Double, currency: String = "USD") -> String {
        let sym = currency == "USD" ? "$" : currency == "CNY" ? "¥" : currency + " "
        return sym + String(format: amount > 0 && amount < 0.1 ? "%.3f" : "%.2f", amount)
    }

    /// "45m", "2h 10m", "3d"
    public static func until(_ ts: Double, now: Double) -> String {
        let mins = max(0, Int(((ts - now) / 60_000).rounded()))
        if mins < 60 { return "\(mins)m" }
        let h = mins / 60
        return h < 48 ? "\(h)h" + (mins % 60 > 0 ? " \(mins % 60)m" : "") : "\(Int((Double(h) / 24).rounded()))d"
    }

    /// "62% left (5h) · resets 2h 10m", "$4.21 left", "Out · back in 3h"
    public static func usage(_ provider: ProviderID, _ u: MemberUsage, now: Double = Date().timeIntervalSince1970 * 1000) -> String {
        let out = u.exhausted == true && !(u.until.map { $0 <= now } ?? false)
        if out {
            return "Out" + (u.until.map { " · back in \(until($0, now: now))" } ?? "") + (u.note.map { " · \($0)" } ?? "")
        }
        if let pct = u.leftPct {
            return "\(Int(pct.rounded()))% left" + (u.window.map { " (\($0))" } ?? "") + (u.resetsAt.map { " · resets \(until($0, now: now))" } ?? "")
        }
        if let b = u.balance {
            let spent = (u.spent ?? 0) > 0 ? " · \(money(u.spent!, currency: u.currency ?? "USD")) spent" : ""
            return "\(money(b, currency: u.currency ?? "USD")) left" + spent
        }
        switch provider {
        case .local: return "Unlimited · local"
        case .anthropic, .openai: return "Pay-as-you-go API"
        default: return u.note ?? "Usage unknown"
        }
    }

    /// One line describing what a tool is about to do.
    public static func inputSummary(tool: String, input: JSONValue) -> String {
        let s = { (k: String) in input[k]?.string ?? "" }
        switch tool {
        case "Bash", "PowerShell": return s("command")
        case "Read", "Write", "Edit", "MultiEdit": return s("file_path")
        case "NotebookEdit": return s("notebook_path")
        case "Glob", "Grep": return s("pattern") + (s("path").isEmpty ? "" : "  in " + s("path"))
        case "WebFetch": return s("url")
        case "WebSearch": return s("query")
        case "Task", "Agent": return s("description")
        default:
            let enc = JSONEncoder()
            enc.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
            let raw = (try? enc.encode(input)).flatMap { String(data: $0, encoding: .utf8) } ?? ""
            return String(raw.prefix(160))
        }
    }

    /// Make `path` relative to `cwd` when it is inside it (as the engine does).
    public static func relPath(_ path: String, cwd: String) -> String {
        func norm(_ p: String) -> String {
            var x = p.replacingOccurrences(of: "\\", with: "/")
            while x.count > 1 && x.hasSuffix("/") { x.removeLast() }
            return x
        }
        let np = norm(path), nc = norm(cwd)
        if np.isEmpty || np == nc { return "." }
        if !nc.isEmpty && np.lowercased().hasPrefix(nc.lowercased() + "/") { return String(np.dropFirst(nc.count + 1)) }
        let absolute = np.hasPrefix("/") || np.range(of: #"^[a-zA-Z]:/"#, options: .regularExpression) != nil
        if !absolute { return np }
        return "~ext/" + np.split(separator: "/").suffix(2).joined(separator: "/")
    }

    /// Whether a line of Glob/Grep output names a file.
    public static func looksLikePath(_ s: String) -> Bool {
        guard s.count > 1, s.count < 260, !s.contains("  ") else { return false }
        if s.range(of: #"^(Found|No files|Error)"#, options: [.regularExpression, .caseInsensitive]) != nil { return false }
        return s.contains("/") || s.contains("\\") || s.range(of: #"\.[a-zA-Z0-9]{1,6}$"#, options: .regularExpression) != nil
    }

    /// Paths found in a search result (Glob, Grep "path:line:text", ls…).
    public static func discoveredPaths(in summary: String, cwd: String, limit: Int = 80) -> [String] {
        var out: [String] = []
        for raw in summary.split(separator: "\n", omittingEmptySubsequences: true) {
            if out.count >= limit { break }
            var line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty { continue }
            // grep "path:line:content" → path (keep Windows drive letters)
            if line.contains(":"), let r = line.range(of: #"^([a-zA-Z]:)?[^:]+"#, options: .regularExpression) {
                line = String(line[r])
            }
            guard looksLikePath(line) else { continue }
            let rel = relPath(line, cwd: cwd)
            if rel.hasPrefix("~ext/") || rel == "." { continue }
            out.append(rel)
        }
        return out
    }
}
