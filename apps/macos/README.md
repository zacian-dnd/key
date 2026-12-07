# KEY for macOS (native)

A native SwiftUI and SceneKit app for KEY. It replaces the Electron window with
standard Mac building blocks and keeps the same engine, so missions, crews,
checkpoints, cross review, replays, skills and Phone Link all work as before.

> **Status: preview.** The engine and `KeyCore` are built and tested on CI
> (Linux and macOS). The SwiftUI app is built on macOS CI. The Electron app
> stays in the repository until the native app has replaced it.

## Run it

You need macOS 14 or later, Xcode 16 or later, and Node.js 22.

```bash
npm ci && npm run build:main
```

```bash
cd apps/macos && swift run KEY
```

`swift run` uses the repository's `dist/engine/sidecar.mjs` and the Node.js on
your Mac. To work in Xcode, open `apps/macos/Package.swift` and run the **KEY**
scheme.

## Build KEY.app

```bash
apps/macos/scripts/bundle.sh --zip
```

This builds the engine and the phone remote, builds the app in release mode,
and puts everything into `apps/macos/dist/KEY.app`: the app, the engine, its
agent SDKs, and an official Node.js runtime (downloaded from nodejs.org unless
you set `NODE_BIN`). The app is signed ad hoc. Set `SIGN_IDENTITY` to a
Developer ID identity to sign it for other Macs, then notarize it.

## How it fits together

```
KEY.app (SwiftUI)                         KEY engine (Node.js)
┌─────────────────────────┐   stdio    ┌──────────────────────────────┐
│ KeyApp   windows, map,  │  NDJSON    │ src/engine/sidecar.ts        │
│          settings       │◀──────────▶│  └ src/main/core.ts          │
│ KeyCore  engine client, │            │     crews, missions, review, │
│          mission state  │            │     replays, skills, Phone   │
└─────────────────────────┘            │     Link (Claude + Codex SDK)│
                                       └──────────────────────────────┘
```

- **`src/engine/sidecar.ts`** runs the engine headless. Each line on stdin is a
  call (`{"id","method","params"}`), each line on stdout is a result, an event
  (`{"event": …}`), or a request to the app (`{"host": n, "method": "pick"}` to
  show an Open panel, `reveal` and `openFolder` for Finder).
- **`KeyCore`** (Foundation only, built and tested on Linux too) holds the
  models, `EngineClient`, and `MissionState`, a pure reducer that turns engine
  events into everything the window shows. The live app and replays use the
  same reducer.
- **`KeyApp`** is the macOS app: a `NavigationSplitView` with projects, the
  activity feed and the map, an inspector, a Settings window, and sheets.

### Settings and keys

The engine keeps settings in `~/Library/Application Support/KEY`, the same
folder the Electron app uses, so projects and crews carry over. API keys are
sealed with a 32-byte key that KEY keeps in your login Keychain. The Electron
app sealed them with its own key, so **enter your API keys again** in
Settings ▸ Accounts the first time you open the native app.

## Design

The app follows Apple's Human Interface Guidelines:

- **Standard structure.** A sidebar of projects, an activity column with a
  Messages-style composer, the map, and an inspector. Every command is in the
  menu bar with standard shortcuts (⌘N new session, ⌘O add project, ⌘Return
  run, ⌘. stop, ⌘1 to ⌘3 switch views, ⌥⌘I inspector, ⌘, settings).
- **System type, colours and controls.** SF Symbols, Dynamic Type sizes,
  semantic colours, light and dark appearance. Standard controls take on
  Liquid Glass on macOS 26 without extra code.
- **One signature element.** The 3D map is where KEY's character lives: the
  project as a sun, a planet per kind of tool (Read, Search, Edit, Shell, Web,
  MCP, Tools), a belt of files coloured found, read or edited, and a ship for
  each model at work. Everything around it is quiet.
- **Motion with a purpose.** Critically damped springs, no bounce. Ships and
  stars move from where they are when a new target arrives, so motion can be
  interrupted. Reduce Motion turns the slow drift of the map off and replaces
  flights with cuts. The material legend and buttons honour Reduce
  Transparency through the system materials.
- **Plain words.** Title Case for titles and buttons, and plain names
  throughout.
