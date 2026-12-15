import Foundation

/// The agent id of the lead (the engine's ROOT_AGENT).
public let rootAgent = "root"

/// The overall state the toolbar shows.
public enum RunStatus: String, Sendable, Hashable {
    case idle, running, waiting, error, done

    public var title: String {
        switch self {
        case .idle: "Ready"
        case .running: "Working"
        case .waiting: "Needs Approval"
        case .error: "Failed"
        case .done: "Done"
        }
    }

    public var isBusy: Bool { self == .running || self == .waiting }
}

// MARK: - Activity feed

public struct ToolRow: Sendable, Hashable {
    public enum Status: Sendable, Hashable { case running, succeeded, failed }
    public var toolID: String
    public var name: String
    public var op: ToolOp
    public var target: ToolTarget
    /// What it acts on, one line.
    public var summary: String
    public var agentId: String
    public var agentName: String
    public var input: JSONValue
    public var status: Status
    public var output: String

    /// Tool names as people say them: "Read", "WebFetch" → "Web Fetch", "mcp__github__x" → "github x".
    public var displayName: String { Self.displayName(name) }

    public static func displayName(_ name: String) -> String {
        if name.hasPrefix("mcp__") { return name.dropFirst(5).replacingOccurrences(of: "__", with: " ").replacingOccurrences(of: "_", with: " ") }
        var out = ""
        for (i, ch) in name.enumerated() {
            if i > 0, ch.isUppercase, let prev = out.last, prev.isLowercase { out.append(" ") }
            out.append(ch)
        }
        return out
    }
}

public struct FeedItem: Identifiable, Sendable, Hashable {
    public enum Kind: Sendable, Hashable {
        /// A task someone gave (from the Mac or the phone).
        case task(text: String, source: String)
        /// A model's message.
        case message(agent: String, text: String, isWorker: Bool)
        case tool(ToolRow)
        case report(success: Bool, details: String)
        case error(String)
        case notice(String)
        /// Handoffs, routing decisions, a review starting.
        case event(title: String, text: String, symbol: String)
        case review(approved: Bool?, title: String, findings: String)
    }

    public let id: Int
    public var kind: Kind
    public var isWorker: Bool
    /// The crew member who said or did it (messages and tool calls), for grouping.
    public var author: String?
    /// When it arrived.
    public var time: Date

    public init(id: Int, kind: Kind, isWorker: Bool, author: String? = nil, time: Date = Date()) {
        self.id = id
        self.kind = kind
        self.isWorker = isWorker
        self.author = author
        self.time = time
    }
}

// MARK: - The map

/// The planets of a project's solar system: one per kind of tool.
public enum Planet: String, Sendable, CaseIterable, Hashable {
    case read, search, write, exec, fetch, mcp, other

    public static func `for`(op: ToolOp, target: ToolTarget) -> Planet? {
        if target.kind == .mcp { return .mcp }
        switch op {
        case .read: return .read
        case .search: return .search
        case .write: return .write
        case .exec: return .exec
        case .fetch: return .fetch
        case .other: return .other
        case .plan, .spawn: return nil
        }
    }

    public var title: String {
        switch self {
        case .read: "Read"
        case .search: "Search"
        case .write: "Edit"
        case .exec: "Shell"
        case .fetch: "Web"
        case .mcp: "MCP"
        case .other: "Tools"
        }
    }

    public var tools: String {
        switch self {
        case .read: "Read"
        case .search: "Grep, Glob, find"
        case .write: "Edit, Write"
        case .exec: "Bash and other commands"
        case .fetch: "Web fetch and search"
        case .mcp: "MCP servers"
        case .other: "Other tools"
        }
    }

    public var symbol: String {
        switch self {
        case .read: "doc.text"
        case .search: "magnifyingglass"
        case .write: "pencil"
        case .exec: "terminal"
        case .fetch: "globe"
        case .mcp: "puzzlepiece.extension"
        case .other: "wrench.and.screwdriver"
        }
    }
}

public struct HistoryEntry: Sendable, Hashable, Identifiable {
    public var id: String
    public var tool: String
    public var op: ToolOp
    public var detail: String
    public var agent: String
    public var status: ToolRow.Status
    public var summary: String
}

/// A file or folder in the project's data belt.
public struct FileNode: Sendable, Hashable, Identifiable {
    public enum State: Int, Sendable, Comparable {
        case seen, read, written
        public static func < (a: State, b: State) -> Bool { a.rawValue < b.rawValue }
    }

    public var key: String
    public var isDir: Bool
    public var state: State
    /// When a tool last touched it (glow fades from here).
    public var lastActive: Date?
    public var history: [HistoryEntry] = []
    public var id: String { key }
    public var name: String { key.split(separator: "/").last.map(String.init) ?? key }
}

/// A model's ship: the lead's, or a worker's while it is delegated to.
public struct Ship: Sendable, Hashable, Identifiable {
    public enum Phase: Sendable, Hashable { case docked, outbound, working, returning, done }
    public var id: String
    public var name: String
    public var provider: ProviderID?
    public var isLead: Bool
    public var phase: Phase
    public var planet: Planet?
    /// The file it is beaming at, if any.
    public var fileKey: String?
    public var failed = false
    public var history: [HistoryEntry] = []
}

public struct PlanetActivity: Sendable, Hashable {
    public var counts: [ToolOp: Int] = [:]
    public var lastActive: Date?
    public var history: [HistoryEntry] = []
}

/// Something the person clicked in the map.
public enum MapSelection: Sendable, Hashable {
    case sun
    case planet(Planet)
    case file(String)
    case ship(String)
}

public struct MapState: Sendable {
    public var projectName = ""
    public var projectPath = ""
    public var files: [String: FileNode] = [:]
    public var ships: [String: Ship] = [:]
    public var planets: [Planet: PlanetActivity] = [:]
    /// Bumped on every change, so a scene can tell when to sync.
    public var revision = 0

    public var filesSeen: Int { files.values.filter { !$0.isDir }.count }
    public var filesRead: Int { files.values.filter { !$0.isDir && $0.state >= .read }.count }
    public var filesWritten: Int { files.values.filter { $0.state == .written }.count }
}

// MARK: - Mission state

public struct MissionStats: Sendable, Hashable {
    public var toolCalls = 0
    public var opCounts: [ToolOp: Int] = [:]
    public var inputTokens = 0
    public var outputTokens = 0
    /// Summed from results (API billing).
    public var costUsd = 0.0
    /// Live spend read from a metered provider's balance.
    public var spend: Double?
    public var spendCurrency = "USD"
    public var spendBalance: Double?
    public var startedAt: Date?
    public var endedAt: Date?

    public var tokens: Int { inputTokens + outputTokens }
    public func count(_ op: ToolOp) -> Int { opCounts[op] ?? 0 }

    public func elapsed(now: Date = Date()) -> TimeInterval {
        guard let s = startedAt else { return 0 }
        return (endedAt ?? now).timeIntervalSince(s)
    }
}

/// Everything the UI shows about the current mission, built from engine
/// events alone. Pure and deterministic: the live app, replays and tests all
/// drive it the same way.
public struct MissionState: Sendable {
    public private(set) var status: RunStatus = .idle
    public private(set) var statusNote: String?
    public private(set) var feed: [FeedItem] = []
    public private(set) var todos: [TodoItem] = []
    public private(set) var crew: [CrewStatus] = []
    public private(set) var activeMemberId: String?
    public private(set) var crewMode: CrewMode = .single
    public private(set) var stats = MissionStats()
    public private(set) var map = MapState()
    public private(set) var approvals: [PermissionRequest] = []
    /// Who is thinking right now (cleared when it speaks or acts).
    public private(set) var thinking: String?
    public private(set) var model = ""
    public private(set) var permissionMode = ""
    public private(set) var cwd = ""
    public private(set) var mission: MissionInfo?
    public private(set) var update: (version: String, url: String)?
    public private(set) var phoneClients = 0
    public private(set) var loginURL: String?
    /// The project this state belongs to (mission events for others are ignored).
    public var projectId = ""
    /// The last thing the engine asked the app to know, for a banner.
    public private(set) var lastNotice: String?

    private var nextFeedID = 0
    /// The time of the event being applied, stamped on new feed items.
    private var clock = Date()
    private var lastOutcome: RunStatus?
    private var tools: [String: ToolRow] = [:]
    private var feedIndex: [String: Int] = [:]
    private var agentNames: [String: String] = [:]
    private var agentProviders: [String: ProviderID] = [:]
    /// Planet and file each running tool is at.
    private var toolPlaces: [String: (planet: Planet?, file: String?)] = [:]

    public init() {}

    // MARK: Who leads

    /// The member leading now, or who will lead next.
    public var lead: CrewStatus? {
        let usable = { (m: CrewStatus) in m.member.enabled && m.state != .exhausted && m.state != .offline }
        let advisor = crew.first { $0.role == .advisor }
        return crew.first { $0.member.id == activeMemberId }
            ?? (advisor.flatMap { usable($0) ? $0 : nil })
            ?? crew.first(where: usable)
            ?? advisor
            ?? crew.first
    }

    public func agentName(_ id: String) -> String {
        if id == rootAgent { return lead.map { shortName($0.name) } ?? "KEY" }
        return agentNames[id] ?? "Subagent"
    }

    /// The engine's name for who acted (`who`), else the agent's.
    private func displayName(_ who: String?, _ agentId: String) -> String {
        if let who, !who.isEmpty { return shortName(who) }
        return agentName(agentId)
    }

    /// "Claude Opus 5.5 · Claude plan" → "Claude Opus 5.5"
    private func shortName(_ full: String) -> String {
        String(full.split(separator: "·").first ?? Substring(full)).trimmingCharacters(in: .whitespaces)
    }

    // MARK: Reset

    /// A fresh map and feed (new session, new project, a replay restart). The crew stays.
    public mutating func reset(keepFeed: Bool = false) {
        if !keepFeed {
            feed = []
            feedIndex = [:]
        }
        todos = []
        stats = MissionStats()
        let name = map.projectName, path = map.projectPath
        map = MapState()
        map.projectName = name
        map.projectPath = path
        map.revision += 1
        approvals = []
        thinking = nil
        tools = [:]
        toolPlaces = [:]
        agentNames = [:]
        agentProviders = [:]
        status = .idle
        statusNote = nil
        lastOutcome = nil
        seedLeadShip()
    }

    public mutating func setProject(name: String, path: String) {
        map.projectName = name
        map.projectPath = path
        cwd = path
        map.revision += 1
    }

    public mutating func setMission(_ m: MissionInfo?) {
        mission = m
    }

    public mutating func dismissUpdate() { update = nil }
    public mutating func clearNotice() { lastNotice = nil }

    /// A note from the app itself (folder changed, demo crew not saved…).
    public mutating func note(_ text: String, now: Date = Date()) {
        clock = now
        append(.notice(text), worker: false)
    }

    // MARK: Events

    public mutating func apply(_ e: HudEvent, now: Date = Date()) {
        clock = now
        switch e {
        case let .session(_, model, cwd, permissionMode, _):
            self.model = model
            self.permissionMode = permissionMode
            self.cwd = cwd
            if map.projectPath.isEmpty || map.projectPath != cwd {
                map.projectPath = cwd
                map.projectName = cwd.split(separator: "/").last.map(String.init) ?? "project"
                map.revision += 1
            }

        case let .status(state, note):
            switch state {
            case .running:
                if !status.isBusy {
                    lastOutcome = nil
                    stats.startedAt = now
                    stats.endedAt = nil
                }
                status = .running
                statusNote = nil
            case .waiting:
                status = .waiting
                statusNote = note
            case .error:
                status = .error
                statusNote = note
                stats.endedAt = stats.endedAt ?? now
            case .idle:
                status = lastOutcome ?? .idle
                statusNote = note
                if stats.startedAt != nil { stats.endedAt = stats.endedAt ?? now }
                thinking = nil
                approvals = []
                // ships that were still out come home
                for id in map.ships.keys where map.ships[id]!.phase != .docked {
                    map.ships[id]!.phase = map.ships[id]!.isLead ? .docked : .done
                    map.ships[id]!.planet = nil
                    map.ships[id]!.fileKey = nil
                }
                map.revision += 1
            }

        case let .text(agentId, text, who):
            thinking = nil
            let author = displayName(who, agentId)
            append(.message(agent: author, text: text, isWorker: agentId != rootAgent), worker: agentId != rootAgent, author: author)

        case let .thinking(agentId, who):
            thinking = displayName(who, agentId)

        case let .toolStart(id, agentId, name, op, target, input, who):
            thinking = nil
            let author = displayName(who, agentId)
            stats.toolCalls += 1
            stats.opCounts[op, default: 0] += 1
            let summary = Format.inputSummary(tool: name, input: input)
            let shown = target.kind == .file && name != "Bash" ? target.key : (summary.isEmpty ? (target.detail ?? target.label) : summary)
            let row = ToolRow(toolID: id, name: name, op: op, target: target, summary: shown, agentId: agentId,
                              agentName: author, input: input, status: .running, output: "")
            tools[id] = row
            feedIndex[id] = append(.tool(row), worker: agentId != rootAgent, author: author)
            if op != .spawn { flyOut(toolID: id, agentId: agentId, name: name, op: op, target: target, summary: shown, now: now) }

        case let .toolEnd(id, isError, summary):
            guard var row = tools.removeValue(forKey: id) else { return }
            row.status = isError ? .failed : .succeeded
            row.output = String(summary.prefix(3000))
            if let i = feedIndex[id].flatMap(index(ofFeedID:)) { feed[i].kind = .tool(row) }
            if row.op == .spawn {
                if map.ships[id] != nil {
                    map.ships[id]!.phase = .done
                    map.ships[id]!.failed = isError
                    map.ships[id]!.planet = nil
                    map.ships[id]!.fileKey = nil
                    map.revision += 1
                }
            } else {
                flyBack(toolID: id, row: row, now: now)
            }
            let cmd = row.input["command"]?.string?.trimmingCharacters(in: .whitespaces) ?? ""
            let shellSearch = row.name == "Bash" && row.op == .search && cmd.range(of: #"^(ls|tree|du)\b"#, options: .regularExpression) == nil
            if !isError && (["Glob", "Grep", "LS"].contains(row.name) || shellSearch) {
                for path in Format.discoveredPaths(in: summary, cwd: cwd.isEmpty ? map.projectPath : cwd) {
                    touchFile(path, isDir: false, state: .seen, now: nil)
                }
                map.revision += 1
            }

        case let .agentSpawn(id, _, description, subagentType):
            let isCrew = subagentType == "CREW"
            let label = isCrew ? description : (subagentType.map { $0 + " · " } ?? "") + description
            let member = isCrew ? crew.first { description.hasPrefix($0.name) } : nil
            agentNames[id] = String((member.map { shortName($0.name) } ?? label).prefix(isCrew ? 48 : 34))
            if let p = member?.member.provider { agentProviders[id] = p }
            map.ships[id] = Ship(id: id, name: agentNames[id]!, provider: member?.member.provider, isLead: false, phase: .outbound)
            map.revision += 1

        case let .todos(items):
            todos = items

        case let .result(success, text, costUsd, durationMs, turns, inputTokens, outputTokens):
            stats.costUsd += costUsd
            stats.inputTokens += inputTokens
            stats.outputTokens += outputTokens
            stats.endedAt = now
            var bits = [Format.duration(ms: durationMs), "\(turns) turn\(turns == 1 ? "" : "s")", "\(Format.tokens(inputTokens + outputTokens)) tokens"]
            if lead?.member.provider.billing == .api || (lead == nil && costUsd > 0) { bits.append(Format.money(costUsd)) }
            append(.report(success: success, details: bits.joined(separator: " · ")), worker: false)
            if !success && !text.isEmpty { append(.error(text), worker: false) }
            lastOutcome = success ? .done : .error

        case let .error(message):
            append(.error(message), worker: false)

        case let .permissionRequest(r):
            if !approvals.contains(where: { $0.requestId == r.requestId }) { approvals.append(r) }

        case let .permissionCancelled(requestId):
            approvals.removeAll { $0.requestId == requestId }

        case let .spend(amount, currency, balance):
            stats.spend = amount
            stats.spendCurrency = currency
            stats.spendBalance = balance

        case let .notice(message):
            lastNotice = message
            append(.notice(message), worker: false)

        case let .update(version, url):
            update = (version, url)

        case let .loginURL(url):
            loginURL = url

        case let .crew(members, activeId, mode):
            crew = members
            activeMemberId = activeId
            crewMode = mode
            seedLeadShip()

        case let .handoff(from, to, reason):
            append(.event(title: "Handoff", text: "\(from) is \(reason). \(to) takes over with the full mission context.", symbol: "arrow.triangle.swap"), worker: false)

        case let .operatorTask(text, source):
            append(.task(text: text, source: source), worker: false)

        case let .remote(clients):
            phoneClients = clients

        case .project:
            break // the app reloads settings and resets

        case let .mission(projectId, mission):
            if projectId == self.projectId { self.mission = mission }

        case let .review(stage, reviewer, author, round, approved, findings):
            if stage == "start" {
                append(.event(title: round > 1 ? "Cross Review · Round \(round)" : "Cross Review",
                              text: "\(reviewer) reviews \(author)’s changes before anything is applied.", symbol: "checkmark.seal"), worker: false)
            } else {
                let title = (approved == true ? "Review approved" : approved == false ? "Changes requested" : "Review") + " · \(reviewer)"
                let body = String((findings ?? "").prefix(2500))
                append(.review(approved: approved, title: title, findings: body.isEmpty && approved == true ? "No problems found." : body), worker: false)
            }

        case let .routed(member, category, reason):
            append(.event(title: "Routed · \(category.prefix(1).uppercased() + category.dropFirst())", text: "\(member): \(reason)", symbol: "arrow.triangle.branch"), worker: false)

        case .unknown:
            break
        }
    }

    // MARK: Feed

    @discardableResult
    private mutating func append(_ kind: FeedItem.Kind, worker: Bool, author: String? = nil) -> Int {
        nextFeedID += 1
        feed.append(FeedItem(id: nextFeedID, kind: kind, isWorker: worker, author: author, time: clock))
        if feed.count > 700 { feed.removeFirst(feed.count - 700) }
        return nextFeedID
    }

    private func index(ofFeedID id: Int) -> Int? {
        // ids only grow, so search from the end (tool ends are usually recent)
        feed.lastIndex { $0.id == id }
    }

    // MARK: Map

    private mutating func seedLeadShip() {
        let provider = lead?.member.provider
        let name = agentName(rootAgent)
        if var s = map.ships[rootAgent] {
            s.name = name
            s.provider = provider
            map.ships[rootAgent] = s
        } else {
            map.ships[rootAgent] = Ship(id: rootAgent, name: name, provider: provider, isLead: true, phase: .docked)
        }
        map.revision += 1
    }

    private mutating func touchFile(_ key: String, isDir: Bool, state: FileNode.State, now: Date?) {
        let clean = key.hasPrefix("./") ? String(key.dropFirst(2)) : key
        guard !clean.isEmpty, clean != "." else { return }
        var node = map.files[clean] ?? FileNode(key: clean, isDir: isDir, state: state)
        node.state = max(node.state, state)
        if let now { node.lastActive = now }
        map.files[clean] = node
    }

    private mutating func flyOut(toolID: String, agentId: String, name: String, op: ToolOp, target: ToolTarget, summary: String, now: Date) {
        let planet = Planet.for(op: op, target: target)
        var fileKey: String?
        if target.kind == .file || target.kind == .dir, target.key != ".", !target.key.hasPrefix("~ext/") {
            fileKey = target.key
            touchFile(target.key, isDir: target.kind == .dir, state: op == .write ? .written : op == .read ? .read : .seen, now: now)
        }
        toolPlaces[toolID] = (planet, fileKey)
        if let planet {
            map.planets[planet, default: PlanetActivity()].counts[op, default: 0] += 1
            map.planets[planet]!.lastActive = now
        }
        let shipID = map.ships[agentId] != nil ? agentId : rootAgent
        if map.ships[shipID] == nil { seedLeadShip() }
        map.ships[shipID]!.phase = .outbound
        map.ships[shipID]!.planet = planet
        map.ships[shipID]!.fileKey = fileKey
        let entry = HistoryEntry(id: toolID, tool: name, op: op, detail: summary, agent: agentName(agentId), status: .running, summary: "")
        record(entry, planet: planet, file: fileKey, ship: shipID)
        map.revision += 1
    }

    private mutating func flyBack(toolID: String, row: ToolRow, now: Date) {
        let place = toolPlaces.removeValue(forKey: toolID)
        let shipID = map.ships[row.agentId] != nil ? row.agentId : rootAgent
        if map.ships[shipID] != nil, map.ships[shipID]!.planet == place?.planet {
            map.ships[shipID]!.phase = .returning
            map.ships[shipID]!.fileKey = nil
            if row.status == .failed { map.ships[shipID]!.failed = true }
        }
        if let p = place?.planet { map.planets[p]?.lastActive = now }
        if let f = place?.file { map.files[f]?.lastActive = now }
        let summary = row.output.split(separator: "\n").prefix(3).joined(separator: " ⏎ ")
        updateHistory(toolID, status: row.status, summary: String(summary.prefix(180)), planet: place?.planet, file: place?.file, ship: shipID)
        map.revision += 1
    }

    private mutating func record(_ e: HistoryEntry, planet: Planet?, file: String?, ship: String) {
        func push(_ list: inout [HistoryEntry]) {
            list.insert(e, at: 0)
            if list.count > 40 { list.removeLast() }
        }
        if let planet { push(&map.planets[planet, default: PlanetActivity()].history) }
        if let file, map.files[file] != nil { push(&map.files[file]!.history) }
        push(&map.ships[ship]!.history)
    }

    private mutating func updateHistory(_ id: String, status: ToolRow.Status, summary: String, planet: Planet?, file: String?, ship: String) {
        func fix(_ list: inout [HistoryEntry]) {
            if let i = list.firstIndex(where: { $0.id == id }) {
                list[i].status = status
                list[i].summary = summary
            }
        }
        if let planet, map.planets[planet] != nil { fix(&map.planets[planet]!.history) }
        if let file, map.files[file] != nil { fix(&map.files[file]!.history) }
        if map.ships[ship] != nil { fix(&map.ships[ship]!.history) }
    }

    /// History of whatever is selected, newest first.
    public func history(of s: MapSelection) -> [HistoryEntry] {
        switch s {
        case .sun: return []
        case .planet(let p): return map.planets[p]?.history ?? []
        case .file(let k): return map.files[k]?.history ?? []
        case .ship(let id): return map.ships[id]?.history ?? []
        }
    }
}

extension MissionState: Equatable {
    public static func == (a: MissionState, b: MissionState) -> Bool {
        a.feed == b.feed && a.status == b.status && a.map.revision == b.map.revision && a.todos == b.todos && a.crew == b.crew
            && a.approvals == b.approvals && a.stats == b.stats && a.thinking == b.thinking && a.mission == b.mission
    }
}
