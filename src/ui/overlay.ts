import {
  DEFAULT_OVERLAY_SETTINGS,
  type OverlayCorner,
  type OverlaySettings,
  type T3TokensBridge,
} from "../shared/contract.js";
import type { ThreadSnapshot } from "../telemetry/types.js";
import { buildOverlayViewModel, type AgentRowViewModel } from "./model.js";
import { parseActiveThreadRoute } from "./route.js";
import { OVERLAY_CSS } from "./styles.js";

declare global {
  interface Window {
    __t3tokens?: T3TokensBridge;
    __t3tokensMounted?: boolean;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderAgentCard(agent: AgentRowViewModel): string {
  const barHtml =
    agent.contextPercent !== null
      ? `<div class="bar-track"><div class="bar-fill" data-severity="${agent.severity}" style="width:${agent.contextPercent}%"></div></div>`
      : "";
  const breakdownHtml = agent.breakdownLabel
    ? `<div class="breakdown mono">${escapeHtml(agent.breakdownLabel)}</div>`
    : "";

  return `
    <div class="agent-card">
      <div class="agent-top">
        <div class="agent-name" title="${escapeHtml(agent.title)}">
          <span class="dot" data-severity="${agent.severity}"></span>
          <span>${escapeHtml(agent.title)}</span>
        </div>
        <span class="badge">${escapeHtml(agent.status)}</span>
      </div>
      <div class="agent-metrics">
        <span class="muted">${escapeHtml(agent.model)} · ${escapeHtml(agent.sourceLabel)}</span>
        <span class="mono">Ctx ${escapeHtml(agent.contextLabel)} · Total ${escapeHtml(agent.cumulativeLabel)}</span>
      </div>
      ${barHtml}
      ${breakdownHtml}
    </div>
  `;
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

  const render = (): void => {
    attachHost();
    host.setAttribute("data-corner", settings.corner);

    if (!settings.enabled) {
      container.innerHTML = "";
      return;
    }

    const vm = buildOverlayViewModel(snapshot, settings);

    if (!settings.expanded) {
      const label = vm.hasThread
        ? `<span>Ctx <strong class="mono">${escapeHtml(vm.leadContextLabel)}</strong></span>
           <span class="sep">·</span>
           <span>Total <strong class="mono">${escapeHtml(vm.totalTokensLabel)}</strong></span>
           <span class="sep">·</span>
           <span class="muted">${escapeHtml(vm.agentsBadge)}</span>`
        : `<span class="muted">T3Tokens · idle</span>`;

      container.innerHTML = `
        <button class="pill" type="button" data-action="toggle-expand" title="Open T3Tokens panel">
          <span class="dot" data-severity="${vm.leadSeverity}"></span>
          ${label}
        </button>
      `;
      return;
    }

    const corners: readonly { id: OverlayCorner; label: string }[] = [
      { id: "top-left", label: "TL" },
      { id: "top-right", label: "TR" },
      { id: "bottom-left", label: "BL" },
      { id: "bottom-right", label: "BR" },
    ];

    const settingsDrawer = settingsOpen
      ? `
        <div class="settings">
          <div class="setting-row">
            <span>Corner</span>
            <div class="corner-group">
              ${corners
                .map(
                  (c) =>
                    `<button class="chip-btn" type="button" data-action="set-corner" data-corner="${c.id}" aria-pressed="${settings.corner === c.id}">${c.label}</button>`,
                )
                .join("")}
            </div>
          </div>
          <div class="setting-row">
            <span>Warn / Critical</span>
            <div class="corner-group">
              <button class="chip-btn" type="button" data-action="set-thresholds" data-warn="0.6" data-crit="0.8" aria-pressed="${settings.warnThreshold === 0.6}">60/80%</button>
              <button class="chip-btn" type="button" data-action="set-thresholds" data-warn="0.7" data-crit="0.85" aria-pressed="${settings.warnThreshold === 0.7}">70/85%</button>
              <button class="chip-btn" type="button" data-action="set-thresholds" data-warn="0.8" data-crit="0.92" aria-pressed="${settings.warnThreshold === 0.8}">80/92%</button>
            </div>
          </div>
          <div class="setting-row">
            <span>Cache breakdown</span>
            <button class="chip-btn" type="button" data-action="toggle-breakdown" aria-pressed="${settings.showCacheBreakdown}">
              ${settings.showCacheBreakdown ? "Shown" : "Hidden"}
            </button>
          </div>
        </div>
      `
      : "";

    const bodyHtml = !vm.hasThread
      ? `<div class="empty">Open a T3 Code thread to see live context occupancy and cumulative usage.</div>`
      : `
        <div class="summary-grid">
          <div class="stat">
            <div class="stat-label">Lead Context</div>
            <div class="stat-value mono">${escapeHtml(vm.leadContextLabel)}</div>
            <div class="stat-sub mono">${escapeHtml(vm.leadContextDetail)}</div>
            ${
              vm.leadContextPercent !== null
                ? `<div class="bar-track"><div class="bar-fill" data-severity="${vm.leadSeverity}" style="width:${vm.leadContextPercent}%"></div></div>`
                : ""
            }
          </div>
          <div class="stat">
            <div class="stat-label">Cumulative</div>
            <div class="stat-value mono">${escapeHtml(vm.totalTokensLabel)}</div>
            <div class="stat-sub">All agents</div>
          </div>
          <div class="stat">
            <div class="stat-label">Agents</div>
            <div class="stat-value mono">${vm.activeAgentCount}/${vm.totalAgentCount}</div>
            <div class="stat-sub">Active / total</div>
          </div>
        </div>
        <div class="body">
          <div class="section-label">Lead Agent</div>
          ${vm.parent ? renderAgentCard(vm.parent) : ""}
          ${
            vm.subagents.length > 0
              ? `<div class="section-label">Subagents (${vm.subagents.length})</div>
                 ${vm.subagents.map(renderAgentCard).join("")}`
              : ""
          }
        </div>
      `;

    container.innerHTML = `
      <div class="panel" role="region" aria-label="T3Tokens telemetry">
        <div class="header">
          <span class="dot" data-severity="${vm.leadSeverity}"></span>
          <div class="title-wrap">
            <div class="title" title="${escapeHtml(vm.title)}">${escapeHtml(vm.title)}</div>
            <div class="subtitle">
              ${vm.provider ? `<span>${escapeHtml(vm.provider)}</span><span>·</span>` : ""}
              <span>Context vs Cumulative</span>
            </div>
          </div>
          <button class="icon-btn" type="button" data-action="toggle-settings" aria-pressed="${settingsOpen}" title="Overlay settings">⚙</button>
          <button class="icon-btn" type="button" data-action="toggle-expand" title="Collapse">✕</button>
        </div>
        ${settingsDrawer}
        ${bodyHtml}
        <div class="footer">
          <span>T3Tokens v${escapeHtml(bridge.version)}</span>
          <span>Local read-only</span>
        </div>
      </div>
    `;
  };

  container.addEventListener("click", (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-action]");
    if (!target) return;
    const action = target.dataset["action"];

    if (action === "toggle-expand") {
      settings = { ...settings, expanded: !settings.expanded };
      render();
      void bridge.setSettings({ expanded: settings.expanded }).then((next) => {
        settings = next;
        render();
      });
    } else if (action === "toggle-settings") {
      settingsOpen = !settingsOpen;
      render();
    } else if (action === "set-corner") {
      const corner = target.dataset["corner"] as OverlayCorner | undefined;
      if (corner) {
        settings = { ...settings, corner };
        render();
        void bridge.setSettings({ corner }).then((next) => {
          settings = next;
          render();
        });
      }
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
    } else if (action === "toggle-breakdown") {
      const showCacheBreakdown = !settings.showCacheBreakdown;
      settings = { ...settings, showCacheBreakdown };
      render();
      void bridge.setSettings({ showCacheBreakdown }).then((next) => {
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
    render();
  });

  const wrapHistory = (method: "pushState" | "replaceState"): void => {
    const original = history[method].bind(history);
    history[method] = (...args: Parameters<History["pushState"]>) => {
      original(...args);
      syncRoute();
    };
  };
  wrapHistory("pushState");
  wrapHistory("replaceState");
  window.addEventListener("hashchange", syncRoute);
  window.addEventListener("popstate", syncRoute);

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
