import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  CONTEXTHUD_VERSION,
  EVENT_TRAY_STATE,
  EVENT_UPDATE_STATUS,
  GITHUB_URL,
  type TrayMenuState,
  type UpdateStatus,
} from "./contract.js";
import { escapeHtml, updateProgressLabel } from "./hudShared.js";
import { LUCIDE_ICONS } from "./icons.js";

function statusVisual(state: TrayMenuState): {
  readonly tone: "attached" | "paused" | "sleeping" | "checking" | "update" | "permission";
  readonly subtitle: string;
} {
  if (state.updateStatus.phase === "checking") {
    return { tone: "checking", subtitle: "Checking for updates…" };
  }
  const progressLabel = updateProgressLabel(state.updateStatus);
  if (progressLabel) {
    return { tone: "update", subtitle: `Updating · ${progressLabel}` };
  }
  if (state.paused) {
    return { tone: "paused", subtitle: "Overlay paused" };
  }
  if (!state.accessibilityTrusted) {
    return { tone: "permission", subtitle: "Accessibility needed" };
  }
  if (
    (state.updateStatus.phase === "available" || state.updateStatus.phase === "staged") &&
    state.updateStatus.latestVersion
  ) {
    return {
      tone: "update",
      subtitle: `Update v${state.updateStatus.latestVersion} available`,
    };
  }
  if (state.attached) {
    return { tone: "attached", subtitle: "Attached to T3 Code" };
  }
  return { tone: "sleeping", subtitle: "Sleeping · waiting for T3 Code" };
}

function renderUpdateRow(status: UpdateStatus): string {
  const phase = status.phase;
  if (phase === "checking") {
    return `
      <button class="tray-item" type="button" data-action="check-updates" data-tone="checking" disabled>
        <span class="tray-item-icon is-spinning">${LUCIDE_ICONS.refreshMd}</span>
        <span class="tray-item-copy">
          <span class="tray-item-label">Checking for updates…</span>
          <span class="tray-item-sub">Contacting GitHub Releases</span>
        </span>
      </button>
    `;
  }
  const progressLabel = updateProgressLabel(status);
  if (progressLabel) {
    const target = status.latestVersion ? ` to v${escapeHtml(status.latestVersion)}` : "";
    return `
      <button class="tray-item" type="button" data-tone="checking" disabled>
        <span class="tray-item-icon is-spinning">${LUCIDE_ICONS.refreshMd}</span>
        <span class="tray-item-copy">
          <span class="tray-item-label">${escapeHtml(progressLabel)}</span>
          <span class="tray-item-sub">Updating${target}</span>
        </span>
      </button>
    `;
  }
  if ((phase === "available" || phase === "staged") && status.latestVersion) {
    return `
      <button class="tray-item" type="button" data-action="install-update" data-tone="ok">
        <span class="tray-item-icon">${LUCIDE_ICONS.downloadMd}</span>
        <span class="tray-item-copy">
          <span class="tray-item-label">Update to v${escapeHtml(status.latestVersion)}</span>
          <span class="tray-item-sub">Installs and restarts ContextHUD</span>
        </span>
        <span class="tray-pill-badge num">v${escapeHtml(status.latestVersion)}</span>
      </button>
    `;
  }
  if (phase === "up_to_date") {
    return `
      <button class="tray-item" type="button" data-action="check-updates" data-tone="ok">
        <span class="tray-item-icon">${LUCIDE_ICONS.checkCircle}</span>
        <span class="tray-item-copy">
          <span class="tray-item-label">Up to date</span>
          <span class="tray-item-sub">v${escapeHtml(status.currentVersion)} · click to recheck</span>
        </span>
      </button>
    `;
  }
  if (phase === "error") {
    const errText = status.error || "Unable to reach GitHub";
    const releaseRow = status.releaseUrl
      ? `
      <button class="tray-item" type="button" data-action="open-release" data-url="${escapeHtml(status.releaseUrl)}">
        <span class="tray-item-icon">${LUCIDE_ICONS.downloadMd}</span>
        <span class="tray-item-copy">
          <span class="tray-item-label">Open release page</span>
          <span class="tray-item-sub">Download the installer manually</span>
        </span>
      </button>
    `
      : "";
    return `
      <button class="tray-item" type="button" data-action="check-updates" data-tone="err">
        <span class="tray-item-icon">${LUCIDE_ICONS.alertCircle}</span>
        <span class="tray-item-copy">
          <span class="tray-item-label">Check for Updates</span>
          <span class="tray-item-sub" title="${escapeHtml(errText)}">${escapeHtml(errText)}</span>
        </span>
      </button>
      ${releaseRow}
    `;
  }
  return `
    <button class="tray-item" type="button" data-action="check-updates">
      <span class="tray-item-icon">${LUCIDE_ICONS.refreshMd}</span>
      <span class="tray-item-copy">
        <span class="tray-item-label">Check for Updates</span>
      </span>
    </button>
  `;
}

function renderAccessibilityRow(accessibilityTrusted: boolean): string {
  if (accessibilityTrusted) {
    return "";
  }
  return `
    <button class="tray-item" type="button" role="menuitem" data-action="open-accessibility" data-tone="err">
      <span class="tray-item-icon">${LUCIDE_ICONS.shieldAlert}</span>
      <span class="tray-item-copy">
        <span class="tray-item-label">Enable Accessibility</span>
        <span class="tray-item-sub">Open System Settings to attach</span>
      </span>
    </button>
  `;
}

function renderTrayCard(state: TrayMenuState): string {
  const status = statusVisual(state);
  const pauseIcon = state.paused ? LUCIDE_ICONS.play : LUCIDE_ICONS.pause;
  const pauseLabel = state.paused ? "Resume Overlay" : "Pause Overlay";

  return `
    <div class="tray-card" role="menu" aria-label="ContextHUD menu">
      <div class="tray-header">
        <span class="tray-status-dot" data-tone="${status.tone}" aria-hidden="true"></span>
        <div class="tray-header-copy">
          <div class="tray-header-top">
            <span class="tray-brand">ContextHUD</span>
            <span class="tray-version num">v${escapeHtml(state.version)}</span>
          </div>
          <div class="tray-subtitle">${escapeHtml(status.subtitle)}</div>
        </div>
      </div>

      <div class="tray-divider"></div>

      <div class="tray-section">
        ${renderAccessibilityRow(state.accessibilityTrusted)}
        <button class="tray-item" type="button" role="menuitem" data-action="toggle-pause" data-paused="${state.paused}">
          <span class="tray-item-icon">${pauseIcon}</span>
          <span class="tray-item-copy">
            <span class="tray-item-label">${pauseLabel}</span>
          </span>
        </button>

        <button class="tray-item tray-item-check" type="button" role="menuitemcheckbox" aria-checked="${state.autostartEnabled}" data-action="toggle-autostart">
          <span class="tray-item-icon">${LUCIDE_ICONS.rocket}</span>
          <span class="tray-item-copy">
            <span class="tray-item-label">Launch at Startup</span>
          </span>
          <span class="tray-checkbox" data-checked="${state.autostartEnabled}" aria-hidden="true">
            <span class="tray-checkbox-mark">${LUCIDE_ICONS.checkboxCheck}</span>
          </span>
        </button>

        ${renderUpdateRow(state.updateStatus)}
      </div>

      <div class="tray-divider"></div>

      <div class="tray-section">
        <button class="tray-item tray-item-danger" type="button" role="menuitem" data-action="quit">
          <span class="tray-item-icon">${LUCIDE_ICONS.power}</span>
          <span class="tray-item-copy">
            <span class="tray-item-label">Quit ContextHUD</span>
          </span>
        </button>
      </div>
    </div>
  `;
}

export async function mountTrayMenu(container: HTMLElement): Promise<void> {
  const frame = document.createElement("div");
  frame.className = "tray-frame";
  container.replaceChildren(frame);

  let state: TrayMenuState = {
    attached: false,
    paused: false,
    autostartEnabled: false,
    accessibilityTrusted: true,
    version: CONTEXTHUD_VERSION,
    updateStatus: {
      phase: "idle",
      currentVersion: CONTEXTHUD_VERSION,
      latestVersion: null,
      releaseUrl: null,
      notes: null,
      checkedAt: null,
      error: null,
      minShimVersion: null,
      progress: null,
    },
  };

  let lastW = 0;
  let lastH = 0;

  const syncSize = (): void => {
    const card = frame.querySelector<HTMLElement>(".tray-card");
    if (!card) return;
    const width = Math.max(220, Math.ceil(card.offsetWidth) + 2);
    const height = Math.max(160, Math.ceil(card.offsetHeight) + 2);
    if (Math.abs(width - lastW) < 1 && Math.abs(height - lastH) < 1) return;
    lastW = width;
    lastH = height;
    void invoke("set_tray_menu_size", {
      logicalWidth: width,
      logicalHeight: height,
    }).catch(() => {});
  };

  const render = (): void => {
    frame.innerHTML = renderTrayCard(state);
    window.requestAnimationFrame(syncSize);
  };

  frame.addEventListener("click", (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-action]");
    if (!target) return;
    const action = target.dataset["action"];

    if (action === "toggle-pause") {
      state = { ...state, paused: !state.paused };
      render();
      void invoke<TrayMenuState>("toggle_pause")
        .then((next) => {
          state = next;
          render();
        })
        .catch(() => {});
    } else if (action === "toggle-autostart") {
      // Toggle optimistically in place and keep the tray popup open.
      state = { ...state, autostartEnabled: !state.autostartEnabled };
      render();
      void invoke<TrayMenuState>("toggle_autostart")
        .then((next) => {
          state = next;
          render();
        })
        .catch(() => {});
    } else if (action === "check-updates") {
      if (state.updateStatus.phase === "checking") return;
      state = {
        ...state,
        updateStatus: {
          ...state.updateStatus,
          phase: "checking",
          error: null,
        },
      };
      render();
      void invoke<UpdateStatus>("check_for_updates")
        .then((next) => {
          state = { ...state, updateStatus: next };
          render();
        })
        .catch(() => {});
    } else if (action === "install-update") {
      state = {
        ...state,
        updateStatus: { ...state.updateStatus, phase: "downloading", progress: null, error: null },
      };
      render();
      void invoke<UpdateStatus>("install_update")
        .then((next) => {
          state = { ...state, updateStatus: next };
          render();
        })
        .catch(() => {});
    } else if (action === "open-release") {
      const url = target.dataset["url"] ?? `${GITHUB_URL}/releases/latest`;
      void invoke("open_external_url", { url }).catch(() => {});
      void invoke("hide_tray_menu").catch(() => {});
    } else if (action === "open-accessibility") {
      void invoke("open_accessibility_settings").catch(() => {});
      void invoke("hide_tray_menu").catch(() => {});
    } else if (action === "quit") {
      void invoke("quit_app").catch(() => {});
    }
  });

  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      void invoke("hide_tray_menu").catch(() => {});
    }
  });

  await listen<TrayMenuState>(EVENT_TRAY_STATE, (event) => {
    state = event.payload;
    render();
  });

  await listen<UpdateStatus>(EVENT_UPDATE_STATUS, (event) => {
    state = { ...state, updateStatus: event.payload };
    render();
  });

  const initial = await invoke<TrayMenuState>("get_tray_state").catch(() => state);
  state = initial;
  render();
}
