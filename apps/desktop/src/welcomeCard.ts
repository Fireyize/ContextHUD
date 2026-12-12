import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import logoUrl from "../src-tauri/icons/128x128@2x.png";
import trayIconUrl from "../src-tauri/icons/tray.png";
import { CONTEXTHUD_VERSION, EVENT_TRAY_STATE, type TrayMenuState } from "./contract.js";
import { escapeHtml } from "./hudShared.js";
import { LUCIDE_ICONS } from "./icons.js";

function isMacPlatform(): boolean {
  return /mac/i.test(navigator.userAgent);
}

function isWindowsPlatform(): boolean {
  return /win/i.test(navigator.userAgent);
}

function formatLocalClock(): string {
  const now = new Date();
  const hours = now.getHours().toString().padStart(2, "0");
  const minutes = now.getMinutes().toString().padStart(2, "0");
  return `${hours}:${minutes}`;
}

function renderTaskbarPreview(isMac: boolean): string {
  const clock = formatLocalClock();
  if (isMac) {
    return `
      <div class="welcome-taskbar-preview" aria-hidden="true">
        <span class="welcome-taskbar-hint">Menu bar</span>
        <div class="welcome-taskbar-pill">
          <span class="welcome-tray-highlight">
            <img class="welcome-tray-mini-icon" src="${trayIconUrl}" alt="" width="16" height="16" />
          </span>
          <span class="welcome-taskbar-clock num">${escapeHtml(clock)}</span>
        </div>
      </div>
    `;
  }

  return `
    <div class="welcome-taskbar-preview" aria-hidden="true">
      <span class="welcome-taskbar-hint">System tray</span>
      <div class="welcome-taskbar-pill">
        <span class="welcome-taskbar-chevron">
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"/></svg>
        </span>
        <span class="welcome-tray-highlight">
          <img class="welcome-tray-mini-icon" src="${trayIconUrl}" alt="" width="16" height="16" />
          <span class="welcome-tray-live-dot"></span>
        </span>
        <span class="welcome-taskbar-dots">
          <span></span><span></span>
        </span>
        <span class="welcome-taskbar-clock num">${escapeHtml(clock)}</span>
      </div>
    </div>
  `;
}

function renderWelcomeCard(state: TrayMenuState, progressSettled: boolean): string {
  const isMac = isMacPlatform();
  const isWin = isWindowsPlatform();
  const trayTitle = isMac ? "Running in your menu bar" : "Running in your system tray";
  const trayCopy = isMac
    ? "Click the ContextHUD icon in the top-right corner anytime to pause, check for updates, or quit."
    : "Right-click or click the icon in the bottom-right corner anytime to pause, check for updates, or quit.";
  const startupLabel = isWin ? "Launch at Windows startup" : "Launch at startup";

  return `
    <div class="welcome-card" role="dialog" aria-labelledby="welcome-title">
      <div class="welcome-topbar" data-tauri-drag-region>
        <span class="welcome-ver num" data-tauri-drag-region>v${escapeHtml(state.version)}</span>
        <button class="welcome-close" type="button" data-action="close" aria-label="Close">
          ${LUCIDE_ICONS.close}
        </button>
      </div>

      <div class="welcome-hero" data-tauri-drag-region>
        <div class="welcome-emblem-wrap" data-tauri-drag-region>
          <div class="welcome-emblem-glow" aria-hidden="true"></div>
          <img class="welcome-emblem" src="${logoUrl}" alt="ContextHUD" width="56" height="56" draggable="false" />
          <span class="welcome-check-badge ${progressSettled ? "is-settled" : ""}" aria-hidden="true">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
              <path class="welcome-check-stroke" d="M5 12.5 10 17.5 19 7.5" />
            </svg>
          </span>
        </div>

        <h1 class="welcome-title" id="welcome-title" data-tauri-drag-region>ContextHUD installed</h1>
        <p class="welcome-subtitle" data-tauri-drag-region>
          Attaches automatically whenever T3 Code is open.
        </p>

        <div class="welcome-progress" aria-hidden="true">
          <div class="welcome-progress-meta">
            <span class="welcome-progress-status">
              <span class="welcome-progress-dot"></span>
              Ready
            </span>
            <span class="welcome-progress-pct num">100%</span>
          </div>
          <div class="bar-track welcome-bar-track" data-severity="normal">
            <div class="bar-fill welcome-bar-fill ${progressSettled ? "is-complete" : ""}" data-severity="normal"></div>
          </div>
        </div>
      </div>

      <div class="welcome-tray-card">
        <div class="welcome-tray-copy">
          <div class="welcome-tray-title">${trayTitle}</div>
          <div class="welcome-tray-desc">${trayCopy}</div>
        </div>
        ${renderTaskbarPreview(isMac)}
      </div>

      <button
        class="welcome-toggle-row"
        type="button"
        role="switch"
        aria-checked="${state.autostartEnabled}"
        data-action="toggle-autostart"
      >
        <span class="welcome-toggle-icon" aria-hidden="true">${LUCIDE_ICONS.rocket}</span>
        <span class="welcome-toggle-copy">
          <span class="welcome-toggle-label">${startupLabel}</span>
          <span class="welcome-toggle-sub">Start quietly in the tray when you sign in</span>
        </span>
        <span class="welcome-switch" data-checked="${state.autostartEnabled}" aria-hidden="true">
          <span class="welcome-switch-thumb"></span>
        </span>
      </button>

      <div class="welcome-actions">
        <button class="welcome-done-btn" type="button" data-action="close">Done</button>
      </div>
    </div>
  `;
}

export async function mountWelcomeCard(container: HTMLElement): Promise<void> {
  const frame = document.createElement("div");
  frame.className = "welcome-frame";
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

  let progressSettled = false;
  let revealed = false;

  const updateAutostartDom = (): void => {
    const row = frame.querySelector<HTMLElement>('[data-action="toggle-autostart"]');
    const sw = frame.querySelector<HTMLElement>(".welcome-switch");
    if (row) {
      row.setAttribute("aria-checked", String(state.autostartEnabled));
    }
    if (sw) {
      sw.dataset["checked"] = String(state.autostartEnabled);
    }
  };

  const revealOnce = (): void => {
    if (revealed) return;
    revealed = true;
    const card = frame.querySelector<HTMLElement>(".welcome-card");
    const width = card ? Math.ceil(card.offsetWidth) + 32 : 432;
    const height = card ? Math.ceil(card.offsetHeight) + 32 : 468;
    void invoke("show_welcome_card", {
      logicalWidth: width,
      logicalHeight: height,
    }).catch(() => {});
  };

  const closeCard = (): void => {
    void invoke("close_welcome_card").catch(() => {});
  };

  frame.addEventListener("click", (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-action]");
    if (!target) return;
    const action = target.dataset["action"];
    if (action === "close") {
      closeCard();
    } else if (action === "toggle-autostart") {
      state = { ...state, autostartEnabled: !state.autostartEnabled };
      updateAutostartDom();
      void invoke<TrayMenuState>("toggle_autostart")
        .then((next) => {
          state = next;
          updateAutostartDom();
        })
        .catch(() => {});
    }
  });

  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeCard();
    }
  });

  await listen<TrayMenuState>(EVENT_TRAY_STATE, (event) => {
    state = event.payload;
    updateAutostartDom();
  });

  state = await invoke<TrayMenuState>("get_tray_state").catch(() => state);
  frame.innerHTML = renderWelcomeCard(state, progressSettled);

  window.requestAnimationFrame(() => {
    revealOnce();
    window.requestAnimationFrame(() => {
      progressSettled = true;
      frame.querySelector(".welcome-bar-fill")?.classList.add("is-complete");
      frame.querySelector(".welcome-check-badge")?.classList.add("is-settled");
    });
  });
}
