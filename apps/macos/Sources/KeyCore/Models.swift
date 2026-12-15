import Foundation

// Swift mirrors of the engine's types (src/shared/*.ts). Field names match the
// JSON exactly; times are milliseconds since 1970, as JavaScript sends them.

public enum ProviderID: String, Codable, Sendable, CaseIterable, Identifiable {
    case anthropic
    case claudePlan = "claude-plan"
    case openai
    case chatgpt
    case deepseek
    case local

    public var id: String { rawValue }

    /// Which agent engine runs it: Claude Code (Agent SDK) or OpenAI Codex.
    public var engine: Engine { self == .openai || self == .chatgpt ? .codex : .claude }
    public enum Engine: Sendable { case claude, codex }

    public enum Billing: Sendable { case api, plan, external, metered, free }

    public var billing: Billing {
        switch self {
        case .anthropic: .api
        case .claudePlan, .chatgpt: .plan
        case .openai: .external
        case .deepseek: .metered
        case .local: .free
        }
    }

    /// As shown in Settings.
    public var title: String {
        switch self {
        case .anthropic: "Anthropic API Key"
        case .claudePlan: "Claude Plan (Pro / Max)"
        case .openai: "OpenAI API Key"
        case .chatgpt: "ChatGPT Plan (Plus / Pro)"
        case .deepseek: "DeepSeek"
        case .local: "Local Model"
        }
    }

    /// Short, for lists and the window subtitle.
    public var shortName: String {
        switch self {
        case .anthropic: "Anthropic API"
        case .claudePlan: "Claude plan"
        case .openai: "OpenAI API"
        case .chatgpt: "ChatGPT plan"
        case .deepseek: "DeepSeek"
        case .local: "Local"
        }
    }

    public var blurb: String {
        switch self {
        case .anthropic: "Pay as you go with an Anthropic API key."
        case .claudePlan: "Use your Claude Pro or Max subscription."
        case .openai: "OpenAI models on the Codex engine, pay as you go."
        case .chatgpt: "Use your ChatGPT Plus or Pro plan through Codex."
        case .deepseek: "DeepSeek models through their Anthropic-compatible API."
        case .local: "Open models on your own Mac. Free and private."
        }
    }
}

public enum PermissionMode: String, Codable, Sendable, CaseIterable, Identifiable {
    case `default`
    case acceptEdits
    case plan
    case bypassPermissions

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .default: "Ask Before Acting"
        case .acceptEdits: "Auto-Accept Edits"
        case .plan: "Plan Only"
        case .bypassPermissions: "Full Autonomy"
        }
    }

    public var explanation: String {
        switch self {
        case .default: "Asks you before it edits files or runs commands. The safest choice."
        case .acceptEdits: "Edits files freely; asks before running commands."
        case .plan: "Read-only: researches and proposes a plan without changing anything."
        case .bypassPermissions: "Never asks. Use only in folders you can afford to lose."
        }
    }
}

public enum PermissionDecision: String, Codable, Sendable {
    case allow
    case allowAlways = "allow_always"
    case deny
}

public enum CrewMode: String, Codable, Sendable, CaseIterable, Identifiable {
    case single
    case advisor
    case routed

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .single: "Single Model"
        case .advisor: "Advisor"
        case .routed: "Smart Routing"
        }
    }

    public var explanation: String {
        switch self {
        case .single: "The lead model does the work. If it runs out of usage, the next one takes over with the full mission context."
        case .advisor: "The lead plans the work and delegates each piece, with a written brief, to the crew member that fits it best."
        case .routed: "KEY sorts each task by kind and sends it to the model that suits it: strong models for planning and hard bugs, cheap or local ones for tests and boilerplate."
        }
    }
}

// MARK: - Crew

public struct CrewMember: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var provider: ProviderID
    /// Empty = the provider's default model.
    public var model: String
    /// What it is good at; the advisor and smart routing read this.
    public var skills: String
    public var enabled: Bool

    public init(id: String = CrewMember.newID(), provider: ProviderID, model: String = "", skills: String = "", enabled: Bool = true) {
        self.id = id
        self.provider = provider
        self.model = model
        self.skills = skills
        self.enabled = enabled
    }

    public static func newID() -> String {
        "m_" + String(UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "").prefix(10))
    }
}

public struct MemberUsage: Codable, Sendable, Hashable {
    public var leftPct: Double?
    public var window: String?
    public var resetsAt: Double?
    public var balance: Double?
    public var spent: Double?
    public var currency: String?
    public var exhausted: Bool?
    public var until: Double?
    public var note: String?

    public init(leftPct: Double? = nil, window: String? = nil, resetsAt: Double? = nil, balance: Double? = nil, spent: Double? = nil, currency: String? = nil, exhausted: Bool? = nil, until: Double? = nil, note: String? = nil) {
        self.leftPct = leftPct
        self.window = window
        self.resetsAt = resetsAt
        self.balance = balance
        self.spent = spent
        self.currency = currency
        self.exhausted = exhausted
        self.until = until
        self.note = note
    }
}

public struct CrewStatus: Codable, Sendable, Hashable, Identifiable {
    public enum Role: String, Codable, Sendable { case advisor, member }
    public enum State: String, Codable, Sendable { case idle, working, exhausted, offline }

    public var member: CrewMember
    public var name: String
    public var ready: Bool
    public var usage: MemberUsage
    public var role: Role
    public var state: State

    public var id: String { member.id }

    public init(member: CrewMember, name: String, ready: Bool, usage: MemberUsage, role: Role, state: State) {
        self.member = member
        self.name = name
        self.ready = ready
        self.usage = usage
        self.role = role
        self.state = state
    }
}

// MARK: - Projects and settings

public struct MissionPrefs: Codable, Sendable, Hashable {
    public var checkpoints: Bool
    public var autoApply: Bool
    public var review: Bool
    public var reviewerId: String?
    public var syncInstructions: Bool
    public var instructionsHash: String
    public var compressLocal: Bool

    private enum CodingKeys: String, CodingKey {
        case checkpoints, autoApply, review, reviewerId, syncInstructions, instructionsHash, compressLocal
    }

    /// Always writes `reviewerId`, as null for “automatic”: the engine merges a
    /// patch over the saved prefs, so a missing key would keep the old reviewer.
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(checkpoints, forKey: .checkpoints)
        try c.encode(autoApply, forKey: .autoApply)
        try c.encode(review, forKey: .review)
        try c.encode(reviewerId, forKey: .reviewerId)
        try c.encode(syncInstructions, forKey: .syncInstructions)
        try c.encode(instructionsHash, forKey: .instructionsHash)
        try c.encode(compressLocal, forKey: .compressLocal)
    }

    public static let defaults = MissionPrefs(checkpoints: true, autoApply: true, review: false, reviewerId: nil, syncInstructions: false, instructionsHash: "", compressLocal: true)

    public init(checkpoints: Bool, autoApply: Bool, review: Bool, reviewerId: String?, syncInstructions: Bool, instructionsHash: String, compressLocal: Bool) {
        self.checkpoints = checkpoints
        self.autoApply = autoApply
        self.review = review
        self.reviewerId = reviewerId
        self.syncInstructions = syncInstructions
        self.instructionsHash = instructionsHash
        self.compressLocal = compressLocal
    }
}

public struct ProjectInfo: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var cwd: String
    public var crew: [CrewMember]
    public var advisorId: String?
    public var crewMode: CrewMode
    public var failover: Bool
    public var mission: MissionPrefs
    public var lastUsed: Double
}

/// Settings as the engine shows them to the UI: secrets are only flags.
public struct PublicSettings: Codable, Sendable, Hashable {
    public var provider: ProviderID
    public var model: String
    public var openaiModel: String
    public var deepseekModel: String
    public var localBaseUrl: String
    public var localModel: String
    public var permissionMode: PermissionMode
    public var cwd: String
    public var voice: Bool
    public var crew: [CrewMember]
    public var advisorId: String?
    public var crewMode: CrewMode
    public var failover: Bool
    public var mission: MissionPrefs
    public var projects: [ProjectInfo]
    public var skillsOff: [String]
    public var activeProjectId: String
    public var remoteEnabled: Bool
    public var remotePort: Int
    public var ntfyTopic: String
    public var hasApiKey: Bool
    public var hasOpenaiKey: Bool
    public var hasDeepseekKey: Bool
    public var hasLocalToken: Bool
    public var envApiKey: Bool

    public var activeProject: ProjectInfo? { projects.first { $0.id == activeProjectId } }
}

/// A change to settings. Only the fields that are set are sent.
public struct SettingsPatch: Encodable, Sendable {
    public var provider: ProviderID?
    public var apiKey: String?
    public var model: String?
    public var openaiKey: String?
    public var openaiModel: String?
    public var deepseekKey: String?
    public var deepseekModel: String?
    public var localBaseUrl: String?
    public var localModel: String?
    public var localToken: String?
    public var permissionMode: PermissionMode?
    public var cwd: String?
    public var voice: Bool?
    public var crew: [CrewMember]?
    public var advisorId: String?
    public var crewMode: CrewMode?
    public var failover: Bool?
    public var mission: MissionPrefs?

    public init(provider: ProviderID? = nil, apiKey: String? = nil, model: String? = nil, openaiKey: String? = nil, openaiModel: String? = nil, deepseekKey: String? = nil, deepseekModel: String? = nil, localBaseUrl: String? = nil, localModel: String? = nil, localToken: String? = nil, permissionMode: PermissionMode? = nil, cwd: String? = nil, voice: Bool? = nil, crew: [CrewMember]? = nil, advisorId: String? = nil, crewMode: CrewMode? = nil, failover: Bool? = nil, mission: MissionPrefs? = nil) {
        self.provider = provider
        self.apiKey = apiKey
        self.model = model
        self.openaiKey = openaiKey
        self.openaiModel = openaiModel
        self.deepseekKey = deepseekKey
        self.deepseekModel = deepseekModel
        self.localBaseUrl = localBaseUrl
        self.localModel = localModel
        self.localToken = localToken
        self.permissionMode = permissionMode
        self.cwd = cwd
        self.voice = voice
        self.crew = crew
        self.advisorId = advisorId
        self.crewMode = crewMode
        self.failover = failover
        self.mission = mission
    }
}

// MARK: - Missions and replay

public struct Checkpoint: Codable, Sendable, Hashable, Identifiable {
    public var sha: String
    public var message: String
    public var author: String
    public var time: Double
    public var id: String { sha }
}

public enum MissionStatus: String, Codable, Sendable {
    case active, pending, applied, discarded, rejected, conflict

    public var title: String {
        switch self {
        case .active: "In Progress"
        case .pending: "Ready to Apply"
        case .applied: "Applied"
        case .discarded: "Discarded"
        case .rejected: "Changes Requested"
        case .conflict: "Conflict"
        }
    }

    /// Still on its branch, waiting for Apply or Discard.
    public var isOpen: Bool { self == .active || self == .pending || self == .rejected || self == .conflict }
}

public struct ReviewInfo: Codable, Sendable, Hashable {
    public var reviewer: String
    public var approved: Bool
    public var findings: String
    public var rounds: Int
}

public struct MissionInfo: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var projectId: String
    public var title: String
    public var status: MissionStatus
    public var branch: String
    public var worktree: String
    public var baseBranch: String
    public var checkpoints: [Checkpoint]
    public var startedAt: Double
    public var review: ReviewInfo?
    public var message: String?
    public var files: [String]?
}

public struct ReplaySummary: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var projectId: String
    public var title: String
    public var startedAt: Double
    public var durationMs: Double
    public var events: Int
    public var status: String
}

public struct ReplayFrame: Codable, Sendable {
    public var t: Double
    public var e: HudEvent
}

public struct ReplayData: Codable, Sendable {
    public var summary: ReplaySummary
    public var frames: [ReplayFrame]
}

public struct MemberStat: Codable, Sendable, Hashable {
    public var runs: Int
    public var ok: Int
    public var fail: Int
    public var rejected: Int
}

// MARK: - Skills and porting

public enum SkillSource: String, Codable, Sendable {
    case key, claude, codex, agents

    public var title: String {
        switch self {
        case .key: "KEY Library"
        case .claude: "Claude Code"
        case .codex: "Codex"
        case .agents: "Shared .agents"
        }
    }
}

public struct SkillInfo: Codable, Sendable, Hashable, Identifiable {
    public var name: String
    public var description: String
    public var source: SkillSource
    public var project: Bool
    public var dir: String
    public var enabled: Bool
    public var editable: Bool
    public var inLibrary: Bool?
    public var id: String { dir }
}

public struct ForeignProject: Codable, Sendable, Hashable, Identifiable {
    public struct ToolUse: Codable, Sendable, Hashable {
        public var tool: String
        public var sessions: Int
        public var lastUsed: Double
    }

    public var path: String
    public var name: String
    public var tools: [ToolUse]
    public var lastUsed: Double
    public var sessions: Int
    public var inKey: Bool
    public var id: String { path }

    public static func toolTitle(_ tool: String) -> String {
        [
            "claude-code": "Claude Code", "codex": "Codex", "cursor": "Cursor", "vscode": "VS Code",
            "windsurf": "Windsurf", "vscodium": "VSCodium", "gemini": "Gemini CLI", "opencode": "OpenCode",
        ][tool] ?? tool
    }
}

public struct PortScan: Codable, Sendable {
    public var projects: [ForeignProject]
    public var skills: [SkillInfo]
    public init(projects: [ForeignProject] = [], skills: [SkillInfo] = []) {
        self.projects = projects
        self.skills = skills
    }
}

public struct PortRequest: Codable, Sendable {
    public var paths: [String]
    public var history: Bool
    public var skills: [String]
    public init(paths: [String], history: Bool, skills: [String]) {
        self.paths = paths
        self.history = history
        self.skills = skills
    }
}

public struct PortResult: Codable, Sendable {
    public var added: Int
    public var skipped: Int
    public var skills: Int
    public var history: Int
    public var errors: [String]
}

// MARK: - Phone Link and small results

public struct RemoteURL: Codable, Sendable, Hashable, Identifiable {
    public var kind: String
    public var label: String
    public var url: String
    public var id: String { url }
}

public struct RemoteInfo: Codable, Sendable, Hashable {
    public var enabled: Bool
    public var port: Int
    public var urls: [RemoteURL]
    public var clients: Int
    public var ntfyTopic: String
    public var error: String?
}

public struct LocalModelsResult: Codable, Sendable {
    public var ok: Bool
    public var models: [String]
    public var error: String?
}

public struct LoginStatus: Codable, Sendable, Hashable {
    public var signedIn: Bool
    public var detail: String
}

public struct OKMessage: Codable, Sendable {
    public var ok: Bool
    public var message: String
}

public struct OKError: Codable, Sendable {
    public var ok: Bool
    public var error: String?
}

public struct SaveSkillResult: Codable, Sendable {
    public var ok: Bool
    public var error: String?
    public var skill: SkillInfo?
}

public struct ImportResult: Codable, Sendable {
    public var imported: [String]
    public var errors: [String]
}

public struct SyncResult: Codable, Sendable {
    public var action: String
    public var message: String
    public var files: [String]?
}

/// The engine asks the app to show an open panel.
public struct PickRequest: Codable, Sendable {
    public enum Kind: String, Codable, Sendable { case folder, file }
    public var title: String
    public var kind: Kind
    public var multiple: Bool?
    public var extensions: [String]?
    public var defaultPath: String?
}

public struct SaveSkillRequest: Encodable, Sendable {
    public var name: String
    public var description: String?
    public var body: String?
    public var raw: String?
    public var previous: String?
    public init(name: String, description: String? = nil, body: String? = nil, raw: String? = nil, previous: String? = nil) {
        self.name = name
        self.description = description
        self.body = body
        self.raw = raw
        self.previous = previous
    }
}
