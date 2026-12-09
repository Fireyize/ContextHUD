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
  <img src="https://img.shields.io/badge/License-MIT-22c55e?style=flat-square" alt="MIT License" />
</p>

<p align="center">
  <img src="assets/hud-bar.gif" alt="ContextHUD live composer bar" width="560" />
</p>

Scrolling through `/context` output just to see how much room is left in a thread breaks your flow. ContextHUD is a standalone, read-only desktop overlay that sits right above each visible composer in T3 Code Desktop, showing live auto-compact headroom, Smart Cache warmth, and subagent token totals without modifying any T3 Code files.

## Download & Install

> **[Download the latest Windows installer (GitHub Releases)](https://github.com/Fireyize/ContextHUD/releases/latest)**

1. Open the [latest GitHub Release](https://github.com/Fireyize/ContextHUD/releases/latest) and download **`ContextHUD_<version>_x64-setup.exe`** (for example, `ContextHUD_0.3.0_x64-setup.exe`).
2. Double-click the installer. It installs for your user account with **no administrator prompt**, adds a **ContextHUD** Start menu shortcut so Windows Search finds it, and launches into the system tray.
3. Open T3 Code Desktop — the HUD bar attaches above each visible composer automatically. To uninstall anytime, remove **ContextHUD** from **Windows Settings -> Apps**.

**Windows SmartScreen & build verification:** Because new open-source releases are unsigned, Windows SmartScreen may show *"Windows protected your PC"* on first run — click **More info -> Run anyway**. Every release asset is compiled by GitHub Actions from the tagged source with a signed build provenance attestation and `SHA256SUMS.txt`:

```sh
gh attestation verify ContextHUD_0.3.0_x64-setup.exe --repo Fireyize/ContextHUD
```

## Features

- **Zero-patching standalone architecture.** Runs as a separate native desktop overlay using Windows UI Automation, never touching T3 Code's `app.asar` and surviving every T3 Code update.
- **Auto-compact aware context bar.** Reads compaction thresholds from Claude settings/environment variables and Codex config so 100% on the bar reflects when compaction actually triggers, with optional custom caps (`200k`, `400k`, `500k`, `1M`, or shorthand like `180k` / `1.5M`).
- **Smart Cache warmth and timer.** Reads exact 5-minute and 1-hour ephemeral cache TTLs from Claude transcripts and learns empirical cache windows for Codex and Antigravity, shown as a warm, warming, cooling, or cold pill or bar.
- **Live subagents breakdown.** Tracks active and completed subagents across Claude, Codex, Antigravity, and OpenCode—including across mid-thread provider switches—with expandable uncached, cached, cache-create, and output token counts.
- **Native split-pane tracking and zero-jump popovers.** Tracks every visible composer simultaneously in T3 Code split view with per-monitor DPI scaling and strict relative z-ordering, opening details and settings in separate popovers without shifting or clipping the bar.
- **Non-activating system tray and auto-sleep.** Drops to near-zero CPU when T3 Code is closed and provides Pause/Resume (with a grey paused tray icon), Launch at Startup, and passive update checks from a custom dark tray menu.
- **Resets cleanly on `/clear` and compaction.** Clears stale occupancy immediately after conversation resets while preserving cumulative thread token totals across the session.

## Zero patching, privacy & tradeoffs

- **No T3 Code files modified:** ContextHUD never edits `app.asar`, never injects code into T3 Code, and never asks for administrator privileges.
- **Strictly read-only telemetry:** Reads T3 Code's local `statev2.sqlite` database and local provider transcripts (Claude, Codex, Antigravity, OpenCode) strictly read-only, and observes composer positions passively via Windows UI Automation.
- **Minimal local storage:** Writes only its own small `settings.json` inside `%APPDATA%\ContextHUD`.
- **No provider quota polling:** Never calls or polls private provider usage or limits endpoints. Passive update checks read only ContextHUD's public GitHub Releases and never download or install updates automatically.
- **Platform & current tradeoffs:**
  - **Windows 10 / 11** is supported in `v0.3.0`; macOS support is planned next.
  - Clicking the optional `/compact` button copies `/compact` to your clipboard instead of modifying T3 Code's DOM.
  - Linked remote threads display only the telemetry T3 Code caches locally in SQLite.

<details>
<summary>Building from source</summary>

Requires **Rust** (`1.100+`), **Node.js** (`22+`), and **pnpm**.

```bash
git clone https://github.com/Fireyize/ContextHUD.git
cd ContextHUD
pnpm --dir apps/desktop install
pnpm --dir apps/desktop run build
cargo build -p contexthud-desktop --release --features custom-protocol
```

To build the Windows NSIS installer locally:

```bash
pnpm --dir apps/desktop exec tauri build --bundles nsis
```

</details>

## Status

`v0.3.0` is the first standalone Rust + Tauri v2 release on Windows 10 / 11, with macOS support planned next. See [CHANGELOG.md](CHANGELOG.md) or [GitHub Releases](https://github.com/Fireyize/ContextHUD/releases) for release history. ContextHUD is an independent, unofficial add-on and is not affiliated with or endorsed by Ping Labs / T3 Tools.

See [NOTICE](NOTICE) for third-party acknowledgements and [LICENSE](LICENSE) for MIT license terms.
