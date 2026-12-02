## Download

| Your computer | File |
| --- | --- |
| Mac with Apple Silicon (M1–M4…) | `KEY-{{VERSION}}-mac-arm64.dmg` |
| Intel Mac | `KEY-{{VERSION}}-mac-x64.dmg` |
| Windows 10/11 | `KEY-{{VERSION}}-windows-x64-setup.exe` |
| Linux | `KEY-{{VERSION}}-linux-x64.AppImage` |

**macOS, first launch:** KEY isn't notarized by Apple yet. Drag it to Applications, open it once, then go to **System Settings → Privacy & Security → Open Anyway**. If macOS says the app is "damaged", run `xattr -cr /Applications/KEY.app` in Terminal once.

**Windows, first launch:** SmartScreen may say "Windows protected your PC" → **More info → Run anyway**. Install [Git for Windows](https://git-scm.com/download/win) too (the agents' shell and git checkpoints use it).

KEY shows an **UPDATE** button in the top bar when a newer release is out. `SHA256SUMS.txt` lists the checksum of every file.
