import KeyCore
import SwiftUI

struct SettingsView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            if let s = model.settings {
                TabView {
                    GeneralSettings(settings: s)
                        .tabItem { Label("General", systemImage: "gearshape") }
                    CrewSettings(settings: s)
                        .tabItem { Label("Crew", systemImage: "person.3") }
                    AccountSettings(settings: s)
                        .tabItem { Label("Accounts", systemImage: "key") }
                }
            } else {
                ProgressView().padding(40)
            }
        }
        .frame(width: 600)
        .frame(minHeight: 460)
    }
}

// MARK: - General

private struct GeneralSettings: View {
    @Environment(AppModel.self) private var model
    let settings: PublicSettings

    var body: some View {
        Form {
            Section {
                Picker("When the crew wants to act", selection: binding(\.permissionMode) { SettingsPatch(permissionMode: $0) }) {
                    ForEach(PermissionMode.allCases) { Text($0.title).tag($0) }
                }
                .pickerStyle(.radioGroup)
                Text(settings.permissionMode.explanation)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            } header: {
                Text("Autonomy")
            }

            Section {
                Toggle("Work on a branch with checkpoints", isOn: mission(\.checkpoints))
                Toggle("Apply changes when a mission succeeds", isOn: mission(\.autoApply))
                    .disabled(!settings.mission.checkpoints)
                Toggle("Cross review before applying", isOn: mission(\.review))
                    .disabled(!settings.mission.checkpoints || settings.crew.count < 2)
                if settings.mission.review {
                    Picker("Reviewer", selection: reviewer) {
                        Text("Automatic").tag(String?.none)
                        ForEach(settings.crew) { m in
                            Text(settings.name(of: m)).tag(Optional(m.id))
                        }
                    }
                }
                Toggle("Keep CLAUDE.md and AGENTS.md in sync", isOn: mission(\.syncInstructions))
                Toggle("Shorten long context for local models", isOn: mission(\.compressLocal))
            } header: {
                Text("Missions in \(settings.activeProject?.name ?? "This Project")")
            } footer: {
                Text("With checkpoints, every change stays on its own branch until you apply it, and you can go back to any step.")
                    .foregroundStyle(.secondary)
            }

            Section {
                Toggle("Read results aloud", isOn: binding(\.voice) { SettingsPatch(voice: $0) })
            }
        }
        .formStyle(.grouped)
    }

    private func binding<T>(_ path: KeyPath<PublicSettings, T>, _ patch: @escaping (T) -> SettingsPatch) -> Binding<T> {
        Binding(get: { settings[keyPath: path] }, set: { v in Task { await model.save(patch(v)) } })
    }

    private func mission(_ path: WritableKeyPath<MissionPrefs, Bool>) -> Binding<Bool> {
        Binding(get: { settings.mission[keyPath: path] }, set: { v in
            var m = settings.mission
            m[keyPath: path] = v
            Task { await model.save(SettingsPatch(mission: m)) }
        })
    }

    private var reviewer: Binding<String?> {
        Binding(get: { settings.mission.reviewerId }, set: { v in
            var m = settings.mission
            m.reviewerId = v
            Task { await model.save(SettingsPatch(mission: m)) }
        })
    }
}

// MARK: - Crew

private struct CrewSettings: View {
    @Environment(AppModel.self) private var model
    let settings: PublicSettings
    @State private var crew: [CrewMember] = []
    @State private var loaded = false

    var body: some View {
        Form {
            Section {
                Picker("Mode", selection: Binding(get: { settings.crewMode }, set: { m in Task { await model.save(SettingsPatch(crewMode: m)) } })) {
                    ForEach(CrewMode.allCases) { Text($0.title).tag($0) }
                }
                .pickerStyle(.segmented)
                Text(settings.crewMode.explanation)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if settings.crewMode != .single, crew.count > 1 {
                    Picker(settings.crewMode == .advisor ? "Advisor" : "Lead", selection: Binding(
                        get: { settings.advisorId },
                        set: { id in Task { await model.save(SettingsPatch(advisorId: id)) } }
                    )) {
                        ForEach(crew) { m in Text(settings.name(of: m)).tag(Optional(m.id)) }
                    }
                }
                Toggle("Hand off when a model runs out of usage", isOn: Binding(
                    get: { settings.failover },
                    set: { v in Task { await model.save(SettingsPatch(failover: v)) } }
                ))
            }

            Section {
                if crew.isEmpty {
                    Text("Add at least one model to run missions.").foregroundStyle(.secondary)
                }
                ForEach($crew) { $member in
                    MemberEditor(member: $member, settings: settings) {
                        crew.removeAll { $0.id == member.id }
                    }
                }
                .onMove { crew.move(fromOffsets: $0, toOffset: $1) }
            } header: {
                HStack {
                    Text("Members")
                    Spacer()
                    Menu {
                        ForEach(ProviderID.allCases) { p in
                            Button(p.title) {
                                crew.append(CrewMember(provider: p, skills: Catalog.defaultSkills(p)))
                            }
                        }
                    } label: {
                        Label("Add Member", systemImage: "plus")
                    }
                    .menuStyle(.borderlessButton)
                    .fixedSize()
                }
            } footer: {
                Text("Describe what each model is good at. KEY uses it to route work and to pick who takes over.")
                    .foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .onAppear {
            if !loaded {
                crew = settings.crew
                loaded = true
            }
        }
        .task(id: crew) {
            // Save shortly after the last edit.
            guard loaded, crew != settings.crew else { return }
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled else { return }
            await model.save(SettingsPatch(crew: crew))
        }
    }
}

private struct MemberEditor: View {
    @Binding var member: CrewMember
    let settings: PublicSettings
    var remove: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Toggle(isOn: $member.enabled) {
                    Text(member.provider.shortName).fontWeight(.semibold)
                }
                .toggleStyle(.checkbox)
                if !settings.isReady(member.provider, model: member.model) {
                    Label("Needs setup", systemImage: "exclamationmark.circle")
                        .font(.caption)
                        .foregroundStyle(.orange)
                        .help("Add this account’s key or sign in under Accounts.")
                }
                Spacer()
                Button(role: .destructive, action: remove) {
                    Image(systemName: "minus.circle")
                }
                .buttonStyle(.borderless)
                .help("Remove from the crew")
                .accessibilityLabel("Remove \(member.provider.shortName)")
            }
            HStack {
                TextField("Model", text: $member.model, prompt: Text(settings.model(of: CrewMember(provider: member.provider))))
                let suggestions = Catalog.suggestions(for: member.provider)
                if !suggestions.isEmpty {
                    Menu {
                        ForEach(suggestions, id: \.self) { id in
                            Button(Catalog.modelLabel(id)) { member.model = id }
                        }
                    } label: {
                        Image(systemName: "chevron.up.chevron.down")
                    }
                    .menuStyle(.borderlessButton)
                    .fixedSize()
                    .accessibilityLabel("Choose a model")
                }
            }
            TextField("Good at", text: $member.skills, axis: .vertical)
                .lineLimit(1...3)
        }
        .padding(.vertical, 4)
    }
}

// MARK: - Accounts

private struct AccountSettings: View {
    @Environment(AppModel.self) private var model
    let settings: PublicSettings

    @State private var anthropicKey = ""
    @State private var openaiKey = ""
    @State private var deepseekKey = ""
    @State private var localToken = ""
    @State private var claudeLogin: LoginStatus?
    @State private var chatgptLogin: LoginStatus?
    @State private var localModels: LocalModelsResult?
    @State private var checking = false

    var body: some View {
        Form {
            Section("Claude") {
                LabeledContent("Claude Plan") {
                    HStack {
                        if let s = claudeLogin { StatusText(ok: s.signedIn, text: s.detail) }
                        Button("Check Sign-In") { Task { claudeLogin = await model.call("checkClaudeLogin", as: LoginStatus.self) } }
                    }
                }
                KeyField(title: "Anthropic API Key", saved: settings.hasApiKey, note: settings.envApiKey ? "Using ANTHROPIC_API_KEY from your environment." : nil,
                         text: $anthropicKey) { v in Task { await model.save(SettingsPatch(apiKey: v)) } }
                Picker("Default Claude Model", selection: Binding(get: { settings.model }, set: { m in Task { await model.save(SettingsPatch(model: m)) } })) {
                    ForEach(Catalog.claudeModels) { Text($0.label).tag($0.id) }
                    if !Catalog.claudeModels.contains(where: { $0.id == settings.model }) {
                        Text(settings.model).tag(settings.model)
                    }
                }
            }

            Section("OpenAI") {
                LabeledContent("ChatGPT Plan") {
                    HStack {
                        if let s = chatgptLogin { StatusText(ok: s.signedIn, text: s.detail) }
                        Button("Check") { Task { chatgptLogin = await model.call("checkChatgptLogin", as: LoginStatus.self) } }
                        Button("Sign In…") { Task { chatgptLogin = await model.call("chatgptLogin", as: LoginStatus.self) } }
                    }
                }
                KeyField(title: "OpenAI API Key", saved: settings.hasOpenaiKey, text: $openaiKey) { v in
                    Task { await model.save(SettingsPatch(openaiKey: v)) }
                }
                CommitField(title: "Default OpenAI Model", value: settings.openaiModel, prompt: "Codex default") { v in
                    Task { await model.save(SettingsPatch(openaiModel: v)) }
                }
            }

            Section("DeepSeek") {
                KeyField(title: "DeepSeek API Key", saved: settings.hasDeepseekKey, text: $deepseekKey) { v in
                    Task { await model.save(SettingsPatch(deepseekKey: v)) }
                }
                Picker("Model", selection: Binding(get: { settings.deepseekModel }, set: { m in Task { await model.save(SettingsPatch(deepseekModel: m)) } })) {
                    ForEach(Catalog.deepseekModels, id: \.self) { Text($0).tag($0) }
                    if !Catalog.deepseekModels.contains(settings.deepseekModel) {
                        Text(settings.deepseekModel.isEmpty ? "None" : settings.deepseekModel).tag(settings.deepseekModel)
                    }
                }
            }

            Section {
                HStack {
                    CommitField(title: "Server", value: settings.localBaseUrl, prompt: "http://localhost:11434") { v in
                        Task { await model.save(SettingsPatch(localBaseUrl: v)) }
                    }
                    Menu("Presets") {
                        ForEach(Catalog.localPresets) { p in
                            Button(p.label) { Task { await model.save(SettingsPatch(localBaseUrl: p.url)) } }
                        }
                    }
                    .fixedSize()
                }
                KeyField(title: "Access Token", saved: settings.hasLocalToken, text: $localToken) { v in
                    Task { await model.save(SettingsPatch(localToken: v)) }
                }
                HStack {
                    if let models = localModels?.models, !models.isEmpty {
                        Picker("Model", selection: Binding(get: { settings.localModel }, set: { m in Task { await model.save(SettingsPatch(localModel: m)) } })) {
                            ForEach(models, id: \.self) { Text($0).tag($0) }
                            if !models.contains(settings.localModel) { Text(settings.localModel).tag(settings.localModel) }
                        }
                    } else {
                        CommitField(title: "Model", value: settings.localModel, prompt: "qwen3-coder") { v in
                            Task { await model.save(SettingsPatch(localModel: v)) }
                        }
                    }
                    Button(checking ? "Looking…" : "Find Models") {
                        checking = true
                        Task {
                            localModels = await model.call("listLocalModels", [.string(settings.localBaseUrl)], as: LocalModelsResult.self)
                            checking = false
                        }
                    }
                    .disabled(checking || settings.localBaseUrl.isEmpty)
                }
                if let err = localModels?.error, localModels?.ok == false {
                    StatusText(ok: false, text: err)
                }
            } header: {
                Text("Local Models")
            } footer: {
                Text("Ollama, LM Studio, llama.cpp or any OpenAI-compatible server on this Mac or your network.")
                    .foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
    }
}

/// A secret: never shown once saved, replaced by typing a new one.
private struct KeyField: View {
    let title: String
    let saved: Bool
    var note: String? = nil
    @Binding var text: String
    var save: (String) -> Void

    var body: some View {
        LabeledContent(title) {
            VStack(alignment: .trailing, spacing: 4) {
                HStack {
                    SecureField(title, text: $text, prompt: Text(saved ? "Saved in KEY" : "Paste a key"))
                        .labelsHidden()
                        .onSubmit(commit)
                    Button("Save", action: commit)
                        .disabled(text.trimmingCharacters(in: .whitespaces).isEmpty)
                }
                if let note { Text(note).font(.caption).foregroundStyle(.secondary) }
            }
        }
    }

    private func commit() {
        let v = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !v.isEmpty else { return }
        save(v)
        text = ""
    }
}

/// A text setting that saves on Return or when focus leaves.
private struct CommitField: View {
    let title: String
    let value: String
    var prompt: String = ""
    var save: (String) -> Void
    @State private var text = ""
    @FocusState private var focused: Bool

    var body: some View {
        TextField(title, text: $text, prompt: Text(prompt))
            .focused($focused)
            .onSubmit(commit)
            .onChange(of: focused) { _, f in if !f { commit() } }
            .onAppear { text = value }
            .onChange(of: value) { _, v in if !focused { text = v } }
    }

    private func commit() {
        let v = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if v != value { save(v) }
    }
}

private struct StatusText: View {
    let ok: Bool
    let text: String
    var body: some View {
        Label(text, systemImage: ok ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
            .font(.caption)
            .foregroundStyle(ok ? .green : .orange)
            .lineLimit(2)
    }
}
