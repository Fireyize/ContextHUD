import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  CONTEXTHUD_VERSION,
  DEFAULT_OVERLAY_SETTINGS,
  EVENT_PANE_UPDATE,
  EVENT_SETTINGS_UPDATE,
  EVENT_SNAPSHOT_UPDATE,
  EVENT_UPDATE_STATUS,
  GITHUB_URL,
  type BarSize,
  type OverlaySettings,
  type PanePayload,
  type SmartCacheStyle,
  type SnapshotUpdateEvent,
  type ThreadSnapshot,
  type UpdateStatus,
} from "./contract.js";
import { LUCIDE_ICONS, renderProviderIcon } from "./icons.js";
import { formatRatio, formatTokens } from "./math.js";
import {
  buildOverlayViewModel,
  buildSmartCacheViewModel,
  type AgentRowViewModel,
  type OverlayViewModel,
  type SmartCacheViewModel,
} from "./model.js";
import { attachSpecularRim, type SpecularHandle } from "./specular.js";
import {
  renderStatusMarkMarkup,
  StatusMarkController,
  type StatusMarkState,
} from "./statusMark.js";

type PopoverMode = "none" | "details" | "settings";
type PopoverAlign = "cursor" | "center" | "end";
type PopoverTrigger = "bar" | "cache" | "sub" | null;

const PRESET_CAP_VALUES = new Set<string>(["", "200000", "400000", "500000", "1000000"]);
const MIN_CUSTOM_CAP = 10_000;
const MAX_CUSTOM_CAP = 10_000_000;
const COMPACT_FALLBACK_HEIGHT = 40;
const DEFAULT_MAX_POP_HEIGHT = 460;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getCacheIcon(state: SmartCacheViewModel["state"]): string {
  if (state === "cold") return LUCIDE_ICONS.snowflake;
  if (state === "warming") return LUCIDE_ICONS.clock;
  return LUCIDE_ICONS.flame;
}

function barEndRoundedKey(settings: OverlaySettings): "roundedBarEnd" | "roundedBarEndColorCoded" {
  return settings.showBarBreakdown ? "roundedBarEndColorCoded" : "roundedBarEnd";
}

function parseCustomCapInput(raw: string): number | null | "invalid" {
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

function formatCapInput(tokens: number | null): string {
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

function isUpdateFeatured(status: UpdateStatus): boolean {
  return (
    status.phase === "available" ||
    status.phase === "downloading" ||
    status.phase === "staged" ||
    status.phase === "updated"
  );
}

function updatePhaseToStatusMark(phase: UpdateStatus["phase"]): StatusMarkState {
  if (phase === "checking" || phase === "downloading") return "running";
  if (phase === "up_to_date" || phase === "updated" || phase === "staged") return "done";
  if (phase === "error" || phase === "shim_required") return "failed";
  return "pending";
}

function renderCachePill(sc: SmartCacheViewModel): string {
  const sepHidden = sc.compactTimer.length === 0 ? ` style="display:none"` : "";
  return `
    <button class="cache-pill num" type="button" data-action="toggle-details" data-trigger="cache" data-cache-state="${sc.state}" title="${escapeHtml(sc.pillTitle)}">
      <span class="cache-pill-icon" data-cache-icon>${getCacheIcon(sc.state)}</span>
      <span class="cache-label-full" data-cache-label>${escapeHtml(sc.pillLabel)}</span>
      <span class="cache-pill-sep" data-cache-sep${sepHidden}>·</span>
      <span class="cache-pill-timer" data-cache-timer${sepHidden}>${escapeHtml(sc.compactTimer)}</span>
    </button>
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

function renderUpdateJumpCue(status: UpdateStatus): string {
  if (status.phase === "available" && status.latestVersion) {
    return `<button class="update-jump-pill" type="button" data-action="scroll-to-updates"><span class="update-jump-dot" aria-hidden="true"></span><span class="update-jump-text">v${escapeHtml(status.latestVersion)} is ready</span><span class="update-jump-hint">Scroll to update ${LUCIDE_ICONS.arrowDown}</span></button>`;
  }
  return "";
}

function renderUpdateSection(status: UpdateStatus): string {
  const featured = isUpdateFeatured(status);
  const markState = updatePhaseToStatusMark(status.phase);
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
    ctaActionHtml = `<button class="update-cta-btn" type="button" data-action="open-external" data-url="${escapeHtml(status.releaseUrl ?? `${GITHUB_URL}/releases/latest`)}">${LUCIDE_ICONS.download}<span>Download v${escapeHtml(status.latestVersion)}</span></button>`;
  } else if (status.phase === "downloading") {
    subText = status.latestVersion ? `Updating to v${status.latestVersion}…` : "Updating…";
    ctaActionHtml = `<button class="update-cta-btn" type="button" disabled><span class="update-cta-spin" aria-hidden="true">${LUCIDE_ICONS.refresh}</span><span>Updating…</span></button>`;
  } else if (status.phase === "error") {
    subText = status.error || "Update check failed";
    tone = "err";
    inlineActionHtml = `<button class="update-btn" type="button" data-action="check-update">${LUCIDE_ICONS.refresh}<span>Retry</span></button>`;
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

function renderSettingsPopover(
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

function renderDetailsPopover(
  vm: OverlayViewModel,
  settings: OverlaySettings,
  completedOpen: boolean,
  expandedAgents: ReadonlySet<string>,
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
                <button class="action-chip" type="button" data-action="compact" title="Copy /compact to clipboard">
                  ${LUCIDE_ICONS.minimize}
                  <span>Copy /compact</span>
                </button>
              </div>
            `
            : `
              <div class="detail-lead">
                <div class="detail-lead-top">
                  <div class="detail-pct-group">
                    <span class="detail-pct num">${escapeHtml(vm.leadContextLabel)}</span>
                    <span class="detail-ratio num">${escapeHtml(vm.leadContextDetail)}</span>
                  </div>
                  <button class="action-chip" type="button" data-action="compact" title="Copy /compact to clipboard">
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
                vm.runningSubagents.length > 0
                  ? `<div class="section-header"><span>Running subagents</span><span class="num">${vm.runningSubagents.length}</span></div>
                     ${vm.runningSubagents.map((s) => renderAgentRow(s, expandedAgents.has(s.id))).join("")}`
                  : ""
              }

              ${
                vm.completedSubagents.length > 0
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

function computeBarSig(
  vm: OverlayViewModel,
  settings: OverlaySettings,
  hasNotice: boolean,
  hasUpdateBadge: boolean,
): string {
  const showCachePill = Boolean(
    vm.hasTelemetry && settings.showSmartCache && settings.smartCacheStyle === "pill" && vm.smartCache,
  );
  const showCacheBar = Boolean(
    vm.hasTelemetry && settings.showSmartCache && settings.smartCacheStyle === "bar" && vm.smartCache,
  );
  const showSubPill = Boolean(vm.hasTelemetry && vm.subagents.length > 0);
  return [
    vm.hasTelemetry ? "T" : "E",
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
  hasUpdateBadge: boolean,
  initialPctWidth?: number,
): string {
  const pctWidth = vm.hasTelemetry ? (initialPctWidth ?? vm.leadContextPercent ?? 0) : 0;
  const showCachePill =
    vm.hasTelemetry && settings.showSmartCache && settings.smartCacheStyle === "pill" && vm.smartCache;
  const showCacheBar =
    vm.hasTelemetry && settings.showSmartCache && settings.smartCacheStyle === "bar" && vm.smartCache;
  const barSig = computeBarSig(vm, settings, Boolean(compactNotice), hasUpdateBadge);

  const subPillHtml =
    vm.hasTelemetry && vm.subagents.length > 0
      ? `<button class="sub-pill num" type="button" data-action="toggle-details" data-trigger="sub" data-sub-pill aria-expanded="${popoverMode === "details" && popoverTrigger === "sub"}" title="${vm.subagents.length} subagent(s) in thread">
           ${vm.activeSubagentCount > 0 ? `<span class="pulse-dot"></span>` : LUCIDE_ICONS.layers}
           <span data-sub-pill-text>${vm.activeSubagentCount > 0 ? `${vm.activeSubagentCount} live` : `${vm.subagents.length}`}</span>
         </button>`
      : "";

  const noticeHtml = compactNotice
    ? `<div class="notice" data-kind="${compactNotice.kind}">${compactNotice.kind === "ok" ? LUCIDE_ICONS.check : LUCIDE_ICONS.alert}<span>${escapeHtml(compactNotice.text)}</span></div>`
    : "";

  const barTitle = vm.hasTelemetry
    ? vm.leadAutoCompactNote
      ? `Lead context ${vm.leadContextDetail} (${vm.leadAutoCompactNote}) · Click for breakdown`
      : `Lead context ${vm.leadContextDetail} · Total ${vm.totalTokensLabel} · Click for breakdown`
    : "ContextHUD · Click for breakdown";

  const leadingIconHtml = settings.showProviderIcon
    ? vm.hasTelemetry && vm.provider
      ? renderProviderIcon(vm.provider, 13)
      : `<span class="ctx-status-dot" aria-hidden="true"></span>`
    : "";

  const tokenText = vm.hasTelemetry ? vm.leadContextDetail : "—";

  return `
    ${noticeHtml}
    <div class="bar-dock" data-bar-sig="${escapeHtml(barSig)}">
      <div class="bar-group">
        <div class="ctx-row">
          <button class="ctx-hit-area" type="button" data-action="toggle-details" data-trigger="bar" aria-expanded="${popoverMode === "details" && popoverTrigger === "bar"}" title="${escapeHtml(barTitle)}">
            ${leadingIconHtml}
            ${settings.showPercent ? `<span class="ctx-pct num" data-lead-pct>${escapeHtml(vm.leadContextLabel)}</span>` : ""}
            <div class="bar-track" data-lead-track data-severity="${vm.leadSeverity}">
              ${renderLeadBarFill(vm, settings, pctWidth, true)}
            </div>
            ${settings.showTokenCount ? `<span class="ctx-tokens num" data-lead-tokens>${escapeHtml(tokenText)}</span>` : ""}
          </button>

          <div class="bar-right">
            ${showCachePill && vm.smartCache ? renderCachePill(vm.smartCache) : ""}
            ${subPillHtml}
            ${
              settings.showCompactButton
                ? `<button class="action-chip" type="button" data-action="compact" title="Copy /compact to clipboard">${LUCIDE_ICONS.minimize}<span>Compact</span></button>`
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

function currentPaneIndex(): number {
  const raw = new URLSearchParams(window.location.search).get("pane");
  const parsed = raw === null ? 0 : Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

export async function mountDesktopOverlay(container: HTMLElement): Promise<void> {
  const paneIndex = currentPaneIndex();
  let paneLabel = `overlay-${paneIndex}`;

  const frame = document.createElement("div");
  frame.className = "overlay-frame";

  const root = document.createElement("div");
  root.className = "root";
  root.dataset.foreground = "true";

  const popoverSlot = document.createElement("div");
  popoverSlot.className = "popover-anchor";
  popoverSlot.setAttribute("data-align", "end");

  const barSlot = document.createElement("div");
  barSlot.className = "bar-slot";

  root.append(popoverSlot, barSlot);
  frame.append(root);
  container.replaceChildren(frame);

  let settings: OverlaySettings = DEFAULT_OVERLAY_SETTINGS;
  let snapshot: ThreadSnapshot | null = null;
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

  let popoverMode: PopoverMode = "none";
  let popoverAlign: PopoverAlign = "end";
  let popoverTrigger: PopoverTrigger = null;
  let popoverClickRatio = 0.5;
  let popoverOriginCss = "bottom center";
  let completedOpen = false;
  let moreDisplayOpen = false;
  const expandedAgents = new Set<string>();
  let compactNotice: { readonly kind: "ok" | "warn"; readonly text: string } | null = null;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;

  let updateMark: StatusMarkController | null = null;
  let githubSpecular: SpecularHandle | null = null;

  let lastAnimatedThreadId: string | null = null;
  let displayedPct: number | null = null;
  let displayedUsed: number | null = null;
  let barAnimRaf: number | null = null;
  let shimmerTimer: ReturnType<typeof setTimeout> | null = null;
  let lastReportedHeight = 0;
  let heightSyncRaf: number | null = null;
  let maxPopHeight = DEFAULT_MAX_POP_HEIGHT;

  const setFocusable = (focusable: boolean): void => {
    void invoke("set_overlay_focusable", { paneLabel, focusable }).catch(() => {});
  };

  const pushOverlayHeight = (): void => {
    const contentHeight = Math.ceil(Math.max(root.offsetHeight, root.scrollHeight));
    const targetHeight = Math.max(COMPACT_FALLBACK_HEIGHT, contentHeight);
    if (Math.abs(targetHeight - lastReportedHeight) < 1) return;
    lastReportedHeight = targetHeight;
    void invoke("set_overlay_expanded_height", {
      paneLabel,
      logicalHeight: targetHeight,
    }).catch(() => {});
  };

  const scheduleHeightSync = (): void => {
    if (heightSyncRaf !== null) return;
    heightSyncRaf = window.requestAnimationFrame(() => {
      heightSyncRaf = null;
      pushOverlayHeight();
    });
  };

  const cancelBarAnim = (): void => {
    if (barAnimRaf !== null) {
      window.cancelAnimationFrame(barAnimRaf);
      barAnimRaf = null;
    }
  };

  const destroyUpdateMark = (): void => {
    updateMark?.destroy();
    updateMark = null;
  };

  const destroyGithubSpecular = (): void => {
    githubSpecular?.destroy();
    githubSpecular = null;
  };

  const syncUpdateMark = (): void => {
    const slot = popoverSlot.querySelector<HTMLElement>("[data-update-mark-slot]");
    if (!slot) {
      destroyUpdateMark();
      return;
    }
    const targetState = updatePhaseToStatusMark(updateStatus.phase);
    if (updateMark) {
      slot.replaceChildren(updateMark.element);
      updateMark.setState(targetState);
      return;
    }
    const markEl = slot.querySelector<HTMLElement>(".status-mark");
    if (markEl) {
      updateMark = new StatusMarkController(markEl, { status: targetState, size: 18, strokeWidth: 2 });
    }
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
    root.querySelectorAll<HTMLElement>("[data-cache-label]").forEach((el) => {
      if (el.textContent !== sc.pillLabel) el.textContent = sc.pillLabel;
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
  };

  const syncSubagentDisclosureDom = (): void => {
    root.querySelectorAll<HTMLElement>(".sub-group").forEach((group) => {
      group.setAttribute("data-open", String(completedOpen));
    });
    root.querySelectorAll<HTMLElement>('[data-action="toggle-completed"]').forEach((btn) => {
      btn.setAttribute("aria-expanded", String(completedOpen));
      btn.querySelectorAll<HTMLElement>(".chev").forEach((chev) => {
        chev.setAttribute("data-open", String(completedOpen));
      });
    });
    root.querySelectorAll<HTMLElement>("[data-completed-collapse]").forEach((el) => {
      el.setAttribute("data-open", String(completedOpen));
    });
    root.querySelectorAll<HTMLElement>('[data-action="toggle-agent"]').forEach((btn) => {
      const id = btn.dataset["agentId"] ?? "";
      const open = expandedAgents.has(id);
      btn.setAttribute("aria-expanded", String(open));
      btn.querySelectorAll<HTMLElement>(".chev").forEach((chev) => {
        chev.setAttribute("data-open", String(open));
      });
    });
    root.querySelectorAll<HTMLElement>("[data-agent-collapse]").forEach((el) => {
      const id = el.dataset["agentCollapse"] ?? "";
      el.setAttribute("data-open", String(expandedAgents.has(id)));
    });
    scheduleHeightSync();
  };

  const renderUpdateSectionInPlace = (): boolean => {
    if (popoverMode !== "settings") return false;
    const settingsPop = popoverSlot.querySelector<HTMLElement>('[data-settings-popover="true"]');
    if (!settingsPop) return false;
    const jumpSlot = settingsPop.querySelector<HTMLElement>("[data-update-jump-slot]");
    const bottomSlot = settingsPop.querySelector<HTMLElement>('[data-update-slot="bottom"]');
    if (!bottomSlot) return false;

    if (jumpSlot) jumpSlot.innerHTML = renderUpdateJumpCue(updateStatus);
    bottomSlot.innerHTML = renderUpdateSection(updateStatus);
    syncUpdateMark();
    scheduleHeightSync();
    return true;
  };

  const renderBarOnly = (): void => {
    root.setAttribute("data-bar-size", settings.barSize);
    root.setAttribute("data-bar-end", settings[barEndRoundedKey(settings)] ? "round" : "flat");

    const vm = buildOverlayViewModel(snapshot, settings);
    const activeThreadId = snapshot?.threadId ?? null;
    const sameThread = lastAnimatedThreadId === activeThreadId;
    const prevPct = sameThread ? displayedPct : null;
    const prevUsed = sameThread ? displayedUsed : null;
    const nextPct = vm.leadContextPercent;
    const nextUsed = vm.leadUsedTokens;
    const pctChanged =
      prevPct !== null && nextPct !== null && Math.abs(nextPct - prevPct) >= 0.1;
    const usedChanged =
      prevUsed !== null && nextUsed !== null && Math.round(prevUsed) !== Math.round(nextUsed);
    const rising =
      (prevPct !== null && nextPct !== null && nextPct > prevPct + 0.05) ||
      (prevUsed !== null && nextUsed !== null && nextUsed > prevUsed);

    const updateBadge = hasPendingUpdateBadge(updateStatus);
    const nextSig = computeBarSig(vm, settings, Boolean(compactNotice), updateBadge);
    const existingDock = barSlot.querySelector<HTMLElement>(".bar-dock");

    if (sameThread && existingDock && existingDock.dataset["barSig"] === nextSig) {
      const hit = barSlot.querySelector<HTMLElement>(".ctx-hit-area");
      if (hit) {
        hit.setAttribute("aria-expanded", String(popoverMode === "details" && popoverTrigger === "bar"));
      }
      const subBtn = barSlot.querySelector<HTMLElement>("[data-sub-pill]");
      if (subBtn) {
        subBtn.setAttribute("aria-expanded", String(popoverMode === "details" && popoverTrigger === "sub"));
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
      if (track) track.setAttribute("data-severity", vm.leadSeverity);

      const fill = barSlot.querySelector<HTMLElement>("[data-lead-bar]");
      if (fill) {
        fill.setAttribute("data-severity", vm.leadSeverity);
        fill.style.width = `${vm.hasTelemetry ? (nextPct ?? 0) : 0}%`;
        if (settings.showBarBreakdown && vm.hasTelemetry) {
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
      if (vm.hasTelemetry && (pctChanged || usedChanged)) {
        animateLeadNumbers(prevPct ?? nextPct ?? 0, nextPct ?? 0, prevUsed, nextUsed, vm);
      } else {
        const pctEl = barSlot.querySelector<HTMLElement>("[data-lead-pct]");
        if (pctEl) pctEl.textContent = vm.leadContextLabel;
        const tokEl = barSlot.querySelector<HTMLElement>("[data-lead-tokens]");
        if (tokEl) tokEl.textContent = vm.hasTelemetry ? vm.leadContextDetail : "—";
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
        updateBadge,
        seedPct,
      );
      if (vm.hasTelemetry && seedPct !== undefined && nextPct !== null) {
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

    lastAnimatedThreadId = activeThreadId;
    scheduleHeightSync();
  };

  const renderPopoverOnly = (): void => {
    root.style.setProperty("--t3t-max-pop-h", `${maxPopHeight}px`);
    if (popoverMode === "none") {
      destroyUpdateMark();
      destroyGithubSpecular();
      setFocusable(false);
      popoverSlot.innerHTML = "";
      scheduleHeightSync();
      return;
    }

    popoverSlot.setAttribute("data-align", popoverAlign);
    if (popoverAlign === "cursor") {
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
      destroyGithubSpecular();
      popoverSlot.innerHTML = renderSettingsPopover(settings, updateStatus, moreDisplayOpen);
      if (existingMark) updateMark = existingMark;
      syncUpdateMark();
      syncGithubSpecular();
    } else {
      destroyUpdateMark();
      destroyGithubSpecular();
      setFocusable(false);
      const vm = buildOverlayViewModel(snapshot, settings);
      popoverSlot.innerHTML = renderDetailsPopover(vm, settings, completedOpen, expandedAgents);
    }

    const nextBody = popoverSlot.querySelector<HTMLElement>(".pop-body");
    if (nextBody && prevScrollTop > 0) {
      nextBody.scrollTop = prevScrollTop;
    }
    scheduleHeightSync();
  };

  const renderAll = (): void => {
    renderBarOnly();
    renderPopoverOnly();
  };

  const closePopover = (): void => {
    if (popoverMode === "none") return;
    popoverMode = "none";
    popoverTrigger = null;
    setFocusable(false);
    renderAll();
  };

  const persistSettings = (patch: Partial<OverlaySettings>, fullRender: boolean): void => {
    settings = { ...settings, ...patch };
    if (fullRender) renderAll();
    else renderBarOnly();
    void invoke<OverlaySettings>("set_settings", { patch })
      .then((saved) => {
        settings = saved;
        if (popoverMode === "settings") renderBarOnly();
        else renderAll();
      })
      .catch(() => {});
  };

  const showCompactNotice = (kind: "ok" | "warn", text: string): void => {
    compactNotice = { kind, text };
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      compactNotice = null;
      noticeTimer = null;
      renderBarOnly();
    }, 3200);
    renderBarOnly();
  };

  const copyCompactCommand = async (): Promise<void> => {
    try {
      await invoke("copy_to_clipboard", { text: "/compact" });
      showCompactNotice("ok", "Copied /compact — paste into composer");
      return;
    } catch {
      // Fallback to browser clipboard API if helper is unavailable.
    }
    try {
      await navigator.clipboard.writeText("/compact");
      showCompactNotice("ok", "Copied /compact — paste into composer");
    } catch {
      showCompactNotice("warn", "Could not access clipboard — type /compact in composer");
    }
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
      scheduleHeightSync();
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
    setFocusable(false);
    persistSettings({ customAutoCompactTokens: parsed }, false);
  };

  // Clicks on the empty transparent area outside the bar/popover dismiss any open popover.
  frame.addEventListener("pointerdown", (event) => {
    if (popoverMode === "none") return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.closest(".popover") || target.closest(".bar-group") || target.closest(".notice")) {
      return;
    }
    closePopover();
  });

  root.addEventListener("pointerdown", (event) => {
    const target = event.target as HTMLElement | null;
    if (target?.hasAttribute("data-custom-cap-input")) {
      setFocusable(true);
    }
  });

  root.addEventListener(
    "focusout",
    (event) => {
      const target = event.target as HTMLElement | null;
      if (target?.hasAttribute("data-custom-cap-input")) {
        setFocusable(false);
      }
    },
    true,
  );

  root.addEventListener("keydown", (event) => {
    const target = event.target as HTMLElement | null;
    if (event.key === "Escape" && popoverMode !== "none") {
      event.preventDefault();
      closePopover();
      return;
    }
    if (target?.hasAttribute("data-custom-cap-input") && event.key === "Enter") {
      event.preventDefault();
      applyCustomCapFromInput();
    }
  });

  root.addEventListener("click", (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-action]");
    if (!target) return;
    const action = target.dataset["action"];

    if (action === "toggle-settings") {
      popoverMode = popoverMode === "settings" ? "none" : "settings";
      popoverAlign = "end";
      popoverTrigger = null;
      renderAll();
    } else if (action === "open-settings") {
      popoverMode = "settings";
      popoverAlign = "end";
      popoverTrigger = null;
      renderAll();
    } else if (action === "toggle-details") {
      if (popoverMode === "details") {
        popoverMode = "none";
        popoverTrigger = null;
      } else {
        popoverMode = "details";
        const triggerAttr = target.dataset["trigger"];
        popoverTrigger =
          triggerAttr === "bar" || triggerAttr === "cache" || triggerAttr === "sub"
            ? triggerAttr
            : null;
        const barEl = barSlot.querySelector<HTMLElement>(".bar-group") ?? root;
        const barRect = barEl.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        const hasPointerX =
          event.detail > 0 ||
          (event.clientX > 0 &&
            event.clientX >= barRect.left - 24 &&
            event.clientX <= barRect.right + 24);
        const clickX = hasPointerX ? event.clientX : targetRect.left + targetRect.width / 2;
        const barWidth = Math.max(1, barRect.width);
        const relX = Math.min(barWidth, Math.max(0, clickX - barRect.left));
        popoverClickRatio = relX / barWidth;
        const popWidth = Math.min(348, Math.max(200, barWidth));
        const popLeft = Math.min(Math.max(0, barWidth - popWidth), Math.max(0, relX - popWidth / 2));
        const originX = Math.min(popWidth - 18, Math.max(18, Math.round(relX - popLeft)));
        popoverOriginCss = `${originX}px bottom`;
        popoverAlign = "cursor";
      }
      renderAll();
    } else if (action === "close-popover") {
      closePopover();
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
      void copyCompactCommand();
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
        | "useAutoCompactWindow"
        | undefined;
      if (!key) return;
      const nextVal = !settings[key];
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
          if (sub) {
            sub.textContent = nextVal
              ? "Saved for the color-coded bar"
              : "Saved for the plain bar";
          }
        }
      }
    } else if (action === "toggle-more-display") {
      moreDisplayOpen = !moreDisplayOpen;
      target.setAttribute("aria-expanded", String(moreDisplayOpen));
      target.querySelector(".chev")?.setAttribute("data-open", String(moreDisplayOpen));
      popoverSlot
        .querySelector("[data-more-display-collapse]")
        ?.setAttribute("data-open", String(moreDisplayOpen));
      scheduleHeightSync();
    } else if (action === "set-bar-size") {
      const value = target.dataset["value"] as BarSize | undefined;
      if (!value) return;
      const group = target.closest("[data-seg-group]");
      group?.querySelectorAll(".seg-btn").forEach((b) => {
        b.setAttribute("aria-pressed", String(b === target));
      });
      persistSettings({ barSize: value }, false);
    } else if (action === "set-cache-style") {
      const value = target.dataset["value"] as SmartCacheStyle | undefined;
      if (!value) return;
      const group = target.closest("[data-seg-group]");
      group?.querySelectorAll(".seg-btn").forEach((b) => {
        b.setAttribute("aria-pressed", String(b === target));
      });
      persistSettings({ smartCacheStyle: value }, false);
    } else if (action === "set-cap") {
      const raw = (target.dataset["value"] ?? "").trim();
      const customAutoCompactTokens = raw.length > 0 ? Number.parseInt(raw, 10) : null;
      const group = target.closest("[data-seg-group]");
      group?.querySelectorAll(".seg-btn").forEach((b) => {
        b.setAttribute("aria-pressed", String(b === target));
      });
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
      const popBody = popoverSlot.querySelector<HTMLElement>(".pop-body");
      const section = popBody?.querySelector<HTMLElement>('[data-update-section="true"]');
      section?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } else if (action === "check-update") {
      updateStatus = { ...updateStatus, phase: "checking", error: null };
      if (!renderUpdateSectionInPlace()) renderPopoverOnly();
      void invoke<UpdateStatus>("check_for_updates")
        .then((next) => {
          updateStatus = next;
          renderBarOnly();
          if (!renderUpdateSectionInPlace()) renderPopoverOnly();
        })
        .catch(() => {});
    } else if (action === "open-external") {
      const url = target.dataset["url"] ?? GITHUB_URL;
      void invoke("open_external_url", { url }).catch(() => {});
    } else if (action === "pause-hud") {
      closePopover();
      void invoke("set_overlay_paused", { paused: true }).catch(() => {});
    }
  });

  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(() => {
      scheduleHeightSync();
    });
    observer.observe(root);
  }

  window.setInterval(() => {
    if (!snapshot?.smartCache || !settings.showSmartCache) return;
    syncCacheDom(buildSmartCacheViewModel(snapshot.smartCache, Date.now()));
  }, 1000);

  const applyPanePayload = (payload: PanePayload): void => {
    if (payload.paneIndex !== paneIndex) return;
    paneLabel = payload.paneLabel || `overlay-${paneIndex}`;
    root.dataset.foreground = String(payload.foreground);

    const scale = Math.max(0.5, payload.dpiScale || 1);
    const availableAbove = Math.floor((payload.cardY - payload.windowY) / scale) - 64;
    if (Number.isFinite(availableAbove) && availableAbove > 180) {
      maxPopHeight = Math.min(DEFAULT_MAX_POP_HEIGHT, availableAbove);
      root.style.setProperty("--t3t-max-pop-h", `${maxPopHeight}px`);
    }

    if (payload.snapshot !== undefined) {
      snapshot = payload.snapshot;
    }

    if (popoverMode === "settings") {
      renderBarOnly();
    } else {
      renderAll();
    }
  };

  await listen<PanePayload>(EVENT_PANE_UPDATE, (event) => {
    applyPanePayload(event.payload);
  });

  await listen<SnapshotUpdateEvent>(EVENT_SNAPSHOT_UPDATE, (event) => {
    if (event.payload.paneIndex !== undefined && event.payload.paneIndex !== paneIndex) return;
    snapshot = event.payload.snapshot;
    if (popoverMode === "settings") {
      renderBarOnly();
    } else {
      renderAll();
    }
  });

  await listen<OverlaySettings>(EVENT_SETTINGS_UPDATE, (event) => {
    settings = event.payload;
    if (popoverMode === "settings") {
      renderBarOnly();
    } else {
      renderAll();
    }
  });

  await listen<UpdateStatus>(EVENT_UPDATE_STATUS, (event) => {
    updateStatus = event.payload;
    renderBarOnly();
    if (!renderUpdateSectionInPlace()) {
      renderPopoverOnly();
    }
  });

  const [loadedSettings, loadedUpdate, initialPane] = await Promise.all([
    invoke<OverlaySettings>("get_settings").catch(() => DEFAULT_OVERLAY_SETTINGS),
    invoke<UpdateStatus>("get_update_status").catch(() => updateStatus),
    invoke<PanePayload | null>("get_pane_state", { paneIndex }).catch(() => null),
  ]);

  settings = loadedSettings;
  updateStatus = loadedUpdate;
  if (initialPane) {
    applyPanePayload(initialPane);
  } else {
    renderAll();
  }
}
