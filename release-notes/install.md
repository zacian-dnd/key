## Download

| Your computer | File |
| --- | --- |
| Mac with Apple Silicon (M1–M4…) | `KEY-{{VERSION}}-mac-arm64.dmg` |
| Intel Mac | `KEY-{{VERSION}}-mac-x64.dmg` |
| Windows 10/11 | `KEY-{{VERSION}}-windows-x64-setup.exe` |
| Linux | `KEY-{{VERSION}}-linux-x64.AppImage` |
| **Preview:** native Mac app (Apple Silicon, macOS 14+) | `KEY-{{VERSION}}-mac-arm64-native.zip` |

The native Mac app is a new SwiftUI version of KEY running the same engine. Unzip it and move **KEY.app** to Applications. It uses your existing projects and crews, but you need to enter your API keys again under **Settings → Accounts**.

**macOS, first launch:** KEY isn't notarized by Apple yet. Drag it to Applications, open it once, then go to **System Settings → Privacy & Security → Open Anyway**. If macOS says the app is "damaged", run `xattr -cr /Applications/KEY.app` in Terminal once.

**Windows, first launch:** SmartScreen may say "Windows protected your PC" → **More info → Run anyway**. Install [Git for Windows](https://git-scm.com/download/win) too (the agents' shell and git checkpoints use it).

KEY shows an **UPDATE** button in the top bar when a newer release is out. `SHA256SUMS.txt` lists the checksum of every file.
