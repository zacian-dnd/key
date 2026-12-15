import Foundation

/// What `missionDiff` and `checkpointDiff` answer: the raw unified diff, git's
/// `--stat` summary and the changed paths.
public struct DiffResult: Codable, Sendable, Hashable {
    public var diff: String
    public var stat: String
    public var files: [String]

    public init(diff: String, stat: String, files: [String]) {
        self.diff = diff
        self.stat = stat
        self.files = files
    }

    public var parsed: UnifiedDiff { UnifiedDiff(parsing: diff) }
}

/// A unified diff (`git diff`, `git show`) split into files, hunks and lines.
/// Ported from src/renderer/hud/diff-parse.ts.
public struct UnifiedDiff: Sendable, Hashable {
    public struct Line: Sendable, Hashable, Identifiable {
        public enum Kind: Sendable, Hashable {
            case context, add, del
            /// "\ No newline at end of file"
            case note
        }

        /// Unique within its file.
        public var id: Int
        public var kind: Kind
        public var text: String
        public var oldNumber: Int?
        public var newNumber: Int?

        public init(id: Int, kind: Kind, text: String, oldNumber: Int? = nil, newNumber: Int? = nil) {
            self.id = id
            self.kind = kind
            self.text = text
            self.oldNumber = oldNumber
            self.newNumber = newNumber
        }
    }

    public struct Hunk: Sendable, Hashable, Identifiable {
        /// Unique within its file.
        public var id: Int
        /// The whole "@@ -a,b +c,d @@ context" line.
        public var header: String
        public var oldStart: Int
        public var newStart: Int
        public var lines: [Line]
    }

    public struct File: Sendable, Hashable, Identifiable {
        public enum Status: String, Sendable, Hashable {
            case added, deleted, modified, renamed, binary

            /// One letter, as `git status --short` shows it.
            public var letter: String {
                switch self {
                case .added: "A"
                case .deleted: "D"
                case .modified: "M"
                case .renamed: "R"
                case .binary: "B"
                }
            }

            public var title: String {
                switch self {
                case .added: "Added"
                case .deleted: "Deleted"
                case .modified: "Modified"
                case .renamed: "Renamed"
                case .binary: "Binary"
                }
            }
        }

        public var path: String
        public var oldPath: String?
        public var status: Status
        public var hunks: [Hunk]
        /// File-level notes: "similarity 90%", "Binary files … differ".
        public var notes: [String]
        public var additions: Int
        public var deletions: Int

        public var id: String { path }
        public var name: String { path.split(separator: "/").last.map(String.init) ?? path }

        public init(path: String, oldPath: String? = nil, status: Status = .modified) {
            self.path = path
            self.oldPath = oldPath
            self.status = status
            hunks = []
            notes = []
            additions = 0
            deletions = 0
        }
    }

    public var files: [File]
    /// The engine cut the diff short (very large missions).
    public var truncated: Bool

    public var additions: Int { files.reduce(0) { $0 + $1.additions } }
    public var deletions: Int { files.reduce(0) { $0 + $1.deletions } }

    public init(files: [File] = [], truncated: Bool = false) {
        self.files = files
        self.truncated = truncated
    }

    public init(parsing raw: String) {
        self = UnifiedDiff.parse(raw)
    }

    public func file(_ path: String?) -> File? {
        guard let path else { return nil }
        return files.first { $0.path == path }
    }

    // MARK: - Parsing

    public static func parse(_ raw: String) -> UnifiedDiff {
        var result = UnifiedDiff()
        if raw.isEmpty { return result }
        let src = raw.replacingOccurrences(of: "\r\n", with: "\n")
            .split(separator: "\n", omittingEmptySubsequences: false)
            .map(String.init)

        var cur: File?
        var hunk: Hunk?
        var inHunk = false
        var renamed = false
        var oldNo = 0
        var newNo = 0
        var nextLineID = 0

        func closeHunk() {
            if let h = hunk { cur?.hunks.append(h) }
            hunk = nil
        }

        func closeFile() {
            closeHunk()
            if let f = cur { result.files.append(f) }
            cur = nil
        }

        func start(_ path: String, oldPath: String?) {
            closeFile()
            var f = File(path: path)
            if let oldPath, oldPath != path { f.oldPath = oldPath }
            cur = f
            inHunk = false
            renamed = false
            nextLineID = 0
        }

        func openHunk(_ line: String, old: Int, new: Int) {
            closeHunk()
            oldNo = old
            newNo = new
            hunk = Hunk(id: cur?.hunks.count ?? 0, header: line, oldStart: old, newStart: new, lines: [])
        }

        func push(_ kind: Line.Kind, _ text: String, old: Int?, new: Int?) {
            hunk?.lines.append(Line(id: nextLineID, kind: kind, text: text, oldNumber: old, newNumber: new))
            nextLineID += 1
        }

        func setStatus(_ s: File.Status) {
            if !renamed, cur?.status != .binary { cur?.status = s }
        }

        for (i, line) in src.enumerated() {
            if isTruncationNote(line) {
                result.truncated = true
                continue
            }
            if line.hasPrefix("diff --git ") {
                let rest = String(line.dropFirst(11))
                if let r = rest.range(of: " b/"), r.lowerBound != rest.startIndex {
                    let b = String(rest[r.upperBound...]).trimmingCharacters(in: CharacterSet(charactersIn: "\""))
                    start(b, oldPath: stripPrefix(String(rest[..<r.lowerBound])))
                } else {
                    start(stripPrefix(rest), oldPath: nil)
                }
                continue
            }
            if inHunk, cur != nil {
                if line.hasPrefix("+") {
                    push(.add, String(line.dropFirst()), old: nil, new: newNo)
                    newNo += 1
                    cur?.additions += 1
                    continue
                }
                if line.hasPrefix("-") {
                    push(.del, String(line.dropFirst()), old: oldNo, new: nil)
                    oldNo += 1
                    cur?.deletions += 1
                    continue
                }
                if line.hasPrefix("\\") {
                    push(.note, line, old: nil, new: nil)
                    continue
                }
                if let h = hunkStart(line) {
                    openHunk(line, old: h.old, new: h.new)
                    continue
                }
                if line.hasPrefix(" ") || line.isEmpty {
                    // The empty string after the final newline is not a context line.
                    if line.isEmpty && i == src.count - 1 { continue }
                    push(.context, String(line.dropFirst()), old: oldNo, new: newNo)
                    oldNo += 1
                    newNo += 1
                    continue
                }
                // Anything else ends the hunk.
                inHunk = false
                closeHunk()
            }

            // Header region.
            if cur == nil {
                if line.hasPrefix("--- ") {
                    start(stripPrefix(String(line.dropFirst(4))), oldPath: nil)
                } else {
                    continue
                }
            }

            if line.hasPrefix("new file mode") {
                setStatus(.added)
            } else if line.hasPrefix("deleted file mode") {
                setStatus(.deleted)
            } else if line.hasPrefix("rename from ") {
                cur?.oldPath = String(line.dropFirst(12))
                renamed = true
                if cur?.status != .binary { cur?.status = .renamed }
            } else if line.hasPrefix("rename to ") {
                cur?.path = String(line.dropFirst(10))
                renamed = true
                if cur?.status != .binary { cur?.status = .renamed }
            } else if line.hasPrefix("copy from ") {
                cur?.oldPath = String(line.dropFirst(10))
            } else if line.hasPrefix("copy to ") {
                cur?.path = String(line.dropFirst(8))
            } else if line.hasPrefix("similarity index ") {
                cur?.notes.append("similarity " + String(line.dropFirst(17)))
            } else if line.hasPrefix("--- ") {
                let p = String(line.dropFirst(4))
                if p == "/dev/null" {
                    setStatus(.added)
                } else if cur?.oldPath == nil, stripPrefix(p) != cur?.path {
                    cur?.oldPath = stripPrefix(p)
                }
            } else if line.hasPrefix("+++ ") {
                let p = String(line.dropFirst(4))
                if p == "/dev/null" {
                    setStatus(.deleted)
                    if let old = cur?.oldPath {
                        cur?.path = old
                        cur?.oldPath = nil
                    }
                }
            } else if line == "GIT binary patch" || (line.hasPrefix("Binary files ") && line.hasSuffix(" differ")) {
                cur?.status = .binary
                cur?.notes.append(line)
            } else if let h = hunkStart(line) {
                inHunk = true
                openHunk(line, old: h.old, new: h.new)
            }
        }
        closeFile()
        return result
    }

    /// "… (diff truncated at 60000 characters)", the engine's marker.
    static func isTruncationNote(_ line: String) -> Bool {
        guard line.hasPrefix("… (diff truncated at "), line.hasSuffix(" characters)") else { return false }
        let middle = line.dropFirst("… (diff truncated at ".count).dropLast(" characters)".count)
        return !middle.isEmpty && middle.allSatisfy { $0.isASCII && $0.isNumber }
    }

    /// "@@ -12,3 +14,5 @@ func x()" → (12, 14)
    static func hunkStart(_ line: String) -> (old: Int, new: Int)? {
        guard line.hasPrefix("@@ -") else { return nil }
        let body = line.dropFirst(4)
        guard let end = body.range(of: " @@") else { return nil }
        let parts = body[..<end.lowerBound].split(separator: " ")
        guard parts.count == 2, parts[1].hasPrefix("+") else { return nil }
        guard let oldText = parts[0].split(separator: ",").first, let old = Int(oldText),
              let newText = parts[1].dropFirst().split(separator: ",").first, let new = Int(newText) else { return nil }
        return (old, new)
    }

    /// Strip quotes and the a/ or b/ prefix git puts on paths.
    static func stripPrefix(_ path: String) -> String {
        var p = path.trimmingCharacters(in: .whitespaces)
        if p.count > 1, p.hasPrefix("\""), p.hasSuffix("\"") { p = String(p.dropFirst().dropLast()) }
        if p.hasPrefix("a/") || p.hasPrefix("b/") { p = String(p.dropFirst(2)) }
        return p
    }
}
