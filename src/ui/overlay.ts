import {
  CONTEXTHUD_VERSION,
  DEFAULT_OVERLAY_SETTINGS,
  VIRTUAL_ROUTES,
  type BarSize,
  type OverlayCorner,
  type OverlaySettings,
  type SmartCacheStyle,
  type ContextHudBridge,
  type UpdateStatus,
} from "../shared/contract.js";
import { formatRatio, formatTokens } from "../telemetry/math.js";
import type { ThreadSnapshot } from "../telemetry/types.js";
import { LUCIDE_ICONS, renderContextRing, renderProviderIcon } from "./icons.js";
import {
  buildOverlayViewModel,
  buildSmartCacheViewModel,
  type AgentRowViewModel,
  type OverlayViewModel,
  type SmartCacheViewModel,
} from "./model.js";
import {
  hydrateRemoteThreadFromIndexedDb,
  installPassiveWebSocketObserver,
} from "./remoteTelemetry.js";
import { parseActiveThreadRoute } from "./route.js";
import { attachSpecularRim, type SpecularHandle } from "./specular.js";
import {
  renderStatusMarkMarkup,
  StatusMarkController,
  type StatusMarkState,
} from "./statusMark.js";
import { OVERLAY_CSS } from "./styles.js";

interface HotReloadUiState {
  readonly popoverMode: PopoverMode;
  readonly fromHotReload?: boolean;
}

declare global {
  interface Window {
    __contexthud?: ContextHudBridge;
    __contexthudMounted?: boolean;
    __contexthudTeardown?: () => void;
    __contexthudReloadState?: HotReloadUiState;
    __contexthudAppliedReloadToken?: string;
    __contexthudHistoryHooked?: boolean;
    __contexthudOnHistoryChange?: (() => void) | null;
  }
}

const GITHUB_URL = "https://github.com/Fireyize/ContextHUD";
const COMPOSER_SELECTOR =
  '[data-chat-composer-main-surface="true"], [data-slot="composer-host"], [data-chat-composer-form]';
const COMPOSER_STACK_SELECTOR = '[data-chat-composer-stack="true"]';
const COMPOSER_OVERLAY_SELECTOR = '[data-chat-composer-overlay="true"]';
const ATTACHED_BANNER_SELECTOR = '[data-composer-banner-surface="attached"]';
const MAX_STACK_BANNER_RISE_PX = 360;
// Matches the 14px corner inset in styles.ts; the gap is the breathing room kept above the composer.
const CORNER_EDGE_PX = 14;
const CORNER_COMPOSER_GAP_PX = 8;
const CORNER_SQUEEZE_MAX = 3;
const CLEARANCE_STYLE_ATTR = "data-contexthud-clearance-style";
const CLEARANCE_TARGET_ATTR = "data-contexthud-clearance";
const CLEARANCE_CSS_VAR = "--contexthud-composer-clearance";
const CLEARANCE_EXTRA_PX = 16;
const CLEARANCE_STYLE_TEXT = `[data-chat-composer-overlay="true"][data-contexthud-clearance="true"] { padding-top: var(--contexthud-composer-clearance, 0px) !important; }`;
const COMPOSER_EDITOR_SELECTOR =
  '.composer-tiptap [contenteditable="true"], [data-chat-composer-form] [contenteditable="true"], .composer-tiptap';

type PopoverMode = "none" | "details" | "settings";
type PopoverAlign = "cursor" | "center" | "end";
type PopoverTrigger = "bar" | "cache" | "sub" | null;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isComposerCorner(corner: OverlayCorner): boolean {
  return corner === "composer-top" || corner === "composer-bar";
}

function sideDockSubLabel(corner: OverlayCorner): string {
  return isComposerCorner(corner) ? "Float subagents in right chat margin" : "Shown inline in corner pill mode";
}

function getCacheIcon(state: SmartCacheViewModel["state"]): string {
  if (state === "cold") return LUCIDE_ICONS.snowflake;
  if (state === "warming") return LUCIDE_ICONS.clock;
  return LUCIDE_ICONS.flame;
}

// "Cache 99%" -> "99%": the label the corner pill keeps when it has to shrink.
function cacheShortLabel(label: string): string {
  return label.replace(/^Cache\s+/i, "");
}

function renderCachePill(sc: SmartCacheViewModel, interactive = true): string {
  const tag = interactive ? "button" : "span";
  const attrs = interactive ? ` type="button" data-action="toggle-details" data-trigger="cache"` : "";
  const sepHidden = sc.compactTimer.length === 0 ? ` style="display:none"` : "";

  return `
    <${tag} class="cache-pill num"${attrs} data-cache-state="${sc.state}" title="${escapeHtml(sc.pillTitle)}">
      <span class="cache-pill-icon" data-cache-icon>${getCacheIcon(sc.state)}</span>
      <span class="cache-label-full" data-cache-label>${escapeHtml(sc.pillLabel)}</span>
      <span class="cache-label-short" data-cache-short>${escapeHtml(cacheShortLabel(sc.pillLabel))}</span>
      <span class="cache-pill-sep" data-cache-sep${sepHidden}>·</span>
      <span class="cache-pill-timer" data-cache-timer${sepHidden}>${escapeHtml(sc.compactTimer)}</span>
    </${tag}>
  `;
}

function renderBreakdownBars(agent: AgentRowViewModel, compact = false): string {
  if (agent.breakdownBars.length === 0) {
    return `<div class="muted" style="font-size:11px;">No token breakdown yet</div>`;
  }

  const stackedHtml = !compact
    ? `<div class="stacked-bar" title="Cumulative token mix">
         ${agent.breakdownBars
           .filter((b) => b.rawTokens > 0)
           .map((b) => `<div class="stacked-seg seg-${b.kind}" style="width:${Math.max(1, b.percent)}%"></div>`)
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

function renderLeadBarFill(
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

function barEndRoundedKey(settings: OverlaySettings): "roundedBarEnd" | "roundedBarEndColorCoded" {
  return settings.showBarBreakdown ? "roundedBarEndColorCoded" : "roundedBarEnd";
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
      <button class="sub-dock-item-btn" type="button" data-action="toggle-agent" data-agent-id="${escapeHtml(agent.id)}" aria-expanded="${isExpanded}">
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
      <div class="sub-collapse" data-agent-collapse="${escapeHtml(agent.id)}" data-open="${isExpanded}">
        <div class="sub-collapse-inner">
          <div class="agent-detail">
            <div class="detail-meta">
              <span>${escapeHtml(agent.model)}</span>
              <span class="num">${agent.requestCount !== null ? `${agent.requestCount} turns` : escapeHtml(agent.sourceLabel)}</span>
            </div>
            ${renderBreakdownBars(agent, true)}
          </div>
        </div>
      </div>
    </div>
  `;
}

function computeSubDockDataSig(vm: OverlayViewModel): string {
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

function renderSubagentsSideDock(
  vm: OverlayViewModel,
  completedOpen: boolean,
  expandedAgents: ReadonlySet<string>,
): string {
  if (!vm.hasThread || vm.subagents.length === 0) return "";

  const hasRunning = vm.runningSubagents.length > 0;

  if (!hasRunning) {
    return `
      <div class="sub-dock-card" data-dock-mode="done-only" data-expanded="${completedOpen}" aria-label="Thread subagents">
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
      <div class="sub-dock-head">
        <span class="sub-dock-head-left">
          ${LUCIDE_ICONS.layers}
          <span>Subagents</span>
        </span>
        <span class="sub-dock-live num"><span class="pulse-dot"></span>${vm.runningSubagents.length} live</span>
      </div>
      <div class="sub-dock-body">
        ${runningHtml}
        ${completedHtml}
      </div>
    </div>
  `;
}

const PRESET_CAP_VALUES = new Set<string>(["", "200000", "400000", "500000", "1000000"]);
const MIN_CUSTOM_CAP = 10_000;
const MAX_CUSTOM_CAP = 10_000_000;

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

function hasPendingUpdateBadge(status: UpdateStatus): boolean {
  return status.phase === "available" || status.phase === "staged";
}

export function isUpdateFeatured(status: UpdateStatus): boolean {
  return (
    status.phase === "available" ||
    status.phase === "downloading" ||
    status.phase === "staged" ||
    status.phase === "updated" ||
    status.phase === "shim_required"
  );
}

export function renderUpdateJumpCue(status: UpdateStatus, supported: boolean): string {
  if (!supported) return "";
  if (status.phase === "available" && status.latestVersion) {
    return `<button class="update-jump-pill" type="button" data-action="scroll-to-updates" data-update-jump="true"><span class="update-jump-dot" aria-hidden="true"></span><span class="update-jump-text">v${escapeHtml(status.latestVersion)} is ready</span><span class="update-jump-hint">Scroll to update ${LUCIDE_ICONS.arrowDown}</span></button>`;
  }
  if (status.phase === "staged" && status.latestVersion) {
    return `<button class="update-jump-pill" type="button" data-action="scroll-to-updates" data-update-jump="true"><span class="update-jump-dot" aria-hidden="true"></span><span class="update-jump-text">v${escapeHtml(status.latestVersion)} ready to apply</span><span class="update-jump-hint">Scroll down ${LUCIDE_ICONS.arrowDown}</span></button>`;
  }
  if (status.phase === "shim_required" && status.latestVersion) {
    return `<button class="update-jump-pill" type="button" data-action="scroll-to-updates" data-update-jump="true" data-tone="err"><span class="update-jump-dot" aria-hidden="true"></span><span class="update-jump-text">v${escapeHtml(status.latestVersion)} needs reinstall</span><span class="update-jump-hint">Details ${LUCIDE_ICONS.arrowDown}</span></button>`;
  }
  return "";
}

export function updatePhaseToStatusMark(phase: UpdateStatus["phase"]): StatusMarkState {
  if (phase === "checking" || phase === "downloading") return "running";
  if (phase === "up_to_date" || phase === "updated" || phase === "staged") return "done";
  if (phase === "error" || phase === "shim_required") return "failed";
  return "pending";
}

export function renderUpdateSection(
  status: UpdateStatus,
  supported: boolean,
  markStateOverride?: StatusMarkState,
): string {
  if (!supported) return "";

  const featured = isUpdateFeatured(status);
  const markState = markStateOverride ?? updatePhaseToStatusMark(status.phase);
  let subText = "";
  let tone = "";
  let inlineActionHtml = "";
  let ctaActionHtml = "";

  if (status.phase === "idle") {
    inlineActionHtml = `<button class="update-btn" type="button" data-action="check-update">${LUCIDE_ICONS.refresh}<span>Check</span></button>`;
  } else if (status.phase === "checking") {
    subText = "Checking…";
    inlineActionHtml = `<button class="update-btn" type="button" disabled>Checking…</button>`;
  } else if (status.phase === "up_to_date") {
    subText = "Up to date";
    tone = "ok";
    inlineActionHtml = `<button class="update-btn" type="button" data-action="check-update">${LUCIDE_ICONS.refresh}<span>Check</span></button>`;
  } else if (status.phase === "available" && status.latestVersion) {
    subText = `v${status.latestVersion} is ready`;
    tone = "ok";
    ctaActionHtml = `<button class="update-cta-btn" type="button" data-action="apply-update">${LUCIDE_ICONS.download}<span>Update to v${escapeHtml(status.latestVersion)}</span></button>`;
  } else if (status.phase === "downloading") {
    subText = status.latestVersion ? `Updating to v${status.latestVersion}…` : "Updating…";
    ctaActionHtml = `<button class="update-cta-btn" type="button" disabled><span class="update-cta-spin" aria-hidden="true">${LUCIDE_ICONS.refresh}</span><span>Updating…</span></button>`;
  } else if (status.phase === "updated") {
    subText = `Updated to v${status.currentVersion}`;
    tone = "ok";
    inlineActionHtml = `<button class="update-btn" type="button" data-action="check-update">${LUCIDE_ICONS.refresh}<span>Check</span></button>`;
  } else if (status.phase === "staged" && status.latestVersion) {
    subText = `v${status.latestVersion} ready · restart to finish`;
    tone = "ok";
    ctaActionHtml = `<button class="update-cta-btn" type="button" data-action="relaunch-app">${LUCIDE_ICONS.refresh}<span>Restart to apply v${escapeHtml(status.latestVersion)}</span></button>`;
  } else if (status.phase === "shim_required" && status.latestVersion) {
    subText = `v${status.latestVersion} needs installer re-run`;
    tone = "err";
    const href = status.releaseUrl || `${GITHUB_URL}/releases/latest`;
    ctaActionHtml = `<a class="update-cta-btn" href="${escapeHtml(href)}" target="_blank" rel="noreferrer">${LUCIDE_ICONS.arrowUpRight}<span>Open release</span></a>`;
  } else if (status.phase === "error") {
    subText = status.error || "Update check failed";
    tone = "err";
    inlineActionHtml = `<button class="update-btn" type="button" data-action="check-update">${LUCIDE_ICONS.refresh}<span>Retry</span></button>`;
  }

  const releaseLinkHtml =
    status.releaseUrl &&
    (status.phase === "available" || status.phase === "staged" || status.phase === "updated")
      ? `<a class="update-link" href="${escapeHtml(status.releaseUrl)}" target="_blank" rel="noreferrer">View release notes</a>`
      : "";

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
                  ${releaseLinkHtml}
                </div>
              </div>
              ${inlineActionHtml}
            </div>
            ${ctaActionHtml ? `<div class="update-cta-wrap">${ctaActionHtml}</div>` : ""}
          </div>
        </div>`;
}

export interface UninstallUiState {
  readonly phase: "idle" | "confirm" | "working" | "done" | "error";
  readonly message?: string | null;
}

export function renderManageSection(
  uninstallSupported: boolean,
  uninstallState: UninstallUiState = { phase: "idle" },
): string {
  let uninstallBlock = "";
  if (uninstallSupported) {
    if (uninstallState.phase === "confirm") {
      uninstallBlock = `
        <div class="settings-divider"></div>
        <div class="uninstall-confirm" data-uninstall-confirm="true">
          <div class="uninstall-confirm-copy">Restore stock T3 Code, delete all ContextHUD files, and restart?</div>
          <div class="uninstall-confirm-actions">
            <button class="manage-btn" type="button" data-action="cancel-uninstall">Cancel</button>
            <button class="manage-btn" type="button" data-tone="danger" data-action="confirm-uninstall">${LUCIDE_ICONS.trash}<span>Uninstall &amp; restart</span></button>
          </div>
        </div>`;
    } else if (uninstallState.phase === "working") {
      uninstallBlock = `
        <div class="settings-divider"></div>
        <div class="manage-row">
          <div class="toggle-meta">
            <span class="toggle-label">Uninstalling ContextHUD…</span>
            <span class="toggle-sub">Restoring stock T3 Code</span>
          </div>
          <button class="manage-btn" type="button" data-tone="danger" disabled>Working…</button>
        </div>`;
    } else if (uninstallState.phase === "done") {
      const msg = uninstallState.message || "Uninstall scheduled. Restart T3 Code to finish.";
      uninstallBlock = `
        <div class="settings-divider"></div>
        <div class="uninstall-status">${escapeHtml(msg)}</div>`;
    } else if (uninstallState.phase === "error") {
      const msg = uninstallState.message || "Uninstall failed.";
      uninstallBlock = `
        <div class="settings-divider"></div>
        <div class="uninstall-confirm" data-uninstall-error="true">
          <div class="uninstall-status" data-tone="err">${escapeHtml(msg)}</div>
          <div class="uninstall-confirm-actions">
            <button class="manage-btn" type="button" data-action="cancel-uninstall">Cancel</button>
            <button class="manage-btn" type="button" data-tone="danger" data-action="confirm-uninstall">Retry</button>
          </div>
        </div>`;
    } else {
      uninstallBlock = `
        <div class="settings-divider"></div>
        <div class="manage-row">
          <div class="toggle-meta">
            <span class="toggle-label">Uninstall ContextHUD</span>
            <span class="toggle-sub">Restore stock T3 Code and remove files</span>
          </div>
          <button class="manage-btn" type="button" data-tone="danger" data-action="prompt-uninstall">${LUCIDE_ICONS.trash}<span>Uninstall</span></button>
        </div>`;
    }
  }

  return `
        <div class="settings-group" data-manage-section="true">
          <div class="settings-group-title">Manage</div>
          <div class="settings-card">
            <div class="manage-row">
              <div class="toggle-meta">
                <span class="toggle-label">Hide HUD</span>
                <span class="toggle-sub">Shrink to a tiny corner toggle</span>
              </div>
              <button class="manage-btn" type="button" data-action="hide-hud">${LUCIDE_ICONS.eyeOff}<span>Hide</span></button>
            </div>
            ${uninstallBlock}
          </div>
        </div>`;
}

function renderSettingsPopover(
  settings: OverlaySettings,
  updateStatus: UpdateStatus,
  updaterSupported: boolean,
  uninstallSupported: boolean,
  uninstallState: UninstallUiState,
  moreDisplayOpen: boolean,
  markStateOverride?: StatusMarkState,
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
  const updateJumpHtml = renderUpdateJumpCue(updateStatus, updaterSupported);
  const updateHtml = renderUpdateSection(updateStatus, updaterSupported, markStateOverride);
  const manageHtml = renderManageSection(uninstallSupported, uninstallState);

  return `
    <div class="popover" data-settings-popover="true" role="dialog" aria-label="ContextHUD settings">
      <div class="pop-header">
        <div class="pop-title">Settings</div>
        <button class="icon-btn" type="button" data-action="close-popover" title="Close">${LUCIDE_ICONS.close}</button>
      </div>
      <div class="pop-body">
        <div data-update-jump-slot>${updateJumpHtml}</div>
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
                <span class="toggle-sub">One-click /compact shortcut</span>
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
                <button class="pos-full" type="button" data-action="set-corner" data-value="composer-top" aria-pressed="${isComposerCorner(settings.corner)}">
                  Above composer
                </button>
                <div class="segmented cols-2">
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

            <div class="settings-sub-control">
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

        <div data-update-slot="bottom">${updateHtml}</div>

        <a class="github-btn" data-github-cta="true" href="${GITHUB_URL}" target="_blank" rel="noreferrer">
          <canvas class="github-btn-canvas" aria-hidden="true"></canvas>
          <span class="github-btn-left">
            <span class="github-btn-star" aria-hidden="true">${LUCIDE_ICONS.star}</span>
            <span class="github-btn-copy">
              <span class="github-btn-title">Star ContextHUD on GitHub</span>
              <span class="github-btn-sub">Free and open source, built solo 😊</span>
            </span>
          </span>
          <span class="github-btn-arrow" aria-hidden="true">${LUCIDE_ICONS.arrowUpRight}</span>
        </a>

        <div data-manage-slot="true">${manageHtml}</div>
      </div>
    </div>
  `;
}

function renderDetailsPopover(
  vm: OverlayViewModel,
  settings: OverlaySettings,
  completedOpen: boolean,
  expandedAgents: ReadonlySet<string>,
  showSubagentsInline: boolean,
): string {
  const pctWidth = vm.leadContextPercent ?? 0;
  const turnsLabel =
    vm.totalRequestCount !== null && vm.totalRequestCount > 0
      ? `${vm.totalRequestCount} turn${vm.totalRequestCount === 1 ? "" : "s"} · `
      : "";

  return `
    <div class="popover" role="dialog" aria-label="ContextHUD thread details">
      <div class="pop-header">
        ${vm.provider ? renderProviderIcon(vm.provider, 14) : LUCIDE_ICONS.layers}
        <div class="pop-title" title="${escapeHtml(vm.title)}">${escapeHtml(vm.parent?.model && vm.parent.model !== "unknown model" ? vm.parent.model : vm.title)}</div>
        <button class="icon-btn" type="button" data-action="open-settings" title="Settings">${LUCIDE_ICONS.settings}</button>
        <button class="icon-btn" type="button" data-action="close-popover" title="Close">${LUCIDE_ICONS.close}</button>
      </div>
      <div class="pop-body">
        ${
          !vm.hasThread
            ? `<div class="muted" style="text-align:center;padding:10px 4px;">Open a thread to inspect live usage.</div>`
            : `
              <div class="detail-lead">
                <div class="detail-lead-top">
                  <div class="detail-pct-group">
                    <span class="detail-pct num">${escapeHtml(vm.leadContextLabel)}</span>
                    <span class="detail-ratio num">${escapeHtml(vm.leadContextDetail)}</span>
                  </div>
                  <button class="action-chip" type="button" data-action="compact" title="Insert /compact into the composer">
                    ${LUCIDE_ICONS.minimize}
                    <span>Compact</span>
                  </button>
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

function computeComposerBarSig(
  vm: OverlayViewModel,
  settings: OverlaySettings,
  sideDockShowing: boolean,
  hasNotice: boolean,
  hasUpdateBadge: boolean,
): string {
  const showCachePill = Boolean(settings.showSmartCache && settings.smartCacheStyle === "pill" && vm.smartCache);
  const showCacheBar = Boolean(settings.showSmartCache && settings.smartCacheStyle === "bar" && vm.smartCache);
  const showSubPill = Boolean(vm.subagents.length > 0 && !sideDockShowing);
  return [
    vm.provider,
    settings.showTokenCount ? "1" : "0",
    settings.showPercent ? "1" : "0",
    settings.showProviderIcon ? "1" : "0",
    settings.showBarBreakdown ? "1" : "0",
    showCachePill ? "1" : "0",
    showCacheBar ? "1" : "0",
    showSubPill ? (vm.activeSubagentCount > 0 ? "L" : "S") : "0",
    settings.showCompactButton ? "1" : "0",
    hasNotice ? "1" : "0",
    hasUpdateBadge ? "1" : "0",
  ].join("|");
}

function renderComposerBarHtml(
  vm: OverlayViewModel,
  settings: OverlaySettings,
  popoverMode: PopoverMode,
  popoverTrigger: PopoverTrigger,
  compactNotice: { readonly kind: "ok" | "warn"; readonly text: string } | null,
  sideDockShowing: boolean,
  hasUpdateBadge: boolean,
  initialPctWidth?: number,
): string {
  if (!vm.hasThread || !vm.hasTelemetry) {
    return "";
  }

  const pctWidth = initialPctWidth ?? vm.leadContextPercent ?? 0;
  const showCachePill = settings.showSmartCache && settings.smartCacheStyle === "pill" && vm.smartCache;
  const showCacheBar = settings.showSmartCache && settings.smartCacheStyle === "bar" && vm.smartCache;
  const barSig = computeComposerBarSig(
    vm,
    settings,
    sideDockShowing,
    Boolean(compactNotice),
    hasUpdateBadge,
  );

  const subPillHtml =
    vm.subagents.length > 0 && !sideDockShowing
      ? `<button class="sub-pill num" type="button" data-action="toggle-details" data-trigger="sub" data-sub-pill aria-expanded="${popoverMode === "details" && popoverTrigger === "sub"}" title="${vm.subagents.length} subagent(s) in thread">
           ${vm.activeSubagentCount > 0 ? `<span class="pulse-dot"></span>` : LUCIDE_ICONS.layers}
           <span data-sub-pill-text>${vm.activeSubagentCount > 0 ? `${vm.activeSubagentCount} live` : `${vm.subagents.length}`}</span>
         </button>`
      : "";

  const noticeHtml = compactNotice
    ? `<div class="notice" data-kind="${compactNotice.kind}">${LUCIDE_ICONS.alert}<span>${escapeHtml(compactNotice.text)}</span></div>`
    : "";

  const barTitle = vm.leadAutoCompactNote
    ? `Lead context ${vm.leadContextDetail} (${vm.leadAutoCompactNote}) · Click for breakdown`
    : `Lead context ${vm.leadContextDetail} · Total ${vm.totalTokensLabel} · Click for breakdown`;

  return `
    ${noticeHtml}
    <div class="bar-dock" data-bar-sig="${escapeHtml(barSig)}">
      <div class="bar-scrim"></div>
      <div class="bar-group">
        <div class="ctx-row">
          <button class="ctx-hit-area" type="button" data-action="toggle-details" data-trigger="bar" aria-expanded="${popoverMode === "details" && popoverTrigger === "bar"}" title="${escapeHtml(barTitle)}">
            ${settings.showProviderIcon ? renderProviderIcon(vm.provider, 13) : ""}
            ${settings.showPercent ? `<span class="ctx-pct num" data-lead-pct>${escapeHtml(vm.leadContextLabel)}</span>` : ""}
            <div class="bar-track" data-lead-track data-severity="${vm.leadSeverity}">
              ${renderLeadBarFill(vm, settings, pctWidth, true)}
            </div>
            ${settings.showTokenCount ? `<span class="ctx-tokens num" data-lead-tokens>${escapeHtml(vm.leadContextDetail)}</span>` : ""}
          </button>

          <div class="bar-right">
            ${showCachePill && vm.smartCache ? renderCachePill(vm.smartCache, true) : ""}
            ${subPillHtml}
            ${
              settings.showCompactButton
                ? `<button class="action-chip" type="button" data-action="compact" title="Insert /compact into composer">${LUCIDE_ICONS.minimize}<span>Compact</span></button>`
                : ""
            }
            <button class="icon-btn" type="button" data-action="toggle-settings" aria-pressed="${popoverMode === "settings"}" title="${hasUpdateBadge ? "ContextHUD settings · Update available" : "ContextHUD settings"}">${LUCIDE_ICONS.settings}${hasUpdateBadge ? `<span class="update-dot" aria-hidden="true"></span>` : ""}</button>
          </div>
        </div>

        ${
          showCacheBar && vm.smartCache
            ? `<div class="cache-bar-row" data-action="toggle-details" data-trigger="cache" data-cache-state="${vm.smartCache.state}" title="${escapeHtml(vm.smartCache.pillTitle)}">
                 <span class="cache-bar-label num" data-cache-state="${vm.smartCache.state}" data-cache-label>${escapeHtml(vm.smartCache.pillLabel)}</span>
                 <div class="bar-track cache-track">
                   <div class="bar-fill cache-fill" data-cache-bar data-cache-state="${vm.smartCache.state}" style="width:${vm.smartCache.state === "cold" ? 100 : vm.smartCache.hitPercent}%"></div>
                 </div>
                 <div class="bar-right">
                   <span class="cache-bar-meta num" data-cache-status>${escapeHtml(vm.smartCache.statusLabel)}</span>
                   <span class="cache-bar-spacer"></span>
                 </div>
               </div>`
            : ""
        }
      </div>
    </div>
  `;
}

function renderHiddenChipHtml(): string {
  return `
    <button class="restore-chip" type="button" data-action="show-hud" title="Show ContextHUD" aria-label="Show ContextHUD">
      ${LUCIDE_ICONS.eye}
      <span>HUD</span>
    </button>
  `;
}

function renderCornerPillHtml(
  vm: OverlayViewModel,
  settings: OverlaySettings,
  popoverMode: PopoverMode,
  compactNotice: { readonly kind: "ok" | "warn"; readonly text: string } | null,
  hasUpdateBadge: boolean,
): string {
  if (!vm.hasThread || !vm.hasTelemetry) {
    return "";
  }

  const noticeHtml = compactNotice
    ? `<div class="notice" data-kind="${compactNotice.kind}">${LUCIDE_ICONS.alert}<span>${escapeHtml(compactNotice.text)}</span></div>`
    : "";

  const cacheHtml =
    settings.showSmartCache && vm.smartCache
      ? `<span class="pill-sep"></span>${renderCachePill(vm.smartCache, false)}`
      : "";

  const subHtml =
    vm.activeSubagentCount > 0
      ? `<span class="pill-sep"></span>
         <span style="display:inline-flex;align-items:center;gap:4px;font-size:11px;" class="num" title="${vm.activeSubagentCount} running subagent(s)">
           <span class="pulse-dot"></span>
           <span>${vm.activeSubagentCount}</span>
         </span>`
      : vm.subagents.length > 0
        ? `<span class="pill-sep"></span>
           <span class="muted num" style="display:inline-flex;align-items:center;gap:4px;font-size:11px;" title="${vm.subagents.length} subagent(s) in thread">
             ${LUCIDE_ICONS.layers}
             <span>${vm.subagents.length}</span>
           </span>`
        : "";

  return `
    ${noticeHtml}
    <div style="display:inline-flex;align-items:center;gap:6px;pointer-events:auto;">
      <button class="corner-pill" type="button" data-action="toggle-details" data-align="end" aria-expanded="${popoverMode === "details"}" title="Lead context ${escapeHtml(vm.leadContextDetail)} · Total ${escapeHtml(vm.totalTokensLabel)}">
        ${settings.showProviderIcon ? renderProviderIcon(vm.provider, 13) : ""}
        ${renderContextRing(vm.leadContextPercent, vm.leadSeverity)}
        ${settings.showPercent ? `<span class="num" data-lead-pct style="font-weight:550;">${escapeHtml(vm.leadContextLabel)}</span>` : ""}
        ${settings.showTokenCount ? `<span class="muted num" data-lead-tokens style="font-size:11px;">${escapeHtml(vm.leadContextDetail)}</span>` : ""}
        ${cacheHtml}
        ${subHtml}
      </button>
      <button class="icon-btn" style="background:color-mix(in srgb, var(--card, #18181b) 92%, transparent);border:1px solid var(--border, rgba(255,255,255,0.12));border-radius:999px;width:28px;height:28px;" type="button" data-action="toggle-settings" aria-pressed="${popoverMode === "settings"}" title="${hasUpdateBadge ? "ContextHUD settings · Update available" : "ContextHUD settings"}">
        ${LUCIDE_ICONS.settings}
        ${hasUpdateBadge ? `<span class="update-dot" aria-hidden="true"></span>` : ""}
      </button>
    </div>
  `;
}

export function isLikelyTransientTopComposerRect(
  rect: Pick<DOMRect, "top" | "bottom">,
  viewportHeight: number,
): boolean {
  if (!Number.isFinite(viewportHeight) || viewportHeight < 360) return false;
  return rect.top < viewportHeight * 0.35 && rect.bottom < viewportHeight * 0.65;
}

function isComposerActuallyVisible(composer: HTMLElement, host: HTMLElement): DOMRect | null {
  if (!composer.isConnected) return null;
  const style = window.getComputedStyle(composer);
  if (style.display === "none" || style.visibility === "hidden") return null;
  const opacity = Number.parseFloat(style.opacity || "1");
  if (Number.isFinite(opacity) && opacity <= 0.05) return null;

  const rect = composer.getBoundingClientRect();
  if (rect.width < 180 || rect.height < 24 || rect.bottom <= 0 || rect.top >= window.innerHeight) {
    return null;
  }

  if (typeof document.elementsFromPoint === "function") {
    const cx = Math.min(window.innerWidth - 2, Math.max(2, Math.round(rect.left + rect.width / 2)));
    const cy = Math.min(
      window.innerHeight - 2,
      Math.max(2, Math.round(rect.top + Math.min(24, rect.height / 2))),
    );
    const hits = document.elementsFromPoint(cx, cy);
    const topHit = hits.find((el) => el !== host && !host.contains(el));
    if (topHit && !composer.contains(topHit) && !topHit.contains(composer)) {
      return null;
    }
  }

  return rect;
}

function isElementVisibleRect(el: HTMLElement): DOMRect | null {
  if (!el.isConnected) return null;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return null;
  const opacity = Number.parseFloat(style.opacity || "1");
  if (Number.isFinite(opacity) && opacity <= 0.05) return null;

  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= 0 || rect.top >= window.innerHeight) {
    return null;
  }
  return rect;
}

export function isBottomDockedComposerOverlay(overlay: HTMLElement): boolean {
  const classes = typeof overlay.className === "string" ? overlay.className.split(/\s+/) : [];
  if (classes.includes("inset-0")) return false;
  const rect = overlay.getBoundingClientRect();
  if (rect.top <= 40 && rect.height > window.innerHeight * 0.7) {
    return false;
  }
  return true;
}

export function computeComposerAnchorTop(composer: HTMLElement, rect: DOMRect): number {
  let anchorTop = rect.top;
  const stack = composer.closest<HTMLElement>(COMPOSER_STACK_SELECTOR);
  const overlay = composer.closest<HTMLElement>(COMPOSER_OVERLAY_SELECTOR);

  if (stack && stack !== composer) {
    const stackRect = isElementVisibleRect(stack);
    if (stackRect && stackRect.top < anchorTop && rect.top - stackRect.top <= MAX_STACK_BANNER_RISE_PX) {
      anchorTop = stackRect.top;
    }
  }

  const bannerScopes: HTMLElement[] = [];
  if (overlay) bannerScopes.push(overlay);
  if (stack && (!overlay || !overlay.contains(stack))) bannerScopes.push(stack);

  const maxBannerRise = Math.max(MAX_STACK_BANNER_RISE_PX, window.innerHeight * 0.5);
  for (const scope of bannerScopes) {
    scope.querySelectorAll<HTMLElement>(ATTACHED_BANNER_SELECTOR).forEach((banner) => {
      const bannerRect = isElementVisibleRect(banner);
      if (bannerRect && bannerRect.top < anchorTop && rect.top - bannerRect.top <= maxBannerRise) {
        anchorTop = bannerRect.top;
      }
    });
  }

  return anchorTop;
}

function getChatPaneRight(composer: HTMLElement, composerRect: DOMRect): number {
  let paneRight = window.innerWidth;
  let foundContainer = false;
  let cur: HTMLElement | null = composer.parentElement;

  while (cur && cur !== document.documentElement) {
    const r = cur.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && r.right >= composerRect.right - 2) {
      if (!foundContainer && r.right > composerRect.right + 40) {
        foundContainer = true;
        paneRight = Math.min(window.innerWidth, r.right);
      } else if (foundContainer && r.right < paneRight) {
        paneRight = r.right;
      }
    }
    if (cur === document.body) break;
    cur = cur.parentElement;
  }

  return foundContainer ? paneRight : composerRect.right;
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

export function mountOverlay(bridge: ContextHudBridge): void {
  if (window.__contexthudMounted) return;
  window.__contexthudMounted = true;

  const host = document.createElement("div");
  host.id = "contexthud-overlay-host";
  host.style.display = "none";
  const shadow = host.attachShadow({ mode: "open" });

  const styleEl = document.createElement("style");
  styleEl.textContent = OVERLAY_CSS;

  const root = document.createElement("div");
  root.className = "root";
  const popoverSlot = document.createElement("div");
  popoverSlot.className = "popover-anchor";
  popoverSlot.setAttribute("data-align", "end");
  const barSlot = document.createElement("div");
  const subDockSlot = document.createElement("div");
  subDockSlot.className = "sub-dock-slot";

  root.append(popoverSlot, barSlot, subDockSlot);
  shadow.append(styleEl, root);

  const attachHost = (): void => {
    if (document.body && !host.isConnected) {
      document.body.appendChild(host);
    }
  };

  const remoteStore = installPassiveWebSocketObserver(
    window as unknown as Record<string, unknown>,
  );
  let settings: OverlaySettings = DEFAULT_OVERLAY_SETTINGS;
  let localSnapshot: ThreadSnapshot | null = null;
  let localSnapshotResolved = false;
  let remoteSnapshot: ThreadSnapshot | null = null;
  let snapshot: ThreadSnapshot | null = null;
  let activeThreadId: string | null = null;
  let activeEnvironmentId: string | null = null;
  let activeViaEnvironmentId: string | null = null;

  const refreshEffectiveSnapshot = (): void => {
    snapshot = localSnapshot ?? (localSnapshotResolved ? remoteSnapshot : null);
  };
  const updaterSupported = typeof bridge.checkForUpdates === "function";
  const uninstallSupported = typeof bridge.uninstall === "function";
  let uninstallState: UninstallUiState = { phase: "idle" };
  let updateStatus: UpdateStatus = {
    phase: "idle",
    currentVersion: CONTEXTHUD_VERSION,
    latestVersion: null,
    releaseUrl: null,
    notes: null,
    checkedAt: null,
    error: null,
    minShimVersion: null,
  };
  const restoredState = window.__contexthudReloadState;
  delete window.__contexthudReloadState;
  let popoverMode: PopoverMode = restoredState?.popoverMode ?? "none";
  let preserveRestoredPopover = popoverMode !== "none";
  let awaitingInitialSnapshot = true;
  let pendingHotReloadCelebration = Boolean(restoredState?.fromHotReload);
  let pendingScrollToUpdates = Boolean(restoredState?.fromHotReload);
  let updateMark: StatusMarkController | null = null;
  let githubSpecular: SpecularHandle | null = null;
  let celebrationTimer: ReturnType<typeof setTimeout> | null = null;
  let popoverAlign: PopoverAlign = "end";
  let popoverTrigger: PopoverTrigger = null;
  let popoverClickRatio = 0.5;
  let popoverOriginCss = "bottom center";
  let completedOpen = false;
  let moreDisplayOpen = false;
  let pinnedPanelRect: { readonly left: number; readonly top: number; readonly width: number; readonly height: number } | null = null;
  const expandedAgents = new Set<string>();
  let lastSubDockDataSig = "";
  let compactNotice: { readonly kind: "ok" | "warn"; readonly text: string } | null = null;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  let anchorRaf: number | null = null;
  let anchorGlideUntil = 0;
  let anchorGlideRaf: number | null = null;
  let lastAnchorKey = "";
  let composerAnchored = false;
  let composerVisibleInCorner = false;
  let sideDockRoom = false;
  let observedComposer: HTMLElement | null = null;
  const observedAnchorEls = new Set<HTMLElement>();
  let clearanceStyleEl: HTMLStyleElement | null = null;
  let clearanceOverlayEl: HTMLElement | null = null;
  let lastClearancePx = 0;

  const ROUTE_SETTLE_MAX_WAIT_MS = 450;
  const ROUTE_SETTLE_REQUIRED_FRAMES = 2;
  let initialRouteSynced = false;
  let routeSettled = true;
  let routeTransitionStartedAt = 0;
  let settleRaf: number | null = null;
  let pendingStableRect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly bottom: number;
  } | null = null;
  let stableFrameCount = 0;

  let lastAnimatedThreadId: string | null = null;
  let displayedPct: number | null = null;
  let displayedUsed: number | null = null;
  let barAnimRaf: number | null = null;
  let shimmerTimer: ReturnType<typeof setTimeout> | null = null;

  const cancelBarAnim = (): void => {
    if (barAnimRaf !== null) {
      window.cancelAnimationFrame(barAnimRaf);
      barAnimRaf = null;
    }
  };

  const triggerBarShimmer = (): void => {
    const fill = barSlot.querySelector<HTMLElement>("[data-lead-bar]");
    if (!fill) return;
    fill.classList.remove("is-rising");
    void fill.offsetWidth;
    fill.classList.add("is-rising");
    if (shimmerTimer) clearTimeout(shimmerTimer);
    shimmerTimer = setTimeout(() => {
      fill.classList.remove("is-rising");
      shimmerTimer = null;
    }, 760);
  };

  const animateLeadNumbers = (
    fromPct: number,
    toPct: number,
    fromUsed: number | null,
    toUsed: number | null,
    vm: OverlayViewModel,
  ): void => {
    cancelBarAnim();
    const durationMs = 420;
    const startMs = performance.now();
    const maxTokens = vm.leadMaxTokens;

    const step = (now: number): void => {
      const rawT = Math.min(1, (now - startMs) / durationMs);
      const eased = 1 - Math.pow(1 - rawT, 3);
      const curPct = fromPct + (toPct - fromPct) * eased;
      displayedPct = curPct;

      const pctEl = barSlot.querySelector<HTMLElement>("[data-lead-pct]");
      if (pctEl) {
        pctEl.textContent = rawT >= 1 ? vm.leadContextLabel : formatRatio(curPct / 100);
      }

      if (fromUsed !== null && toUsed !== null) {
        const curUsed = fromUsed + (toUsed - fromUsed) * eased;
        displayedUsed = curUsed;
        const tokEl = barSlot.querySelector<HTMLElement>("[data-lead-tokens]");
        if (tokEl) {
          if (rawT >= 1) {
            tokEl.textContent = vm.leadContextDetail;
          } else {
            const usedStr = formatTokens(Math.round(curUsed));
            tokEl.textContent =
              maxTokens !== null ? `${usedStr} / ${formatTokens(maxTokens)}` : `${usedStr} / ?`;
          }
        }
      }

      if (rawT < 1) {
        barAnimRaf = window.requestAnimationFrame(step);
      } else {
        barAnimRaf = null;
        displayedPct = vm.leadContextPercent;
        displayedUsed = vm.leadUsedTokens;
      }
    };

    barAnimRaf = window.requestAnimationFrame(step);
  };

  const syncCacheDom = (sc: SmartCacheViewModel | null): void => {
    if (!sc) return;
    const showTimer = sc.compactTimer.length > 0;
    shadow.querySelectorAll<HTMLElement>("[data-cache-label]").forEach((el) => {
      if (el.textContent !== sc.pillLabel) el.textContent = sc.pillLabel;
    });
    shadow.querySelectorAll<HTMLElement>("[data-cache-short]").forEach((el) => {
      const short = cacheShortLabel(sc.pillLabel);
      if (el.textContent !== short) el.textContent = short;
    });
    shadow.querySelectorAll<HTMLElement>("[data-cache-sep]").forEach((el) => {
      el.style.display = showTimer ? "" : "none";
    });
    shadow.querySelectorAll<HTMLElement>("[data-cache-footer-sep]").forEach((el) => {
      el.style.display = sc.statusLabel.length > 0 ? "" : "none";
    });
    shadow.querySelectorAll<HTMLElement>("[data-cache-timer]").forEach((el) => {
      el.style.display = showTimer ? "" : "none";
      if (el.textContent !== sc.compactTimer) el.textContent = sc.compactTimer;
    });
    shadow.querySelectorAll<HTMLElement>("[data-cache-icon]").forEach((el) => {
      const nextIcon = getCacheIcon(sc.state);
      if (el.innerHTML !== nextIcon) el.innerHTML = nextIcon;
    });
    shadow.querySelectorAll<HTMLElement>("[data-cache-status]").forEach((el) => {
      if (el.textContent !== sc.statusLabel) el.textContent = sc.statusLabel;
    });
    shadow.querySelectorAll<HTMLElement>("[data-cache-bar]").forEach((el) => {
      el.style.width = `${sc.state === "cold" ? 100 : sc.hitPercent}%`;
    });
    shadow.querySelectorAll<HTMLElement>("[data-cache-explain-title]").forEach((el) => {
      if (el.textContent !== sc.explainTitle) el.textContent = sc.explainTitle;
    });
    shadow.querySelectorAll<HTMLElement>("[data-cache-explain-detail]").forEach((el) => {
      if (el.textContent !== sc.explainDetail) el.textContent = sc.explainDetail;
    });
    shadow.querySelectorAll<HTMLElement>("[data-cache-state]").forEach((el) => {
      if (el.getAttribute("data-cache-state") !== sc.state) {
        el.setAttribute("data-cache-state", sc.state);
      }
      if (
        (el.classList.contains("cache-pill") ||
          el.classList.contains("cache-footer") ||
          el.classList.contains("cache-bar-row")) &&
        el.title !== sc.pillTitle
      ) {
        el.title = sc.pillTitle;
      }
    });
  };

  const ensureClearanceStyle = (): void => {
    const parent = document.head ?? document.documentElement;
    if (!parent) return;
    if (clearanceStyleEl && (clearanceStyleEl.isConnected || clearanceStyleEl.parentElement === parent)) {
      return;
    }
    const existing = parent.querySelector<HTMLStyleElement>(`style[${CLEARANCE_STYLE_ATTR}="true"]`);
    if (existing) {
      clearanceStyleEl = existing;
      if (existing.textContent !== CLEARANCE_STYLE_TEXT) {
        existing.textContent = CLEARANCE_STYLE_TEXT;
      }
      return;
    }
    const el = document.createElement("style");
    el.setAttribute(CLEARANCE_STYLE_ATTR, "true");
    el.textContent = CLEARANCE_STYLE_TEXT;
    parent.appendChild(el);
    clearanceStyleEl = el;
  };

  const clearComposerClearance = (removeStyle = false): void => {
    if (clearanceOverlayEl) {
      clearanceOverlayEl.removeAttribute(CLEARANCE_TARGET_ATTR);
      clearanceOverlayEl = null;
    }
    lastClearancePx = 0;
    document.documentElement?.style.setProperty(CLEARANCE_CSS_VAR, "0px");
    if (removeStyle && clearanceStyleEl) {
      clearanceStyleEl.remove();
      clearanceStyleEl = null;
    }
  };

  const syncComposerClearance = (): void => {
    const barDock = barSlot.querySelector<HTMLElement>(".bar-dock");
    const shouldApply =
      !tornDown &&
      settings.enabled &&
      !settings.hidden &&
      isComposerCorner(settings.corner) &&
      composerAnchored &&
      activeThreadId !== null &&
      host.style.display !== "none" &&
      barSlot.childElementCount > 0 &&
      barDock !== null;

    if (!shouldApply) {
      clearComposerClearance(false);
      return;
    }

    const composer =
      observedComposer && observedComposer.isConnected
        ? observedComposer
        : document.querySelector<HTMLElement>(COMPOSER_SELECTOR);
    const overlay = composer?.closest<HTMLElement>(COMPOSER_OVERLAY_SELECTOR) ?? null;
    if (!overlay || !isBottomDockedComposerOverlay(overlay)) {
      clearComposerClearance(false);
      return;
    }

    const slotHeight = barSlot.getBoundingClientRect().height;
    const dockHeight = barDock.getBoundingClientRect().height;
    const measured = slotHeight > 0 ? slotHeight : dockHeight;
    const fallback = settings.showSmartCache && settings.smartCacheStyle === "bar" ? 64 : 40;
    const barHeight = measured > 0 ? Math.min(240, measured) : fallback;
    const clearancePx = Math.ceil(barHeight + CLEARANCE_EXTRA_PX);

    ensureClearanceStyle();
    if (clearanceOverlayEl && clearanceOverlayEl !== overlay) {
      clearanceOverlayEl.removeAttribute(CLEARANCE_TARGET_ATTR);
    }
    clearanceOverlayEl = overlay;
    if (overlay.getAttribute(CLEARANCE_TARGET_ATTR) !== "true") {
      overlay.setAttribute(CLEARANCE_TARGET_ATTR, "true");
    }
    const cssVal = `${clearancePx}px`;
    if (
      lastClearancePx !== clearancePx ||
      document.documentElement?.style.getPropertyValue(CLEARANCE_CSS_VAR) !== cssVal
    ) {
      lastClearancePx = clearancePx;
      document.documentElement?.style.setProperty(CLEARANCE_CSS_VAR, cssVal);
    }
  };

  const clearInlineCoords = (): void => {
    clearComposerClearance(false);
    host.style.top = "";
    host.style.right = "";
    host.style.bottom = "";
    host.style.left = "";
    host.style.width = "";
    host.style.removeProperty("--t3t-max-pop-h");
    subDockSlot.style.left = "";
    subDockSlot.style.bottom = "";
    subDockSlot.style.width = "";
    subDockSlot.style.removeProperty("--t3t-dock-max-h");
    subDockSlot.removeAttribute("data-visible");
    sideDockRoom = false;
    lastAnchorKey = "";
  };

  const destroyUpdateMark = (): void => {
    if (celebrationTimer) {
      clearTimeout(celebrationTimer);
      celebrationTimer = null;
    }
    updateMark?.destroy();
    updateMark = null;
  };

  const destroyGithubSpecular = (): void => {
    githubSpecular?.destroy();
    githubSpecular = null;
  };

  const syncGithubSpecular = (): void => {
    const cta = popoverSlot.querySelector<HTMLElement>('[data-github-cta="true"]');
    const canvas = cta?.querySelector<HTMLCanvasElement>(".github-btn-canvas") ?? null;
    if (!cta || !canvas) {
      destroyGithubSpecular();
      return;
    }
    if (githubSpecular && githubSpecular.element === cta) return;
    destroyGithubSpecular();
    githubSpecular = attachSpecularRim(cta, canvas, {
      radius: 10,
      intensity: 1.0,
      idleIntensity: 0.3,
      shineSize: 11,
      shineFade: 36,
      thickness: 1.25,
      glow: 1.05,
      proximity: 230,
    });
  };

  const scrollSettingsTo = (dest: number, smooth: boolean): void => {
    const popBody = popoverSlot.querySelector<HTMLElement>(".pop-body");
    if (!popBody) return;
    if (smooth && typeof popBody.scrollTo === "function") {
      popBody.scrollTo({ top: dest, behavior: "smooth" });
    } else {
      popBody.scrollTop = dest;
    }
  };

  const scrollSettingsToUpdates = (smooth: boolean): void => {
    const popBody = popoverSlot.querySelector<HTMLElement>(".pop-body");
    if (!popBody) return;
    const maxScroll = Math.max(0, popBody.scrollHeight - popBody.clientHeight);
    const section = popBody.querySelector<HTMLElement>('[data-update-section="true"]');
    let dest = maxScroll > 0 ? maxScroll : popBody.scrollHeight;
    if (section) {
      const sectionRect =
        typeof section.getBoundingClientRect === "function" ? section.getBoundingClientRect() : null;
      const bodyRect =
        typeof popBody.getBoundingClientRect === "function" ? popBody.getBoundingClientRect() : null;
      if (sectionRect && bodyRect && Math.abs(sectionRect.top - bodyRect.top) > 0.5) {
        const relativeTop = sectionRect.top - bodyRect.top + popBody.scrollTop;
        dest = Math.min(maxScroll, Math.max(0, Math.round(relativeTop - 8)));
      } else if (typeof section.offsetTop === "number" && section.offsetTop > 0) {
        dest = Math.min(maxScroll, Math.max(0, section.offsetTop - 8));
      }
    }
    scrollSettingsTo(dest, smooth);
  };

  const scrollSettingsToManage = (smooth: boolean): void => {
    const popBody = popoverSlot.querySelector<HTMLElement>(".pop-body");
    if (!popBody) return;
    const maxScroll = Math.max(0, popBody.scrollHeight - popBody.clientHeight);
    const dest = maxScroll > 0 ? maxScroll : popBody.scrollHeight;
    scrollSettingsTo(dest, smooth);
  };

  const triggerHotReloadCelebration = (mark: StatusMarkController): void => {
    pendingHotReloadCelebration = false;
    mark.setState("running");
    if (celebrationTimer) clearTimeout(celebrationTimer);
    celebrationTimer = setTimeout(() => {
      celebrationTimer = null;
      if (!tornDown && updateMark === mark && updateStatus.phase === "updated") {
        mark.setState("done");
      }
    }, 260);
  };

  const syncUpdateMark = (): void => {
    const slot = popoverSlot.querySelector<HTMLElement>("[data-update-mark-slot]");
    if (!slot || !updaterSupported) {
      destroyUpdateMark();
      return;
    }
    const targetState = updatePhaseToStatusMark(updateStatus.phase);
    if (updateMark) {
      slot.replaceChildren(updateMark.element);
      if (pendingHotReloadCelebration && updateStatus.phase === "updated") {
        triggerHotReloadCelebration(updateMark);
      } else {
        updateMark.setState(targetState);
      }
      return;
    }
    const markEl = slot.querySelector<HTMLElement>(".status-mark");
    if (!markEl) return;

    if (pendingHotReloadCelebration && updateStatus.phase === "updated") {
      updateMark = new StatusMarkController(markEl, { status: "running", size: 18, strokeWidth: 2 });
      triggerHotReloadCelebration(updateMark);
    } else {
      updateMark = new StatusMarkController(markEl, { status: targetState, size: 18, strokeWidth: 2 });
    }
  };

  const renderUpdateSectionInPlace = (): boolean => {
    if (popoverMode !== "settings") return false;
    const settingsPop = popoverSlot.querySelector<HTMLElement>('[data-settings-popover="true"]');
    if (!settingsPop) return false;
    const jumpSlot = settingsPop.querySelector<HTMLElement>("[data-update-jump-slot]");
    const bottomSlot = settingsPop.querySelector<HTMLElement>('[data-update-slot="bottom"]');
    if (!bottomSlot) return false;

    const markOverride: StatusMarkState | undefined =
      pendingHotReloadCelebration && updateStatus.phase === "updated" ? "running" : undefined;
    if (jumpSlot) {
      jumpSlot.innerHTML = renderUpdateJumpCue(updateStatus, updaterSupported);
    }
    bottomSlot.innerHTML = renderUpdateSection(updateStatus, updaterSupported, markOverride);
    if (pendingScrollToUpdates && updateStatus.phase === "updated") {
      pendingScrollToUpdates = false;
      scrollSettingsToUpdates(false);
    }
    syncUpdateMark();
    return true;
  };

  const renderManageSectionInPlace = (): boolean => {
    if (popoverMode !== "settings") return false;
    const settingsPop = popoverSlot.querySelector<HTMLElement>('[data-settings-popover="true"]');
    const manageSlot = settingsPop?.querySelector<HTMLElement>('[data-manage-slot="true"]');
    if (!manageSlot) return false;
    manageSlot.innerHTML = renderManageSection(uninstallSupported, uninstallState);
    return true;
  };

  const resetUninstallPromptIfIdle = (): void => {
    if (uninstallState.phase === "confirm" || uninstallState.phase === "error") {
      uninstallState = { phase: "idle" };
    }
  };

  const isSettingsMounted = (): boolean =>
    popoverMode === "settings" && popoverSlot.childElementCount > 0;

  const hideAll = (clearPopover = true): void => {
    clearComposerClearance(false);
    cancelBarAnim();
    destroyUpdateMark();
    destroyGithubSpecular();
    host.style.display = "none";
    if (clearPopover) {
      popoverMode = "none";
      popoverTrigger = null;
      preserveRestoredPopover = false;
    }
    popoverSlot.innerHTML = "";
    barSlot.innerHTML = "";
    subDockSlot.removeAttribute("data-visible");
    subDockSlot.innerHTML = "";
    lastSubDockDataSig = "";
  };

  const syncObservedElements = (composer: HTMLElement): void => {
    observedComposer = composer;
    if (!resizeObserver) return;

    const nextObserved = new Set<HTMLElement>();
    let cur: HTMLElement | null = composer;
    let depth = 0;
    while (cur && depth < 10) {
      // Skip [data-chat-composer-overlay] so our clearance padding-top never retriggers anchor glides.
      if (cur.getAttribute("data-chat-composer-overlay") !== "true") {
        nextObserved.add(cur);
      }
      if (cur === document.body) break;
      cur = cur.parentElement;
      depth += 1;
    }

    const stack = composer.closest<HTMLElement>(COMPOSER_STACK_SELECTOR);
    if (stack) {
      nextObserved.add(stack);
      for (const child of Array.from(stack.children)) {
        nextObserved.add(child as HTMLElement);
      }
    }

    const overlay = composer.closest<HTMLElement>(COMPOSER_OVERLAY_SELECTOR);
    const bannerScope = overlay ?? stack;
    if (bannerScope) {
      bannerScope.querySelectorAll<HTMLElement>(ATTACHED_BANNER_SELECTOR).forEach((banner) => {
        nextObserved.add(banner);
      });
    }

    for (const prev of observedAnchorEls) {
      if (!nextObserved.has(prev)) {
        resizeObserver.unobserve(prev);
        observedAnchorEls.delete(prev);
      }
    }
    for (const next of nextObserved) {
      if (!observedAnchorEls.has(next)) {
        resizeObserver.observe(next);
        observedAnchorEls.add(next);
      }
    }
  };

  const findVisibleComposer = (): { readonly composer: HTMLElement; readonly rect: DOMRect } | null => {
    const composer = document.querySelector<HTMLElement>(COMPOSER_SELECTOR);
    if (!composer) return null;
    const rect = isComposerActuallyVisible(composer, host);
    if (!rect) return null;
    return { composer, rect };
  };

  const cancelRouteSettle = (): void => {
    if (settleRaf !== null) {
      window.cancelAnimationFrame(settleRaf);
      settleRaf = null;
    }
  };

  const stepRouteSettle = (): void => {
    if (tornDown || !activeThreadId || routeSettled) return;
    const found = findVisibleComposer();
    const elapsed = performance.now() - routeTransitionStartedAt;
    if (found) {
      const transientTop = isLikelyTransientTopComposerRect(found.rect, window.innerHeight);
      if (!transientTop || elapsed >= ROUTE_SETTLE_MAX_WAIT_MS) {
        const nextRect = {
          left: found.rect.left,
          top: found.rect.top,
          width: found.rect.width,
          bottom: found.rect.bottom,
        };
        if (
          pendingStableRect &&
          Math.abs(pendingStableRect.top - nextRect.top) <= 2 &&
          Math.abs(pendingStableRect.left - nextRect.left) <= 2 &&
          Math.abs(pendingStableRect.width - nextRect.width) <= 2
        ) {
          stableFrameCount += 1;
        } else {
          pendingStableRect = nextRect;
          stableFrameCount = 1;
        }
        if (stableFrameCount >= ROUTE_SETTLE_REQUIRED_FRAMES || elapsed >= ROUTE_SETTLE_MAX_WAIT_MS) {
          routeSettled = true;
          pendingStableRect = null;
          stableFrameCount = 0;
          if (isSettingsMounted()) renderBarOnly();
          else renderAll();
          return;
        }
      } else {
        pendingStableRect = null;
        stableFrameCount = 0;
      }
    } else {
      pendingStableRect = null;
      stableFrameCount = 0;
    }

    settleRaf = window.requestAnimationFrame(() => {
      settleRaf = null;
      stepRouteSettle();
    });
  };

  const scheduleRouteSettle = (): void => {
    if (tornDown || routeSettled || !activeThreadId || settleRaf !== null) return;
    settleRaf = window.requestAnimationFrame(() => {
      settleRaf = null;
      stepRouteSettle();
    });
  };

  const beginRouteSettle = (): void => {
    cancelRouteSettle();
    routeSettled = false;
    routeTransitionStartedAt = performance.now();
    pendingStableRect = null;
    stableFrameCount = 0;
    scheduleRouteSettle();
  };

  const applyAnchorPosition = (syncClearance = true): boolean => {
    host.setAttribute("data-corner", settings.corner);
    if (!isComposerCorner(settings.corner)) {
      clearInlineCoords();
      composerAnchored = false;
      return false;
    }

    const composer = document.querySelector<HTMLElement>(COMPOSER_SELECTOR);
    if (!composer) {
      clearInlineCoords();
      composerAnchored = false;
      return false;
    }

    syncObservedElements(composer);

    const rect = isComposerActuallyVisible(composer, host);
    if (!rect) {
      clearInlineCoords();
      composerAnchored = false;
      return false;
    }

    const anchorTop = computeComposerAnchorTop(composer, rect);
    const left = Math.max(8, Math.round(rect.left));
    const width = Math.min(Math.round(rect.width), Math.max(180, window.innerWidth - left - 8));
    const bottom = Math.max(12, Math.round(window.innerHeight - anchorTop + 8));
    const maxPopHeight = Math.max(200, Math.min(480, Math.round(anchorTop - 56)));
    const chatRight = Math.round(getChatPaneRight(composer, rect));
    const rightGutter = Math.max(0, chatRight - Math.round(rect.right));
    const canShowDock = settings.showSubagentSideDock && rightGutter >= 224;
    const dockBottom = Math.max(14, Math.round(window.innerHeight - rect.bottom));
    const dockMaxHeight = Math.max(180, Math.min(360, Math.round(rect.bottom - 56)));

    const nextKey = `${left}|${width}|${bottom}|${maxPopHeight}|${chatRight}|${canShowDock ? 1 : 0}|${dockBottom}|${dockMaxHeight}`;
    if (nextKey !== lastAnchorKey) {
      lastAnchorKey = nextKey;
      host.style.top = "auto";
      host.style.right = "auto";
      host.style.left = `${left}px`;
      host.style.width = `${width}px`;
      host.style.bottom = `${bottom}px`;
      host.style.setProperty("--t3t-max-pop-h", `${maxPopHeight}px`);

      if (canShowDock) {
        const dockLeft = Math.round(rect.right + 14);
        const dockWidth = Math.min(252, Math.max(196, Math.round(rightGutter - 28)));
        subDockSlot.style.left = `${dockLeft}px`;
        subDockSlot.style.bottom = `${dockBottom}px`;
        subDockSlot.style.width = `${dockWidth}px`;
        subDockSlot.style.setProperty("--t3t-dock-max-h", `${dockMaxHeight}px`);
      } else {
        subDockSlot.removeAttribute("data-visible");
      }
    }

    composerAnchored = true;
    sideDockRoom = canShowDock;
    if (syncClearance) {
      syncComposerClearance();
    }
    return true;
  };

  // Corner pill modes sit at the window edge, so a narrow chat pane can push the composer
  // underneath them. When they collide, the pill sheds detail one step at a time
  // (1: "Cache" word, 2: cache percent, 3: token count). Only if the smallest pill still
  // collides does it lift to sit just above the composer.
  const setCornerSqueeze = (level: number): void => {
    const next = String(level);
    if (host.getAttribute("data-squeeze") !== next) host.setAttribute("data-squeeze", next);
  };

  const syncCornerFit = (composerRect?: DOMRect | null): void => {
    const corner = host.getAttribute("data-corner");
    const bottomCorner = corner === "bottom-right" || corner === "bottom-left";
    // Only a bottom corner pill owns its bottom offset here. The composer bar's offset belongs to
    // applyAnchorPosition: clearing it (e.g. while a thread switch briefly unanchors the bar) would
    // drop the bar onto the composer, and the unchanged anchor key would never put it back.
    if (composerAnchored || !bottomCorner) {
      setCornerSqueeze(0);
      return;
    }
    const c =
      host.style.display !== "none" && barSlot.childElementCount > 0
        ? composerRect === undefined
          ? findVisibleComposer()?.rect ?? null
          : composerRect
        : null;
    const gap = CORNER_COMPOSER_GAP_PX;
    const overlaps = (): boolean => {
      if (!c) return false;
      const bar = barSlot.getBoundingClientRect();
      if (bar.width <= 0 || bar.height <= 0) return false;
      const restBottom = window.innerHeight - CORNER_EDGE_PX;
      const restTop = restBottom - bar.height;
      const overlapsX = bar.left < c.right + gap && bar.right > c.left - gap;
      const overlapsY = restTop < c.bottom + gap && restBottom > c.top - gap;
      return overlapsX && overlapsY;
    };

    let level = 0;
    setCornerSqueeze(level);
    while (level < CORNER_SQUEEZE_MAX && overlaps()) {
      level += 1;
      setCornerSqueeze(level);
    }

    let lift = "";
    let maxPop = "";
    if (c && overlaps()) {
      const barHeight = barSlot.getBoundingClientRect().height;
      const bottom = Math.max(CORNER_EDGE_PX, Math.round(window.innerHeight - c.top + gap));
      lift = `${bottom}px`;
      maxPop = `${Math.max(200, Math.min(460, Math.round(window.innerHeight - bottom - barHeight - 56)))}px`;
    }
    if (host.style.bottom !== lift) host.style.bottom = lift;
    if (maxPop) {
      host.style.setProperty("--t3t-max-pop-h", maxPop);
    } else {
      host.style.removeProperty("--t3t-max-pop-h");
    }
  };

  const syncSubagentDisclosureDom = (): void => {
    shadow.querySelectorAll<HTMLElement>('.sub-dock-card[data-dock-mode="done-only"]').forEach((card) => {
      card.setAttribute("data-expanded", String(completedOpen));
    });
    shadow.querySelectorAll<HTMLElement>(".sub-group").forEach((group) => {
      group.setAttribute("data-open", String(completedOpen));
    });
    shadow.querySelectorAll<HTMLElement>('[data-action="toggle-completed"]').forEach((btn) => {
      btn.setAttribute("aria-expanded", String(completedOpen));
      btn.querySelectorAll<HTMLElement>(".chev, .chev-up").forEach((chev) => {
        chev.setAttribute("data-open", String(completedOpen));
      });
    });
    shadow.querySelectorAll<HTMLElement>("[data-completed-collapse]").forEach((el) => {
      el.setAttribute("data-open", String(completedOpen));
    });
    shadow.querySelectorAll<HTMLElement>('[data-action="toggle-agent"]').forEach((btn) => {
      const id = btn.dataset["agentId"] ?? "";
      const open = expandedAgents.has(id);
      btn.setAttribute("aria-expanded", String(open));
      btn.querySelectorAll<HTMLElement>(".chev").forEach((chev) => {
        chev.setAttribute("data-open", String(open));
      });
    });
    shadow.querySelectorAll<HTMLElement>("[data-agent-collapse]").forEach((el) => {
      const id = el.dataset["agentCollapse"] ?? "";
      el.setAttribute("data-open", String(expandedAgents.has(id)));
    });
  };

  const renderSideDockOnly = (vm?: OverlayViewModel): void => {
    if (
      !settings.enabled ||
      settings.hidden ||
      !activeThreadId ||
      !composerAnchored ||
      !sideDockRoom ||
      !settings.showSubagentSideDock
    ) {
      subDockSlot.removeAttribute("data-visible");
      subDockSlot.innerHTML = "";
      lastSubDockDataSig = "";
      return;
    }
    const model = vm ?? buildOverlayViewModel(snapshot, settings);
    if (!model.hasThread || !model.hasTelemetry || model.subagents.length === 0) {
      subDockSlot.removeAttribute("data-visible");
      subDockSlot.innerHTML = "";
      lastSubDockDataSig = "";
      return;
    }
    const nextDataSig = computeSubDockDataSig(model);
    if (nextDataSig === lastSubDockDataSig && subDockSlot.childElementCount > 0) {
      subDockSlot.setAttribute("data-visible", "true");
      syncSubagentDisclosureDom();
      return;
    }
    lastSubDockDataSig = nextDataSig;
    const existingBody = subDockSlot.querySelector<HTMLElement>(".sub-dock-body");
    const prevScrollTop = existingBody?.scrollTop ?? 0;
    subDockSlot.innerHTML = renderSubagentsSideDock(model, completedOpen, expandedAgents);
    subDockSlot.setAttribute("data-visible", "true");
    const nextBody = subDockSlot.querySelector<HTMLElement>(".sub-dock-body");
    if (nextBody && prevScrollTop > 0) {
      nextBody.scrollTop = prevScrollTop;
    }
  };

  const renderBarOnly = (): void => {
    attachHost();
    root.setAttribute("data-bar-size", settings.barSize);
    root.setAttribute("data-bar-end", settings[barEndRoundedKey(settings)] ? "round" : "flat");

    const vm = buildOverlayViewModel(snapshot, settings);
    if (!settings.enabled || !activeThreadId || !vm.hasThread || !vm.hasTelemetry) {
      const waitingForInitialTelemetry =
        settings.enabled && preserveRestoredPopover && awaitingInitialSnapshot;
      composerVisibleInCorner = false;
      hideAll(!waitingForInitialTelemetry);
      return;
    }

    if (!routeSettled) {
      composerVisibleInCorner = false;
      hideAll(!preserveRestoredPopover);
      scheduleRouteSettle();
      return;
    }

    const visibleComposer = findVisibleComposer();
    if (!visibleComposer) {
      clearInlineCoords();
      composerAnchored = false;
      composerVisibleInCorner = false;
      hideAll(!preserveRestoredPopover);
      return;
    }

    if (settings.hidden) {
      cancelBarAnim();
      clearInlineCoords();
      composerAnchored = false;
      composerVisibleInCorner = true;
      host.setAttribute("data-corner", isComposerCorner(settings.corner) ? "bottom-right" : settings.corner);
      host.style.display = "";
      root.className = "root corner-shell";
      subDockSlot.removeAttribute("data-visible");
      subDockSlot.innerHTML = "";
      lastSubDockDataSig = "";
      if (!barSlot.querySelector(".restore-chip")) {
        barSlot.innerHTML = renderHiddenChipHtml();
      }
      syncCornerFit(visibleComposer.rect);
      return;
    }

    const wantsComposer = isComposerCorner(settings.corner);
    if (
      wantsComposer &&
      !composerAnchored &&
      isLikelyTransientTopComposerRect(visibleComposer.rect, window.innerHeight) &&
      performance.now() - routeTransitionStartedAt < ROUTE_SETTLE_MAX_WAIT_MS
    ) {
      clearInlineCoords();
      composerAnchored = false;
      hideAll(!preserveRestoredPopover);
      beginRouteSettle();
      return;
    }

    const anchored = applyAnchorPosition(false);
    if (wantsComposer && !anchored) {
      hideAll(!preserveRestoredPopover);
      return;
    }
    composerVisibleInCorner = !wantsComposer;

    host.style.display = "";
    root.className = anchored ? "root composer-shell" : "root corner-shell";
    const sideDockShowing =
      anchored && sideDockRoom && settings.showSubagentSideDock && vm.subagents.length > 0;

    const sameThread = lastAnimatedThreadId === activeThreadId;
    const prevPct = sameThread ? displayedPct : null;
    const prevUsed = sameThread ? displayedUsed : null;
    const nextPct = vm.leadContextPercent;
    const nextUsed = vm.leadUsedTokens;
    const pctChanged = prevPct !== null && nextPct !== null && Math.abs(nextPct - prevPct) >= 0.1;
    const usedChanged = prevUsed !== null && nextUsed !== null && Math.round(prevUsed) !== Math.round(nextUsed);
    const rising =
      (prevPct !== null && nextPct !== null && nextPct > prevPct + 0.05) ||
      (prevUsed !== null && nextUsed !== null && nextUsed > prevUsed);

    const updateBadge = hasPendingUpdateBadge(updateStatus);

    if (anchored) {
      const nextSig = computeComposerBarSig(
        vm,
        settings,
        sideDockShowing,
        Boolean(compactNotice),
        updateBadge,
      );
      const existingDock = barSlot.querySelector<HTMLElement>(".bar-dock");
      if (sameThread && existingDock && existingDock.dataset["barSig"] === nextSig) {
        const hit = barSlot.querySelector<HTMLElement>(".ctx-hit-area");
        if (hit) {
          hit.setAttribute("aria-expanded", String(popoverMode === "details" && popoverTrigger === "bar"));
          hit.title = vm.leadAutoCompactNote
            ? `Lead context ${vm.leadContextDetail} (${vm.leadAutoCompactNote}) · Click for breakdown`
            : `Lead context ${vm.leadContextDetail} · Total ${vm.totalTokensLabel} · Click for breakdown`;
        }
        const subBtn = barSlot.querySelector<HTMLElement>("[data-sub-pill]");
        if (subBtn) {
          subBtn.setAttribute("aria-expanded", String(popoverMode === "details" && popoverTrigger === "sub"));
          subBtn.title = `${vm.subagents.length} subagent(s) in thread`;
          const subText = subBtn.querySelector<HTMLElement>("[data-sub-pill-text]");
          if (subText) {
            subText.textContent =
              vm.activeSubagentCount > 0 ? `${vm.activeSubagentCount} live` : `${vm.subagents.length}`;
          }
        }
        const settingsBtn = barSlot.querySelector<HTMLElement>('[data-action="toggle-settings"]');
        if (settingsBtn) {
          settingsBtn.setAttribute("aria-pressed", String(popoverMode === "settings"));
        }
        const track = barSlot.querySelector<HTMLElement>("[data-lead-track]");
        if (track) {
          track.setAttribute("data-severity", vm.leadSeverity);
        }
        const fill = barSlot.querySelector<HTMLElement>("[data-lead-bar]");
        if (fill) {
          fill.setAttribute("data-severity", vm.leadSeverity);
          fill.style.width = `${nextPct ?? 0}%`;
          if (settings.showBarBreakdown) {
            const nonZero = vm.parent?.breakdownBars.filter((b) => b.rawTokens > 0) ?? [];
            if (nonZero.length > 0) {
              fill.setAttribute("data-breakdown", "true");
              const segHtml = nonZero
                .map(
                  (b) =>
                    `<div class="bar-seg seg-${b.kind}" style="flex:${b.rawTokens} 1 0%" title="${escapeHtml(`${b.label}: ${b.value} (${b.percent}%)`)}"></div>`,
                )
                .join("");
              if (fill.innerHTML !== segHtml) fill.innerHTML = segHtml;
            } else {
              fill.removeAttribute("data-breakdown");
              if (fill.innerHTML !== "") fill.innerHTML = "";
            }
          } else {
            fill.removeAttribute("data-breakdown");
            if (fill.innerHTML !== "") fill.innerHTML = "";
          }
          if (rising) triggerBarShimmer();
        }
        syncCacheDom(vm.smartCache);
        if (pctChanged || usedChanged) {
          animateLeadNumbers(prevPct ?? nextPct ?? 0, nextPct ?? 0, prevUsed, nextUsed, vm);
        } else {
          const pctEl = barSlot.querySelector<HTMLElement>("[data-lead-pct]");
          if (pctEl) pctEl.textContent = vm.leadContextLabel;
          const tokEl = barSlot.querySelector<HTMLElement>("[data-lead-tokens]");
          if (tokEl) tokEl.textContent = vm.leadContextDetail;
          displayedPct = nextPct;
          displayedUsed = nextUsed;
        }
      } else {
        const seedPct = sameThread && pctChanged && prevPct !== null ? prevPct : undefined;
        barSlot.innerHTML = renderComposerBarHtml(
          vm,
          settings,
          popoverMode,
          popoverTrigger,
          compactNotice,
          sideDockShowing,
          updateBadge,
          seedPct,
        );
        if (seedPct !== undefined && nextPct !== null) {
          const targetWidth = `${nextPct}%`;
          window.requestAnimationFrame(() => {
            const fill = barSlot.querySelector<HTMLElement>("[data-lead-bar]");
            if (fill) {
              fill.style.width = targetWidth;
              if (rising) triggerBarShimmer();
            }
          });
          animateLeadNumbers(seedPct, nextPct, prevUsed, nextUsed, vm);
        } else {
          displayedPct = nextPct;
          displayedUsed = nextUsed;
        }
      }
    } else {
      barSlot.innerHTML = renderCornerPillHtml(vm, settings, popoverMode, compactNotice, updateBadge);
      if (sameThread && (pctChanged || usedChanged)) {
        animateLeadNumbers(prevPct ?? nextPct ?? 0, nextPct ?? 0, prevUsed, nextUsed, vm);
      } else {
        displayedPct = nextPct;
        displayedUsed = nextUsed;
      }
    }

    lastAnimatedThreadId = activeThreadId;
    renderSideDockOnly(vm);
    syncCornerFit(visibleComposer.rect);
    syncComposerClearance();
  };

  const settingsPanelEl = (): HTMLElement | null =>
    popoverSlot.querySelector<HTMLElement>("[data-settings-popover]");

  const applyPanelPin = (): void => {
    const pop = settingsPanelEl();
    if (!pop || !pinnedPanelRect) return;
    pop.setAttribute("data-pinned", "true");
    pop.style.left = `${pinnedPanelRect.left}px`;
    pop.style.top = `${pinnedPanelRect.top}px`;
    pop.style.width = `${pinnedPanelRect.width}px`;
    pop.style.height = `${pinnedPanelRect.height}px`;
  };

  const pinSettingsPanel = (): void => {
    if (pinnedPanelRect) return;
    const pop = settingsPanelEl();
    if (!pop) return;
    const r = pop.getBoundingClientRect();
    pinnedPanelRect = { left: r.left, top: r.top, width: r.width, height: r.height };
    applyPanelPin();
  };

  const releasePanelPin = (): void => {
    if (!pinnedPanelRect) return;
    pinnedPanelRect = null;
    const pop = settingsPanelEl();
    if (!pop) return;
    const first = pop.getBoundingClientRect();
    pop.removeAttribute("data-pinned");
    pop.style.left = pop.style.top = pop.style.width = pop.style.height = "";
    const last = pop.getBoundingClientRect();
    const dx = first.left - last.left;
    const dy = first.top - last.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    pop.style.transition = "none";
    pop.style.transform = `translate(${dx}px, ${dy}px)`;
    void pop.offsetWidth;
    pop.style.transition = "transform 520ms cubic-bezier(0.22, 1, 0.36, 1)";
    pop.style.transform = "";
    pop.addEventListener("transitionend", () => { pop.style.transition = ""; }, { once: true });
  };

  const renderPopoverOnly = (): void => {
    const vm = buildOverlayViewModel(snapshot, settings);
    if (popoverMode !== "settings") pinnedPanelRect = null;
    if (
      !settings.enabled ||
      settings.hidden ||
      !activeThreadId ||
      !vm.hasThread ||
      !vm.hasTelemetry ||
      popoverMode === "none" ||
      (isComposerCorner(settings.corner) && !composerAnchored)
    ) {
      destroyUpdateMark();
      destroyGithubSpecular();
      pinnedPanelRect = null;
      popoverSlot.innerHTML = "";
      return;
    }

    const effectiveAlign: PopoverAlign = composerAnchored ? popoverAlign : "end";
    popoverSlot.setAttribute("data-align", effectiveAlign);
    if (effectiveAlign === "cursor") {
      popoverSlot.style.setProperty("--t3t-pop-ratio", popoverClickRatio.toFixed(4));
      popoverSlot.style.setProperty("--t3t-pop-origin", popoverOriginCss);
    } else {
      popoverSlot.style.removeProperty("--t3t-pop-ratio");
      popoverSlot.style.removeProperty("--t3t-pop-origin");
    }
    const existingBody = popoverSlot.querySelector<HTMLElement>(".pop-body");
    const prevScrollTop = existingBody?.scrollTop ?? 0;

    if (popoverMode === "settings") {
      const existingMark = updateMark;
      const markOverride: StatusMarkState | undefined =
        pendingHotReloadCelebration && updateStatus.phase === "updated" ? "running" : undefined;
      destroyGithubSpecular();
      popoverSlot.innerHTML = renderSettingsPopover(
        settings,
        updateStatus,
        updaterSupported,
        uninstallSupported,
        uninstallState,
        moreDisplayOpen,
        markOverride,
      );
      applyPanelPin();
      if (existingMark) {
        updateMark = existingMark;
      }
      syncUpdateMark();
      syncGithubSpecular();
    } else {
      destroyUpdateMark();
      destroyGithubSpecular();
      const sideDockShowing =
        composerAnchored &&
        sideDockRoom &&
        settings.showSubagentSideDock &&
        vm.subagents.length > 0;
      popoverSlot.innerHTML = renderDetailsPopover(
        vm,
        settings,
        completedOpen,
        expandedAgents,
        !sideDockShowing,
      );
    }

    preserveRestoredPopover = false;

    const nextBody = popoverSlot.querySelector<HTMLElement>(".pop-body");
    if (popoverMode === "settings" && pendingScrollToUpdates && updateStatus.phase === "updated") {
      pendingScrollToUpdates = false;
      scrollSettingsToUpdates(false);
    } else if (nextBody && prevScrollTop > 0) {
      nextBody.scrollTop = prevScrollTop;
    }
  };

  const renderAll = (): void => {
    renderBarOnly();
    renderPopoverOnly();
  };

  const runAnchorCheck = (): void => {
    if (!activeThreadId || !snapshot || !settings.enabled) return;
    if (!routeSettled) {
      scheduleRouteSettle();
      return;
    }
    if (settings.hidden || !isComposerCorner(settings.corner)) {
      const found = findVisibleComposer();
      const visible = found !== null;
      if (visible !== composerVisibleInCorner) {
        composerVisibleInCorner = visible;
        renderAll();
      } else {
        syncCornerFit(found?.rect ?? null);
      }
      return;
    }
    const wasAnchored = composerAnchored;
    const hadDockRoom = sideDockRoom;
    const nowAnchored = applyAnchorPosition();
    if (wasAnchored !== nowAnchored || hadDockRoom !== sideDockRoom) {
      renderAll();
    }
  };

  const scheduleAnchor = (): void => {
    if (anchorRaf !== null) return;
    anchorRaf = window.requestAnimationFrame(() => {
      anchorRaf = null;
      runAnchorCheck();
    });
  };

  const startAnchorGlide = (durationMs = 420): void => {
    if (!activeThreadId || !snapshot || !settings.enabled || settings.hidden || !isComposerCorner(settings.corner)) return;
    anchorGlideUntil = Math.max(anchorGlideUntil, performance.now() + durationMs);
    if (anchorGlideRaf !== null) return;
    const tick = (now: number): void => {
      runAnchorCheck();
      if (now < anchorGlideUntil) {
        anchorGlideRaf = window.requestAnimationFrame(tick);
      } else {
        anchorGlideRaf = null;
      }
    };
    anchorGlideRaf = window.requestAnimationFrame(tick);
  };

  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
          scheduleAnchor();
          startAnchorGlide(260);
        })
      : null;

  const barResizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
          syncComposerClearance();
          syncCornerFit();
        })
      : null;
  barResizeObserver?.observe(barSlot);

  const anchorInterval = window.setInterval(() => {
    if (activeThreadId && snapshot && settings.enabled) {
      runAnchorCheck();
    }
  }, 160);

  const tickSmartCache = (): void => {
    if (!snapshot?.smartCache || !settings.enabled || settings.hidden || !settings.showSmartCache || !activeThreadId) {
      return;
    }
    const sc = buildSmartCacheViewModel(snapshot.smartCache, Date.now());
    syncCacheDom(sc);
  };
  const cacheInterval = window.setInterval(tickSmartCache, 1000);

  let tornDown = false;
  const listenerAbort = new AbortController();
  const { signal } = listenerAbort;
  let mutationObserver: MutationObserver | null = null;
  let unsubSnapshot: (() => void) | null = null;
  let unsubRemote: (() => void) | null = null;
  let unsubUpdateStatus: (() => void) | null = null;
  let onHistoryChange: (() => void) | null = null;

  const teardown = (): void => {
    if (tornDown) return;
    tornDown = true;
    cancelBarAnim();
    cancelRouteSettle();
    destroyUpdateMark();
    destroyGithubSpecular();
    if (shimmerTimer) {
      clearTimeout(shimmerTimer);
      shimmerTimer = null;
    }
    if (noticeTimer) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
    if (anchorRaf !== null) {
      window.cancelAnimationFrame(anchorRaf);
      anchorRaf = null;
    }
    if (anchorGlideRaf !== null) {
      window.cancelAnimationFrame(anchorGlideRaf);
      anchorGlideRaf = null;
    }
    window.clearInterval(anchorInterval);
    window.clearInterval(cacheInterval);
    resizeObserver?.disconnect();
    observedAnchorEls.clear();
    barResizeObserver?.disconnect();
    clearComposerClearance(true);
    mutationObserver?.disconnect();
    mutationObserver = null;
    listenerAbort.abort();
    unsubSnapshot?.();
    unsubSnapshot = null;
    unsubRemote?.();
    unsubRemote = null;
    unsubUpdateStatus?.();
    unsubUpdateStatus = null;
    if (onHistoryChange && window.__contexthudOnHistoryChange === onHistoryChange) {
      window.__contexthudOnHistoryChange = null;
    }
    host.remove();
    window.__contexthudMounted = false;
    if (window.__contexthudTeardown === teardown) {
      delete window.__contexthudTeardown;
    }
  };
  window.__contexthudTeardown = teardown;

  const maybeHotReloadUi = (status: UpdateStatus): boolean => {
    if (tornDown || status.phase !== "updated" || !status.hotReloadToken) return false;
    if (status.currentVersion === CONTEXTHUD_VERSION) {
      window.__contexthudAppliedReloadToken = status.hotReloadToken;
      return false;
    }
    if (window.__contexthudAppliedReloadToken === status.hotReloadToken) return false;

    window.__contexthudAppliedReloadToken = status.hotReloadToken;
    window.__contexthudReloadState = { popoverMode, fromHotReload: true };
    teardown();
    void bridge.unsubscribe().catch(() => {});

    document
      .querySelectorAll<HTMLScriptElement>("script[data-contexthud-hot-reload]")
      .forEach((prev) => prev.remove());
    const existingScript = document.querySelector<HTMLScriptElement>(
      `script[src*="${VIRTUAL_ROUTES.uiScript}"]`,
    );
    const nextScript = document.createElement("script");
    nextScript.dataset["contexthudHotReload"] = status.hotReloadToken;
    if (existingScript?.nonce) nextScript.nonce = existingScript.nonce;
    nextScript.src = `${window.location.protocol}//${window.location.host}${VIRTUAL_ROUTES.uiScript}?v=${encodeURIComponent(status.hotReloadToken)}`;
    nextScript.async = true;
    nextScript.onerror = () => {
      nextScript.remove();
      if (!window.__contexthudMounted) {
        mountOverlay(bridge);
      }
    };
    (document.head ?? document.documentElement)?.appendChild(nextScript);
    return true;
  };

  const applyIncomingUpdateStatus = (next: UpdateStatus): void => {
    if (tornDown) return;
    if (maybeHotReloadUi(next)) return;
    updateStatus = next;
    renderBarOnly();
    if (!renderUpdateSectionInPlace()) {
      renderPopoverOnly();
    }
  };

  const persistSettings = (patch: Partial<OverlaySettings>, fullRender: boolean): void => {
    settings = { ...settings, ...patch };
    if (fullRender) renderAll();
    else renderBarOnly();
    void bridge.setSettings(patch).then((saved) => {
      if (tornDown) return;
      settings = saved;
      if (isSettingsMounted()) {
        renderBarOnly();
      } else {
        renderAll();
      }
    });
  };

  const applyCustomCapFromInput = (): void => {
    const input = popoverSlot.querySelector<HTMLInputElement>("[data-custom-cap-input]");
    const errEl = popoverSlot.querySelector<HTMLElement>("[data-custom-cap-error]");
    if (!input) return;
    const parsed = parseCustomCapInput(input.value);
    if (parsed === "invalid") {
      input.setAttribute("data-invalid", "true");
      if (errEl) {
        errEl.textContent = "Enter 10k to 10M (e.g. 180k or 1.5M)";
        errEl.removeAttribute("hidden");
      }
      return;
    }

    input.removeAttribute("data-invalid");
    if (errEl) {
      errEl.textContent = "";
      errEl.setAttribute("hidden", "");
    }

    const capStr = String(parsed ?? "");
    const isPreset = parsed === null || PRESET_CAP_VALUES.has(capStr);
    const group = popoverSlot.querySelector<HTMLElement>('[data-seg-group="customCap"]');
    group?.querySelectorAll<HTMLElement>(".seg-btn").forEach((b) => {
      b.setAttribute("aria-pressed", String((b.dataset["value"] ?? "") === capStr));
    });
    if (isPreset) {
      input.value = "";
      input.removeAttribute("data-active");
    } else {
      input.value = formatCapInput(parsed);
      input.setAttribute("data-active", "true");
    }
    persistSettings({ customAutoCompactTokens: parsed }, false);
  };

  root.addEventListener("click", (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-action]");
    if (!target) return;
    const action = target.dataset["action"];

    if (action === "toggle-settings") {
      preserveRestoredPopover = false;
      popoverMode = popoverMode === "settings" ? "none" : "settings";
      if (popoverMode === "none") resetUninstallPromptIfIdle();
      popoverAlign = "end";
      popoverTrigger = null;
      renderAll();
    } else if (action === "open-settings") {
      preserveRestoredPopover = false;
      popoverMode = "settings";
      popoverTrigger = null;
      renderAll();
    } else if (action === "toggle-details") {
      preserveRestoredPopover = false;
      resetUninstallPromptIfIdle();
      if (popoverMode === "details") {
        popoverMode = "none";
        popoverTrigger = null;
      } else {
        popoverMode = "details";
        const triggerAttr = target.dataset["trigger"];
        popoverTrigger =
          triggerAttr === "bar" || triggerAttr === "cache" || triggerAttr === "sub" ? triggerAttr : null;
        if (composerAnchored) {
          const barEl = barSlot.querySelector<HTMLElement>(".bar-group") ?? host;
          const barRect = barEl.getBoundingClientRect();
          const targetRect = target.getBoundingClientRect();
          const hasPointerX =
            event.detail > 0 ||
            (event.clientX > 0 && event.clientX >= barRect.left - 24 && event.clientX <= barRect.right + 24);
          const clickX = hasPointerX ? event.clientX : targetRect.left + targetRect.width / 2;
          const barWidth = Math.max(1, barRect.width);
          const relX = Math.min(barWidth, Math.max(0, clickX - barRect.left));
          popoverClickRatio = relX / barWidth;
          const popWidth = Math.min(348, Math.max(200, window.innerWidth - 28));
          const popLeft = Math.min(Math.max(0, barWidth - popWidth), Math.max(0, relX - popWidth / 2));
          const originX = Math.min(popWidth - 18, Math.max(18, Math.round(relX - popLeft)));
          popoverOriginCss = `${originX}px bottom`;
          popoverAlign = "cursor";
        } else {
          popoverAlign = "end";
        }
      }
      renderAll();
    } else if (action === "close-popover") {
      preserveRestoredPopover = false;
      resetUninstallPromptIfIdle();
      popoverMode = "none";
      popoverTrigger = null;
      renderAll();
    } else if (action === "toggle-completed") {
      completedOpen = !completedOpen;
      if (!completedOpen) {
        const vm = buildOverlayViewModel(snapshot, settings);
        if (vm.runningSubagents.length === 0) {
          expandedAgents.clear();
        } else {
          for (const agent of vm.completedSubagents) {
            expandedAgents.delete(agent.id);
          }
        }
      }
      syncSubagentDisclosureDom();
    } else if (action === "toggle-agent") {
      const id = target.dataset["agentId"];
      if (id) {
        if (expandedAgents.has(id)) expandedAgents.delete(id);
        else expandedAgents.add(id);
        syncSubagentDisclosureDom();
      }
    } else if (action === "compact") {
      const result = tryInsertCompactIntoComposer();
      compactNotice = { kind: result.ok ? "ok" : "warn", text: result.message };
      if (noticeTimer) clearTimeout(noticeTimer);
      noticeTimer = setTimeout(() => {
        compactNotice = null;
        renderBarOnly();
      }, 4000);
      renderBarOnly();
    } else if (action === "toggle-setting") {
      const key = target.dataset["key"] as
        | "showTokenCount"
        | "showPercent"
        | "showProviderIcon"
        | "showBarBreakdown"
        | "roundedBarEnd"
        | "roundedBarEndColorCoded"
        | "showSmartCache"
        | "showCompactButton"
        | "showSubagentSideDock"
        | "useAutoCompactWindow"
        | undefined;
      if (!key) return;
      const nextVal = !settings[key];
      // Flip aria-checked in place so the switch spring animation runs smoothly.
      target.setAttribute("aria-checked", String(nextVal));
      if (key === "showSmartCache") {
        const wrap = popoverSlot.querySelector<HTMLElement>("[data-cache-style-wrap]");
        if (wrap) wrap.style.opacity = nextVal ? "" : "0.45";
      }
      persistSettings({ [key]: nextVal }, false);
      if (key === "showBarBreakdown") {
        const endToggle = popoverSlot.querySelector<HTMLElement>("[data-bar-end-toggle]");
        if (endToggle) {
          const endKey = barEndRoundedKey(settings);
          endToggle.dataset["key"] = endKey;
          endToggle.setAttribute("aria-checked", String(settings[endKey]));
          const sub = endToggle.querySelector<HTMLElement>("[data-bar-end-sub]");
          if (sub) sub.textContent = nextVal ? "Saved for the color-coded bar" : "Saved for the plain bar";
        }
      }
    } else if (action === "toggle-more-display") {
      moreDisplayOpen = !moreDisplayOpen;
      target.setAttribute("aria-expanded", String(moreDisplayOpen));
      target.querySelector(".chev")?.setAttribute("data-open", String(moreDisplayOpen));
      popoverSlot
        .querySelector("[data-more-display-collapse]")
        ?.setAttribute("data-open", String(moreDisplayOpen));
    } else if (action === "set-bar-size") {
      const value = target.dataset["value"] as BarSize | undefined;
      if (!value) return;
      const group = target.closest("[data-seg-group]");
      group?.querySelectorAll(".seg-btn").forEach((b) => b.setAttribute("aria-pressed", String(b === target)));
      settings = { ...settings, barSize: value };
      root.setAttribute("data-bar-size", value);
      syncComposerClearance();
      void bridge.setSettings({ barSize: value }).then((saved) => {
        if (tornDown) return;
        settings = saved;
        root.setAttribute("data-bar-size", saved.barSize);
        syncComposerClearance();
      });
    } else if (action === "set-cache-style") {
      const value = target.dataset["value"] as SmartCacheStyle | undefined;
      if (!value) return;
      const group = target.closest("[data-seg-group]");
      group?.querySelectorAll(".seg-btn").forEach((b) => b.setAttribute("aria-pressed", String(b === target)));
      persistSettings({ smartCacheStyle: value }, false);
    } else if (action === "set-corner") {
      const value = target.dataset["value"] as OverlayCorner | undefined;
      if (!value) return;
      popoverAlign = "end";
      if (!isSettingsMounted()) {
        persistSettings({ corner: value, expanded: false }, true);
        return;
      }
      pinSettingsPanel();
      popoverSlot.setAttribute("data-align", "end");
      popoverSlot.querySelectorAll<HTMLElement>('[data-action="set-corner"]').forEach((b) => {
        const v = b.dataset["value"] as OverlayCorner;
        b.setAttribute("aria-pressed", String(isComposerCorner(value) ? isComposerCorner(v) : v === value));
      });
      const dockSub = popoverSlot.querySelector<HTMLElement>("[data-side-dock-sub]");
      if (dockSub) dockSub.textContent = sideDockSubLabel(value);
      persistSettings({ corner: value, expanded: false }, false);
    } else if (action === "set-cap") {
      const raw = (target.dataset["value"] ?? "").trim();
      const customAutoCompactTokens = raw.length > 0 ? Number.parseInt(raw, 10) : null;
      const group = target.closest("[data-seg-group]");
      group?.querySelectorAll(".seg-btn").forEach((b) => b.setAttribute("aria-pressed", String(b === target)));
      const input = popoverSlot.querySelector<HTMLInputElement>("[data-custom-cap-input]");
      if (input) {
        input.value = "";
        input.removeAttribute("data-active");
        input.removeAttribute("data-invalid");
      }
      const errEl = popoverSlot.querySelector<HTMLElement>("[data-custom-cap-error]");
      if (errEl) {
        errEl.textContent = "";
        errEl.setAttribute("hidden", "");
      }
      persistSettings({ customAutoCompactTokens }, false);
    } else if (action === "apply-custom-cap") {
      applyCustomCapFromInput();
    } else if (action === "scroll-to-updates") {
      scrollSettingsToUpdates(true);
    } else if (action === "check-update" && bridge.checkForUpdates) {
      updateStatus = { ...updateStatus, phase: "checking", error: null };
      if (!renderUpdateSectionInPlace()) renderPopoverOnly();
      void bridge.checkForUpdates().then((next) => {
        applyIncomingUpdateStatus(next);
      });
    } else if (action === "apply-update" && bridge.applyUpdate) {
      updateStatus = { ...updateStatus, phase: "downloading", error: null };
      if (!renderUpdateSectionInPlace()) renderPopoverOnly();
      void bridge.applyUpdate().then((next) => {
        applyIncomingUpdateStatus(next);
      });
    } else if (action === "relaunch-app" && bridge.relaunchApp) {
      void bridge.relaunchApp();
    } else if (action === "hide-hud") {
      preserveRestoredPopover = false;
      resetUninstallPromptIfIdle();
      popoverMode = "none";
      popoverTrigger = null;
      persistSettings({ hidden: true }, true);
    } else if (action === "show-hud") {
      persistSettings({ hidden: false }, true);
    } else if (action === "prompt-uninstall" && uninstallSupported) {
      uninstallState = { phase: "confirm" };
      if (!renderManageSectionInPlace()) renderPopoverOnly();
      scrollSettingsToManage(true);
    } else if (action === "cancel-uninstall") {
      uninstallState = { phase: "idle" };
      if (!renderManageSectionInPlace()) renderPopoverOnly();
    } else if (action === "confirm-uninstall" && bridge.uninstall && uninstallState.phase !== "working") {
      uninstallState = { phase: "working" };
      if (!renderManageSectionInPlace()) renderPopoverOnly();
      void bridge
        .uninstall()
        .then((res) => {
          if (tornDown) return;
          uninstallState = res.ok
            ? { phase: "done", message: res.message }
            : { phase: "error", message: res.message };
          if (!renderManageSectionInPlace()) renderPopoverOnly();
        })
        .catch((err) => {
          if (tornDown) return;
          uninstallState = {
            phase: "error",
            message: err instanceof Error ? err.message : String(err),
          };
          if (!renderManageSectionInPlace()) renderPopoverOnly();
        });
    }
  });

  root.addEventListener("pointerout", (event) => {
    if (!pinnedPanelRect) return;
    const pop = settingsPanelEl();
    if (!pop || !pop.contains(event.target as Node)) return;
    const next = event.relatedTarget as Node | null;
    if (next && pop.contains(next)) return;
    releasePanelPin();
  });

  root.addEventListener("keydown", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target || !target.hasAttribute("data-custom-cap-input")) return;
    if (event.key === "Enter") {
      event.preventDefault();
      applyCustomCapFromInput();
    }
  });

  // Close open popover when clicking outside the overlay or pressing Escape.
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (popoverMode === "none") return;
      const path = event.composedPath();
      if (!path.includes(host)) {
        preserveRestoredPopover = false;
        resetUninstallPromptIfIdle();
        popoverMode = "none";
        popoverTrigger = null;
        renderAll();
      }
    },
    { signal },
  );

  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape" && popoverMode !== "none") {
        preserveRestoredPopover = false;
        resetUninstallPromptIfIdle();
        popoverMode = "none";
        popoverTrigger = null;
        renderAll();
      }
    },
    { signal },
  );

  const syncRoute = (): void => {
    if (tornDown) return;
    const isFirstSync = !initialRouteSynced;
    initialRouteSynced = true;
    const parsed = parseActiveThreadRoute(window.location);
    const nextThreadId = parsed?.threadId ?? null;
    if (nextThreadId === activeThreadId) return;
    const prevThreadId = activeThreadId;
    activeThreadId = nextThreadId;
    activeEnvironmentId = parsed?.environmentId ?? null;
    activeViaEnvironmentId = parsed?.viaEnvironmentId ?? null;
    localSnapshot = null;
    localSnapshotResolved = false;
    remoteSnapshot = nextThreadId ? remoteStore.getSnapshot(nextThreadId) : null;
    snapshot = null;
    lastAnimatedThreadId = null;
    displayedPct = null;
    displayedUsed = null;
    composerAnchored = false;
    // Force the next anchor pass to rewrite the bar position instead of trusting the old one.
    lastAnchorKey = "";
    composerVisibleInCorner = false;
    cancelBarAnim();
    cancelRouteSettle();
    expandedAgents.clear();
    completedOpen = false;
    lastSubDockDataSig = "";
    compactNotice = null;
    if (prevThreadId !== null || !nextThreadId) {
      preserveRestoredPopover = false;
      popoverMode = "none";
      popoverTrigger = null;
    }

    if (!nextThreadId) {
      routeSettled = true;
      awaitingInitialSnapshot = false;
      void bridge.unsubscribe();
      renderAll();
      return;
    }

    hideAll(!preserveRestoredPopover);
    const initialComposer = isFirstSync ? findVisibleComposer() : null;
    if (
      isFirstSync &&
      initialComposer &&
      !isLikelyTransientTopComposerRect(initialComposer.rect, window.innerHeight)
    ) {
      routeSettled = true;
    } else {
      beginRouteSettle();
    }

    const triggerRemoteCacheHydration = (): void => {
      if (tornDown || activeThreadId !== nextThreadId || localSnapshot !== null) return;
      if (remoteStore.hasFullSnapshot(nextThreadId)) return;
      void hydrateRemoteThreadFromIndexedDb(remoteStore, {
        threadId: nextThreadId,
        environmentId: activeEnvironmentId,
        viaEnvironmentId: activeViaEnvironmentId,
      });
    };

    void bridge
      .subscribe(nextThreadId)
      .then((initial) => {
        if (tornDown || activeThreadId !== nextThreadId) return;
        awaitingInitialSnapshot = false;
        localSnapshotResolved = true;
        localSnapshot = initial;
        remoteSnapshot = remoteStore.getSnapshot(nextThreadId);
        refreshEffectiveSnapshot();
        if (isSettingsMounted()) renderBarOnly();
        else renderAll();
        triggerRemoteCacheHydration();
      })
      .catch(() => {
        if (tornDown || activeThreadId !== nextThreadId) return;
        awaitingInitialSnapshot = false;
        localSnapshotResolved = true;
        localSnapshot = null;
        remoteSnapshot = remoteStore.getSnapshot(nextThreadId);
        refreshEffectiveSnapshot();
        if (isSettingsMounted()) renderBarOnly();
        else renderAll();
        triggerRemoteCacheHydration();
      });
  };

  unsubSnapshot = bridge.onSnapshotUpdate((event) => {
    if (tornDown || event.threadId !== activeThreadId) return;
    awaitingInitialSnapshot = false;
    localSnapshotResolved = true;
    localSnapshot = event.snapshot;
    refreshEffectiveSnapshot();
    if (isSettingsMounted()) {
      renderBarOnly();
    } else {
      renderAll();
    }
  });

  unsubRemote = remoteStore.subscribe((updatedThreadId) => {
    if (tornDown || updatedThreadId !== activeThreadId) return;
    remoteSnapshot = remoteStore.getSnapshot(updatedThreadId);
    if (localSnapshot !== null || !localSnapshotResolved) return;
    awaitingInitialSnapshot = false;
    refreshEffectiveSnapshot();
    if (isSettingsMounted()) {
      renderBarOnly();
    } else {
      renderAll();
    }
  });

  if (bridge.onUpdateStatus) {
    unsubUpdateStatus = bridge.onUpdateStatus((next) => {
      applyIncomingUpdateStatus(next);
    });
  }

  if (bridge.getUpdateStatus) {
    void bridge
      .getUpdateStatus()
      .then((initial) => {
        applyIncomingUpdateStatus(initial);
      })
      .catch(() => {});
  }

  onHistoryChange = (): void => {
    syncRoute();
    scheduleAnchor();
  };
  window.__contexthudOnHistoryChange = onHistoryChange;
  if (!window.__contexthudHistoryHooked) {
    window.__contexthudHistoryHooked = true;
    const wrapHistory = (method: "pushState" | "replaceState"): void => {
      const original = history[method].bind(history);
      history[method] = (...args: Parameters<History["pushState"]>) => {
        original(...args);
        window.__contexthudOnHistoryChange?.();
      };
    };
    wrapHistory("pushState");
    wrapHistory("replaceState");
  }
  window.addEventListener(
    "hashchange",
    () => {
      syncRoute();
      scheduleAnchor();
    },
    { signal },
  );
  window.addEventListener(
    "popstate",
    () => {
      syncRoute();
      scheduleAnchor();
    },
    { signal },
  );
  window.addEventListener(
    "resize",
    () => {
      scheduleAnchor();
      startAnchorGlide(260);
    },
    { signal },
  );
  document.addEventListener("transitionrun", () => startAnchorGlide(480), {
    capture: true,
    passive: true,
    signal,
  });
  document.addEventListener("transitionend", () => scheduleAnchor(), {
    capture: true,
    passive: true,
    signal,
  });
  document.addEventListener(
    "pointermove",
    (e) => {
      if (e.buttons !== 0) scheduleAnchor();
    },
    { capture: true, passive: true, signal },
  );
  document.addEventListener("pointerup", () => startAnchorGlide(320), {
    capture: true,
    passive: true,
    signal,
  });

  if (typeof MutationObserver !== "undefined" && document.body) {
    mutationObserver = new MutationObserver(() => {
      syncRoute();
      scheduleAnchor();
      if (isComposerCorner(settings.corner)) {
        startAnchorGlide(300);
      }
    });
    mutationObserver.observe(document.body, { childList: true, subtree: true });
  }

  void bridge
    .getSettings()
    .then((loaded) => {
      if (tornDown) return;
      settings = loaded;
      renderAll();
      syncRoute();
    })
    .catch(() => {
      if (tornDown) return;
      renderAll();
      syncRoute();
    });
}

function init(): void {
  if (typeof window === "undefined") return;
  installPassiveWebSocketObserver(window as unknown as Record<string, unknown>);
  const bridge = window.__contexthud;
  if (!bridge) return;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => mountOverlay(bridge), { once: true });
  } else {
    mountOverlay(bridge);
  }
}

init();
