import { invoke } from "@tauri-apps/api/core";
import {
  GITHUB_URL,
  type BarSize,
  type OverlayCorner,
  type OverlaySettings,
  type SmartCacheStyle,
  type UpdateStatus,
} from "./contract.js";
import { LUCIDE_ICONS, renderProviderIcon } from "./icons.js";
import type { AgentRowViewModel, OverlayViewModel, SmartCacheViewModel } from "./model.js";
import { renderStatusMarkMarkup, type StatusMarkState } from "./statusMark.js";

export const PRESET_CAP_VALUES = new Set<string>(["", "200000", "400000", "500000", "1000000"]);
const MIN_CUSTOM_CAP = 10_000;
const MAX_CUSTOM_CAP = 10_000_000;

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function isComposerCorner(corner: OverlayCorner): boolean {
  return corner === "composer-top" || corner === "composer-bar";
}

export function sideDockSubLabel(corner: OverlayCorner): string {
  return isComposerCorner(corner)
    ? "Float subagents in right chat margin"
    : "Shown inline in corner pill mode";
}

// "Cache 99%" -> "99%": compact label kept when the bar or corner pill squeezes horizontally.
export function cacheShortLabel(label: string): string {
  return label.replace(/^Cache\s+/i, "");
}

export function getCacheIcon(state: SmartCacheViewModel["state"]): string {
  if (state === "cold") return LUCIDE_ICONS.snowflake;
  if (state === "warming") return LUCIDE_ICONS.clock;
  return LUCIDE_ICONS.flame;
}

export function barEndRoundedKey(
  settings: OverlaySettings,
): "roundedBarEnd" | "roundedBarEndColorCoded" {
  return settings.showBarBreakdown ? "roundedBarEndColorCoded" : "roundedBarEnd";
}

export function parseCustomCapInput(raw: string): number | null | "invalid" {
  const cleaned = raw.trim().replace(/[\s,_]/g, "");
  if (cleaned.length === 0) return null;
  const match = /^(\d+(?:\.\d+)?)([km])?$/i.exec(cleaned);
  if (!match) return "invalid";
  const base = Number.parseFloat(match[1] ?? "");
  if (!Number.isFinite(base)) return "invalid";
  const suffix = (match[2] ?? "").toLowerCase();
  const multiplier = suffix === "m" ? 1_000_000 : suffix === "k" ? 1_000 : 1;
  const tokens = Math.round(base * multiplier);
  if (!Number.isFinite(tokens) || tokens < MIN_CUSTOM_CAP || tokens > MAX_CUSTOM_CAP) {
    return "invalid";
  }
  return tokens;
}

export function formatCapInput(tokens: number | null): string {
  if (tokens === null) return "";
  if (tokens >= 1_000_000 && tokens % 100_000 === 0) {
    return `${tokens / 1_000_000}M`;
  }
  if (tokens >= 1_000 && tokens % 1_000 === 0) {
    return `${tokens / 1_000}k`;
  }
  return String(tokens);
}

export function hasPendingUpdateBadge(status: UpdateStatus): boolean {
  return status.phase === "available" || status.phase === "staged";
}

function isUpdateFeatured(status: UpdateStatus): boolean {
  return (
    status.phase === "available" ||
    status.phase === "downloading" ||
    status.phase === "installing" ||
    status.phase === "restarting" ||
    status.phase === "staged" ||
    status.phase === "updated"
  );
}

export function updatePhaseToStatusMark(phase: UpdateStatus["phase"]): StatusMarkState {
  if (phase === "checking" || phase === "downloading" || phase === "installing" || phase === "restarting") {
    return "running";
  }
  if (phase === "up_to_date" || phase === "updated" || phase === "staged") return "done";
  if (phase === "error" || phase === "shim_required") return "failed";
  return "pending";
}

export async function copyCompactToClipboard(): Promise<boolean> {
  try {
    await invoke("copy_to_clipboard", { text: "/compact" });
    return true;
  } catch {
    // Fallback to browser clipboard API if helper is unavailable.
  }
  try {
    await navigator.clipboard.writeText("/compact");
    return true;
  } catch {
    return false;
  }
}

export function syncCacheDom(root: ParentNode, sc: SmartCacheViewModel | null): void {
  if (!sc) return;
  const showTimer = sc.compactTimer.length > 0;
  root.querySelectorAll<HTMLElement>("[data-cache-label]").forEach((el) => {
    if (el.textContent !== sc.pillLabel) el.textContent = sc.pillLabel;
  });
  root.querySelectorAll<HTMLElement>("[data-cache-short]").forEach((el) => {
    const short = cacheShortLabel(sc.pillLabel);
    if (el.textContent !== short) el.textContent = short;
  });
  root.querySelectorAll<HTMLElement>("[data-cache-sep]").forEach((el) => {
    el.style.display = showTimer ? "" : "none";
  });
  root.querySelectorAll<HTMLElement>("[data-cache-footer-sep]").forEach((el) => {
    el.style.display = sc.statusLabel.length > 0 ? "" : "none";
  });
  root.querySelectorAll<HTMLElement>("[data-cache-timer]").forEach((el) => {
    el.style.display = showTimer ? "" : "none";
    if (el.textContent !== sc.compactTimer) el.textContent = sc.compactTimer;
  });
  root.querySelectorAll<HTMLElement>("[data-cache-icon]").forEach((el) => {
    const nextIcon = getCacheIcon(sc.state);
    if (el.innerHTML !== nextIcon) el.innerHTML = nextIcon;
  });
  root.querySelectorAll<HTMLElement>("[data-cache-status]").forEach((el) => {
    if (el.textContent !== sc.statusLabel) el.textContent = sc.statusLabel;
  });
  root.querySelectorAll<HTMLElement>("[data-cache-bar]").forEach((el) => {
    el.style.width = `${sc.state === "cold" ? 100 : sc.hitPercent}%`;
  });
  root.querySelectorAll<HTMLElement>("[data-cache-state]").forEach((el) => {
    if (el.getAttribute("data-cache-state") !== sc.state) {
      el.setAttribute("data-cache-state", sc.state);
    }
  });
}

export function renderLeadBarFill(
  vm: OverlayViewModel,
  settings: OverlaySettings,
  pctWidth: number,
  withDataAttr: boolean,
): string {
  const attr = withDataAttr ? " data-lead-bar" : "";
  const nonZero = settings.showBarBreakdown
    ? (vm.parent?.breakdownBars.filter((b) => b.rawTokens > 0) ?? [])
    : [];

  if (nonZero.length > 0) {
    const segs = nonZero
      .map(
        (b) =>
          `<div class="bar-seg seg-${b.kind}" style="flex:${b.rawTokens} 1 0%" title="${escapeHtml(`${b.label}: ${b.value} (${b.percent}%)`)}"></div>`,
      )
      .join("");
    return `<div class="bar-fill lead-fill"${attr} data-severity="${vm.leadSeverity}" data-breakdown="true" style="width:${pctWidth}%">${segs}</div>`;
  }

  return `<div class="bar-fill lead-fill"${attr} data-severity="${vm.leadSeverity}" style="width:${pctWidth}%"></div>`;
}

function renderBreakdownBars(agent: AgentRowViewModel, compact = false): string {
  if (agent.breakdownBars.length === 0) {
    return `<div class="muted" style="font-size:11px;">No token breakdown yet</div>`;
  }

  const stackedHtml = !compact
    ? `<div class="stacked-bar" title="Cumulative token mix">
         ${agent.breakdownBars
           .filter((b) => b.rawTokens > 0)
           .map(
             (b) =>
               `<div class="stacked-seg seg-${b.kind}" style="width:${Math.max(1, b.percent)}%"></div>`,
           )
           .join("")}
       </div>`
    : "";

  const rowsHtml = agent.breakdownBars
    .map(
      (b) => `
        <div class="bk-row${compact ? " compact" : ""}" data-zero="${b.rawTokens === 0}">
          <span class="bk-label"><span class="bk-dot seg-${b.kind}"></span>${escapeHtml(b.label)}</span>
          <div class="bk-track"><div class="bk-fill seg-${b.kind}" data-nonzero="${b.rawTokens > 0}" style="width:${b.percent}%"></div></div>
          <span class="bk-val num"><span>${escapeHtml(b.value)}</span><span class="bk-pct">${b.percent}%</span></span>
        </div>
      `,
    )
    .join("");

  return `${stackedHtml}<div class="breakdown-list">${rowsHtml}</div>`;
}

function renderCacheFooter(sc: SmartCacheViewModel): string {
  const sepHidden = sc.statusLabel.length === 0 ? ` style="display:none"` : "";
  return `
    <div class="cache-footer" data-cache-state="${sc.state}" title="${escapeHtml(sc.pillTitle)}">
      <span class="cache-footer-left">
        <span class="cache-footer-icon" data-cache-icon>${getCacheIcon(sc.state)}</span>
        <span class="cache-footer-label num" data-cache-label>${escapeHtml(sc.pillLabel)}</span>
        <span class="cache-pill-sep" data-cache-footer-sep${sepHidden}>·</span>
        <span class="num" data-cache-status>${escapeHtml(sc.statusLabel)}</span>
      </span>
      <span class="cache-footer-ttl num">${escapeHtml(sc.badgeLabel)}</span>
    </div>
  `;
}

function renderCompletedSubagentRow(agent: AgentRowViewModel, isExpanded: boolean): string {
  const miniBar =
    agent.contextPercent !== null
      ? `<div class="bar-track sub-mini-track" data-severity="${agent.severity}"><div class="bar-fill" data-severity="${agent.severity}" style="width:${agent.contextPercent}%"></div></div>`
      : "";
  const primaryMetric =
    agent.contextPercent !== null ? agent.contextLabel : agent.cumulativeLabel;

  return `
    <div class="sub-done-row">
      <button class="sub-done-row-btn" type="button" data-action="toggle-agent" data-agent-id="${escapeHtml(agent.id)}" aria-expanded="${isExpanded}" title="${escapeHtml(`${agent.title} · ${agent.contextDetail} · ${agent.cumulativeLabel} total`)}">
        <span class="sub-done-left">
          ${renderProviderIcon(agent.provider, 11)}
          <span class="agent-title-text">${escapeHtml(agent.title)}</span>
        </span>
        <span class="sub-done-right num">
          ${miniBar}
          <span>${escapeHtml(primaryMetric)}</span>
          <span class="chev" data-open="${isExpanded}">${LUCIDE_ICONS.chevronRight}</span>
        </span>
      </button>
      <div class="sub-collapse" data-agent-collapse="${escapeHtml(agent.id)}" data-open="${isExpanded}">
        <div class="sub-collapse-inner">
          <div class="agent-detail">
            <div class="detail-meta">
              <span>${escapeHtml(agent.model)}</span>
              <span class="num">${agent.cumulativeLabel} tot${agent.requestCount !== null ? ` · ${agent.requestCount}t` : ""}</span>
            </div>
            ${renderBreakdownBars(agent, true)}
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderAgentRow(agent: AgentRowViewModel, isExpanded: boolean): string {
  const barHtml =
    agent.contextPercent !== null
      ? `<div class="bar-track sub-track" data-severity="${agent.severity}"><div class="bar-fill" data-severity="${agent.severity}" style="width:${agent.contextPercent}%"></div></div>`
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
          <div class="agent-right num">
            <span>${escapeHtml(agent.contextLabel)}</span>
            <span class="muted">·</span>
            <span class="muted">${escapeHtml(agent.cumulativeLabel)}</span>
            <span class="muted chev" data-open="${isExpanded}">${LUCIDE_ICONS.chevronRight}</span>
          </div>
        </div>
        ${barHtml}
      </button>
      <div class="sub-collapse" data-agent-collapse="${escapeHtml(agent.id)}" data-open="${isExpanded}">
        <div class="sub-collapse-inner">
          <div class="agent-detail">
            <div class="detail-meta">
              <span>${escapeHtml(agent.model)}</span>
              <span class="num">${agent.requestCount !== null ? `${agent.requestCount} turns · ` : ""}${escapeHtml(agent.sourceLabel)}</span>
            </div>
            ${renderBreakdownBars(agent, true)}
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderDockAgentItem(agent: AgentRowViewModel, isExpanded: boolean): string {
  const pulseHtml = agent.isActive ? `<span class="pulse-dot" title="Running"></span>` : "";
  const barHtml =
    agent.contextPercent !== null
      ? `<div class="bar-track sub-track" data-severity="${agent.severity}"><div class="bar-fill" data-severity="${agent.severity}" style="width:${agent.contextPercent}%"></div></div>`
      : "";
  const pctColor =
    agent.severity === "critical"
      ? ` style="color:var(--destructive,#ef4444)"`
      : agent.severity === "warn"
        ? ` style="color:var(--warning,#f59e0b)"`
        : "";

  return `
    <div class="sub-dock-item">
      <button class="sub-dock-item-btn" type="button" data-action="open-dock-details" data-agent-id="${escapeHtml(agent.id)}" aria-expanded="${isExpanded}" title="${escapeHtml(`${agent.title} · Click for breakdown`)}">
        <div class="agent-top">
          <div class="agent-name" title="${escapeHtml(agent.title)}">
            ${pulseHtml}
            ${renderProviderIcon(agent.provider, 11)}
            <span class="agent-title-text">${escapeHtml(agent.title)}</span>
          </div>
          <span class="num" style="font-size:11px;font-weight:550;"${pctColor}>${escapeHtml(agent.contextLabel)}</span>
        </div>
        ${barHtml}
        <div class="sub-dock-meta num">
          <span>${escapeHtml(agent.contextDetail)}</span>
          <span>${escapeHtml(agent.cumulativeLabel)} tot</span>
        </div>
      </button>
    </div>
  `;
}

export function computeSubDockDataSig(vm: OverlayViewModel): string {
  const serialize = (a: AgentRowViewModel): string =>
    [
      a.id,
      a.isActive ? "1" : "0",
      a.provider,
      a.title,
      a.model,
      a.severity,
      a.contextPercent ?? "",
      a.contextLabel,
      a.contextDetail,
      a.cumulativeLabel,
      a.requestCount ?? "",
      a.breakdownBars.map((b) => `${b.kind}:${b.rawTokens}:${b.percent}`).join(","),
    ].join("~");
  return `${vm.runningSubagents.map(serialize).join("|")}||${vm.completedSubagents.map(serialize).join("|")}`;
}

export function renderSubagentsSideDock(
  vm: OverlayViewModel,
  completedOpen: boolean,
  expandedAgents: ReadonlySet<string>,
): string {
  if (!vm.hasThread || vm.subagents.length === 0) return "";

  const hasRunning = vm.runningSubagents.length > 0;

  if (!hasRunning) {
    return `
      <div class="sub-dock-card" data-dock-mode="done-only" data-expanded="${completedOpen}" aria-label="Thread subagents">
        <div class="sub-dock-head-row">
          <button class="sub-dock-head sub-dock-head-btn" type="button" data-action="toggle-completed" aria-expanded="${completedOpen}">
            <span class="sub-dock-head-left">
              ${LUCIDE_ICONS.layers}
              <span>Subagents</span>
            </span>
            <span class="sub-dock-head-right num">
              <span>${vm.completedSubagents.length} done</span>
              <span class="chev-up" data-open="${completedOpen}">${LUCIDE_ICONS.chevronDown}</span>
            </span>
          </button>
        </div>
        <div class="sub-collapse" data-completed-collapse data-open="${completedOpen}">
          <div class="sub-collapse-inner">
            <div class="sub-dock-body">
              <div class="sub-done-list">
                ${vm.completedSubagents.map((s) => renderCompletedSubagentRow(s, expandedAgents.has(s.id))).join("")}
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  const runningHtml = `<div class="sub-dock-live-list">${vm.runningSubagents
    .map((s) => renderDockAgentItem(s, expandedAgents.has(s.id)))
    .join("")}</div>`;

  const completedHtml =
    vm.completedSubagents.length > 0
      ? `<button class="sub-section-toggle" type="button" data-action="toggle-completed" aria-expanded="${completedOpen}">
           <span class="accordion-left">
             <span class="chev" data-open="${completedOpen}">${LUCIDE_ICONS.chevronRight}</span>
             <span>Completed</span>
           </span>
           <span class="num">${vm.completedSubagents.length}</span>
         </button>
         <div class="sub-collapse" data-completed-collapse data-open="${completedOpen}">
           <div class="sub-collapse-inner">
             <div class="sub-done-list">
               ${vm.completedSubagents
                 .map((s) => renderCompletedSubagentRow(s, expandedAgents.has(s.id)))
                 .join("")}
             </div>
           </div>
         </div>`
      : "";

  return `
    <div class="sub-dock-card" data-dock-mode="live" data-expanded="true" aria-label="Thread subagents">
      <button class="sub-dock-head sub-dock-head-btn" type="button" data-action="open-dock-details" title="Open context &amp; subagent breakdown">
        <span class="sub-dock-head-left">
          ${LUCIDE_ICONS.layers}
          <span>Subagents</span>
        </span>
        <span class="sub-dock-live num"><span class="pulse-dot"></span>${vm.runningSubagents.length} live</span>
      </button>
      <div class="sub-dock-body">
        ${runningHtml}
        ${completedHtml}
      </div>
    </div>
  `;
}

/** Short progress label while an update downloads, installs and relaunches; null otherwise. */
export function updateProgressLabel(status: UpdateStatus): string | null {
  if (status.phase === "downloading") {
    return status.progress === null ? "Downloading…" : `Downloading… ${status.progress}%`;
  }
  if (status.phase === "installing") return "Installing…";
  if (status.phase === "restarting") return "Restarting…";
  return null;
}

export function renderUpdateJumpCue(status: UpdateStatus): string {
  if (status.phase === "available" && status.latestVersion) {
    return `<button class="update-jump-pill" type="button" data-action="scroll-to-updates"><span class="update-jump-dot" aria-hidden="true"></span><span class="update-jump-text">v${escapeHtml(status.latestVersion)} is ready</span><span class="update-jump-hint">Scroll to update ${LUCIDE_ICONS.arrowDown}</span></button>`;
  }
  return "";
}

export function renderUpdateSection(status: UpdateStatus): string {
  const featured = isUpdateFeatured(status);
  const markState = updatePhaseToStatusMark(status.phase);
  const progressLabel = updateProgressLabel(status);
  let subText = "";
  let tone = "";
  let inlineActionHtml = "";
  let ctaActionHtml = "";

  if (status.phase === "idle") {
    inlineActionHtml = `<button class="update-btn" type="button" data-action="check-update">${LUCIDE_ICONS.refresh}<span>Check</span></button>`;
  } else if (status.phase === "checking") {
    subText = "Checking for updates…";
    inlineActionHtml = `<button class="update-btn" type="button" disabled><span class="update-cta-spin" aria-hidden="true">${LUCIDE_ICONS.refresh}</span><span>Checking…</span></button>`;
  } else if (status.phase === "up_to_date") {
    subText = `Up to date · v${status.currentVersion}`;
    tone = "ok";
    inlineActionHtml = `<button class="update-btn" type="button" data-action="check-update">${LUCIDE_ICONS.refresh}<span>Check</span></button>`;
  } else if (status.phase === "available" && status.latestVersion) {
    subText = `v${status.latestVersion} is ready`;
    tone = "ok";
    ctaActionHtml = `<button class="update-cta-btn" type="button" data-action="install-update">${LUCIDE_ICONS.download}<span>Update to v${escapeHtml(status.latestVersion)}</span></button>`;
  } else if (progressLabel) {
    subText = status.latestVersion ? `Updating to v${status.latestVersion}` : "Updating";
    ctaActionHtml = `<button class="update-cta-btn" type="button" disabled><span class="update-cta-spin" aria-hidden="true">${LUCIDE_ICONS.refresh}</span><span>${escapeHtml(progressLabel)}</span></button>`;
  } else if (status.phase === "error") {
    subText = status.error || "Update check failed";
    tone = "err";
    inlineActionHtml = `<button class="update-btn" type="button" data-action="check-update">${LUCIDE_ICONS.refresh}<span>Retry</span></button>`;
    if (status.releaseUrl) {
      ctaActionHtml = `<button class="update-cta-btn" type="button" data-action="open-external" data-url="${escapeHtml(status.releaseUrl)}">${LUCIDE_ICONS.arrowUpRight}<span>Open release page</span></button>`;
    }
  }

  const subHtml = subText
    ? `<span class="update-sub"${tone ? ` data-tone="${tone}"` : ""} title="${escapeHtml(subText)}">${escapeHtml(subText)}</span>`
    : "";

  return `
    <div class="settings-group" data-update-section="true">
      <div class="settings-group-title">Updates</div>
      <div class="settings-card update-card"${featured ? ' data-featured="true"' : ""}>
        <div class="update-row">
          <div class="update-lead">
            <span data-update-mark-slot>${renderStatusMarkMarkup({ status: markState, size: 18, strokeWidth: 2 })}</span>
            <div class="update-meta">
              <span class="update-title">ContextHUD <span class="update-ver num">v${escapeHtml(status.currentVersion)}</span></span>
              ${subHtml}
            </div>
          </div>
          ${inlineActionHtml}
        </div>
        ${ctaActionHtml ? `<div class="update-cta-wrap">${ctaActionHtml}</div>` : ""}
      </div>
    </div>
  `;
}

export function renderSettingsPopover(
  settings: OverlaySettings,
  updateStatus: UpdateStatus,
  moreDisplayOpen: boolean,
): string {
  const barSizes: readonly { id: BarSize; label: string }[] = [
    { id: "sm", label: "Slim" },
    { id: "md", label: "Medium" },
    { id: "lg", label: "Tall" },
  ];
  const cacheStyles: readonly { id: SmartCacheStyle; label: string }[] = [
    { id: "pill", label: "Pill" },
    { id: "bar", label: "Bar" },
  ];
  const corners: readonly { id: OverlayCorner; label: string }[] = [
    { id: "top-left", label: "Top left" },
    { id: "top-right", label: "Top right" },
    { id: "bottom-left", label: "Bottom left" },
    { id: "bottom-right", label: "Bottom right" },
  ];
  const caps: readonly { value: string; label: string }[] = [
    { value: "", label: "Auto" },
    { value: "200000", label: "200k" },
    { value: "400000", label: "400k" },
    { value: "500000", label: "500k" },
    { value: "1000000", label: "1M" },
  ];

  const capStr = String(settings.customAutoCompactTokens ?? "");
  const isCustomCap = settings.customAutoCompactTokens !== null && !PRESET_CAP_VALUES.has(capStr);
  const customCapValue = isCustomCap ? formatCapInput(settings.customAutoCompactTokens) : "";
  const cacheStyleOpacity = settings.showSmartCache ? "" : ` style="opacity:0.45;"`;
  const composerMode = isComposerCorner(settings.corner);
  const barSizeOpacity = composerMode ? "" : ` style="opacity:0.45;"`;

  return `
    <div class="popover" data-settings-popover="true" role="dialog" aria-label="ContextHUD settings">
      <div class="pop-header">
        <div class="pop-title">Settings</div>
        <button class="icon-btn" type="button" data-action="close-popover" title="Close">${LUCIDE_ICONS.close}</button>
      </div>
      <div class="pop-body">
        <div data-update-jump-slot>${renderUpdateJumpCue(updateStatus)}</div>

        <div class="settings-group">
          <div class="settings-group-title">Display</div>
          <div class="settings-card">
            <button class="toggle-row" type="button" role="switch" data-action="toggle-setting" data-key="showTokenCount" aria-checked="${settings.showTokenCount}">
              <div class="toggle-meta">
                <span class="toggle-label">Token count</span>
                <span class="toggle-sub">Used / max beside progress bar</span>
              </div>
              <span class="switch" aria-hidden="true"></span>
            </button>

            <div class="settings-divider"></div>

            <button class="toggle-row" type="button" role="switch" data-action="toggle-setting" data-key="showBarBreakdown" aria-checked="${settings.showBarBreakdown}">
              <div class="toggle-meta">
                <span class="toggle-label">Color-coded bar</span>
                <span class="toggle-sub">Show cached, uncached, output &amp; thinking in bar</span>
              </div>
              <span class="switch" aria-hidden="true"></span>
            </button>

            <div class="settings-divider"></div>

            <button class="toggle-row" type="button" role="switch" data-action="toggle-setting" data-key="showSmartCache" aria-checked="${settings.showSmartCache}">
              <div class="toggle-meta">
                <span class="toggle-label">Smart Cache</span>
                <span class="toggle-sub">Hit rate and warm cache timer</span>
              </div>
              <span class="switch" aria-hidden="true"></span>
            </button>

            <div class="settings-sub-control" data-cache-style-wrap${cacheStyleOpacity}>
              <div class="setting-kicker">Cache indicator style</div>
              <div class="segmented cols-2" data-seg-group="smartCacheStyle">
                ${cacheStyles
                  .map(
                    (s) =>
                      `<button class="seg-btn" type="button" data-action="set-cache-style" data-value="${s.id}" aria-pressed="${settings.smartCacheStyle === s.id}">${s.label}</button>`,
                  )
                  .join("")}
              </div>
            </div>

            <div class="settings-divider"></div>

            <button class="toggle-row" type="button" role="switch" data-action="toggle-setting" data-key="showCompactButton" aria-checked="${settings.showCompactButton}">
              <div class="toggle-meta">
                <span class="toggle-label">Compact button</span>
                <span class="toggle-sub">One-click /compact clipboard shortcut</span>
              </div>
              <span class="switch" aria-hidden="true"></span>
            </button>

            <div class="settings-divider"></div>

            <button class="more-toggle" type="button" data-action="toggle-more-display" aria-expanded="${moreDisplayOpen}">
              <span>More display options</span>
              <span class="chev" data-open="${moreDisplayOpen}">${LUCIDE_ICONS.chevronRight}</span>
            </button>
            <div class="sub-collapse" data-more-display-collapse data-open="${moreDisplayOpen}">
              <div class="sub-collapse-inner">
                <div class="more-display-body">
                  <button class="toggle-row" type="button" role="switch" data-action="toggle-setting" data-key="showPercent" aria-checked="${settings.showPercent}">
                    <div class="toggle-meta">
                      <span class="toggle-label">Percentage</span>
                      <span class="toggle-sub">Context % before the bar</span>
                    </div>
                    <span class="switch" aria-hidden="true"></span>
                  </button>

                  <button class="toggle-row" type="button" role="switch" data-action="toggle-setting" data-key="showProviderIcon" aria-checked="${settings.showProviderIcon}">
                    <div class="toggle-meta">
                      <span class="toggle-label">Provider logo</span>
                      <span class="toggle-sub">Model provider icon at the start</span>
                    </div>
                    <span class="switch" aria-hidden="true"></span>
                  </button>

                  <button class="toggle-row" type="button" role="switch" data-action="toggle-setting" data-bar-end-toggle data-key="${barEndRoundedKey(settings)}" aria-checked="${settings[barEndRoundedKey(settings)]}">
                    <div class="toggle-meta">
                      <span class="toggle-label">Rounded bar end</span>
                      <span class="toggle-sub" data-bar-end-sub>${settings.showBarBreakdown ? "Saved for the color-coded bar" : "Saved for the plain bar"}</span>
                    </div>
                    <span class="switch" aria-hidden="true"></span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="settings-group">
          <div class="settings-group-title">Layout</div>
          <div class="settings-card">
            <div class="settings-sub-control">
              <div class="setting-kicker">Position</div>
              <div class="pos-stack">
                <button class="pos-full" type="button" data-action="set-corner" data-value="composer-top" aria-pressed="${composerMode}">
                  Above composer
                </button>
                <div class="segmented cols-2" data-seg-group="corner">
                  ${corners
                    .map(
                      (c) =>
                        `<button class="seg-btn" type="button" data-action="set-corner" data-value="${c.id}" aria-pressed="${settings.corner === c.id}">${c.label}</button>`,
                    )
                    .join("")}
                </div>
              </div>
            </div>

            <div class="settings-divider"></div>

            <button class="toggle-row" type="button" role="switch" data-action="toggle-setting" data-key="showSubagentSideDock" aria-checked="${settings.showSubagentSideDock}">
              <div class="toggle-meta">
                <span class="toggle-label">Side subagents dock</span>
                <span class="toggle-sub" data-side-dock-sub>${sideDockSubLabel(settings.corner)}</span>
              </div>
              <span class="switch" aria-hidden="true"></span>
            </button>

            <div class="settings-divider"></div>

            <div class="settings-sub-control" data-bar-size-wrap${barSizeOpacity}>
              <div class="setting-kicker">Bar height</div>
              <div class="segmented cols-3" data-seg-group="barSize">
                ${barSizes
                  .map(
                    (s) =>
                      `<button class="seg-btn" type="button" data-action="set-bar-size" data-value="${s.id}" aria-pressed="${settings.barSize === s.id}">${s.label}</button>`,
                  )
                  .join("")}
              </div>
            </div>
          </div>
        </div>

        <div class="settings-group">
          <div class="settings-group-title">Context Scale</div>
          <div class="settings-card">
            <button class="toggle-row" type="button" role="switch" data-action="toggle-setting" data-key="useAutoCompactWindow" aria-checked="${settings.useAutoCompactWindow}">
              <div class="toggle-meta">
                <span class="toggle-label">Auto-compact scale</span>
                <span class="toggle-sub">100% equals auto-compact trigger</span>
              </div>
              <span class="switch" aria-hidden="true"></span>
            </button>

            <div class="settings-divider"></div>

            <div class="settings-sub-control">
              <div class="setting-kicker">Cap override</div>
              <div class="segmented cols-5" data-seg-group="customCap">
                ${caps
                  .map(
                    (c) =>
                      `<button class="seg-btn" type="button" data-action="set-cap" data-value="${c.value}" aria-pressed="${capStr === c.value}">${c.label}</button>`,
                  )
                  .join("")}
              </div>
              <div class="custom-cap-row">
                <input class="custom-cap-input num" type="text" inputmode="decimal" data-custom-cap-input${isCustomCap ? ' data-active="true"' : ""} placeholder="Custom (e.g. 180k, 1.5M)" value="${escapeHtml(customCapValue)}" aria-label="Custom token cap" />
                <button class="custom-cap-apply" type="button" data-action="apply-custom-cap">Apply</button>
              </div>
              <div class="custom-cap-error" data-custom-cap-error hidden></div>
            </div>
          </div>
        </div>

        <div data-update-slot="bottom">${renderUpdateSection(updateStatus)}</div>

        <button class="github-btn" type="button" data-github-cta="true" data-action="open-external" data-url="${GITHUB_URL}">
          <canvas class="github-btn-canvas" aria-hidden="true"></canvas>
          <span class="github-btn-left">
            <span class="github-btn-star" aria-hidden="true">${LUCIDE_ICONS.star}</span>
            <span class="github-btn-copy">
              <span class="github-btn-title">Star ContextHUD on GitHub</span>
              <span class="github-btn-sub">Free and open source, built solo</span>
            </span>
          </span>
          <span class="github-btn-arrow" aria-hidden="true">${LUCIDE_ICONS.arrowUpRight}</span>
        </button>

        <div class="settings-group">
          <div class="settings-group-title">Manage</div>
          <div class="settings-card">
            <div class="manage-row">
              <div class="toggle-meta">
                <span class="toggle-label">Pause overlay</span>
                <span class="toggle-sub">Hide HUD until resumed from system tray</span>
              </div>
              <button class="manage-btn" type="button" data-action="pause-hud">${LUCIDE_ICONS.eyeOff}<span>Pause</span></button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function renderDetailsPopover(
  vm: OverlayViewModel,
  settings: OverlaySettings,
  completedOpen: boolean,
  expandedAgents: ReadonlySet<string>,
  compactCopied: boolean,
  showSubagentsInline = true,
): string {
  const pctWidth = vm.leadContextPercent ?? 0;
  const turnsLabel =
    vm.totalRequestCount !== null && vm.totalRequestCount > 0
      ? `${vm.totalRequestCount} turn${vm.totalRequestCount === 1 ? "" : "s"} · `
      : "";
  const headerTitle =
    vm.hasTelemetry && vm.parent?.model && vm.parent.model !== "unknown model"
      ? vm.parent.model
      : "Context Breakdown";

  const compactBtnHtml = (idleLabel: string): string =>
    compactCopied
      ? `<button class="action-chip" type="button" data-action="compact" data-copied="true" title="Copied /compact - paste into composer">${LUCIDE_ICONS.check}<span>Copied</span></button>`
      : `<button class="action-chip" type="button" data-action="compact" title="Copy /compact to clipboard">${LUCIDE_ICONS.minimize}<span>${idleLabel}</span></button>`;

  return `
    <div class="popover" role="dialog" aria-label="ContextHUD thread details">
      <div class="pop-header">
        ${vm.provider ? renderProviderIcon(vm.provider, 14) : LUCIDE_ICONS.layers}
        <div class="pop-title" title="${escapeHtml(headerTitle)}">${escapeHtml(headerTitle)}</div>
        <button class="icon-btn" type="button" data-action="open-settings" title="Settings">${LUCIDE_ICONS.settings}</button>
        <button class="icon-btn" type="button" data-action="close-popover" title="Close">${LUCIDE_ICONS.close}</button>
      </div>
      <div class="pop-body">
        ${
          !vm.hasThread || !vm.hasTelemetry
            ? `
              <div class="empty-telemetry-card">
                <div class="empty-telemetry-title">Waiting for live token usage</div>
                <div class="empty-telemetry-sub">Send a message or wait for the next turn to inspect context occupancy, cache warmth, and token breakdown.</div>
              </div>
              <div style="display:flex;justify-content:flex-end;">
                ${compactBtnHtml("Copy /compact")}
              </div>
            `
            : `
              <div class="detail-lead">
                <div class="detail-lead-top">
                  <div class="detail-pct-group">
                    <span class="detail-pct num">${escapeHtml(vm.leadContextLabel)}</span>
                    <span class="detail-ratio num">${escapeHtml(vm.leadContextDetail)}</span>
                  </div>
                  ${compactBtnHtml("Compact")}
                </div>

                ${
                  vm.leadContextPercent !== null
                    ? `<div class="bar-track" data-severity="${vm.leadSeverity}" style="flex:none;width:100%;">${renderLeadBarFill(vm, settings, pctWidth, false)}</div>`
                    : ""
                }

                ${
                  vm.leadAutoCompactNote
                    ? `<div class="cap-note"><span>${escapeHtml(vm.leadAutoCompactNote)}</span><span>100% = compact trigger</span></div>`
                    : ""
                }

                <div class="total-strip">
                  <span class="muted">Thread total (${escapeHtml(vm.agentsBadge)})</span>
                  <span class="num" style="font-weight:550;">${turnsLabel}${escapeHtml(vm.totalTokensLabel)}</span>
                </div>

                ${vm.parent ? renderBreakdownBars(vm.parent) : ""}

                ${settings.showSmartCache && vm.smartCache ? renderCacheFooter(vm.smartCache) : ""}
              </div>

              ${
                showSubagentsInline && vm.runningSubagents.length > 0
                  ? `<div class="section-header"><span>Running subagents</span><span class="num">${vm.runningSubagents.length}</span></div>
                     ${vm.runningSubagents.map((s) => renderAgentRow(s, expandedAgents.has(s.id))).join("")}`
                  : ""
              }

              ${
                showSubagentsInline && vm.completedSubagents.length > 0
                  ? `<div class="sub-group" data-open="${completedOpen}">
                       <button class="sub-section-toggle" type="button" data-action="toggle-completed" aria-expanded="${completedOpen}">
                         <span class="accordion-left">
                           <span class="chev" data-open="${completedOpen}">${LUCIDE_ICONS.chevronRight}</span>
                           <span>Completed subagents</span>
                         </span>
                         <span class="num">${vm.completedSubagents.length}</span>
                       </button>
                       <div class="sub-collapse" data-completed-collapse data-open="${completedOpen}">
                         <div class="sub-collapse-inner">
                           <div class="sub-group-scroll">
                             <div class="sub-done-list">
                               ${vm.completedSubagents
                                 .map((s) => renderCompletedSubagentRow(s, expandedAgents.has(s.id)))
                                 .join("")}
                             </div>
                           </div>
                         </div>
                       </div>
                     </div>`
                  : ""
              }
            `
        }
      </div>
    </div>
  `;
}
