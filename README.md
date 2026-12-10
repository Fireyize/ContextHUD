<p align="center">
  <img src="assets/logo.png" alt="ContextHUD logo" width="128" />
</p>

<h1 align="center">ContextHUD</h1>

<p align="center">
  <strong>See how close your T3 thread is to compaction, right above the box where you type.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Rust-DEA584?style=flat-square&logo=rust&logoColor=black" alt="Rust" />
  <img src="https://img.shields.io/badge/Tauri%20v2-24C8DB?style=flat-square&logo=tauri&logoColor=white" alt="Tauri v2" />
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/SQLite-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite" />
  <img src="https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4?style=flat-square&logo=windows11&logoColor=white" alt="Windows 10 / 11" />
  <img src="https://img.shields.io/badge/macOS-12%2B-000000?style=flat-square&logo=apple&logoColor=white" alt="macOS 12+" />
  <img src="https://img.shields.io/badge/License-MIT-22c55e?style=flat-square" alt="MIT License" />
</p>

<p align="center">
  <img src="assets/hud-bar.gif" alt="ContextHUD live composer bar" width="560" />
</p>

Scrolling through `/context` output just to see how much room is left in a thread breaks your flow. ContextHUD is a standalone, read-only desktop overlay that sits right above each visible composer in T3 Code Desktop, showing live auto-compact headroom, Smart Cache warmth, and subagent token totals without modifying any T3 Code files.

## Download & Install

> **[Download the latest release for Windows & macOS (GitHub Releases)](https://github.com/Fireyize/ContextHUD/releases/latest)**

*Note: Releases are free, open-source, and currently unsigned (no paid Microsoft or Apple signing certificates). Windows and macOS will show a one-time unsigned app warning on first launch — or you can [build from source](#building-from-source) in a few commands below.*

### Windows 10 / 11

1. Download **`ContextHUD_<version>_x64-setup.exe`** (for example, `ContextHUD_0.3.2_x64-setup.exe`) from the [latest release](https://github.com/Fireyize/ContextHUD/releases/latest).
2. Double-click the installer. If Windows SmartScreen shows *"Windows protected your PC"*, click **More info -> Run anyway**. It installs in one click for your user account with **no administrator prompt**, adds a **ContextHUD** Start menu shortcut, and launches into the system tray.
3. Open T3 Code Desktop — the HUD bar attaches above each visible composer automatically.
4. **Clean uninstall:** Remove **ContextHUD** from **Windows Settings -> Apps**, or re-run the same installer version to choose **Uninstall** directly. The uninstaller removes the app, its startup entries, `settings.json` (and the config folder if empty), and its WebView2 cache folder cleanly while keeping T3 Code untouched.

### macOS 12+ (Apple Silicon & Intel)

1. Download the `.dmg` for your Mac from the [latest release](https://github.com/Fireyize/ContextHUD/releases/latest):
   - **Apple Silicon (M1 / M2 / M3 / M4):** `ContextHUD_<version>_aarch64.dmg`
   - **Intel Mac:** `ContextHUD_<version>_x64.dmg`
2. Drag **ContextHUD.app** into `/Applications`. Because the app is unsigned, clear the quarantine flag once before launching:
   ```sh
   xattr -cr /Applications/ContextHUD.app
   ```
3. Launch **ContextHUD** (it runs quietly in the menu bar with no Dock icon) and grant one-time **Accessibility** permission in **System Settings -> Privacy & Security -> Accessibility** so it can read T3 Code's composer bounds passively.
4. **Uninstall:** Quit ContextHUD from the menu bar, move **ContextHUD.app** to the Trash, and optionally remove `~/Library/Application Support/ContextHUD`.

### Verify Build Provenance

Every release installer is compiled directly by GitHub Actions from the tagged public commit with a signed build provenance attestation and `SHA256SUMS.txt`:

```sh
gh attestation verify ContextHUD_0.3.2_x64-setup.exe --repo Fireyize/ContextHUD
```

## Features

- **Zero-patching standalone architecture.** Runs as a separate native desktop overlay using Windows UI Automation and macOS Accessibility, never touching T3 Code's `app.asar` and surviving every T3 Code update.
- **Auto-compact aware context bar.** Reads compaction thresholds from Claude settings/environment variables and Codex config so 100% on the bar reflects when compaction actually triggers, with optional custom caps (`200k`, `400k`, `500k`, `1M`, or shorthand like `180k` / `1.5M`).
- **Smart Cache warmth and timer.** Reads exact 5-minute and 1-hour ephemeral cache TTLs from Claude transcripts and learns empirical cache windows for Codex and Antigravity, shown as a warm, warming, cooling, or cold pill or bar.
- **Live subagents breakdown.** Tracks active and completed subagents across Claude, Codex, Antigravity, and OpenCode—including across mid-thread provider switches—with expandable uncached, cached, cache-create, and output token counts.
- **Flexible placement, split-pane tracking, and zero-jump popovers.** Tracks every visible composer simultaneously in T3 Code split view with per-monitor DPI / Retina scaling, progressive horizontal auto-scaling on narrow panes, optional corner pill placement (`Top left`, `Top right`, `Bottom left`, `Bottom right`), a floating subagent side dock, and strict relative z-ordering.
- **Non-activating system tray / menu bar and auto-sleep.** Drops to near-zero CPU when T3 Code is closed and provides Pause/Resume (with a grey paused tray icon), Launch at Startup, and passive update checks from a custom dark popup menu.
- **Resets cleanly on `/clear` and compaction.** Clears stale occupancy immediately after conversation resets while preserving cumulative thread token totals across the session.

## Zero patching, privacy & tradeoffs

- **No T3 Code files modified:** ContextHUD never edits `app.asar`, never injects code into T3 Code, and never asks for administrator privileges.
- **Strictly read-only telemetry:** Reads T3 Code's local `statev2.sqlite` database and local provider transcripts (Claude, Codex, Antigravity, OpenCode) strictly read-only, and observes composer positions passively via OS Accessibility APIs.
- **Minimal local storage:** Writes only its own small `settings.json` inside `%APPDATA%\ContextHUD` (Windows) or `~/Library/Application Support/ContextHUD` (macOS).
- **No provider quota polling:** Never calls or polls private provider usage or limits endpoints. Passive update checks read only ContextHUD's public GitHub Releases and never download or install updates automatically.
- **Platform & current tradeoffs:**
  - **Windows 10 / 11** and **macOS 12+** (Apple Silicon & Intel) are supported; Linux support is planned next.
  - macOS requires a one-time Accessibility permission grant (the same permission used by tools like Rectangle or Raycast); Windows requires no permission prompt.
  - Clicking the optional `/compact` button copies `/compact` to your clipboard instead of modifying T3 Code's DOM.
  - Linked remote threads display only the telemetry T3 Code caches locally in SQLite.

## Building from source

<details>
<summary>Clone and build locally (Windows or macOS)</summary>

Requires **Rust** (`1.100+`), **Node.js** (`22+`), and **pnpm**.

```bash
git clone https://github.com/Fireyize/ContextHUD.git
cd ContextHUD
pnpm --dir apps/desktop install
pnpm --dir apps/desktop run build
cargo build -p contexthud-desktop --release --features custom-protocol
```

To build a native installer locally:

```bash
# Windows
pnpm --dir apps/desktop exec tauri build --bundles nsis

# macOS
pnpm --dir apps/desktop exec tauri build --bundles dmg
```

</details>

## Status

`v0.3.2` runs natively on Windows 10 / 11 and macOS 12+ (Apple Silicon and Intel). See [CHANGELOG.md](CHANGELOG.md) or [GitHub Releases](https://github.com/Fireyize/ContextHUD/releases) for release history. ContextHUD is an independent, unofficial add-on and is not affiliated with or endorsed by Ping Labs / T3 Tools.

See [NOTICE](NOTICE) for third-party acknowledgements and [LICENSE](LICENSE) for MIT license terms.
