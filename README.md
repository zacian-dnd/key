# KEY — a holographic command deck for Claude

KEY is a desktop app for **macOS and Windows** that runs the same agent engine as Claude Code (via the [Claude Agent SDK](https://platform.claude.com/docs/en/agent-sdk/overview)) and shows everything it does as a live, interactive 3D map.

![KEY mid-mission](docs/screenshot.png)

Type a task, hit **ENGAGE**, and watch:

- **The core** — a glowing reactor in the centre is the agent. It spins up while working, turns amber when it needs your approval, green when the mission is complete, red on a fault.
- **The project map** — every folder and file the agent touches becomes a node in a 3D force-directed graph. Files it *discovers* (via search) fade in dimly; files it *reads* light up cyan; files it *changes* turn orange and stay orange.
- **Energy beams** — each tool call fires a beam from the agent to its target and data flows back when it finishes. A rotating lock-on reticle marks anything being worked on right now.
- **Subsystems** — shell commands orbit a **SHELL** hub, web requests a **NETWORK** hub, MCP servers an **MCP** hub.
- **Subagents** — when the agent delegates, a smaller satellite core spins off and you can watch it work in parallel.
- **HUD panels** — a live activity stream, the agent's mission plan (its to-do list), telemetry (tool calls, files, tokens, cost) and a target inspector: click any node to see its full history.
- **Authorization prompts** — before editing files or running commands (in the default mode), KEY asks you, showing the exact command or a diff.
- **Optional voice** — KEY can read mission reports aloud.

It can do everything the Claude Code agent can: read and edit code, run commands and tests, search the web, use your Claude Code settings, `CLAUDE.md` files, skills, and MCP servers.

## Install

### Download a build

Every push to this repository builds installers automatically:

1. Open the repo on GitHub → **Actions** → the latest **Build installers** run.
2. Scroll to **Artifacts** and download the one for your computer:
   - `KEY-mac-arm64` — Macs with Apple Silicon (M1/M2/M3/M4…)
   - `KEY-mac-x64` — Intel Macs
   - `KEY-windows-x64` — Windows 10/11
3. Unzip it and run the installer inside.

Pushing a tag like `v0.1.0` also publishes these files on the **Releases** page.

**First launch on macOS:** the app isn't notarized by Apple, so macOS blocks it the first time. Drag KEY to Applications, try to open it once, then go to **System Settings → Privacy & Security** and click **Open Anyway**. If macOS says the app is "damaged", run this once in Terminal:

```sh
xattr -cr /Applications/KEY.app
```

**First launch on Windows:** SmartScreen may show "Windows protected your PC" → click **More info → Run anyway**. Install [Git for Windows](https://git-scm.com/download/win) too: the agent's shell tool uses Git Bash on Windows.

### Set up

1. On first launch, KEY asks which **AI engine** to use (change it any time under **CONFIG**):

   | Engine | What you need | Cost shown as |
   | --- | --- | --- |
   | **Anthropic API key** | A key from [console.anthropic.com](https://console.anthropic.com) → API Keys | Live $ cost |
   | **My Claude plan (Pro / Max)** | Claude Code installed and signed in (see below) | `PLAN` — counts toward your plan's limits |
   | **DeepSeek** | A key from [platform.deepseek.com](https://platform.deepseek.com) | Billed by DeepSeek |
   | **Local model** | A local server such as [Ollama](https://ollama.com) 0.14+, [LM Studio](https://lmstudio.ai) 0.4.1+ or llama.cpp's server | `FREE` |

   Keys are stored encrypted on your computer (macOS Keychain / Windows DPAPI) and only ever sent to the provider they belong to.
2. Click the **DIR** chip above the command box to choose the project folder KEY may work in.
3. Type a task and press **Enter**.

Not set up yet? Click **▶ DEMO** to watch a simulated mission.

#### Using your Claude plan

KEY has no Claude login screen of its own, and it never reads, stores or forwards your Claude credentials: Anthropic's terms don't allow third-party apps to do that. Instead, KEY's built-in Claude Code engine uses the sign-in you complete through **Claude Code's own** login:

1. Install Claude Code from [code.claude.com](https://code.claude.com).
2. In a terminal, run `claude`, type `/login`, and sign in with your Claude account.
3. In KEY: **CONFIG → My Claude plan → CHECK SIGN-IN**. It should show e.g. `✓ Max plan · you@example.com`.

Usage counts toward your plan's normal limits. (If you've made a long-lived token with `claude setup-token` and exported it as `CLAUDE_CODE_OAUTH_TOKEN`, that works too.)

#### Using a local model

1. Start your server and download a model, e.g. `ollama pull qwen3-coder`.
2. **CONFIG → Local model**, click the **Ollama** / **LM Studio** / **llama.cpp** preset (or type any address), then **DETECT** to list your models and pick one.

Choose a model that's good at tool use with 32k+ context (Qwen3-Coder, GPT-OSS, Devstral…). Small models often struggle with multi-step agent work. Web search isn't available with local models or DeepSeek; everything else (reading, editing, running commands, subagents) works through the same engine.

## Using KEY

| Action | How |
| --- | --- |
| Run a task | Type in the command box, press **Enter** (Shift+Enter for a new line) |
| Stop | **Esc** or **ABORT** |
| Follow-up | Just type again — KEY remembers the conversation until you click **NEW SESSION** |
| Rotate / zoom / pan | Drag / scroll / right-drag in the 3D view |
| Inspect a node | Click it (or click an entry in the activity stream) |
| Show all labels | **L** or **LABELS** |
| Reset camera | **R** or **VIEW** |
| Settings | **⌘ ,** / **Ctrl ,** or **CONFIG** |

**Autonomy modes** (CONFIG):

- **Ask before acting** (default) — approve each edit and command.
- **Auto-accept edits** — edit files freely, still ask before commands.
- **Plan only** — research and propose, change nothing.
- **Full autonomy** — never asks. Only use it in folders you can afford to lose.

**Models:** with an API key or Claude plan: Claude Opus 5.5 (default), Sonnet 5.5, Haiku 5.5 (fast and cheap), Fable 5.2. With DeepSeek: `deepseek-v4-pro` by default (type another name if DeepSeek renames its models). Locally: whatever your server has. The top bar always shows the active **ENGINE** and **MODEL**.

## Develop

Requires Node.js 22+.

```sh
npm install
npm run dev        # hot-reloading renderer + Electron
npm start          # production build, then launch
npm test           # unit tests
npm run dist:mac   # build a .dmg   (run on a Mac)
npm run dist:win   # build an installer (run on Windows)
```

Open `dist/renderer/index.html?demo=1` through `npx vite preview` to work on the HUD in a normal browser with the demo running.

### How it fits together

```
src/
  main/        Electron main process
    agent.ts     runs tasks with the Claude Agent SDK `query()`, turns SDK
                 messages into HUD events, bridges permission prompts
    env.ts       per-provider engine environment (Anthropic, Claude plan,
                 DeepSeek, local) — strips inherited credentials
    providers.ts local model detection, Claude plan sign-in check
    settings.ts  settings + encrypted API key storage
    main.ts      window + IPC
  preload/     the safe `window.keyApi` bridge
  shared/      event types + tool→map classification (incl. shell commands)
  renderer/    the HUD
    scene/       Three.js: agent cores, force-directed graph, beams, bloom
    hud/         panels, modals, sound effects
    demo.ts      scripted demo mission
```

The SDK ships a native `claude` engine binary per platform; `electron-builder.yml` unpacks it from the app archive and `agent.ts` points the SDK at it in packaged builds.
