# Changelog

All notable changes to ContextHUD are documented here. This project follows [Semantic Versioning](https://semver.org/).

## [0.3.6] - 2026-12-12

- Fixed the Windows **Update** button closing ContextHUD without installing anything. ContextHUD shut down as soon as its last window closed, before it could start the installer. It now stays alive until the installer is running, then installs and relaunches the new version.
- Windows users on 0.3.4 or 0.3.5: download the 0.3.6 installer once. From 0.3.6 on, **Update** works in place. macOS is not affected.

## [0.3.5] - 2026-12-12

- Fixed the main context number lagging one turn behind. ContextHUD now reads the live usage of the current turn, so it updates while an agent is still working and matches T3 Code's own count.
- Fixed the details popover flickering while an agent works. Live updates now refresh the numbers in place instead of replaying the open animation.

## [0.3.4] - 2026-12-12

- The **Update** button in the tray menu and Settings now updates ContextHUD in one click on Windows (x64 and ARM64) and macOS (Apple Silicon and Intel): it downloads the new version from GitHub Releases, verifies its signature, installs it, and restarts, with live download, install, and restart progress.
- If an update fails, ContextHUD shows the error and offers the release page as a manual fallback. The startup check stays passive and never downloads or installs anything without a click.
- Releases now publish signed updater files and a `latest.json` covering all four platforms.

## [0.3.3] - 2026-12-11

- Added a native Windows ARM64 (`aarch64-pc-windows-msvc`) installer (`ContextHUD_0.3.3_arm64-setup.exe`) for Snapdragon and Surface Pro devices alongside the existing Windows x64 installer, with full CI testing and signed build provenance attestations.
- Refined system tray and action tooltip labels for cleaner native Windows formatting.

## [0.3.2] - 2026-12-10

- Replaced the legacy multi-step Windows setup wizard with a streamlined one-click dark-branded installer that closes automatically and opens an in-app ContextHUD finish card with a system tray callout and live Launch at Startup switch (normal launches remain silent in the tray).
- Added same-version maintenance detection to the Windows installer so re-running the installer for an already-installed version offers a direct Uninstall or Reinstall choice while fresh installs and upgrades stay one-click.
- Restored full layout feature parity across Windows and macOS: **Position** settings (`Above composer`, `Top left`, `Top right`, `Bottom left`, `Bottom right`) with compact corner pill collision squeeze and directional popovers, progressive horizontal auto-scaling for narrow split panes, and the floating **Subagent side dock** in the right chat margin.
- Fixed the HUD bar appearing on T3 Code's main menu / new-thread welcome screen on both Windows and macOS, including when a welcome pane is open beside an active thread in split view.

## [0.3.1] - 2026-12-09

- Added macOS 12+ support with Apple Silicon (`aarch64`) and Intel (`x64`) `.dmg` installers, native Accessibility + AppKit composer tracking (including `AXManualAccessibility` wake-up and Retina multi-monitor alignment), menu bar utility mode (no Dock icon), and an inline Accessibility permission shortcut in the menu bar popup when permission is needed.
- Added a clean Windows uninstaller hook that removes ContextHUD's startup entries, `settings.json` (removing the config folder only if empty), and WebView2 cache subfolder on full uninstall while preserving preferences during upgrades.

## [0.3.0] - 2026-12-09

- Rebuilt ContextHUD as a standalone Rust + Tauri v2 desktop overlay with zero T3 Code patching: it never modifies `app.asar` and survives every T3 Code update.
- Added a per-user Windows NSIS installer (`ContextHUD_0.3.0_x64-setup.exe`) with no administrator prompt, automatic Start menu search entry, and standard uninstall via Windows Settings.
- Added native split-pane HUD tracking via Windows UI Automation so every visible T3 Code composer gets its own synchronized context bar with DPI scaling and relative z-ordering.
- Moved details and settings into separate zero-jump popovers so expanding breakdowns or changing display options never shifts or clips the bar.
- Added a custom dark, non-activating system tray menu with live Attached / Sleeping / Paused status, a grey paused tray icon, Launch at Startup toggle, and quiet passive update checks.
- Ported the strictly read-only SQLite and local transcript telemetry engine (Claude, Codex, Antigravity, OpenCode) to native Rust.

## [0.2.9] - 2026-12-06

- Every release file now comes with a signed build provenance attestation from GitHub. Check that a file was built from the tagged source with `gh attestation verify <file> --repo Fireyize/ContextHUD`.

## [0.2.8] - 2026-12-05

- Fix the HUD bar sometimes dropping onto the chat box after switching threads, where it covered the send button and controls. The bar now always returns to its spot just above the chat box.

## [0.2.7] - 2026-12-04

- In the bottom corner positions, the pill no longer covers the chat box or its send button when the chat pane is narrow. It sheds detail one step at a time until it fits: first the word "Cache", then the cache percentage (leaving the flame and time left), then the token count. Only if the smallest pill still collides does it move up to sit just above the chat box.

## [0.2.6] - 2026-12-04

- The Settings panel stays in place while you try different positions, then glides to the HUD's new spot when your mouse leaves it.
- Add **More display options** in Settings: hide the context percentage, hide the provider logo, and choose a flat or rounded bar end. The color-coded bar defaults to a flat end and the plain bar to a rounded one, and each remembers its own choice.
- Breakdown rows now fill along one gradient across the whole track, so small values no longer squeeze the full gradient into a dot. Legend dots use a solid color.
- The README now points to **Uninstall ContextHUD** in Settings, which restores stock T3 Code and removes ContextHUD in one step.

## [0.2.5] - 2026-12-04

- Fix **Uninstall ContextHUD** in Settings failing with `EISDIR`. Inside T3 Code, Electron's patched `fs` treats `.asar` archives as directories, so the in-app uninstall could not read `app.asar` and misjudged the install. The installer and its exit waiter now use Electron's unpatched `original-fs` and see `app.asar` and `_app.asar` as plain files.
- Add a safety guard: rollback, uninstall, and install never remove or replace `_app.asar` unless `app.asar` is positively readable as a stock T3 Code bundle. If it cannot be confirmed, they stop with an error instead of risking T3 Code's original app archive.

## [0.2.4] - 2026-12-03

- Fix missing HUD bar on idle and previously opened remote/linked chats by passively reading T3 Code's local IndexedDB thread cache (`t3code:connection-runtime`, strictly read-only), observing T3 Code's own thread snapshot HTTP responses (`/api/orchestration/threads/...`), and initializing remote thread state from incremental WebSocket events even without a prior snapshot.
- Add dynamic composer clearance so the above-composer HUD bar never overlaps the bottom line of chat messages, and anchor above attached composer banners (such as reconnecting or pending-action bars) without fighting T3 Code's layout.
- Fix Windows deferred install/rollback/uninstall exit waiter reliability using CIM `Win32_Process.Create` so T3 Code restarts cleanly after updates or uninstalls.

## [0.2.3] - 2026-12-03

- Add passive cross-device telemetry for remote and linked environments (LAN, Tailscale, VPS, Raspberry Pi, T3 Connect) by observing T3 Code's existing WebSocket stream with zero extra network requests and nothing to install on remote devices. Local threads keep SQLite and transcript files as primary; remote threads use T3's stream plus built-in heuristics and Settings cap overrides.
- Fix starting-menu bleed and top-of-screen bar flash when opening or switching chats by waiting for composer layout stabilization, clearing stale snapshots on thread changes, requiring a mounted composer in corner pill mode, and recognizing `/issues`, `/pull-requests`, `/usage`, `/workflows`, and `/linked/...` routes.
- Move the Manage section (Hide HUD / Uninstall ContextHUD) below **Star ContextHUD on GitHub** in Settings, and target update scroll cues directly to the Updates section so Updates and the Star button stay in view together.
- Bump `minPreloadVersion` to 3 so existing installs updating in-app prompt one clean restart to load the passive observer before T3 Code opens initial WebSockets.

## [0.2.2] - 2026-12-03

- Fix flickering Smart Cache hover tooltip on Windows by keeping tooltip text static across 1-second countdown ticks.
- Fix Settings layout corner grid order so positions match screen corners (`Top left`, `Top right`, `Bottom left`, `Bottom right`).
- Add a Manage section in Settings with **Hide HUD** (shrinks to an unobtrusive corner button to restore in one click) and **Uninstall ContextHUD** with inline confirmation that runs the clean zero-residue uninstall and restarts T3 Code.

## [0.2.1] - 2026-12-03

- Keep all ContextHUD state self-contained inside `~/.t3/contexthud` instead of creating a separate `~/.contexthud` home folder (bumped shim version to 2).
- Fix failed installs leaving staged runtime or backup files behind: nothing is written to `~/.t3/contexthud` until the `app.asar` swap succeeds or a deferred exit waiter is scheduled.
- Make `uninstall` (both immediate and deferred on Windows) completely remove `~/.t3/contexthud` — including backups, logs, settings, runtime, and saved CLI — and auto-clean temporary `contexthud.mjs` downloads after install.
- Clarify Windows deferred swap wording across README and CLI output as a temporary one-shot exit waiter.

## [0.2.0] - 2026-12-03

- Ship a single zero-dependency, unminified standalone CLI (`contexthud.mjs`) with every GitHub Release so users and AI agents can install ContextHUD with only Node.js 22.5+ (no `git`, `pnpm`, or local build required), automatically verifying SHA-256 checksums and saving a local CLI copy to `~/.contexthud/contexthud.mjs`.
- Extend the silent Windows deferred helper to `rollback` and `uninstall`, surface pending deferred swaps in `status` and `doctor`, and clarify deferred CLI output and README guidance for Windows and AI agents.
- Upgrade `vitest` to `4.1.12` (resolving all dev-dependency audit advisories) and configure `pnpm.supportedArchitectures` so source builds work cleanly on Windows ARM64 and Apple Silicon even under x64 pnpm.

## [0.1.3] - 2026-12-03

- Rename "Bar Settings" to "Settings" and add a custom token cap input (supporting shorthand like `180k` and `1.5M`) under Context Scale.
- Keep the Updates card fixed at the bottom right above the GitHub star button so clicking Check updates in place, and show a compact top scroll pill whenever an update is ready.
- Replace system emojis on update action buttons with crisp Lucide icons.
- Rebuild the "Star ContextHUD on GitHub" button with a WebGL2 prismatic specular rim that tracks cursor proximity, a clean Lucide star icon, and grounded copy.

## [0.1.2] - 2026-12-03

- Fix hot-reload boot race so an open Settings popover stays open across live updates and plays the StatusMark completion animation reliably.
- Automatically scroll Settings to the top when an update becomes available so the featured Updates card and action button appear immediately.
- Upgrade the "Star ContextHUD on GitHub" footer button with a rainbow gradient, cursor-reactive glowing edges, and a warmer personal note.

## [0.1.1] - 2026-12-03

- Fix live model and token telemetry for native Antigravity subagents by matching child transcripts to T3 Code SQLite rows.
- Add live in-place hot-reload to the one-click HUD updater so compatible updates apply immediately without restarting T3 Code.
- Redesign the in-HUD Updates card with animated StatusMark morphing icons, top-of-settings placement when an update is ready, and a cleaner full-width update button.

## [0.1.0] - 2026-12-03

- Initial release verified on T3 Code Desktop 0.1.13.
- Auto-compact aware context bar, Smart Cache warmth and timer, and live multi-provider subagents dock (Claude, Codex, Antigravity, OpenCode).
- Non-destructive Electron bootstrap shim with safe-mode `disable`/`enable`, `doctor`, `rollback`, `uninstall`, and read-only `inspect` CLI.
- GitHub Releases updater with SHA-256 verification, manual in-HUD update button, and Windows deferred install helper.
