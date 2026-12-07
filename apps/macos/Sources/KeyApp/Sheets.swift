import CoreImage
import CoreImage.CIFilterBuiltins
import KeyCore
import SwiftUI

/// A sheet's title bar: a title, an optional subtitle and Done.
private struct SheetHeader: View {
    @Environment(\.dismiss) private var dismiss
    let title: String
    var subtitle: String? = nil

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.title2.weight(.semibold))
                if let subtitle { Text(subtitle).foregroundStyle(.secondary) }
            }
            Spacer()
            Button("Done") { dismiss() }
                .keyboardShortcut(.cancelAction)
        }
        .padding([.horizontal, .top], 20)
        .padding(.bottom, 8)
    }
}

// MARK: - Phone Link

struct PhoneLinkView: View {
    @Environment(AppModel.self) private var model
    @State private var chosenURL: String?
    @State private var topic = ""
    @State private var testResult: OKError?
    @State private var confirmingReset = false

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: "Phone Link", subtitle: "Follow and steer missions from your phone’s browser.")
            Form {
                Section {
                    Toggle("Allow phones to connect", isOn: Binding(
                        get: { model.remote?.enabled ?? false },
                        set: { on in Task { await model.setRemote(on) } }
                    ))
                    if let err = model.remote?.error {
                        Label(err, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                    }
                }

                if let r = model.remote, r.enabled, !r.urls.isEmpty {
                    Section {
                        HStack(alignment: .top, spacing: 20) {
                            QRCode(text: currentURL(r))
                                .frame(width: 168, height: 168)
                                .accessibilityLabel("QR code for the Phone Link address")
                            VStack(alignment: .leading, spacing: 10) {
                                Text("Scan with your phone’s camera, or open the address in its browser. Your phone needs to be on the same network unless you use a tunnel address.")
                                    .foregroundStyle(.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                                Picker("Address", selection: Binding(get: { currentURL(r) }, set: { chosenURL = $0 })) {
                                    ForEach(r.urls) { u in Text(u.label).tag(u.url) }
                                }
                                HStack {
                                    Button("Copy Address") {
                                        NSPasteboard.general.clearContents()
                                        NSPasteboard.general.setString(currentURL(r), forType: .string)
                                    }
                                    Text(r.clients == 0 ? "No phones connected" : "\(r.clients) connected")
                                        .foregroundStyle(.secondary)
                                }
                            }
                        }
                        .padding(.vertical, 4)
                        Button("Reset Pairing Key…") { confirmingReset = true }
                    } header: {
                        Text("Connect")
                    } footer: {
                        Text("The address carries a private key. Anyone with it can run tasks in your projects, so share it only with your own devices.")
                            .foregroundStyle(.secondary)
                    }
                }

                Section {
                    HStack {
                        TextField("ntfy Topic", text: $topic, prompt: Text("A long, private topic name"))
                            .onSubmit { Task { await saveTopic() } }
                        Button("Save") { Task { await saveTopic() } }
                            .disabled(topic == (model.remote?.ntfyTopic ?? ""))
                    }
                    HStack {
                        Button("Send a Test Notification") {
                            Task { testResult = await model.call("testNtfy", as: OKError.self) }
                        }
                        .disabled((model.remote?.ntfyTopic ?? "").isEmpty)
                        if let t = testResult {
                            Label(t.ok ? "Sent" : (t.error ?? "Failed"), systemImage: t.ok ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                                .foregroundStyle(t.ok ? .green : .orange)
                        }
                    }
                } header: {
                    Text("Notifications")
                } footer: {
                    Text("Get a push notification through ntfy.sh when a mission finishes or needs your approval. Subscribe to the same topic in the ntfy app.")
                        .foregroundStyle(.secondary)
                }
            }
            .formStyle(.grouped)
        }
        .frame(width: 600, height: 560)
        .task {
            model.remote = await model.call("getRemoteInfo", as: RemoteInfo.self) ?? model.remote
            topic = model.remote?.ntfyTopic ?? ""
        }
        .confirmationDialog("Reset the pairing key?", isPresented: $confirmingReset) {
            Button("Reset Key", role: .destructive) {
                Task { model.remote = await model.call("resetRemoteKey", as: RemoteInfo.self) ?? model.remote }
            }
        } message: {
            Text("Phones using the current address are disconnected and need the new one.")
        }
    }

    private func currentURL(_ r: RemoteInfo) -> String {
        if let c = chosenURL, r.urls.contains(where: { $0.url == c }) { return c }
        return r.urls.first?.url ?? ""
    }

    private func saveTopic() async {
        if let r = await model.call("setNtfyTopic", [.string(topic.trimmingCharacters(in: .whitespaces))], as: RemoteInfo.self) {
            model.remote = r
            topic = r.ntfyTopic
        }
    }
}

private struct QRCode: View {
    let text: String

    var body: some View {
        if let image = Self.render(text) {
            Image(nsImage: image)
                .interpolation(.none)
                .resizable()
                .padding(8)
                .background(Color.white, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        } else {
            RoundedRectangle(cornerRadius: 10).fill(.quaternary)
        }
    }

    static func render(_ text: String) -> NSImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let ci = filter.outputImage else { return nil }
        let scaled = ci.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
        guard let cg = CIContext().createCGImage(scaled, from: scaled.extent) else { return nil }
        return NSImage(cgImage: cg, size: NSSize(width: scaled.extent.width, height: scaled.extent.height))
    }
}

// MARK: - Replays

struct ReplaysView: View {
    @Environment(AppModel.self) private var model
    @State private var replays: [ReplaySummary]?
    @State private var selection: String?

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: "Replays", subtitle: model.activeProject.map { "Recorded missions in \($0.name)" })
            Group {
                if let replays, !replays.isEmpty {
                    Table(replays, selection: $selection) {
                        TableColumn("Mission") { r in Text(r.title).lineLimit(1) }
                        TableColumn("Date") { r in
                            Text(Date(timeIntervalSince1970: r.startedAt / 1000), format: .dateTime.month().day().hour().minute())
                        }
                        .width(140)
                        TableColumn("Length") { r in Text(Format.duration(ms: r.durationMs)).monospacedDigit() }
                            .width(70)
                        TableColumn("Result") { r in Text(r.status.capitalized) }
                            .width(80)
                    }
                    .contextMenu(forSelectionType: String.self) { _ in } primaryAction: { ids in
                        if let id = ids.first { Task { await model.openReplay(id) } }
                    }
                } else if replays == nil {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ContentUnavailableView("No Replays Yet", systemImage: "play.rectangle",
                                           description: Text("Every mission is recorded. Run one and it appears here."))
                }
            }
            HStack {
                Spacer()
                Button("Play") { if let id = selection { Task { await model.openReplay(id) } } }
                    .keyboardShortcut(.defaultAction)
                    .disabled(selection == nil || model.live.status.isBusy)
            }
            .padding(16)
        }
        .frame(width: 640, height: 440)
        .task { replays = await model.call("listReplays", as: [ReplaySummary].self) ?? [] }
    }
}

// MARK: - Skills

struct SkillsView: View {
    @Environment(AppModel.self) private var model
    @State private var skills: [SkillInfo]?
    @State private var editing: SkillDraft?
    @State private var deleting: SkillInfo?

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: "Skills", subtitle: "Instructions the crew loads when a task calls for them.")
            List {
                if let skills {
                    ForEach(groups(skills)) { g in
                        Section(g.id) {
                            ForEach(g.items) { s in row(s) }
                        }
                    }
                }
            }
            .overlay {
                if skills == nil {
                    ProgressView()
                } else if skills?.isEmpty == true {
                    ContentUnavailableView("No Skills", systemImage: "book.closed",
                                           description: Text("Create a skill, or import one from a folder."))
                }
            }
            HStack {
                Button("Import…") {
                    Task {
                        if let answer = await model.call("importSkills", ["folder"], as: ImportResult?.self), let r = answer, !r.errors.isEmpty {
                            model.show("Some Skills Weren’t Imported", r.errors.joined(separator: "\n"))
                        }
                        await reload()
                    }
                }
                Spacer()
                Button("New Skill…") { editing = SkillDraft(previous: nil, raw: SkillDraft.template) }
                    .buttonStyle(.borderedProminent)
            }
            .padding(16)
        }
        .frame(width: 640, height: 560)
        .task { await reload() }
        .sheet(item: $editing) { draft in
            SkillEditor(draft: draft) { await reload() }
        }
        .confirmationDialog("Delete “\(deleting?.name ?? "")”?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            presenting: deleting) { s in
            Button("Delete Skill", role: .destructive) {
                Task {
                    await model.perform("deleteSkill", [.string(s.name)])
                    await reload()
                }
            }
        } message: { _ in
            Text("The skill’s folder is moved out of the KEY library. This can’t be undone from KEY.")
        }
    }

    private struct SkillGroup: Identifiable {
        var id: String
        var items: [SkillInfo]
    }

    private func groups(_ all: [SkillInfo]) -> [SkillGroup] {
        let order: [SkillSource] = [.key, .claude, .codex, .agents]
        return order.compactMap { src in
            let items = all.filter { $0.source == src }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
            return items.isEmpty ? nil : SkillGroup(id: src.title, items: items)
        }
    }

    private func row(_ s: SkillInfo) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Toggle("", isOn: Binding(get: { s.enabled }, set: { on in
                Task {
                    if let st = await model.call("setSkillEnabled", [.string(s.name), .bool(on)], as: PublicSettings.self) { model.settings = st }
                    await reload()
                }
            }))
            .toggleStyle(.switch)
            .controlSize(.mini)
            .labelsHidden()
            .accessibilityLabel("Use \(s.name)")
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(s.name).fontWeight(.medium)
                    if s.project {
                        Text("Project").font(.caption).foregroundStyle(.secondary)
                    }
                }
                Text(s.description).font(.callout).foregroundStyle(.secondary).lineLimit(2)
            }
            Spacer()
        }
        .contextMenu {
            if s.editable {
                Button("Edit…") {
                    Task {
                        if let answer = await model.call("readSkill", [.string(s.name)], as: String?.self), let raw = answer {
                            editing = SkillDraft(previous: s.name, raw: raw)
                        }
                    }
                }
            }
            if s.source != .key && s.inLibrary != true {
                Button("Copy to KEY Library") {
                    Task {
                        if let r = await model.call("copySkillToLibrary", [.string(s.dir)], as: OKError.self), !r.ok {
                            model.show("Couldn’t Copy Skill", r.error ?? "")
                        }
                        await reload()
                    }
                }
            }
            Button("Show in Finder") { Task { await model.perform("showSkill", [.string(s.dir)]) } }
            if s.editable {
                Divider()
                Button("Delete…", role: .destructive) { deleting = s }
            }
        }
    }

    private func reload() async {
        skills = await model.call("listSkills", as: [SkillInfo].self) ?? []
    }
}

struct SkillDraft: Identifiable {
    let id = UUID()
    var previous: String?
    var raw: String

    static let template = """
    ---
    name: my-skill
    description: What this skill helps with, and when the crew should use it.
    ---

    # My Skill

    Step-by-step instructions for the crew.
    """
}

private struct SkillEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let draft: SkillDraft
    var saved: () async -> Void
    @State private var text = ""
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(draft.previous == nil ? "New Skill" : "Edit \(draft.previous!)").font(.headline)
            TextEditor(text: $text)
                .font(.system(.body, design: .monospaced))
                .scrollContentBackground(.hidden)
                .padding(6)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(.background))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(.separator))
            if let error {
                Label(error, systemImage: "exclamationmark.circle.fill").foregroundStyle(.orange)
            }
            HStack {
                Text("The name and description at the top tell the crew when to use it.")
                    .font(.caption).foregroundStyle(.secondary)
                Spacer()
                Button("Cancel") { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button("Save") { Task { await save() } }
                    .keyboardShortcut(.defaultAction)
            }
        }
        .padding(20)
        .frame(width: 620, height: 520)
        .onAppear { text = draft.raw }
    }

    private func save() async {
        let name = Self.frontMatterName(text) ?? draft.previous ?? ""
        guard !name.isEmpty else {
            error = "Add a name: line at the top, between the --- lines."
            return
        }
        let req = SaveSkillRequest(name: name, raw: text, previous: draft.previous)
        guard let params = try? JSONValue(encoding: req),
              let r = await model.call("saveSkill", [params], as: SaveSkillResult.self) else { return }
        if r.ok {
            await saved()
            dismiss()
        } else {
            error = r.error ?? "The skill couldn’t be saved."
        }
    }

    static func frontMatterName(_ s: String) -> String? {
        for line in s.split(separator: "\n").prefix(20) {
            let t = line.trimmingCharacters(in: .whitespaces)
            if t.hasPrefix("name:") {
                let v = t.dropFirst(5).trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
                return v.isEmpty ? nil : v
            }
        }
        return nil
    }
}

// MARK: - Import projects

struct ImportProjectsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var scan: PortScan?
    @State private var chosen: Set<String> = []
    @State private var chosenSkills: Set<String> = []
    @State private var history = true
    @State private var working = false

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: "Import Projects", subtitle: "Bring in folders you’ve used with other coding tools.")
            if let scan {
                if scan.projects.isEmpty && scan.skills.isEmpty {
                    ContentUnavailableView("Nothing to Import", systemImage: "tray",
                                           description: Text("KEY didn’t find projects from Claude Code, Codex, Cursor or VS Code that aren’t already here."))
                } else {
                    List {
                        if !scan.projects.isEmpty {
                            Section("Projects") {
                                ForEach(scan.projects) { p in projectRow(p) }
                            }
                        }
                        if !scan.skills.isEmpty {
                            Section("Skills") {
                                ForEach(scan.skills) { s in
                                    Toggle(isOn: member(s.dir, in: $chosenSkills)) {
                                        VStack(alignment: .leading, spacing: 1) {
                                            Text(s.name)
                                            Text(s.source.title).font(.caption).foregroundStyle(.secondary)
                                        }
                                    }
                                    .toggleStyle(.checkbox)
                                }
                            }
                        }
                    }
                }
            } else {
                ProgressView("Looking for projects…").frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            HStack {
                Toggle("Bring past requests as context", isOn: $history)
                    .toggleStyle(.checkbox)
                    .help("The crew sees what you asked for in these projects before")
                Spacer()
                Button(working ? "Importing…" : "Import") { Task { await importChosen() } }
                    .keyboardShortcut(.defaultAction)
                    .disabled(working || (chosen.isEmpty && chosenSkills.isEmpty) || model.live.status.isBusy)
            }
            .padding(16)
        }
        .frame(width: 640, height: 560)
        .task {
            scan = await model.call("scanForeignProjects", as: PortScan.self) ?? PortScan()
            chosen = Set(scan?.projects.filter { !$0.inKey }.map(\.path) ?? [])
        }
    }

    private func projectRow(_ p: ForeignProject) -> some View {
        Toggle(isOn: member(p.path, in: $chosen)) {
            VStack(alignment: .leading, spacing: 1) {
                Text(p.name)
                Text(([p.path] + [p.tools.map { ForeignProject.toolTitle($0.tool) }.joined(separator: ", ")]).joined(separator: " · "))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        }
        .toggleStyle(.checkbox)
        .disabled(p.inKey)
    }

    private func member(_ key: String, in set: Binding<Set<String>>) -> Binding<Bool> {
        Binding(get: { set.wrappedValue.contains(key) }, set: { on in
            if on { set.wrappedValue.insert(key) } else { set.wrappedValue.remove(key) }
        })
    }

    private func importChosen() async {
        working = true
        defer { working = false }
        let req = PortRequest(paths: Array(chosen), history: history, skills: Array(chosenSkills))
        guard let params = try? JSONValue(encoding: req),
              let r = await model.call("portProjects", [params], as: PortResult.self) else { return }
        try? await model.reloadSettings(resetMission: true)
        if !r.errors.isEmpty {
            model.show("Some Items Weren’t Imported", r.errors.joined(separator: "\n"))
        }
        dismiss()
    }
}
