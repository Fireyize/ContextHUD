import {
  DEFAULT_OVERLAY_SETTINGS,
  type OverlayCorner,
  type OverlaySettings,
  type T3TokensBridge,
} from "../shared/contract.js";
import type { ThreadSnapshot } from "../telemetry/types.js";
import { LUCIDE_ICONS, renderContextRing, renderProviderIcon } from "./icons.js";
import {
  buildOverlayViewModel,
  buildSmartCacheViewModel,
  type AgentRowViewModel,
} from "./model.js";
import { parseActiveThreadRoute } from "./route.js";
import { OVERLAY_CSS } from "./styles.js";

declare global {
  interface Window {
    __t3tokens?: T3TokensBridge;
    __t3tokensMounted?: boolean;
  }
}

const GITHUB_URL = "https://github.com/Fireyize/T3Tokens";
const COMPOSER_SELECTOR = '[data-slot="composer-host"], [data-chat-composer-form]';
const COMPOSER_EDITOR_SELECTOR =
  '.composer-tiptap [contenteditable="true"], [data-chat-composer-form] [contenteditable="true"], .composer-tiptap';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderBreakdownDetail(agent: AgentRowViewModel): string {
  const cellsHtml = agent.breakdownCells
    .map(
      (cell) => `
        <div class="detail-cell">
          <div class="detail-cell-label">${escapeHtml(cell.label)}</div>
          <div class="detail-cell-value mono">${escapeHtml(cell.value)}</div>
        </div>
      `,
    )
    .join("");

  return `
    <div class="agent-detail">
      <div class="detail-meta">
        <span>${escapeHtml(agent.model)}</span>
        <span>${escapeHtml(agent.sourceLabel)}</span>
      </div>
      ${cellsHtml ? `<div class="detail-grid">${cellsHtml}</div>` : `<div class="muted">No token breakdown yet</div>`}
    </div>
  `;
}

function renderAgentRow(agent: AgentRowViewModel, isExpanded: boolean): string {
  const chevron = isExpanded ? LUCIDE_ICONS.chevronDown : LUCIDE_ICONS.chevronRight;
  const barHtml =
    agent.contextPercent !== null
      ? `<div class="bar-track thin"><div class="bar-fill" data-severity="${agent.severity}" style="width:${agent.contextPercent}%"></div></div>`
      : "";
  const pulseHtml = agent.isActive ? `<span class="pulse-dot" title="Running"></span>` : "";

  return `
    <div class="agent-row">
      <button class="agent-row-btn" type="button" data-action="toggle-agent" data-agent-id="${escapeHtml(agent.id)}" aria-expanded="${isExpanded}">
        <div class="agent-top">
          <div class="agent-name" title="${escapeHtml(agent.title)}">
            ${pulseHtml}
            ${renderProviderIcon(agent.provider, 12)}
            <span class="agent-title-text">${escapeHtml(agent.title)}</span>
          </div>
          <div class="agent-right mono">
            <span>${escapeHtml(agent.contextLabel)}</span>
            <span class="muted">·</span>
            <span class="muted">${escapeHtml(agent.cumulativeLabel)}</span>
            <span class="muted">${chevron}</span>
          </div>
        </div>
        ${barHtml}
      </button>
      ${isExpanded ? renderBreakdownDetail(agent) : ""}
    </div>
  `;
}

function tryInsertCompactIntoComposer(): { readonly ok: boolean; readonly message: string } {
  const editor = document.querySelector<HTMLElement>(COMPOSER_EDITOR_SELECTOR);
  if (editor) {
    try {
      editor.focus();
      const currentText = (editor.textContent ?? "").trim();
      if (currentText === "/compact") {
        return { ok: true, message: "/compact is ready — press Enter to run." };
      }
      if (currentText.length === 0) {
        const inserted = document.execCommand("insertText", false, "/compact");
        if (inserted || (editor.textContent ?? "").includes("/compact")) {
          return { ok: true, message: "Inserted /compact — press Enter to run." };
        }
      } else {
        void navigator.clipboard?.writeText("/compact").catch(() => {});
        return {
          ok: false,
          message: "Composer isn't empty — copied /compact to clipboard instead.",
        };
      }
    } catch {
      // Fall through to clipboard fallback.
    }
  }

  void navigator.clipboard?.writeText("/compact").catch(() => {});
  return {
    ok: false,
    message: "Couldn't focus chat input — copied /compact to clipboard.",
  };
}

function mountOverlay(bridge: T3TokensBridge): void {
  if (window.__t3tokensMounted) return;
  window.__t3tokensMounted = true;

  const host = document.createElement("div");
  host.id = "t3tokens-overlay-host";
  const shadow = host.attachShadow({ mode: "open" });

  const styleEl = document.createElement("style");
  styleEl.textContent = OVERLAY_CSS;
  const container = document.createElement("div");
  shadow.append(styleEl, container);

  const attachHost = (): void => {
    if (document.body && !host.isConnected) {
      document.body.appendChild(host);
    }
  };

  let settings: OverlaySettings = DEFAULT_OVERLAY_SETTINGS;
  let snapshot: ThreadSnapshot | null = null;
  let activeThreadId: string | null = null;
  let settingsOpen = false;
  let completedOpen = false;
  let leadBreakdownOpen = false;
  const expandedAgents = new Set<string>();
  let compactNotice: { readonly kind: "ok" | "warn"; readonly text: string } | null = null;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  let anchorRaf: number | null = null;

  const clearInlineCoords = (): void => {
    host.style.top = "";
    host.style.right = "";
    host.style.bottom = "";
    host.style.left = "";
  };

  const applyAnchorPosition = (): void => {
    host.setAttribute("data-corner", settings.corner);
    if (settings.corner !== "composer-top" && settings.corner !== "composer-bar") {
      clearInlineCoords();
      return;
    }

    const composer = document.querySelector<HTMLElement>(COMPOSER_SELECTOR);
    if (!composer) {
      clearInlineCoords();
      return;
    }

    const rect = composer.getBoundingClientRect();
    if (rect.width < 140 || rect.height < 24 || rect.bottom <= 0) {
      clearInlineCoords();
      return;
    }

    const rightOffset = Math.max(12, Math.round(window.innerWidth - rect.right));
    if (settings.corner === "composer-bar" && !settings.expanded) {
      const bottomOffset = Math.max(10, Math.round(window.innerHeight - rect.bottom + 9));
      host.style.top = "auto";
      host.style.left = "auto";
      host.style.right = `${rightOffset + 54}px`;
      host.style.bottom = `${bottomOffset}px`;
      return;
    }

    const bottomOffset = Math.max(14, Math.round(window.innerHeight - rect.top + 8));
    host.style.top = "auto";
    host.style.left = "auto";
    host.style.right = `${rightOffset}px`;
    host.style.bottom = `${bottomOffset}px`;
  };

  const scheduleAnchor = (): void => {
    if (anchorRaf !== null) return;
    anchorRaf = window.requestAnimationFrame(() => {
      anchorRaf = null;
      applyAnchorPosition();
    });
  };

  const render = (): void => {
    attachHost();

    // Preserve scroll position across live telemetry updates.
    const existingBody = container.querySelector<HTMLElement>(".body");
    const prevScrollTop = existingBody?.scrollTop ?? 0;

    if (!settings.enabled) {
      container.innerHTML = "";
      applyAnchorPosition();
      return;
    }

    const vm = buildOverlayViewModel(snapshot, settings);

    if (!settings.expanded) {
      if (!vm.hasThread) {
        container.innerHTML = `
          <button class="pill" type="button" data-action="toggle-expand" title="Open T3Tokens">
            ${LUCIDE_ICONS.layers}
            <span class="muted">T3Tokens</span>
          </button>
        `;
        applyAnchorPosition();
        return;
      }

      const cachePart = vm.smartCache
        ? `<span class="pill-divider"></span>
           <span class="pill-cache" data-state="${vm.smartCache.state}" title="${escapeHtml(vm.smartCache.pillTitle)}">
             ${LUCIDE_ICONS.flame}
             <span class="mono" data-cache-pill-text>${escapeHtml(vm.smartCache.hitLabel.replace(" hit", "").replace(" last", ""))}</span>
           </span>`
        : "";

      const subPart =
        vm.activeSubagentCount > 0
          ? `<span class="pill-divider"></span>
             <span class="pill-sub" title="${vm.activeSubagentCount} running subagent(s)">
               <span class="pulse-dot"></span>
               <span class="mono">${vm.activeSubagentCount}</span>
             </span>`
          : "";

      container.innerHTML = `
        <button class="pill" type="button" data-action="toggle-expand" title="Lead context ${escapeHtml(vm.leadContextDetail)} · Total ${escapeHtml(vm.totalTokensLabel)}">
          ${renderProviderIcon(vm.provider, 13)}
          ${renderContextRing(vm.leadContextPercent, vm.leadSeverity)}
          <span class="pill-ctx mono">${escapeHtml(vm.leadContextLabel)}</span>
          ${cachePart}
          ${subPart}
        </button>
      `;
      applyAnchorPosition();
      return;
    }

    const placements: readonly { id: OverlayCorner; label: string }[] = [
      { id: "composer-top", label: "Above composer" },
      { id: "composer-bar", label: "Inside composer bar" },
      { id: "bottom-right", label: "Bottom right" },
      { id: "bottom-left", label: "Bottom left" },
      { id: "top-right", label: "Top right" },
      { id: "top-left", label: "Top left" },
    ];

    const customCaps: readonly { value: string; label: string }[] = [
      { value: "", label: "Auto-detect" },
      { value: "200000", label: "200k" },
      { value: "400000", label: "400k" },
      { value: "500000", label: "500k" },
      { value: "1000000", label: "1M" },
    ];

    const contentHtml = settingsOpen
      ? `
        <div class="settings-view">
          <div class="setting-row">
            <div>
              <div class="setting-label">Position</div>
              <div class="setting-hint">Falls back to bottom right if composer is hidden</div>
            </div>
            <select class="select-input" data-action="select-corner" aria-label="Overlay position">
              ${placements
                .map(
                  (p) =>
                    `<option value="${p.id}"${settings.corner === p.id ? " selected" : ""}>${p.label}</option>`,
                )
                .join("")}
            </select>
          </div>

          <div class="setting-row">
            <div>
              <div class="setting-label">Auto-compact window</div>
              <div class="setting-hint">Scale bar to configured auto-compact cap</div>
            </div>
            <button class="chip-btn" type="button" data-action="toggle-autocompact" aria-pressed="${settings.useAutoCompactWindow}">
              ${settings.useAutoCompactWindow ? "On" : "Off"}
            </button>
          </div>

          <div class="setting-row">
            <div>
              <div class="setting-label">Custom context cap</div>
              <div class="setting-hint">Override detected window for this overlay</div>
            </div>
            <select class="select-input" data-action="select-cap" aria-label="Custom context cap">
              ${customCaps
                .map(
                  (c) =>
                    `<option value="${c.value}"${String(settings.customAutoCompactTokens ?? "") === c.value ? " selected" : ""}>${c.label}</option>`,
                )
                .join("")}
            </select>
          </div>

          <div class="setting-row">
            <div>
              <div class="setting-label">Alert thresholds</div>
              <div class="setting-hint">Warn / critical ring colors</div>
            </div>
            <div class="chip-group">
              <button class="chip-btn" type="button" data-action="set-thresholds" data-warn="0.6" data-crit="0.8" aria-pressed="${settings.warnThreshold === 0.6}">60/80</button>
              <button class="chip-btn" type="button" data-action="set-thresholds" data-warn="0.7" data-crit="0.85" aria-pressed="${settings.warnThreshold === 0.7}">70/85</button>
              <button class="chip-btn" type="button" data-action="set-thresholds" data-warn="0.8" data-crit="0.92" aria-pressed="${settings.warnThreshold === 0.8}">80/92</button>
            </div>
          </div>

          <a class="github-btn" href="${GITHUB_URL}" target="_blank" rel="noreferrer">
            ${LUCIDE_ICONS.star}
            <span>Star T3Tokens on GitHub</span>
          </a>
        </div>
      `
      : !vm.hasThread
        ? `<div class="empty">Open a T3 Code thread to inspect live context occupancy, Smart Cache, and subagent tokens.</div>`
        : `
          <div class="lead-section">
            <div class="lead-top">
              <div class="lead-pct-group">
                <span class="lead-pct mono">${escapeHtml(vm.leadContextLabel)}</span>
                <span class="lead-ratio mono">${escapeHtml(vm.leadContextDetail)}</span>
              </div>
              <button class="compact-btn" type="button" data-action="compact" title="Insert /compact into the composer">
                ${LUCIDE_ICONS.minimize}
                <span>Compact</span>
              </button>
            </div>
            ${
              vm.leadContextPercent !== null
                ? `<div class="bar-track"><div class="bar-fill" data-severity="${vm.leadSeverity}" style="width:${vm.leadContextPercent}%"></div></div>`
                : ""
            }
            ${
              vm.leadAutoCompactNote
                ? `<div class="cap-note"><span>${escapeHtml(vm.leadAutoCompactNote)}</span><span>100% = compact trigger</span></div>`
                : ""
            }
            ${
              compactNotice
                ? `<div class="notice" data-kind="${compactNotice.kind}">${LUCIDE_ICONS.alert}<span>${escapeHtml(compactNotice.text)}</span></div>`
                : ""
            }
            <div class="metrics-pair">
              <button class="metric-tile clickable" type="button" data-action="toggle-lead-breakdown" aria-expanded="${leadBreakdownOpen}" title="Click for token breakdown">
                <div class="tile-kicker">
                  <span class="tile-kicker-left">${LUCIDE_ICONS.layers}<span>Thread total</span></span>
                  <span>${leadBreakdownOpen ? LUCIDE_ICONS.chevronDown : LUCIDE_ICONS.chevronRight}</span>
                </div>
                <div class="tile-main mono">${escapeHtml(vm.totalTokensLabel)}</div>
                <div class="tile-sub">${escapeHtml(vm.agentsBadge)}</div>
              </button>
              <div class="metric-tile" title="${escapeHtml(vm.smartCache?.pillTitle ?? "Smart Cache waits for the first turn")}">
                <div class="tile-kicker">
                  <span class="tile-kicker-left cache-accent" data-state="${vm.smartCache?.state ?? "unknown"}">${LUCIDE_ICONS.flame}<span>Smart Cache</span></span>
                  <span>${escapeHtml(vm.smartCache?.badgeLabel ?? "—")}</span>
                </div>
                <div class="tile-main mono">${escapeHtml(vm.smartCache?.hitLabel ?? "—")}</div>
                <div class="tile-sub" data-cache-status>${escapeHtml(vm.smartCache?.statusLabel ?? "Waiting for turn")}</div>
              </div>
            </div>
            ${leadBreakdownOpen && vm.parent ? renderBreakdownDetail(vm.parent) : ""}
          </div>

          <div class="body">
            ${
              vm.runningSubagents.length > 0
                ? `<div class="section-header"><span>Running subagents</span><span class="mono">${vm.runningSubagents.length}</span></div>
                   ${vm.runningSubagents.map((s) => renderAgentRow(s, expandedAgents.has(s.id))).join("")}`
                : ""
            }
            ${
              vm.completedSubagents.length > 0
                ? `<button class="accordion-btn" type="button" data-action="toggle-completed" aria-expanded="${completedOpen}">
                     <span class="accordion-left">
                       ${completedOpen ? LUCIDE_ICONS.chevronDown : LUCIDE_ICONS.chevronRight}
                       <span>Completed subagents</span>
                     </span>
                     <span class="mono">${vm.completedSubagents.length}</span>
                   </button>
                   ${
                     completedOpen
                       ? vm.completedSubagents
                           .map((s) => renderAgentRow(s, expandedAgents.has(s.id)))
                           .join("")
                       : ""
                   }`
                : ""
            }
            ${
              vm.runningSubagents.length === 0 && vm.completedSubagents.length === 0
                ? `<div class="empty">No subagents spawned in this thread yet.</div>`
                : ""
            }
          </div>
        `;

    container.innerHTML = `
      <div class="panel" role="region" aria-label="T3Tokens telemetry">
        <div class="header">
          ${vm.provider ? renderProviderIcon(vm.provider, 14) : LUCIDE_ICONS.layers}
          <div class="title-wrap">
            <div class="title" title="${escapeHtml(vm.title)}">${escapeHtml(settingsOpen ? "T3Tokens Settings" : vm.title)}</div>
          </div>
          <button class="icon-btn" type="button" data-action="toggle-settings" aria-pressed="${settingsOpen}" title="Settings">${LUCIDE_ICONS.settings}</button>
          <button class="icon-btn" type="button" data-action="toggle-expand" title="Collapse">${LUCIDE_ICONS.close}</button>
        </div>
        ${contentHtml}
        <div class="footer">
          <span>T3Tokens v${escapeHtml(bridge.version)}</span>
          <span>Local telemetry</span>
        </div>
      </div>
    `;

    const nextBody = container.querySelector<HTMLElement>(".body");
    if (nextBody && prevScrollTop > 0) {
      nextBody.scrollTop = prevScrollTop;
    }

    applyAnchorPosition();
  };

  // Smooth 1-second tick for Smart Cache countdown without rebuilding the DOM or touching scroll.
  const tickSmartCache = (): void => {
    if (!snapshot?.smartCache || !settings.enabled) return;
    const sc = buildSmartCacheViewModel(snapshot.smartCache, Date.now());
    if (!sc) return;
    const statusEl = container.querySelector<HTMLElement>("[data-cache-status]");
    if (statusEl && statusEl.textContent !== sc.statusLabel) {
      statusEl.textContent = sc.statusLabel;
    }
    const accentEl = container.querySelector<HTMLElement>(".cache-accent");
    if (accentEl) accentEl.setAttribute("data-state", sc.state);
    const pillCacheEl = container.querySelector<HTMLElement>(".pill-cache");
    if (pillCacheEl) {
      pillCacheEl.setAttribute("data-state", sc.state);
      pillCacheEl.title = sc.pillTitle;
    }
  };
  window.setInterval(tickSmartCache, 1000);

  container.addEventListener("click", (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-action]");
    if (!target) return;
    const action = target.dataset["action"];

    if (action === "toggle-expand") {
      settings = { ...settings, expanded: !settings.expanded };
      if (!settings.expanded) settingsOpen = false;
      render();
      void bridge.setSettings({ expanded: settings.expanded }).then((next) => {
        settings = next;
        render();
      });
    } else if (action === "toggle-settings") {
      settingsOpen = !settingsOpen;
      render();
    } else if (action === "toggle-completed") {
      completedOpen = !completedOpen;
      render();
    } else if (action === "toggle-lead-breakdown") {
      leadBreakdownOpen = !leadBreakdownOpen;
      render();
    } else if (action === "toggle-agent") {
      const id = target.dataset["agentId"];
      if (id) {
        if (expandedAgents.has(id)) expandedAgents.delete(id);
        else expandedAgents.add(id);
        render();
      }
    } else if (action === "compact") {
      const result = tryInsertCompactIntoComposer();
      compactNotice = { kind: result.ok ? "ok" : "warn", text: result.message };
      if (noticeTimer) clearTimeout(noticeTimer);
      noticeTimer = setTimeout(() => {
        compactNotice = null;
        render();
      }, 4000);
      render();
    } else if (action === "toggle-autocompact") {
      const useAutoCompactWindow = !settings.useAutoCompactWindow;
      settings = { ...settings, useAutoCompactWindow };
      render();
      void bridge.setSettings({ useAutoCompactWindow }).then((next) => {
        settings = next;
        render();
      });
    } else if (action === "set-thresholds") {
      const warn = Number(target.dataset["warn"]);
      const crit = Number(target.dataset["crit"]);
      if (Number.isFinite(warn) && Number.isFinite(crit)) {
        void bridge
          .setSettings({ warnThreshold: warn, criticalThreshold: crit })
          .then((next) => {
            settings = next;
            render();
          });
      }
    }
  });

  container.addEventListener("change", (event) => {
    const target = event.target as HTMLSelectElement | null;
    if (!target) return;
    const action = target.dataset["action"];

    if (action === "select-corner") {
      const corner = target.value as OverlayCorner;
      settings = { ...settings, corner };
      render();
      void bridge.setSettings({ corner }).then((next) => {
        settings = next;
        render();
      });
    } else if (action === "select-cap") {
      const raw = target.value.trim();
      const customAutoCompactTokens = raw.length > 0 ? Number.parseInt(raw, 10) : null;
      settings = { ...settings, customAutoCompactTokens };
      render();
      void bridge.setSettings({ customAutoCompactTokens }).then((next) => {
        settings = next;
        render();
      });
    }
  });

  const syncRoute = (): void => {
    const parsed = parseActiveThreadRoute(window.location);
    const nextThreadId = parsed?.threadId ?? null;
    if (nextThreadId === activeThreadId) return;
    activeThreadId = nextThreadId;
    expandedAgents.clear();
    completedOpen = false;
    leadBreakdownOpen = false;
    compactNotice = null;

    if (!nextThreadId) {
      snapshot = null;
      void bridge.unsubscribe();
      render();
      return;
    }

    void bridge.subscribe(nextThreadId).then((initial) => {
      if (activeThreadId !== nextThreadId) return;
      snapshot = initial;
      render();
    });
  };

  bridge.onSnapshotUpdate((event) => {
    if (event.threadId !== activeThreadId) return;
    snapshot = event.snapshot;
    if (!settingsOpen) {
      render();
    }
  });

  const wrapHistory = (method: "pushState" | "replaceState"): void => {
    const original = history[method].bind(history);
    history[method] = (...args: Parameters<History["pushState"]>) => {
      original(...args);
      syncRoute();
      scheduleAnchor();
    };
  };
  wrapHistory("pushState");
  wrapHistory("replaceState");
  window.addEventListener("hashchange", () => {
    syncRoute();
    scheduleAnchor();
  });
  window.addEventListener("popstate", () => {
    syncRoute();
    scheduleAnchor();
  });
  window.addEventListener("resize", scheduleAnchor);

  // Track composer appearance/resizing without mutating T3 Code's DOM.
  if (typeof MutationObserver !== "undefined" && document.body) {
    const mo = new MutationObserver(() => {
      if (settings.corner === "composer-top" || settings.corner === "composer-bar") {
        scheduleAnchor();
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }

  void bridge
    .getSettings()
    .then((loaded) => {
      settings = loaded;
      render();
      syncRoute();
    })
    .catch(() => {
      render();
      syncRoute();
    });
}

function init(): void {
  if (typeof window === "undefined") return;
  const bridge = window.__t3tokens;
  if (!bridge) return;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => mountOverlay(bridge), { once: true });
  } else {
    mountOverlay(bridge);
  }
}

init();
