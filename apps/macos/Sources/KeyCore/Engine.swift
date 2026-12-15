import Foundation

/// A two-way line channel to the engine (one JSON object per line).
public protocol EngineTransport: AnyObject, Sendable {
    /// Every line the engine writes, then the end when it exits.
    var lines: AsyncStream<Data> { get }
    func send(_ line: Data) throws
    func close()
}

public enum EngineError: Error, LocalizedError, Equatable {
    case notRunning
    case remote(String)
    case badResponse(String)

    public var errorDescription: String? {
        switch self {
        case .notRunning: "The KEY engine isn’t running."
        case .remote(let m): m
        case .badResponse(let m): "Unexpected answer from the KEY engine: \(m)"
        }
    }
}

/// What the engine asks of the app (open panels, Finder).
public enum HostRequest: Sendable {
    case pick(PickRequest)
    case reveal(path: String)
    case openFolder(path: String)
    case other(method: String)
}

/// Speaks the sidecar protocol (see src/engine/sidecar.ts).
public actor EngineClient {
    public struct Ready: Codable, Sendable, Equatable {
        public var version: String
        public var `protocol`: Int
    }

    private let transport: EngineTransport
    private var nextID = 0
    private var pending: [Int: CheckedContinuation<JSONValue, Error>] = [:]
    private var readyWaiters: [CheckedContinuation<Ready, Error>] = []
    private var ready: Ready?
    private var ended = false
    private var hostHandler: (@Sendable (HostRequest) async -> JSONValue)?

    /// Every event, in order.
    public nonisolated let events: AsyncStream<HudEvent>
    private let eventSink: AsyncStream<HudEvent>.Continuation

    public init(transport: EngineTransport) {
        self.transport = transport
        (events, eventSink) = AsyncStream.makeStream(of: HudEvent.self, bufferingPolicy: .unbounded)
        Task { await self.pump() }
    }

    /// Answer the engine's requests for open panels and Finder.
    public func setHostHandler(_ h: @escaping @Sendable (HostRequest) async -> JSONValue) {
        hostHandler = h
    }

    /// Wait for the engine's handshake.
    public func waitUntilReady() async throws -> Ready {
        if let ready { return ready }
        if ended { throw EngineError.notRunning }
        return try await withCheckedThrowingContinuation { readyWaiters.append($0) }
    }

    /// Call an engine method and decode its result.
    public func call<R: Decodable & Sendable>(_ method: String, _ params: [JSONValue] = [], as: R.Type = R.self) async throws -> R {
        let raw = try await callRaw(method, params)
        do {
            return try raw.decode(R.self)
        } catch {
            throw EngineError.badResponse("\(method): \(error)")
        }
    }

    /// Call a method whose result doesn't matter.
    public func perform(_ method: String, _ params: [JSONValue] = []) async throws {
        _ = try await callRaw(method, params)
    }

    public func callRaw(_ method: String, _ params: [JSONValue]) async throws -> JSONValue {
        if ended { throw EngineError.notRunning }
        nextID += 1
        let id = nextID
        let msg: JSONValue = .object(["id": .number(Double(id)), "method": .string(method), "params": .array(params)])
        let data = try JSONEncoder().encode(msg)
        return try await withCheckedThrowingContinuation { cont in
            pending[id] = cont
            do {
                try transport.send(data)
            } catch {
                pending[id] = nil
                cont.resume(throwing: error)
            }
        }
    }

    public func shutdown() {
        transport.close()
    }

    // MARK: - Incoming

    private struct Envelope: Decodable {
        var id: Int?
        var result: JSONValue?
        var error: String?
        var event: HudEvent?
        var host: Int?
        var method: String?
        var params: JSONValue?
        var ready: Ready?

        enum CodingKeys: String, CodingKey { case id, result, error, event, host, method, params, ready }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decodeIfPresent(Int.self, forKey: .id)
            result = try c.decodeIfPresent(JSONValue.self, forKey: .result)
            error = try c.decodeIfPresent(String.self, forKey: .error)
            host = try c.decodeIfPresent(Int.self, forKey: .host)
            method = try c.decodeIfPresent(String.self, forKey: .method)
            params = try c.decodeIfPresent(JSONValue.self, forKey: .params)
            ready = try c.decodeIfPresent(Ready.self, forKey: .ready)
            // One malformed event must not take the line (or the app) down.
            event = try? c.decodeIfPresent(HudEvent.self, forKey: .event)
        }
    }

    private func pump() async {
        for await line in transport.lines {
            guard let env = try? JSONDecoder().decode(Envelope.self, from: line) else { continue }
            handle(env)
        }
        ended = true
        eventSink.finish()
        for (_, c) in pending { c.resume(throwing: EngineError.notRunning) }
        pending.removeAll()
        for w in readyWaiters { w.resume(throwing: EngineError.notRunning) }
        readyWaiters.removeAll()
    }

    private func handle(_ env: Envelope) {
        if let r = env.ready {
            ready = r
            for w in readyWaiters { w.resume(returning: r) }
            readyWaiters.removeAll()
        } else if let event = env.event {
            eventSink.yield(event)
        } else if let id = env.id, let cont = pending.removeValue(forKey: id) {
            if let err = env.error { cont.resume(throwing: EngineError.remote(err)) }
            else { cont.resume(returning: env.result ?? .null) }
        } else if let hostID = env.host, let method = env.method {
            let req: HostRequest
            switch method {
            case "pick":
                guard let p = try? (env.params ?? .null).decode(PickRequest.self) else { return reply(hostID, .null) }
                req = .pick(p)
            case "reveal": req = .reveal(path: env.params?["path"]?.string ?? "")
            case "openFolder": req = .openFolder(path: env.params?["path"]?.string ?? "")
            default: req = .other(method: method)
            }
            let handler = hostHandler
            Task {
                let answer = await handler?(req) ?? .null
                // Only pick waits for an answer; replying to the others is harmless.
                self.reply(hostID, answer)
            }
        }
    }

    private func reply(_ hostID: Int, _ result: JSONValue) {
        let msg: JSONValue = .object(["hostReply": .number(Double(hostID)), "result": result])
        if let data = try? JSONEncoder().encode(msg) { try? transport.send(data) }
    }
}

// MARK: - Typed calls

extension EngineClient {
    /// Everything the active mission changed since it started, or nil without a mission.
    public func missionDiff() async throws -> DiffResult? {
        try await call("missionDiff", [], as: DiffResult?.self)
    }

    /// What one checkpoint (commit) of the active mission changed.
    public func checkpointDiff(_ sha: String) async throws -> DiffResult? {
        try await call("checkpointDiff", [.string(sha)], as: DiffResult?.self)
    }
}

/// Runs the engine as a child process: `node sidecar.mjs`.
public final class ProcessTransport: EngineTransport, @unchecked Sendable {
    public let lines: AsyncStream<Data>
    private let sink: AsyncStream<Data>.Continuation
    private let process = Process()
    private let stdin = Pipe()
    private let stdout = Pipe()
    private let stderr = Pipe()
    private let lock = NSLock()
    private var buffer = Data()
    private var closed = false

    /// - Parameters:
    ///   - node: the Node.js binary
    ///   - script: the sidecar bundle (sidecar.mjs)
    ///   - environment: KEY_USER_DATA, KEY_SECRET, KEY_VERSION, KEY_REMOTE_ASSETS…
    ///   - log: the engine's stderr, line by line
    public init(node: URL, script: URL, environment: [String: String], log: (@Sendable (String) -> Void)? = nil) throws {
        (lines, sink) = AsyncStream.makeStream(of: Data.self, bufferingPolicy: .unbounded)
        process.executableURL = node
        process.arguments = [script.path]
        process.environment = ProcessInfo.processInfo.environment.merging(environment) { _, new in new }
        process.currentDirectoryURL = script.deletingLastPathComponent()
        process.standardInput = stdin
        process.standardOutput = stdout
        process.standardError = stderr

        stdout.fileHandleForReading.readabilityHandler = { [weak self] h in
            let chunk = h.availableData
            guard let self else { return }
            if chunk.isEmpty {
                h.readabilityHandler = nil
                self.finish()
            } else {
                self.ingest(chunk)
            }
        }
        stderr.fileHandleForReading.readabilityHandler = { h in
            let chunk = h.availableData
            if chunk.isEmpty { h.readabilityHandler = nil; return }
            if let log, let s = String(data: chunk, encoding: .utf8) { log(s) }
        }
        process.terminationHandler = { [weak self] _ in self?.finish() }
        try process.run()
    }

    private func ingest(_ chunk: Data) {
        lock.lock()
        buffer.append(chunk)
        var out: [Data] = []
        while let nl = buffer.firstIndex(of: 0x0A) {
            let line = buffer[buffer.startIndex..<nl]
            if !line.isEmpty { out.append(Data(line)) }
            buffer.removeSubrange(buffer.startIndex...nl)
        }
        lock.unlock()
        for l in out { sink.yield(l) }
    }

    private func finish() {
        lock.lock()
        let already = closed
        closed = true
        lock.unlock()
        if !already { sink.finish() }
    }

    public func send(_ line: Data) throws {
        lock.lock()
        let isClosed = closed
        lock.unlock()
        if isClosed { throw EngineError.notRunning }
        var d = line
        d.append(0x0A)
        try stdin.fileHandleForWriting.write(contentsOf: d)
    }

    /// Close stdin: the engine stops its crew and exits.
    public func close() {
        try? stdin.fileHandleForWriting.close()
    }

    public var isRunning: Bool { process.isRunning }

    public func terminate() {
        if process.isRunning { process.terminate() }
    }
}
