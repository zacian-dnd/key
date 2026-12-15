import Foundation

public enum ToolOp: String, Codable, Sendable, CaseIterable {
    case read, write, search, exec, fetch, plan, spawn, other

    public init(from decoder: Decoder) throws {
        self = ToolOp(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .other
    }

    public var title: String {
        switch self {
        case .read: "Read"
        case .write: "Edit"
        case .search: "Search"
        case .exec: "Shell"
        case .fetch: "Web"
        case .plan: "Plan"
        case .spawn: "Agent"
        case .other: "Tool"
        }
    }

    /// SF Symbol for the op.
    public var symbol: String {
        switch self {
        case .read: "doc.text"
        case .write: "pencil"
        case .search: "magnifyingglass"
        case .exec: "terminal"
        case .fetch: "globe"
        case .plan: "list.bullet"
        case .spawn: "person.2"
        case .other: "wrench.and.screwdriver"
        }
    }
}

public enum TargetKind: String, Codable, Sendable {
    case file, dir, command, web, mcp, agent, other

    public init(from decoder: Decoder) throws {
        self = TargetKind(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .other
    }
}

public struct ToolTarget: Codable, Sendable, Hashable {
    public var kind: TargetKind
    /// Stable key for the map node (a relative path, a host…).
    public var key: String
    public var label: String
    public var detail: String?
}

public struct TodoItem: Codable, Sendable, Hashable {
    public enum Status: String, Codable, Sendable { case pending, inProgress = "in_progress", completed }
    public var content: String
    public var status: Status
    public var activeForm: String?

    /// What to show: the "-ing" form while it runs.
    public var displayText: String { status == .inProgress ? (activeForm ?? content) : content }
}

public struct PermissionRequest: Codable, Sendable, Hashable, Identifiable {
    public var requestId: String
    public var toolName: String
    public var input: JSONValue
    public var title: String?
    public var description: String?
    public var canRemember: Bool
    public var id: String { requestId }
}

/// Everything the engine tells the UI. Mirrors `HudEvent` in src/shared/events.ts.
public enum HudEvent: Sendable {
    public enum RunState: String, Codable, Sendable { case idle, running, waiting, error }

    case session(sessionId: String, model: String, cwd: String, permissionMode: String, provider: ProviderID?)
    case status(state: RunState, note: String?)
    case text(agentId: String, text: String, who: String?)
    case thinking(agentId: String, who: String?)
    case toolStart(id: String, agentId: String, name: String, op: ToolOp, target: ToolTarget, input: JSONValue, who: String?)
    case toolEnd(id: String, isError: Bool, summary: String)
    case agentSpawn(id: String, parentId: String, description: String, subagentType: String?)
    case todos([TodoItem])
    case result(success: Bool, text: String, costUsd: Double, durationMs: Double, turns: Int, inputTokens: Int, outputTokens: Int)
    case error(message: String)
    case permissionRequest(PermissionRequest)
    case permissionCancelled(requestId: String)
    case spend(amount: Double, currency: String, balance: Double?)
    case notice(message: String)
    case update(version: String, url: String)
    case loginURL(url: String)
    case crew(members: [CrewStatus], activeId: String?, mode: CrewMode)
    case handoff(from: String, to: String, reason: String)
    case operatorTask(text: String, source: String)
    case remote(clients: Int)
    case project(activeProjectId: String)
    case mission(projectId: String, mission: MissionInfo?)
    case review(stage: String, reviewer: String, author: String, round: Int, approved: Bool?, findings: String?)
    case routed(member: String, category: String, reason: String)
    /// A kind this version of the app doesn't know yet.
    case unknown(kind: String)
}

extension HudEvent: Codable {
    private enum K: String, CodingKey {
        case kind, sessionId, model, cwd, permissionMode, provider, state, note, agentId, text, id, name, op, target, input
        case isError, summary, parentId, description, subagentType, todos, success, costUsd, durationMs, turns
        case inputTokens, outputTokens, message, requestId, toolName, title, canRemember, amount, currency, balance
        case version, url, members, activeId, mode, from, to, reason, source, clients, activeProjectId, projectId
        case who, mission, stage, reviewer, author, round, approved, findings, member, category
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        let kind = try c.decode(String.self, forKey: .kind)
        func s(_ k: K) throws -> String { try c.decode(String.self, forKey: k) }
        func os(_ k: K) throws -> String? { try c.decodeIfPresent(String.self, forKey: k) }
        switch kind {
        case "session":
            self = .session(sessionId: try s(.sessionId), model: try s(.model), cwd: try s(.cwd), permissionMode: try s(.permissionMode),
                            provider: try? c.decodeIfPresent(ProviderID.self, forKey: .provider))
        case "status":
            self = .status(state: try c.decode(RunState.self, forKey: .state), note: try os(.note))
        case "text":
            self = .text(agentId: try s(.agentId), text: try s(.text), who: try os(.who))
        case "thinking":
            self = .thinking(agentId: try s(.agentId), who: try os(.who))
        case "tool_start":
            self = .toolStart(id: try s(.id), agentId: try s(.agentId), name: try s(.name), op: try c.decode(ToolOp.self, forKey: .op),
                              target: try c.decode(ToolTarget.self, forKey: .target), input: try c.decodeIfPresent(JSONValue.self, forKey: .input) ?? .object([:]),
                              who: try os(.who))
        case "tool_end":
            self = .toolEnd(id: try s(.id), isError: try c.decode(Bool.self, forKey: .isError), summary: try os(.summary) ?? "")
        case "agent_spawn":
            self = .agentSpawn(id: try s(.id), parentId: try s(.parentId), description: try s(.description), subagentType: try os(.subagentType))
        case "todos":
            self = .todos(try c.decode([TodoItem].self, forKey: .todos))
        case "result":
            self = .result(success: try c.decode(Bool.self, forKey: .success), text: try os(.text) ?? "",
                           costUsd: try c.decodeIfPresent(Double.self, forKey: .costUsd) ?? 0,
                           durationMs: try c.decodeIfPresent(Double.self, forKey: .durationMs) ?? 0,
                           turns: try c.decodeIfPresent(Int.self, forKey: .turns) ?? 0,
                           inputTokens: try c.decodeIfPresent(Int.self, forKey: .inputTokens) ?? 0,
                           outputTokens: try c.decodeIfPresent(Int.self, forKey: .outputTokens) ?? 0)
        case "error":
            self = .error(message: try s(.message))
        case "permission_request":
            self = .permissionRequest(try PermissionRequest(from: decoder))
        case "permission_cancelled":
            self = .permissionCancelled(requestId: try s(.requestId))
        case "spend":
            self = .spend(amount: try c.decode(Double.self, forKey: .amount), currency: try s(.currency), balance: try c.decodeIfPresent(Double.self, forKey: .balance))
        case "notice":
            self = .notice(message: try s(.message))
        case "update":
            self = .update(version: try s(.version), url: try s(.url))
        case "login_url":
            self = .loginURL(url: try s(.url))
        case "crew":
            self = .crew(members: try c.decode([CrewStatus].self, forKey: .members), activeId: try os(.activeId), mode: try c.decode(CrewMode.self, forKey: .mode))
        case "handoff":
            self = .handoff(from: try s(.from), to: try s(.to), reason: try s(.reason))
        case "operator":
            self = .operatorTask(text: try s(.text), source: try os(.source) ?? "desktop")
        case "remote":
            self = .remote(clients: try c.decode(Int.self, forKey: .clients))
        case "project":
            self = .project(activeProjectId: try s(.activeProjectId))
        case "mission":
            self = .mission(projectId: try s(.projectId), mission: try c.decodeIfPresent(MissionInfo.self, forKey: .mission))
        case "review":
            self = .review(stage: try s(.stage), reviewer: try s(.reviewer), author: try s(.author), round: try c.decodeIfPresent(Int.self, forKey: .round) ?? 1,
                           approved: try c.decodeIfPresent(Bool.self, forKey: .approved), findings: try os(.findings))
        case "routed":
            self = .routed(member: try s(.member), category: try s(.category), reason: try s(.reason))
        default:
            self = .unknown(kind: kind)
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: K.self)
        switch self {
        case let .session(sessionId, model, cwd, permissionMode, provider):
            try c.encode("session", forKey: .kind)
            try c.encode(sessionId, forKey: .sessionId)
            try c.encode(model, forKey: .model)
            try c.encode(cwd, forKey: .cwd)
            try c.encode(permissionMode, forKey: .permissionMode)
            try c.encodeIfPresent(provider, forKey: .provider)
        case let .status(state, note):
            try c.encode("status", forKey: .kind)
            try c.encode(state, forKey: .state)
            try c.encodeIfPresent(note, forKey: .note)
        case let .text(agentId, text, who):
            try c.encode("text", forKey: .kind)
            try c.encode(agentId, forKey: .agentId)
            try c.encode(text, forKey: .text)
            try c.encodeIfPresent(who, forKey: .who)
        case let .thinking(agentId, who):
            try c.encode("thinking", forKey: .kind)
            try c.encode(agentId, forKey: .agentId)
            try c.encodeIfPresent(who, forKey: .who)
        case let .toolStart(id, agentId, name, op, target, input, who):
            try c.encode("tool_start", forKey: .kind)
            try c.encode(id, forKey: .id)
            try c.encode(agentId, forKey: .agentId)
            try c.encode(name, forKey: .name)
            try c.encode(op, forKey: .op)
            try c.encode(target, forKey: .target)
            try c.encode(input, forKey: .input)
            try c.encodeIfPresent(who, forKey: .who)
        case let .toolEnd(id, isError, summary):
            try c.encode("tool_end", forKey: .kind)
            try c.encode(id, forKey: .id)
            try c.encode(isError, forKey: .isError)
            try c.encode(summary, forKey: .summary)
        case let .agentSpawn(id, parentId, description, subagentType):
            try c.encode("agent_spawn", forKey: .kind)
            try c.encode(id, forKey: .id)
            try c.encode(parentId, forKey: .parentId)
            try c.encode(description, forKey: .description)
            try c.encodeIfPresent(subagentType, forKey: .subagentType)
        case let .todos(todos):
            try c.encode("todos", forKey: .kind)
            try c.encode(todos, forKey: .todos)
        case let .result(success, text, costUsd, durationMs, turns, inputTokens, outputTokens):
            try c.encode("result", forKey: .kind)
            try c.encode(success, forKey: .success)
            try c.encode(text, forKey: .text)
            try c.encode(costUsd, forKey: .costUsd)
            try c.encode(durationMs, forKey: .durationMs)
            try c.encode(turns, forKey: .turns)
            try c.encode(inputTokens, forKey: .inputTokens)
            try c.encode(outputTokens, forKey: .outputTokens)
        case let .error(message):
            try c.encode("error", forKey: .kind)
            try c.encode(message, forKey: .message)
        case let .permissionRequest(r):
            try c.encode("permission_request", forKey: .kind)
            try c.encode(r.requestId, forKey: .requestId)
            try c.encode(r.toolName, forKey: .toolName)
            try c.encode(r.input, forKey: .input)
            try c.encodeIfPresent(r.title, forKey: .title)
            try c.encodeIfPresent(r.description, forKey: .description)
            try c.encode(r.canRemember, forKey: .canRemember)
        case let .permissionCancelled(requestId):
            try c.encode("permission_cancelled", forKey: .kind)
            try c.encode(requestId, forKey: .requestId)
        case let .spend(amount, currency, balance):
            try c.encode("spend", forKey: .kind)
            try c.encode(amount, forKey: .amount)
            try c.encode(currency, forKey: .currency)
            try c.encodeIfPresent(balance, forKey: .balance)
        case let .notice(message):
            try c.encode("notice", forKey: .kind)
            try c.encode(message, forKey: .message)
        case let .update(version, url):
            try c.encode("update", forKey: .kind)
            try c.encode(version, forKey: .version)
            try c.encode(url, forKey: .url)
        case let .loginURL(url):
            try c.encode("login_url", forKey: .kind)
            try c.encode(url, forKey: .url)
        case let .crew(members, activeId, mode):
            try c.encode("crew", forKey: .kind)
            try c.encode(members, forKey: .members)
            try c.encodeIfPresent(activeId, forKey: .activeId)
            try c.encode(mode, forKey: .mode)
        case let .handoff(from, to, reason):
            try c.encode("handoff", forKey: .kind)
            try c.encode(from, forKey: .from)
            try c.encode(to, forKey: .to)
            try c.encode(reason, forKey: .reason)
        case let .operatorTask(text, source):
            try c.encode("operator", forKey: .kind)
            try c.encode(text, forKey: .text)
            try c.encode(source, forKey: .source)
        case let .remote(clients):
            try c.encode("remote", forKey: .kind)
            try c.encode(clients, forKey: .clients)
        case let .project(activeProjectId):
            try c.encode("project", forKey: .kind)
            try c.encode(activeProjectId, forKey: .activeProjectId)
        case let .mission(projectId, mission):
            try c.encode("mission", forKey: .kind)
            try c.encode(projectId, forKey: .projectId)
            try c.encode(mission, forKey: .mission)
        case let .review(stage, reviewer, author, round, approved, findings):
            try c.encode("review", forKey: .kind)
            try c.encode(stage, forKey: .stage)
            try c.encode(reviewer, forKey: .reviewer)
            try c.encode(author, forKey: .author)
            try c.encode(round, forKey: .round)
            try c.encodeIfPresent(approved, forKey: .approved)
            try c.encodeIfPresent(findings, forKey: .findings)
        case let .routed(member, category, reason):
            try c.encode("routed", forKey: .kind)
            try c.encode(member, forKey: .member)
            try c.encode(category, forKey: .category)
            try c.encode(reason, forKey: .reason)
        case let .unknown(kind):
            try c.encode(kind, forKey: .kind)
        }
    }
}
