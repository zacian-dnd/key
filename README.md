# KEY — a holographic command deck for AI crews

KEY is a desktop app for **macOS and Windows** that puts several AI models to work together — Claude (API key or your Pro/Max plan), OpenAI (API key or your ChatGPT plan), DeepSeek and local models — and shows everything they do as a live, interactive 3D map. It runs the same agent engines as Claude Code ([Claude Agent SDK](https://platform.claude.com/docs/en/agent-sdk/overview)) and OpenAI Codex ([Codex SDK](https://developers.openai.com/codex)), so every model can read and edit code, run commands and tests, and use MCP servers.

**The crew idea:** you pick an **advisor** (say, Claude Opus) and a crew of other models, each with a note on what it's good at. The advisor plans the work and delegates each piece — with a detailed brief — to the most cost-efficient model for it (say, Haiku for Blender Python scripts). If any model runs out of usage, KEY hands its work to the next one that still has usage, with the full shared mission context, so nothing is lost in the switch.

![KEY mid-mission](docs/screenshot.png)

Type a task, hit **ENGAGE**, and watch it play out in space:

- **The galaxy** — every project is a **star system** in a spiral galaxy. It starts empty and grows with each project you add (**+ NEW STAR SYSTEM**). Click a system to warp into it. Each project keeps its own crew and its own shared mission log.

  ![The galaxy of projects](docs/galaxy.png)

- **The solar system** — the project is the **sun**. Its files are a **belt of data asteroids**: dim when merely discovered, lit cyan when read, orange (and staying orange) once changed. Every kind of tool is a **planet**: **READ**, **SCAN** (search), **FORGE** (edits), **SHELL** (commands), **NET** (web) and **MCP**.
- **Ships** — the crew's **mothership** orbits the sun. When any agent uses a tool, its **mini ship** launches and flies to that tool's planet, then beams to the exact file it's touching; it flies home when done. Workers the advisor delegates to fly in their provider's colour, so you can watch several models working at once. A **HANDOFF** alert fires when work moves to another model.
- **The bridge** — right-click the mothership to board it. The ★ advisor sits on the elevated command seat; each active model has its own seat as a hologram. Click a seat to edit that station (provider, model, what it does on the crew), take command, or stand it down; the empty seat adds a model.

  ![The bridge](docs/bridge.png)

- **CREW panel** — every model on your crew with its live state and usage left: `% left` of a Claude/ChatGPT plan window, DeepSeek balance and spend, `OUT · back in 3h` when a plan is exhausted.
- **HUD panels** — a live activity stream, the mission plan (to-do list), telemetry and a target inspector: click any planet, asteroid or ship to see its full history.
- **Authorization prompts** — before editing files or running commands (in the default mode), KEY asks you, showing the exact command or a diff.
- **Optional voice** — KEY can read mission reports aloud.

Every model gets the same project context: KEY keeps one **shared mission log** (every request, reply, action and handoff from every model) and briefs any model that joins from it; the advisor can read the whole log on demand. Instruction files are shared across engines too — Codex reads `CLAUDE.md`, and Claude's engine reads `AGENTS.md` (plus `GEMINI.md`, `.cursorrules` and Copilot instructions).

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

1. Open **CONFIG** and set up **Connections** for the providers you have (a ✓ shows which are ready):

   | Connection | What you need | Usage shown as |
   | --- | --- | --- |
   | **Anthropic API key** | A key from [console.anthropic.com](https://console.anthropic.com) | Live $ cost |
   | **My Claude plan (Pro / Max)** | Claude Code installed and signed in (see below) | `% left` of your plan window |
   | **OpenAI API key** | A key from [platform.openai.com](https://platform.openai.com) | Billed by OpenAI |
   | **My ChatGPT plan (Plus / Pro)** | Click **SIGN IN WITH CHATGPT** (OpenAI's own sign-in page) | `% left` of your plan window |
   | **DeepSeek** | A key from [platform.deepseek.com](https://platform.deepseek.com) | Live $ spent + balance left |
   | **Local model** | [Ollama](https://ollama.com) 0.14+, [LM Studio](https://lmstudio.ai) 0.4.1+, llama.cpp's server… | `FREE` |

   Keys are stored encrypted on your computer (macOS Keychain / Windows DPAPI) and only ever sent to the provider they belong to.
2. Build your **Crew** at the top of CONFIG: add models, pick each one's provider and model, and describe what it's good at (e.g. *"Cheapest — great at Blender Python"*). Click ★ to choose the advisor/lead, use ↑↓ to set the failover order, and pick a mode:
   - **Single model + failover** — the ★ model does the work; if it runs out, the next one takes over.
   - **★ Advisor delegates to crew** — the ★ model plans and hands tasks to the others via KEY's `delegate` tool.
3. Click the **DIR** chip above the command box to choose the project folder KEY may work in.
4. Type a task and press **Enter**.

Not set up yet? Click **▶ DEMO** to watch a simulated mission.

#### Using your Claude plan

KEY has no Claude login screen of its own, and it never reads, stores or forwards your Claude credentials: Anthropic's terms don't allow third-party apps to do that. Instead, KEY's built-in Claude Code engine uses the sign-in you complete through **Claude Code's own** login:

1. Install Claude Code from [code.claude.com](https://code.claude.com).
2. In a terminal, run `claude`, type `/login`, and sign in with your Claude account.
3. In KEY: **CONFIG → My Claude plan → CHECK SIGN-IN**. It should show e.g. `✓ Max plan · you@example.com`.

Usage counts toward your plan's normal limits. (If you've made a long-lived token with `claude setup-token` and exported it as `CLAUDE_CODE_OAUTH_TOKEN`, that works too.)

#### Using your ChatGPT plan

KEY runs OpenAI's **Codex** engine, which signs in on OpenAI's own page: **CONFIG → Connections → My ChatGPT plan → SIGN IN WITH CHATGPT**. Codex stores the login; KEY never sees it. The Codex engine can't pause to ask permission, so instead it's sandboxed: in *Ask before acting* and *Auto-accept edits* it may only change files inside the working folder and has no network; *Plan only* is read-only; *Full autonomy* removes the sandbox.

#### Using a local model

1. Start your server and download a model, e.g. `ollama pull qwen3-coder`.
2. **CONFIG → Local model**, click the **Ollama** / **LM Studio** / **llama.cpp** preset (or type any address), then **DETECT** to list your models and pick one.

Choose a model that's good at tool use with 32k+ context (Qwen3-Coder, GPT-OSS, Devstral…). Small models often struggle with multi-step agent work. Web search isn't available with local models or DeepSeek; everything else (reading, editing, running commands, subagents) works through the same engine.

## Phone Link — control KEY from your phone

Give new missions, approve actions and watch your crew from your phone, even when you're out.

<img src="docs/phone.png" alt="KEY on a phone" width="280" />

1. In KEY click **PHONE** (top bar) and switch Phone Link **on**.
2. Scan the QR code with your phone's camera and open the link. Use your browser's **Add to Home Screen** to get a KEY app icon.
3. **Away from home:** install the free [Tailscale](https://tailscale.com/download) app on your computer *and* your phone, signed in with the same account. KEY then shows a green **"works anywhere"** QR code. Tailscale is an encrypted private network, so KEY is never exposed to the open internet. (Without Tailscale the phone needs to be on the same Wi-Fi.)

On the phone you get the live feed, your crew with usage left, a radar of the solar system with ships flying to tool planets, big **ALLOW / DENY** buttons for approvals (answer on either device; the other one closes), and **ENGAGE / ABORT** plus star-system switching.

- The QR code holds a secret pairing key; only paired phones can connect, and repeated wrong keys get locked out. **UNPAIR ALL PHONES** issues a new key.
- The first time, macOS or Windows may ask whether KEY may accept incoming network connections: allow it.
- KEY (and the computer) need to stay running and awake while you're away.
- **Optional alerts:** enter a long, random topic name under *Phone alerts*, install the free [ntfy](https://ntfy.sh) app and subscribe to the same topic to get a notification when KEY needs approval or finishes a mission. The short alert text passes through ntfy.sh.

## Using KEY

| Action | How |
| --- | --- |
| Run a task | Type in the command box, press **Enter** (Shift+Enter for a new line) |
| Stop | **Esc** or **ABORT** |
| Follow-up | Just type again — KEY remembers the conversation until you click **NEW SESSION** |
| Rotate / zoom / pan | Drag / scroll / right-drag in the 3D view |
| Inspect a node | Click it (or click an entry in the activity stream) |
| Galaxy / system / bridge | The breadcrumb at the top · right-click the mothership to board · right-click on the bridge to leave |
| Show all labels | **L** or **LABELS** |
| Reset camera | **R** or **VIEW** |
| Settings | **⌘ ,** / **Ctrl ,** or **CONFIG** |

**Autonomy modes** (CONFIG):

- **Ask before acting** (default) — approve each edit and command.
- **Auto-accept edits** — edit files freely, still ask before commands.
- **Plan only** — research and propose, change nothing.
- **Full autonomy** — never asks. Only use it in folders you can afford to lose.

**Models:** with an API key or Claude plan: Claude Opus 5.5 (default), Sonnet 5.5, Haiku 5.5 (fast and cheap), Fable 5.2. With DeepSeek: `deepseek-v4-pro` by default (type another name if DeepSeek renames its models). Locally: whatever your server has. The top bar always shows the active **ENGINE** and **MODEL**.

## Your own 3D models

Every object is built procedurally, but you can replace any of them with a Blender model: export a `.glb`, name it after its slot (`mothership`, `shuttle`, `bridge`, `seat-command`, `seat`, `hologram`, `sun`, `planet`), drop it into `src/renderer/public/models/` and rebuild. The size and orientation each slot expects is in [`src/renderer/public/models/README.md`](src/renderer/public/models/README.md).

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
    orchestrator.ts  the crew: picks the lead, briefs joining models from the
                 shared mission log, runs delegations, fails over on usage limits
    crew-mcp.ts  the advisor's tools (crew_roster, delegate, mission_log),
                 served over MCP on 127.0.0.1 with a per-run token
    mission.ts   shared mission log + cross-engine instruction files
    usage.ts     plan % left (Claude, ChatGPT), DeepSeek balance, OUT marks
    remote.ts    Phone Link: serves the phone remote, relays live events,
                 pairing-key auth with lockout, optional ntfy alerts
    agent.ts     Claude Code engine runner (Claude Agent SDK)
    codex.ts     OpenAI Codex engine runner (Codex SDK), ChatGPT sign-in
    env.ts       per-provider engine environment (Anthropic, Claude plan,
                 DeepSeek, local) — strips inherited credentials
    providers.ts local model detection, Claude plan sign-in check
    settings.ts  settings + encrypted API key storage
    main.ts      window + IPC
  preload/     the safe `window.keyApi` bridge
  shared/      event types + tool→map classification (incl. shell commands)
  renderer/    the HUD
    scene/       Three.js: galaxy, solar system (planets, data belt, ships),
                 bridge interior, warp transitions; models.ts loads Blender models
    hud/         panels, modals, sound effects
    demo.ts      scripted demo mission
    remote.html  the phone remote (remote.ts / remote.css)
```

The SDK ships a native `claude` engine binary per platform; `electron-builder.yml` unpacks it from the app archive and `agent.ts` points the SDK at it in packaged builds.
