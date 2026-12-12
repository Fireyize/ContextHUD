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

## How much context do I have left in T3 Code?

Scrolling through pages of `/context` output just to see how full your chat is breaks your flow. ContextHUD is a standalone, read-only desktop overlay that sits right above every visible composer in T3 Code Desktop—including side-by-side split view—without modifying a single T3 Code file. Glance at the bar before your next prompt, or click it to open the full token and cache breakdown.

**Why does my thread compact when the model window still has room?** Your provider can set an earlier compaction threshold. ContextHUD reads that limit from Claude settings/environment variables and Codex config so 100% on the bar reflects when compaction actually triggers, or you can set a custom cap.

**Why does the bar drop after compaction or `/clear`?** Compaction and resets free room in your active context. The bar resets immediately to show your current room while keeping cumulative thread token totals visible in the drawer.

**Which agent used the tokens?** Open the drawer or the floating right-margin subagent side dock to see every running and completed child across Claude, Codex, Antigravity, and OpenCode—even across mid-thread provider switches—with expandable uncached, cached, cache-create, and output token counts.

As of December 2026, T3 Code's built-in Context window setting shows reported usage but has no always-visible bar with your exact token count. ContextHUD measures the bar against your real compaction limit, keeps it visible above each composer (or tucked into any corner), and adds per-agent token totals and a Smart Cache warmth timer ([T3 Code context settings](https://github.com/pingdotgg/t3code/blob/main/docs/user/composer.md#commands-and-skills)).

## Download & Install

> **[Download ContextHUD v0.3.4 for Windows & macOS (GitHub Releases)](https://github.com/Fireyize/ContextHUD/releases/latest)**

*Releases are free, open-source, and currently unsigned (no paid Microsoft or Apple certificates), so Windows and macOS show a one-time unsigned-app prompt on first launch. Every installer carries a GitHub-signed build provenance attestation tying it to the public `v0.3.4` source—see [Verify & audit the release](#review-the-release--data-handling), or [build from source](#building-from-source) locally.*

### Windows 10 / 11 (x64 & ARM64)

1. Download the installer for your PC from the [latest release](https://github.com/Fireyize/ContextHUD/releases/latest):
   - **Standard PC (x64 / Intel & AMD):** `ContextHUD_0.3.4_x64-setup.exe`
   - **Windows on ARM (Snapdragon / Surface Pro):** `ContextHUD_0.3.4_arm64-setup.exe`
2. Double-click the installer. If Windows SmartScreen shows *"Windows protected your PC"*, click **More info -> Run anyway**. It installs in one click for your user account with **no administrator prompt**, adds a **ContextHUD** Start menu shortcut, and opens into the system tray.
3. Open T3 Code Desktop—the HUD bar attaches above each visible composer automatically.
4. **Clean uninstall:** Remove **ContextHUD** from **Windows Settings -> Apps**, or re-run the same installer version to choose **Uninstall** directly. It removes the app, startup entry, `settings.json` (and config folder if empty), and WebView2 cache cleanly while leaving T3 Code untouched.

### macOS 12+ (Apple Silicon & Intel)

1. Download the `.dmg` for your Mac from the [latest release](https://github.com/Fireyize/ContextHUD/releases/latest):
   - **Apple Silicon (M1 / M2 / M3 / M4):** `ContextHUD_0.3.4_aarch64.dmg`
   - **Intel Mac:** `ContextHUD_0.3.4_x64.dmg`
2. Drag **ContextHUD.app** into `/Applications` and clear the unsigned quarantine flag once before launching:
   ```sh
   xattr -cr /Applications/ContextHUD.app
   ```
3. Launch **ContextHUD** (runs quietly in the menu bar with no Dock icon) and grant one-time **Accessibility** permission in **System Settings -> Privacy & Security -> Accessibility** so it can read T3 Code's composer bounds passively.
4. **Uninstall:** Quit ContextHUD from the menu bar, move **ContextHUD.app** to the Trash, and optionally remove `~/Library/Application Support/ContextHUD`.

## Features

- **Zero-patching standalone architecture.** Runs as a separate native Rust + Tauri v2 desktop overlay using Windows UI Automation and macOS Accessibility passively—never modifies T3 Code's `app.asar`, never injects code into T3 Code, and survives every T3 Code update.
- **Auto-compact aware context bar.** Reads compaction thresholds from Claude settings/environment variables and Codex config so 100% on the bar reflects when compaction actually triggers, with optional custom caps (`200k`, `400k`, `500k`, `1M`, or shorthand like `180k` / `1.5M`).
- **Smart Cache warmth and timer.** Reads exact 5-minute and 1-hour ephemeral cache TTLs from Claude transcripts and learns empirical cache windows for Codex and Antigravity, shown as a warm, warming, cooling, or cold pill or bar.
- **Live subagents breakdown & side dock.** Tracks active and completed subagents across Claude, Codex, Antigravity, and OpenCode—including across mid-thread provider switches—with expandable uncached, cached, cache-create, and output token counts.
- **Flexible placement, split-pane tracking, and relative z-ordering.** Tracks every visible composer simultaneously in T3 Code split view with per-monitor DPI / Retina scaling, progressive horizontal auto-scaling on narrow panes, optional corner pills (`Top left`, `Top right`, `Bottom left`, `Bottom right`), a floating right-margin subagent side dock, and strict relative z-ordering so the HUD never floats over unrelated apps.
- **Quiet tray / menu bar and auto-sleep.** Drops to near-zero CPU when T3 Code is closed and provides Pause/Resume, Launch at Startup, and passive update checks from a dark popup menu.
- **Resets cleanly on `/clear` and compaction.** Clears stale occupancy immediately after conversation resets while preserving cumulative thread token totals across the session.

## Review the release & data handling

- **No T3 Code files modified & no admin rights:** ContextHUD runs as an independent user-space app and never edits `app.asar` or injects into T3 Code's Electron process. The workspace sets `unsafe_code = "forbid"` in [`Cargo.toml`](https://github.com/Fireyize/ContextHUD/blob/v0.3.4/Cargo.toml), isolating `unsafe` strictly to OS Accessibility bindings in [`crates/tracker`](https://github.com/Fireyize/ContextHUD/tree/v0.3.4/crates/tracker) ([Windows UIA](https://github.com/Fireyize/ContextHUD/blob/v0.3.4/crates/tracker/src/windows/ffi.rs) · [macOS AX](https://github.com/Fireyize/ContextHUD/blob/v0.3.4/crates/tracker/src/macos/ffi.rs)).
- **Strictly read-only telemetry:** Opens T3 Code's local `statev2.sqlite` with `SQLITE_OPEN_READ_ONLY` and `PRAGMA query_only = ON` ([`sqlite.rs`](https://github.com/Fireyize/ContextHUD/blob/v0.3.4/crates/telemetry/src/sqlite.rs)) and reads local provider transcripts (Claude, Codex, Antigravity, OpenCode) strictly read-only ([`crates/telemetry`](https://github.com/Fireyize/ContextHUD/tree/v0.3.4/crates/telemetry)). The HUD builds its view in memory and writes nothing back to T3 Code or your providers—only its own `settings.json` inside `%APPDATA%\ContextHUD` (Windows) or `~/Library/Application Support/ContextHUD` (macOS) ([`settings.rs`](https://github.com/Fireyize/ContextHUD/blob/v0.3.4/crates/telemetry/src/settings.rs)).
- **Auditable network surface (updates only):** The frontend makes no network calls. The only network code is the official Tauri updater plugin (`tauri-plugin-updater`), driven by [`updater.rs`](https://github.com/Fireyize/ContextHUD/blob/v0.3.4/apps/desktop/src-tauri/src/updater.rs), and it only contacts ContextHUD's public GitHub Releases. The quiet startup check and manual *Check for Updates* read `latest.json` from the latest release, send no prompts, transcripts, or usage data, and fail silently offline. Nothing is downloaded or installed until you click **Update**. The update is then downloaded from the same GitHub release, and its minisign signature is verified against the public key built into the app ([`tauri.conf.json`](https://github.com/Fireyize/ContextHUD/blob/v0.3.4/apps/desktop/src-tauri/tauri.conf.json)) before it is installed and ContextHUD restarts. If anything fails, ContextHUD shows the error and offers the release page instead. External links are restricted to `https://github.com/Fireyize/ContextHUD` ([`lib.rs`](https://github.com/Fireyize/ContextHUD/blob/v0.3.4/apps/desktop/src-tauri/src/lib.rs)). ContextHUD never calls or polls private provider usage or quota endpoints.
- **GitHub-signed build provenance:** Every release file (`ContextHUD_0.3.4_x64-setup.exe`, `ContextHUD_0.3.4_arm64-setup.exe`, `ContextHUD_0.3.4_aarch64.dmg`, `ContextHUD_0.3.4_x64.dmg`, the macOS `.app.tar.gz` update bundles, the updater `.sig` signatures, `latest.json`, `SHA256SUMS.txt`) is built by GitHub Actions in [`release.yml`](https://github.com/Fireyize/ContextHUD/blob/v0.3.4/.github/workflows/release.yml) and attested with `actions/attest-build-provenance@v4`. Unlike a standalone checksum, the attestation cryptographically proves the installer came from the tagged `v0.3.4` commit and public workflow rather than an unverified local build:

```sh
gh attestation verify ContextHUD_0.3.4_x64-setup.exe --repo Fireyize/ContextHUD --source-ref refs/tags/v0.3.4
```

*(Run the same command against `ContextHUD_0.3.4_arm64-setup.exe` on Windows ARM64, or `ContextHUD_0.3.4_aarch64.dmg` / `ContextHUD_0.3.4_x64.dmg` on macOS, or check digests against `SHA256SUMS.txt`.)*

### Data accuracy & tradeoffs

- Claude transcripts report exact 5-minute and 1-hour cache lifetimes; Codex and Antigravity cache timers estimate warmth from consecutive turn gaps.
- Clicking the optional `/compact` button copies `/compact` to your clipboard instead of modifying T3 Code's UI.
- Linked remote threads display only the telemetry T3 Code caches locally in SQLite.
- Windows 10 / 11 (x64 & ARM64) and macOS 12+ (Apple Silicon & Intel) are supported; Linux support is planned next.
- macOS requires a one-time Accessibility permission grant (the same permission used by tools like Rectangle or Raycast) so ContextHUD can read T3 Code's composer bounds passively; Windows requires no permission prompt.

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

`v0.3.4` is actively maintained and runs natively on Windows 10 / 11 (x64 and ARM64) and macOS 12+ (Apple Silicon and Intel). If a T3 Code update ever changes how composers are exposed, [open an issue](https://github.com/Fireyize/ContextHUD/issues) and it will be looked into. See [CHANGELOG.md](CHANGELOG.md) or [GitHub Releases](https://github.com/Fireyize/ContextHUD/releases) for release history. ContextHUD is an independent, unofficial add-on and is not affiliated with or endorsed by Ping Labs / T3 Tools.

See [NOTICE](NOTICE) for third-party acknowledgements and [LICENSE](LICENSE) for MIT license terms.
