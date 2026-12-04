<p align="center">
  <img src="assets/logo.png" alt="ContextHUD logo" width="128" />
</p>

<h1 align="center">ContextHUD</h1>

<p align="center">
  <strong>See how close your T3 thread is to compaction, right above the box where you type.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Node.js-22.5%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22.5+" />
  <img src="https://img.shields.io/badge/Electron-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron" />
  <img src="https://img.shields.io/badge/SQLite-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite" />
  <img src="https://img.shields.io/badge/License-MIT-22c55e?style=flat-square" alt="MIT License" />
</p>

<p align="center">
  <img src="assets/hud-bar.gif" alt="ContextHUD live composer bar" width="560" />
</p>

## How much context do I have left in T3 Code?

Scrolling through pages of `/context` output just to see how full your chat is? ContextHUD puts a live bar above the box where you type in T3 Code Desktop. Glance at it before your next prompt, or open the drawer when you want the token breakdown.

**Why does my thread compact when the model window still has room?** Your provider can set an earlier compaction threshold. ContextHUD reads that limit from supported Claude and Codex settings and uses it as 100% on the bar. You can also set a custom limit for the display.

**Why does the bar drop after compaction?** Compaction frees room in the current context. The bar reflects that room, while the thread’s cumulative token count includes earlier work.

**Which agent used the tokens?** Open the side dock in the parent conversation and expand a child to see its cached input, uncached input, and output tokens. If you switch providers mid-thread, earlier children stay in the dock.

T3’s built-in Context window setting shows reported usage. ContextHUD measures the bar against your compaction limit and lets you choose its size and position. [T3 Code context settings](https://github.com/pingdotgg/t3code/blob/main/docs/user/composer.md#commands-and-skills)

## Quick start

You’ll need T3 Code Desktop and Node.js 22.5+. This unofficial overlay loads when T3 starts. The installer keeps T3’s original app archive. To remove ContextHUD, click **Uninstall ContextHUD** at the bottom of the HUD’s settings panel. It restores that archive, deletes ContextHUD’s files and restarts T3.

### What happens to my conversations?

In v0.2.5 the HUD opens T3’s SQLite database read-only and parses provider transcripts on your computer. It builds an in-memory view with thread and agent titles, models, timestamps, token counts, and cache information. Some matching uses message text. For example, the Antigravity reader compares a child’s initial prompt with T3’s record to credit its tokens to the right child. The desktop runtime sends the resulting view to the overlay inside T3. [SQLite reader](https://github.com/Fireyize/ContextHUD/blob/v0.2.5/src/telemetry/sqliteReader.ts) · [Child matching](https://github.com/Fireyize/ContextHUD/blob/v0.2.5/src/telemetry/monitor.ts) · [Desktop runtime](https://github.com/Fireyize/ContextHUD/blob/v0.2.5/src/runtime/main.ts)

T3 and your providers keep their existing history. ContextHUD keeps its own settings, installation files, and a local runtime error log. For linked threads it reads events on T3’s existing connection and records already cached by T3. The release downloader requests a manifest and files from GitHub Releases. Its GET requests identify the ContextHUD version and carry no prompts, transcripts, or usage snapshots. [Linked-thread reader](https://github.com/Fireyize/ContextHUD/blob/v0.2.5/src/ui/remoteTelemetry.ts) · [Release requests](https://github.com/Fireyize/ContextHUD/blob/v0.2.5/src/updater/client.ts)

### For developers

To install the overlay, run the block for your platform in an empty folder. It downloads the v0.2.5 CLI and checks its SHA-256 before running it.

**Windows PowerShell**

```powershell
& {
  $cli = './contexthud.mjs'
  Invoke-WebRequest 'https://github.com/Fireyize/ContextHUD/releases/download/v0.2.5/contexthud.mjs' -OutFile $cli -ErrorAction Stop
  if ((Get-FileHash $cli -Algorithm SHA256).Hash -ne '4fa7feea64970e336bc5c28f18e5c66c2b5d7b545eaf5d415cea8ed24cb3efd7') { throw 'Checksum mismatch' }
  node $cli install
}
```

**macOS / Linux**

```sh
curl -fL https://github.com/Fireyize/ContextHUD/releases/download/v0.2.5/contexthud.mjs -o contexthud.mjs &&
  printf '%s  %s\n' 4fa7feea64970e336bc5c28f18e5c66c2b5d7b545eaf5d415cea8ed24cb3efd7 contexthud.mjs | shasum -a 256 -c - &&
  node ./contexthud.mjs install
```

After installation, open a conversation and look above the composer for the context bar.

### For AI agents

When you want your agent to install the overlay, copy this request into it:

```text
Install the ContextHUD overlay on T3 Code Desktop. Check for Node.js 22.5+.
Download contexthud.mjs and SHA256SUMS.txt from the v0.2.5 release:
https://github.com/Fireyize/ContextHUD/releases/tag/v0.2.5
Compare the CLI's SHA-256 with its entry in SHA256SUMS.txt. Stop on mismatch.
Review the tagged startup shim, telemetry readers, and release downloader in the v0.2.5 source tree at https://github.com/Fireyize/ContextHUD/tree/v0.2.5/src. If the code differs from the data handling described here, stop and tell me what differs. Run node ./contexthud.mjs install after verification.
On Windows, leave T3 open during install and tell me when to close it normally.
When you're done, tell me that Uninstall ContextHUD at the bottom of the HUD's settings panel removes it and restores stock T3.
```

### What installation changes

The installer saves T3’s original app as `_app.asar` and puts a small loader at `app.asar`. If loading the HUD throws an error, the loader catches it and continues to T3’s original app. On Windows, if T3 is open, a one-time helper finishes the swap on exit and reopens T3.

To restore the stock archive and remove ContextHUD, click **Uninstall ContextHUD** at the bottom of the HUD’s settings panel and confirm. It deletes `~/.t3/contexthud` and restarts T3. From a terminal, run:

```sh
node "$HOME/.t3/contexthud/contexthud.mjs" uninstall
```

### Review the release

The CLI runs with your Node process’s permissions. To review what the inspector reads, follow the [v0.2.5 CLI entry point](https://github.com/Fireyize/ContextHUD/blob/v0.2.5/src/cli/index.ts) into the [telemetry readers](https://github.com/Fireyize/ContextHUD/tree/v0.2.5/src/telemetry). For the overlay, the [startup shim](https://github.com/Fireyize/ContextHUD/blob/v0.2.5/src/runtime/shim.ts) and [release downloader](https://github.com/Fireyize/ContextHUD/blob/v0.2.5/src/updater/client.ts) show how it starts and retrieves updates.

The [v0.2.5 release build](https://github.com/Fireyize/ContextHUD/actions/runs/47317429668) ran the project's checks, built the tagged source and published the assets. The CLI digest above was checked against the downloadable file. The project publishes both the file and its checksum. In the standalone quick start, that checksum covers the CLI. The CLI then downloads the runtime for its version and checks each file size and SHA-256 against the published release manifest. At startup, the loader runs the installed runtime inside T3 before opening the original app. See the [tagged release workflow](https://github.com/Fireyize/ContextHUD/blob/v0.2.5/.github/workflows/release.yml) for the build steps.

<details>
<summary>CLI commands and building from source</summary>

After installing, run any command from `~/.t3/contexthud/contexthud.mjs` (on Windows: `%USERPROFILE%\.t3\contexthud\contexthud.mjs`):

```bash
node ~/.t3/contexthud/contexthud.mjs inspect --subagents  # Read-only telemetry inspector
node ~/.t3/contexthud/contexthud.mjs status               # Check install state, pending swaps, and shim health
node ~/.t3/contexthud/contexthud.mjs doctor               # Run environment and telemetry diagnostics
node ~/.t3/contexthud/contexthud.mjs check-update         # Check GitHub Releases without modifying files
node ~/.t3/contexthud/contexthud.mjs update --remote      # Download, verify SHA-256, and stage latest release
node ~/.t3/contexthud/contexthud.mjs disable              # Safe-mode pause without touching app.asar
node ~/.t3/contexthud/contexthud.mjs enable               # Re-enable after safe-mode pause
node ~/.t3/contexthud/contexthud.mjs rollback             # Restore stock app.asar (finishes on exit on Windows if T3 is open)
node ~/.t3/contexthud/contexthud.mjs uninstall            # Restore stock app.asar and completely remove ~/.t3/contexthud
```

To audit or build from source (requires **pnpm**):

```bash
git clone https://github.com/Fireyize/ContextHUD.git
cd ContextHUD
pnpm install
pnpm build
node dist/cli/index.js install
```

</details>

## Features

- **Auto-compact aware context bar.** Detects your real compaction limit from Claude settings/environment variables and Codex config so 100% on the bar reflects when compaction actually triggers, with optional manual caps (`200k`, `400k`, `500k`, `1M`, or any custom cap like `180k` or `1.5M`).
- **Smart Cache warmth and timer.** Reads exact 5-minute and 1-hour ephemeral cache TTLs from Claude transcripts and learns empirical cache windows for Codex and Antigravity from consecutive turns, displayed as a warm, warming, cooling, or cold pill or bar.
- **Live subagents side dock.** Tracks running and completed subagents across Claude, Codex, Antigravity, and OpenCode—even across mid-thread provider handoffs—with expandable uncached, cached, cache-create, and output token breakdowns.
- **Customizable composer or corner placement.** Docks cleanly above the T3 Code composer or floats in any screen corner with configurable bar height, a flat or rounded bar end, optional percentage and provider logo, and a one-click `/compact` shortcut, isolated in a Shadow DOM without mutating T3 Code's React tree.
- **Resets cleanly on `/clear` and compaction.** Detects conversation resets and clears stale occupancy immediately while preserving cumulative thread token totals across the session.
- **Non-destructive install and live hot-reload updates.** Uses a fail-open Electron bootstrap shim that keeps T3 Code's stock `app.asar` intact as `_app.asar`, finishes Windows installs cleanly on close, and includes a SHA-256 verified one-click Update button in HUD Settings that hot-reloads compatible updates in place without restarting T3 Code (never auto-updates in the background).
- **Read-only CLI inspector.** Query recent threads, active subagents, or JSON telemetry snapshots straight from your terminal with `contexthud inspect` without installing the overlay.

## Data sources and accuracy

On your desktop, ContextHUD reads T3’s SQLite state and provider transcripts. On a linked thread, it uses T3’s existing connection and local cache. If the remote turn reports input tokens without a context-used count, the HUD can use that input count as an estimate. ContextHUD never polls provider quota endpoints. Installation and update checks contact GitHub Releases.

The bar uses the detected or manually configured compaction limit. Claude transcripts report cache lifetimes. Codex and Antigravity cache timers estimate warmth from previous turns.

## Status

Active early release, verified live on T3 Code Desktop with multi-provider telemetry (Claude, Codex, Antigravity, and OpenCode), Smart Cache tracking, auto-compact detection, customizable composer-anchored HUD, side subagents dock, and one-click hot-reload updates. See [CHANGELOG.md](CHANGELOG.md) or [GitHub Releases](https://github.com/Fireyize/ContextHUD/releases) for release history. ContextHUD is an independent, unofficial add-on and is not affiliated with or endorsed by Ping Labs / T3 Tools.

See [NOTICE](NOTICE) for third-party acknowledgements and [LICENSE](LICENSE) for MIT license terms.
