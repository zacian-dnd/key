# KEY for macOS (native)

A native SwiftUI app for KEY. It replaces the Electron window with standard Mac
building blocks and keeps the same engine, so missions, crews, checkpoints,
cross review, replays, skills and Phone Link all work as before.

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
│ KeyApp   window, diffs, │  NDJSON    │ src/engine/sidecar.ts        │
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
  models, `EngineClient`, `MissionState` (a pure reducer that turns engine
  events into everything the window shows; the live app and replays use the
  same reducer) and `UnifiedDiff`, which splits the engine's `missionDiff` and
  `checkpointDiff` answers into files, hunks and numbered lines.
- **`KeyApp`** is the macOS app: one window with a sidebar and the activity
  feed in a `NavigationSplitView`, the system inspector, a Settings window, and
  sheets.

### Settings and keys

The engine keeps settings in `~/Library/Application Support/KEY`, the same
folder the Electron app uses, so projects and crews carry over. API keys are
sealed with a 32-byte key that KEY keeps in your login Keychain. The Electron
app sealed them with its own key, so **enter your API keys again** in
Settings ▸ Accounts the first time you open the native app.

## The window

One window where you watch your crew work, then decide what to keep.

```
┌ Sidebar ─────────┬ Activity ──────────────────────────────┬ Inspector ──────────┐
│ Projects       + │ Add a dark mode toggle                 │ Changes|Checkpoints │
│  ● aurora        │ │                                      │ src/theme/dark.ts   │
│    key           │ ◆ Add dark palette      9:02  Opus     │ ─────────────────── │
│ Crew             │ │  Opus  9:02                          │ + export const dark │
│  ● Opus  Advisor │ │    Read src/theme/dark.ts            │                     │
│  ● Haiku 64% left│ ◆ Wire toggle           9:03  Haiku    │                     │
│  ○ GPT  Out of   │ │  Review approved · Opus              │                     │
│         usage    │ ┌──────────────────────────────────┐   │                     │
│                  │ │ Describe a task…           [Run] │   │                     │
└──────────────────┴─┴──────────────────────────────────┴───┴─────────────────────┘
```

- **Sidebar.** Your projects, then the crew. Each member shows a small dot in
  its provider's colour (hollow when it can't work right now, with the reason
  in words), its role or how much usage is left, and a gentle pulse while it
  works.
- **Activity.** Tasks, messages and every tool call, grouped by who did them.
  Tool calls are one line (symbol, verb, target); click one for its input and
  result. The feed follows along while the crew works, unless you scroll up.
- **The checkpoint rail.** A thin line down the leading edge of the feed with a
  diamond at every checkpoint, like a commit graph you can click. Pick one (or
  use ↑ and ↓ with the feed focused, then Return) to see what it changed in the
  inspector, and **Restore to Here** to go back to it.
- **Inspector.** *Changes* lists the files the mission (or the picked
  checkpoint) changed, with a unified diff of the selected file. *Checkpoints*
  lists them newest first, with Restore to Here and Undo All.
- **Toolbar.** The crew mode, Run or Stop, **Apply** when the mission has
  changes, a menu with Discard, Undo All, Replays, Phone Link and Skills, and
  the inspector toggle.
- **Composer.** Pinned to the bottom of the feed: describe a task and press
  Return (or ⌘Return from anywhere).

## Design

The app follows Apple's Human Interface Guidelines:

- **Standard structure.** A two-column `NavigationSplitView` (sidebar and
  activity) with the system inspector. Every toolbar action is also in the menu
  bar with standard shortcuts (⌘N new task, ⌘O add project, ⌘Return run, ⌘.
  stop, ⇧⌘A apply changes, the system's sidebar and inspector commands, ⌘,
  settings, ⇧⌘R replays, ⇧⌘K skills, ⇧⌘L Phone Link).
- **System type, colours and controls.** SF Symbols, system text styles,
  semantic colours and the system accent colour, light and dark appearance.
  Green, red and orange only mean done, failed and needs attention; provider
  dots are the only other colour. Standard controls take on Liquid Glass on
  macOS 26, and the composer uses it too (the bar material before macOS 26).
- **One signature element.** The checkpoint rail. Everything around it is
  quiet: no cards, pills or all-caps labels.
- **Motion with a purpose.** Critically damped springs, no bounce. New rows
  slide in from below and fade; picking a checkpoint fills its diamond and
  cross-fades the inspector. Reduce Motion turns movement into fades and stops
  the working pulse; Reduce Transparency swaps materials for solid fills.
- **Accessible.** Icon-only buttons have labels and tooltips, rail diamonds
  read as "Checkpoint: title, time, by author", and states never rely on colour
  alone.
- **Plain words.** Title Case for titles and buttons, and plain names
  throughout.
