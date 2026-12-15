import Foundation
import XCTest
@testable import KeyCore

/// The engine's real event stream for the demo mission (captured from the sidecar).
private func demoEvents() throws -> [HudEvent] {
    let url = try XCTUnwrap(Bundle.module.url(forResource: "demo-events", withExtension: "jsonl", subdirectory: "Fixtures"))
    let text = try String(contentsOf: url, encoding: .utf8)
    struct Line: Decodable { var event: HudEvent }
    return try text.split(separator: "\n").map { try JSONDecoder().decode(Line.self, from: Data($0.utf8)).event }
}

final class EventDecodingTests: XCTestCase {
    func testEveryDemoEventDecodes() throws {
        let events = try demoEvents()
        XCTAssertEqual(events.count, 83)
        for e in events {
            if case .unknown(let k) = e { XCTFail("unknown kind \(k)") }
        }
    }

    func testEventsRoundTrip() throws {
        for e in try demoEvents() {
            let again = try JSONDecoder().decode(HudEvent.self, from: JSONEncoder().encode(e))
            XCTAssertEqual(try JSONValue(encoding: again), try JSONValue(encoding: e))
        }
    }

    func testUnknownKindsAndOpsAreTolerated() throws {
        let e = try JSONDecoder().decode(HudEvent.self, from: Data(#"{"kind":"warp_drive","x":1}"#.utf8))
        guard case .unknown("warp_drive") = e else { return XCTFail("\(e)") }
        let t = try JSONDecoder().decode(HudEvent.self, from: Data(#"{"kind":"tool_start","id":"1","agentId":"root","name":"Zap","op":"teleport","target":{"kind":"wormhole","key":"x","label":"x"},"input":{}}"#.utf8))
        guard case .toolStart(_, _, _, .other, let target, _, _) = t else { return XCTFail("\(t)") }
        XCTAssertEqual(target.kind, .other)
    }
}

final class MissionStateTests: XCTestCase {
    func testDemoMissionEndToEnd() throws {
        var s = MissionState()
        var t = Date(timeIntervalSince1970: 1_000)
        var sawApproval = false
        var sawWaiting = false
        for e in try demoEvents() {
            t += 0.5
            s.apply(e, now: t)
            if !s.approvals.isEmpty { sawApproval = true }
            if s.status == .waiting { sawWaiting = true }
        }
        XCTAssertTrue(sawApproval, "the demo asks for approval once")
        XCTAssertTrue(sawWaiting)
        XCTAssertEqual(s.status, .done)
        XCTAssertTrue(s.approvals.isEmpty)
        XCTAssertNil(s.thinking)
        XCTAssertEqual(s.stats.toolCalls, 24)
        XCTAssertEqual(s.stats.count(.spawn), 3)
        XCTAssertEqual(s.stats.tokens, 184_220 + 6_412)
        XCTAssertEqual(s.stats.costUsd, 0.4213, accuracy: 1e-9)
        XCTAssertNotNil(s.stats.startedAt)
        XCTAssertGreaterThan(s.stats.elapsed(now: t), 0)
        XCTAssertTrue(s.todos.allSatisfy { $0.status == .completed })
        XCTAssertEqual(s.crew.count, 4)
        XCTAssertEqual(s.lead?.member.id, "d_opus")
        XCTAssertEqual(s.agentName(rootAgent), "Claude Opus 5.5")

        // the feed: the task first, a success report, every tool finished
        guard case .task = s.feed.first?.kind else { return XCTFail("feed starts with the task") }
        XCTAssertTrue(s.feed.contains { if case .report(true, _) = $0.kind { return true }; return false })
        XCTAssertTrue(s.feed.contains { if case .event("Handoff", _, _) = $0.kind { return true }; return false })
        let rows = s.feed.compactMap { if case .tool(let r) = $0.kind { return r }; return nil }
        XCTAssertEqual(rows.count, 24)
        XCTAssertTrue(rows.allSatisfy { $0.status != .running }, "every tool ended")
        XCTAssertTrue(rows.contains { $0.isWorkerRow }, "delegated work is attributed to workers")

        // the map: files discovered, read and changed; workers flew and came home
        XCTAssertGreaterThan(s.map.filesSeen, 3)
        XCTAssertGreaterThan(s.map.filesRead, 0)
        XCTAssertGreaterThan(s.map.filesWritten, 0)
        XCTAssertEqual(s.map.ships.count, 4, "lead + 3 delegated workers")
        XCTAssertTrue(s.map.ships.values.allSatisfy { $0.phase == .docked || $0.phase == .done })
        XCTAssertEqual(s.map.ships[rootAgent]?.isLead, true)
        XCTAssertGreaterThan(s.map.planets[.write]?.counts[.write] ?? 0, 0)
        let written = try XCTUnwrap(s.map.files.values.first { $0.state == .written })
        XCTAssertFalse(s.history(of: .file(written.key)).isEmpty)
        XCTAssertTrue(s.history(of: .planet(.read)).allSatisfy { $0.status != .running })
    }

    func testResetKeepsCrewAndProject() throws {
        var s = MissionState()
        s.setProject(name: "aurora", path: "/p/aurora")
        for e in try demoEvents() { s.apply(e) }
        s.reset()
        XCTAssertTrue(s.feed.isEmpty)
        XCTAssertEqual(s.stats.toolCalls, 0)
        XCTAssertEqual(s.map.files.count, 0)
        XCTAssertEqual(s.crew.count, 4)
        XCTAssertEqual(s.status, .idle)
        XCTAssertNotNil(s.map.ships[rootAgent])
        XCTAssertEqual(s.map.ships.count, 1)
    }

    func testMissionEventsForOtherProjectsAreIgnored() throws {
        var s = MissionState()
        s.projectId = "p1"
        let m = try JSONDecoder().decode(MissionInfo.self, from: Data(#"{"id":"m","projectId":"p2","title":"t","status":"pending","branch":"b","worktree":"w","baseBranch":"main","checkpoints":[],"startedAt":0}"#.utf8))
        s.apply(.mission(projectId: "p2", mission: m))
        XCTAssertNil(s.mission)
        s.apply(.mission(projectId: "p1", mission: m))
        XCTAssertEqual(s.mission?.status, .pending)
    }
}

private extension ToolRow {
    var isWorkerRow: Bool { agentId != rootAgent }
}

final class FormatTests: XCTestCase {
    func testUsage() {
        let now = 1_000_000_000.0
        XCTAssertEqual(Format.usage(.claudePlan, MemberUsage(leftPct: 61.6, window: "5h", resetsAt: now + 130 * 60_000), now: now), "62% left (5h) · resets 2h 10m")
        XCTAssertEqual(Format.usage(.deepseek, MemberUsage(balance: 4.2, spent: 0.012, currency: "USD"), now: now), "$4.20 left · $0.012 spent")
        XCTAssertEqual(Format.usage(.chatgpt, MemberUsage(exhausted: true, until: now + 3 * 3_600_000), now: now), "Out · back in 3h")
        XCTAssertEqual(Format.usage(.local, MemberUsage(), now: now), "Unlimited · local")
    }

    func testDurationsAndTokens() {
        XCTAssertEqual(Format.duration(ms: 75_000), "01:15")
        XCTAssertEqual(Format.duration(ms: 3_725_000), "1:02:05")
        XCTAssertEqual(Format.tokens(950), "950")
        XCTAssertEqual(Format.tokens(184_220), "184.2k")
        XCTAssertEqual(Format.tokens(1_200_000), "1.20M")
    }

    func testPaths() {
        XCTAssertEqual(Format.relPath("/Users/me/app/src/a.ts", cwd: "/Users/me/app"), "src/a.ts")
        XCTAssertEqual(Format.relPath("/Users/me/app", cwd: "/Users/me/app/"), ".")
        XCTAssertEqual(Format.relPath("src/b.ts", cwd: "/x"), "src/b.ts")
        XCTAssertEqual(Format.relPath("/etc/hosts/file", cwd: "/x"), "~ext/hosts/file")
        XCTAssertEqual(Format.relPath(#"C:\proj\src\c.ts"#, cwd: #"C:\proj"#), "src/c.ts")
        let found = Format.discoveredPaths(in: "Found 3 files\n/p/src/a.ts\nsrc/b.ts:12:  const x\n/elsewhere/z.ts\n\nREADME.md", cwd: "/p")
        XCTAssertEqual(found, ["src/a.ts", "src/b.ts", "README.md"])
    }

    func testInputSummaryAndNames() {
        XCTAssertEqual(Format.inputSummary(tool: "Bash", input: .object(["command": "npm test"])), "npm test")
        XCTAssertEqual(Format.inputSummary(tool: "Grep", input: .object(["pattern": "useTheme", "path": "src"])), "useTheme  in src")
        let row = ToolRow(toolID: "1", name: "WebFetch", op: .fetch, target: ToolTarget(kind: .web, key: "x", label: "x"), summary: "", agentId: rootAgent, agentName: "", input: .null, status: .running, output: "")
        XCTAssertEqual(row.displayName, "Web Fetch")
        var mcp = row
        mcp.name = "mcp__github__create_issue"
        XCTAssertEqual(mcp.displayName, "github create issue")
    }
}

/// An in-memory engine for protocol tests.
private final class FakeTransport: EngineTransport, @unchecked Sendable {
    let lines: AsyncStream<Data>
    let sink: AsyncStream<Data>.Continuation
    private let lock = NSLock()
    private var _sent: [JSONValue] = []
    var onSend: ((JSONValue) -> Void)?

    init() { (lines, sink) = AsyncStream.makeStream(of: Data.self) }
    var sent: [JSONValue] { lock.lock(); defer { lock.unlock() }; return _sent }

    func send(_ line: Data) throws {
        let v = try JSONDecoder().decode(JSONValue.self, from: line)
        lock.lock()
        _sent.append(v)
        lock.unlock()
        onSend?(v)
    }

    func emit(_ json: String) { sink.yield(Data(json.utf8)) }
    func close() { sink.finish() }
}

final class EngineClientTests: XCTestCase {
    func testCallsEventsAndHostRequests() async throws {
        let t = FakeTransport()
        t.onSend = { msg in
            if let id = msg["id"]?.number, msg["method"]?.string == "ping" { t.emit(#"{"id":\#(Int(id)),"result":"pong"}"#) }
            if let id = msg["id"]?.number, msg["method"]?.string == "boom" { t.emit(#"{"id":\#(Int(id)),"error":"It broke."}"#) }
        }
        let client = EngineClient(transport: t)
        await client.setHostHandler { req in
            if case .pick(let p) = req { return .array([.string("/picked/" + p.kind.rawValue)]) }
            return .null
        }
        t.emit(#"{"ready":{"version":"1.2.3","protocol":1}}"#)
        let ready = try await client.waitUntilReady()
        XCTAssertEqual(ready.version, "1.2.3")

        let pong: String = try await client.call("ping")
        XCTAssertEqual(pong, "pong")
        do {
            try await client.perform("boom")
            XCTFail("should throw")
        } catch let e as EngineError {
            XCTAssertEqual(e, .remote("It broke."))
        }

        t.emit(#"{"event":{"kind":"notice","message":"hello"}}"#)
        t.emit(#"{"event":{"kind":"tool_start","broken":true}}"#) // malformed: skipped
        t.emit(#"{"event":{"kind":"remote","clients":2}}"#)
        var it = client.events.makeAsyncIterator()
        guard case .notice("hello") = await it.next() else { return XCTFail() }
        guard case .remote(2) = await it.next() else { return XCTFail() }

        t.emit(#"{"host":7,"method":"pick","params":{"title":"Choose","kind":"folder"}}"#)
        for _ in 0..<200 where !t.sent.contains(where: { $0["hostReply"] != nil }) { try await Task.sleep(nanoseconds: 5_000_000) }
        let reply = try XCTUnwrap(t.sent.first { $0["hostReply"] != nil })
        XCTAssertEqual(reply["hostReply"]?.number, 7)
        XCTAssertEqual(reply["result"], .array(["/picked/folder"]))

        t.close()
        do {
            _ = try await client.callRaw("ping", [])
            XCTFail("closed engine must throw")
        } catch {}
    }
}

/// Runs the real Node sidecar when it has been built (npm run build:main).
final class SidecarIntegrationTests: XCTestCase {
    func testRealEngineRunsTheDemo() async throws {
        let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../..").standardized
        let script = repo.appendingPathComponent("dist/engine/sidecar.mjs")
        guard FileManager.default.fileExists(atPath: script.path) else { throw XCTSkip("build the sidecar first: npm run build:main") }
        let node = ["/usr/local/bin/node", "/usr/bin/node", "/opt/homebrew/bin/node"].first { FileManager.default.isExecutableFile(atPath: $0) }
        guard let node else { throw XCTSkip("node not found") }

        let data = FileManager.default.temporaryDirectory.appendingPathComponent("key-it-\(UUID().uuidString)")
        let transport = try ProcessTransport(node: URL(fileURLWithPath: node), script: script, environment: ["KEY_USER_DATA": data.path, "KEY_VERSION": "0.0.1"])
        let client = EngineClient(transport: transport)
        let ready = try await client.waitUntilReady()
        XCTAssertEqual(ready.protocol, 1)

        let settings: PublicSettings = try await client.call("getSettings")
        XCTAssertTrue(settings.projects.isEmpty)
        let started: Bool = try await client.call("startDemo")
        XCTAssertTrue(started)

        var state = MissionState()
        for await e in client.events {
            state.apply(e)
            if case .permissionRequest(let r) = e {
                try await client.perform("respondPermission", [.string(r.requestId), .string(PermissionDecision.allow.rawValue)])
            }
            if case .result = e { break }
        }
        XCTAssertEqual(state.stats.toolCalls, 26) // the demo script now includes a cross review and checkpoints
        XCTAssertTrue(state.feed.contains { if case .report(true, _) = $0.kind { return true }; return false })
        await client.shutdown()
        try? FileManager.default.removeItem(at: data)
    }
}

final class AppContractTests: XCTestCase {
    func testReviewerIsAlwaysSent() throws {
        var m = MissionPrefs.defaults
        m.reviewerId = nil
        XCTAssertEqual(try JSONValue(encoding: m)["reviewerId"]?.isNull, true)
        m.reviewerId = "abc"
        XCTAssertEqual(try JSONValue(encoding: m)["reviewerId"]?.string, "abc")
        XCTAssertEqual(try JSONValue(encoding: m).decode(MissionPrefs.self), m)
    }

    func testNullResultsDecodeAsNil() throws {
        // addProject, loadReplay, readSkill and importSkills answer null when cancelled or missing.
        XCTAssertNil(try JSONValue.null.decode(MissionInfo?.self))
        XCTAssertNil(try JSONValue.null.decode(String?.self))
        XCTAssertEqual(try JSONValue.string("x").decode(String?.self), "x")
    }

    func testToolDisplayNames() {
        XCTAssertEqual(ToolRow.displayName("WebFetch"), "Web Fetch")
        XCTAssertEqual(ToolRow.displayName("mcp__github__create_issue"), "github create issue")
    }
}

final class UnifiedDiffTests: XCTestCase {
    private let sample = [
        "diff --git a/src/theme/dark.ts b/src/theme/dark.ts",
        "new file mode 100644",
        "index 0000000..e69de29",
        "--- /dev/null",
        "+++ b/src/theme/dark.ts",
        "@@ -0,0 +1,3 @@",
        "+export const dark = {",
        "+  bg: '#000',",
        "+};",
        "diff --git a/src/app.ts b/src/app.ts",
        "index 1111111..2222222 100644",
        "--- a/src/app.ts",
        "+++ b/src/app.ts",
        "@@ -10,4 +10,5 @@ export function app() {",
        " import { a } from './a';",
        "-const theme = light;",
        "+const theme = dark;",
        "+const toggle = true;",
        " ",
        " run();",
        "\\ No newline at end of file",
        "diff --git a/old.txt b/new.txt",
        "similarity index 90%",
        "rename from old.txt",
        "rename to new.txt",
        "diff --git a/logo.png b/logo.png",
        "index 3333333..4444444 100644",
        "Binary files a/logo.png and b/logo.png differ",
        "diff --git a/gone.ts b/gone.ts",
        "deleted file mode 100644",
        "--- a/gone.ts",
        "+++ /dev/null",
        "@@ -1,2 +0,0 @@",
        "-a",
        "-b",
        "… (diff truncated at 60000 characters)",
    ].joined(separator: "\n")

    func testFilesStatusesAndCounts() throws {
        let d = UnifiedDiff(parsing: sample)
        XCTAssertTrue(d.truncated)
        XCTAssertEqual(d.files.map(\.path), ["src/theme/dark.ts", "src/app.ts", "new.txt", "logo.png", "gone.ts"])
        XCTAssertEqual(d.files.map(\.status), [.added, .modified, .renamed, .binary, .deleted])
        XCTAssertEqual(d.files.map(\.status.letter), ["A", "M", "R", "B", "D"])
        XCTAssertEqual(d.files[2].oldPath, "old.txt")
        XCTAssertNil(d.files[0].oldPath)
        XCTAssertEqual(d.files[2].notes, ["similarity 90%"])
        XCTAssertEqual(d.files[3].notes, ["Binary files a/logo.png and b/logo.png differ"])
        XCTAssertEqual(d.additions, 5)
        XCTAssertEqual(d.deletions, 3)
        XCTAssertEqual(d.files[0].additions, 3)
        XCTAssertEqual(d.files[4].deletions, 2)
        XCTAssertEqual(d.file("src/app.ts")?.hunks.count, 1)
        XCTAssertNil(d.file("missing"))
    }

    func testLineNumbersAndKinds() throws {
        let d = UnifiedDiff(parsing: sample)
        let created = try XCTUnwrap(d.files.first?.hunks.first)
        XCTAssertEqual(created.oldStart, 0)
        XCTAssertEqual(created.newStart, 1)
        XCTAssertEqual(created.lines.map(\.newNumber), [1, 2, 3])
        XCTAssertTrue(created.lines.allSatisfy { $0.kind == .add && $0.oldNumber == nil })

        let hunk = try XCTUnwrap(d.file("src/app.ts")?.hunks.first)
        XCTAssertEqual(hunk.header, "@@ -10,4 +10,5 @@ export function app() {")
        XCTAssertEqual(hunk.lines.map(\.kind), [.context, .del, .add, .add, .context, .context, .note])
        XCTAssertEqual(hunk.lines.map(\.oldNumber), [10, 11, nil, nil, 12, 13, nil])
        XCTAssertEqual(hunk.lines.map(\.newNumber), [10, nil, 11, 12, 13, 14, nil])
        XCTAssertEqual(hunk.lines[1].text, "const theme = light;")
        XCTAssertEqual(hunk.lines[4].text, "")
        XCTAssertEqual(Set(hunk.lines.map(\.id)).count, hunk.lines.count, "line ids are unique in a file")

        let gone = try XCTUnwrap(d.file("gone.ts")?.hunks.first)
        XCTAssertEqual(gone.lines.map(\.oldNumber), [1, 2])
        XCTAssertTrue(gone.lines.allSatisfy { $0.kind == .del })
    }

    func testTrailingNewlinePlainDiffsAndEdgeCases() {
        let d = UnifiedDiff(parsing: "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n")
        XCTAssertEqual(d.files.count, 1)
        XCTAssertFalse(d.truncated)
        XCTAssertEqual(d.files[0].hunks[0].lines.map(\.kind), [.del, .add], "the final newline is not a context line")

        let plain = UnifiedDiff(parsing: "--- a/y.txt\r\n+++ b/y.txt\r\n@@ -3,2 +3,2 @@\r\n-old\r\n+new\r\n same")
        XCTAssertEqual(plain.files.map(\.path), ["y.txt"])
        XCTAssertEqual(plain.files[0].hunks[0].lines.map(\.text), ["old", "new", "same"])

        let two = UnifiedDiff(parsing: "diff --git a/z b/z\n@@ -1 +1 @@\n-a\n+b\n@@ -20,2 +20,2 @@\n c\n-d\n+e\n")
        XCTAssertEqual(two.files[0].hunks.map(\.newStart), [1, 20])
        XCTAssertEqual(two.files[0].hunks.map(\.id), [0, 1])

        XCTAssertTrue(UnifiedDiff(parsing: "").files.isEmpty)
        XCTAssertEqual(UnifiedDiff.hunkStart("@@ -5 +7 @@")?.old, 5)
        XCTAssertEqual(UnifiedDiff.hunkStart("@@ -5 +7 @@")?.new, 7)
        XCTAssertNil(UnifiedDiff.hunkStart("@@ nonsense @@"))
        XCTAssertEqual(UnifiedDiff.stripPrefix(" \"b/src/a b.ts\" "), "src/a b.ts")
        XCTAssertFalse(UnifiedDiff.isTruncationNote("… (diff truncated at lots of characters)"))
    }

    func testDiffResultDecodesAndParses() throws {
        let r = try JSONDecoder().decode(DiffResult.self, from: Data(#"{"diff":"diff --git a/q b/q\n@@ -1 +1 @@\n-1\n+2\n","stat":" q | 2 +-","files":["q"]}"#.utf8))
        XCTAssertEqual(r.files, ["q"])
        XCTAssertEqual(r.parsed.files.first?.additions, 1)
        XCTAssertNil(try JSONValue.null.decode(DiffResult?.self))
    }

    func testEngineDiffCalls() async throws {
        let t = FakeTransport()
        t.onSend = { msg in
            guard let id = msg["id"]?.number else { return }
            switch msg["method"]?.string ?? "" {
            case "missionDiff": t.emit(#"{"id":\#(Int(id)),"result":{"diff":"","stat":"","files":["a.ts"]}}"#)
            case "checkpointDiff":
                XCTAssertEqual(msg["params"], .array(["abc1234"]))
                t.emit(#"{"id":\#(Int(id)),"result":null}"#)
            default: break
            }
        }
        let client = EngineClient(transport: t)
        t.emit(#"{"ready":{"version":"1","protocol":1}}"#)
        _ = try await client.waitUntilReady()
        let all = try await client.missionDiff()
        XCTAssertEqual(all?.files, ["a.ts"])
        let one = try await client.checkpointDiff("abc1234")
        XCTAssertNil(one)
        t.close()
    }
}

final class FeedAuthorTests: XCTestCase {
    func testWhoNamesTheAuthor() {
        var s = MissionState()
        let t0 = Date(timeIntervalSince1970: 5_000)
        s.apply(.text(agentId: rootAgent, text: "Planning.", who: "Claude Haiku 5.5 · Claude plan"), now: t0)
        s.apply(.toolStart(id: "1", agentId: rootAgent, name: "Read", op: .read, target: ToolTarget(kind: .file, key: "a.ts", label: "a.ts"), input: .object([:]), who: nil), now: t0 + 1)
        s.apply(.thinking(agentId: "w1", who: "GPT · ChatGPT plan"), now: t0 + 2)
        XCTAssertEqual(s.feed.map(\.author), ["Claude Haiku 5.5", "KEY"])
        XCTAssertEqual(s.feed.map(\.time), [t0, t0 + 1])
        XCTAssertEqual(s.thinking, "GPT")
        s.apply(.review(stage: "done", reviewer: "Opus", author: "Haiku", round: 1, approved: true, findings: nil))
        guard case let .review(approved, title, _)? = s.feed.last?.kind else { return XCTFail("the review is in the feed") }
        XCTAssertEqual(approved, true)
        XCTAssertEqual(title, "Review approved · Opus")
        XCTAssertNil(s.feed.last?.author)
    }
}
