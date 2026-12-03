import {
  DEFAULT_OVERLAY_SETTINGS,
  type BarSize,
  type OverlayCorner,
  type OverlaySettings,
  type SmartCacheStyle,
  type ContextHudBridge,
} from "../shared/contract.js";
import type { ThreadSnapshot } from "../telemetry/types.js";
import { LUCIDE_ICONS, renderContextRing, renderProviderIcon } from "./icons.js";
import {
  buildOverlayViewModel,
  buildSmartCacheViewModel,
  type AgentRowViewModel,
  type OverlayViewModel,
  type SmartCacheViewModel,
} from "./model.js";
import { parseActiveThreadRoute } from "./route.js";
import { OVERLAY_CSS } from "./styles.js";

declare global {
  interface Window {
    __contexthud?: ContextHudBridge;
    __contexthudMounted?: boolean;
  }
}

const GITHUB_URL = "https://github.com/Fireyize/ContextHUD";
const COMPOSER_SELECTOR =
  '[data-chat-composer-main-surface="true"], [data-slot="composer-host"], [data-chat-composer-form]';
const COMPOSER_EDITOR_SELECTOR =
  '.composer-tiptap [contenteditable="true"], [data-chat-composer-form] [contenteditable="true"], .composer-tiptap';

type PopoverMode = "none" | "details" | "settings";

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

function getCacheIcon(state: SmartCacheViewModel["state"]): string {
  if (state === "cold") return LUCIDE_ICONS.snowflake;
  if (state === "warming") return LUCIDE_ICONS.clock;
  return LUCIDE_ICONS.flame;
}

function renderCachePill(sc: SmartCacheViewModel, interactive = true): string {
  const tag = interactive ? "button" : "span";
  const attrs = interactive ? ` type="button" data-action="toggle-details"` : "";
  const sepHidden = sc.compactTimer.length === 0 ? ` style="display:none"` : "";

  return `
    <${tag} class="cache-pill num"${attrs} data-cache-state="${sc.state}" title="${escapeHtml(sc.pillTitle)}">
      <span class="cache-pill-icon" data-cache-icon>${getCacheIcon(sc.state)}</span>
      <span data-cache-label>${escapeHtml(sc.pillLabel)}</span>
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
           .filter((b) => b.percent > 0)
           .map((b) => `<div class="seg-${b.kind}" style="width:${b.percent}%"></div>`)
           .join("")}
       </div>`
    : "";

  const rowsHtml = agent.breakdownBars
    .map(
      (b) => `
        <div class="bk-row${compact ? " compact" : ""}">
          <span class="bk-label"><span class="bk-dot seg-${b.kind}"></span>${escapeHtml(b.label)}</span>
          <div class="bk-track"><div class="bk-fill seg-${b.kind}" style="width:${b.percent}%"></div></div>
          <span class="bk-val num">${escapeHtml(b.value)}<span class="bk-pct">${b.percent}%</span></span>
        </div>
      `,
    )
    .join("");

  return `${stackedHtml}<div class="breakdown-list">${rowsHtml}</div>`;
}

function renderCacheExplain(sc: SmartCacheViewModel): string {
  return `
    <div class="cache-explain" data-cache-state="${sc.state}" title="${escapeHtml(sc.pillTitle)}">
      <span class="cache-explain-title" data-cache-explain-title>${escapeHtml(sc.explainTitle)}</span>
      <span class="muted num" data-cache-explain-detail>${escapeHtml(sc.explainDetail)}</span>
    </div>
  `;
}

function renderAgentRow(agent: AgentRowViewModel, isExpanded: boolean): string {
  const chevron = isExpanded ? LUCIDE_ICONS.chevronDown : LUCIDE_ICONS.chevronRight;
  const barHtml =
    agent.contextPercent !== null
      ? `<div class="bar-track sub-track"><div class="bar-fill" data-severity="${agent.severity}" style="width:${agent.contextPercent}%"></div></div>`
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
            <span class="muted">${chevron}</span>
          </div>
        </div>
        ${barHtml}
      </button>
      ${
        isExpanded
          ? `<div class="agent-detail">
               <div class="detail-meta">
                 <span>${escapeHtml(agent.model)}</span>
                 <span class="num">${agent.requestCount !== null ? `${agent.requestCount} turns · ` : ""}${escapeHtml(agent.sourceLabel)}</span>
               </div>
               ${renderBreakdownBars(agent, true)}
             </div>`
          : ""
      }
    </div>
  `;
}

function renderDockAgentItem(agent: AgentRowViewModel, isExpanded: boolean): string {
  const pulseHtml = agent.isActive ? `<span class="pulse-dot" title="Running"></span>` : "";
  const barHtml =
    agent.contextPercent !== null
      ? `<div class="bar-track sub-track"><div class="bar-fill" data-severity="${agent.severity}" style="width:${agent.contextPercent}%"></div></div>`
      : "";
  const pctColor =
    agent.severity === "critical"
      ? ` style="color:var(--destructive,#ef4444)"`
      : agent.severity === "warn"
        ? ` style="color:var(--warning,#f59e0b)"`
        : "";

  return `
    <div class="sub-dock-item" data-done="${!agent.isActive}">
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
      ${
        isExpanded
          ? `<div class="agent-detail">
               <div class="detail-meta">
                 <span>${escapeHtml(agent.model)}</span>
                 <span class="num">${agent.requestCount !== null ? `${agent.requestCount} turns` : escapeHtml(agent.sourceLabel)}</span>
               </div>
               ${renderBreakdownBars(agent, true)}
             </div>`
          : ""
      }
    </div>
  `;
}

function renderSubagentsSideDock(
  vm: OverlayViewModel,
  completedOpen: boolean,
  expandedAgents: ReadonlySet<string>,
): string {
  if (!vm.hasThread || vm.subagents.length === 0) return "";

  const headerRight =
    vm.runningSubagents.length > 0
      ? `<span class="sub-dock-live num"><span class="pulse-dot"></span>${vm.runningSubagents.length} live</span>`
      : `<span class="num">${vm.subagents.length} total</span>`;

  const runningHtml = vm.runningSubagents
    .map((s) => renderDockAgentItem(s, expandedAgents.has(s.id)))
    .join("");

  const completedHtml =
    vm.completedSubagents.length > 0
      ? `<button class="accordion-btn" type="button" data-action="toggle-completed" aria-expanded="${completedOpen}">
           <span class="accordion-left">
             ${completedOpen ? LUCIDE_ICONS.chevronDown : LUCIDE_ICONS.chevronRight}
             <span>Completed</span>
           </span>
           <span class="num">${vm.completedSubagents.length}</span>
         </button>
         ${
           completedOpen
             ? vm.completedSubagents
                 .map((s) => renderDockAgentItem(s, expandedAgents.has(s.id)))
                 .join("")
             : ""
         }`
      : "";

  return `
    <div class="sub-dock-card" aria-label="Thread subagents">
      <div class="sub-dock-head">
        <span>Subagents</span>
        ${headerRight}
      </div>
      <div class="sub-dock-body">
        ${runningHtml}
        ${completedHtml}
      </div>
    </div>
  `;
}

function renderSettingsPopover(settings: OverlaySettings): string {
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
    { id: "bottom-right", label: "Bottom right" },
    { id: "bottom-left", label: "Bottom left" },
    { id: "top-right", label: "Top right" },
    { id: "top-left", label: "Top left" },
  ];
  const caps: readonly { value: string; label: string }[] = [
    { value: "", label: "Auto" },
    { value: "200000", label: "200k" },
    { value: "400000", label: "400k" },
    { value: "500000", label: "500k" },
    { value: "1000000", label: "1M" },
  ];

  return `
    <div class="popover" role="dialog" aria-label="ContextHUD settings">
      <div class="pop-header">
        <div class="pop-title">Bar Settings</div>
        <button class="icon-btn" type="button" data-action="close-popover" title="Close">${LUCIDE_ICONS.close}</button>
      </div>
      <div class="pop-body">
        <div class="toggle-list">
          <button class="toggle-row" type="button" role="switch" data-action="toggle-setting" data-key="showTokenCount" aria-checked="${settings.showTokenCount}">
            <div class="toggle-meta">
              <span class="toggle-label">Token count</span>
              <span class="toggle-sub">Show used / max beside bar</span>
            </div>
            <span class="switch" aria-hidden="true"></span>
          </button>

          <button class="toggle-row" type="button" role="switch" data-action="toggle-setting" data-key="showSmartCache" aria-checked="${settings.showSmartCache}">
            <div class="toggle-meta">
              <span class="toggle-label">Smart Cache</span>
              <span class="toggle-sub">Hit rate and warm cache timer</span>
            </div>
            <span class="switch" aria-hidden="true"></span>
          </button>

          <button class="toggle-row" type="button" role="switch" data-action="toggle-setting" data-key="showCompactButton" aria-checked="${settings.showCompactButton}">
            <div class="toggle-meta">
              <span class="toggle-label">Compact button</span>
              <span class="toggle-sub">One-click /compact shortcut</span>
            </div>
            <span class="switch" aria-hidden="true"></span>
          </button>

          <button class="toggle-row" type="button" role="switch" data-action="toggle-setting" data-key="showSubagentSideDock" aria-checked="${settings.showSubagentSideDock}">
            <div class="toggle-meta">
              <span class="toggle-label">Side subagents dock</span>
              <span class="toggle-sub">Show subagents in right chat margin</span>
            </div>
            <span class="switch" aria-hidden="true"></span>
          </button>

          <button class="toggle-row" type="button" role="switch" data-action="toggle-setting" data-key="useAutoCompactWindow" aria-checked="${settings.useAutoCompactWindow}">
            <div class="toggle-meta">
              <span class="toggle-label">Auto-compact scale</span>
              <span class="toggle-sub">100% equals auto-compact trigger</span>
            </div>
            <span class="switch" aria-hidden="true"></span>
          </button>
        </div>

        <div class="setting-block">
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

        <div class="setting-block">
          <div class="setting-kicker">Smart Cache style</div>
          <div class="segmented cols-2" data-seg-group="smartCacheStyle">
            ${cacheStyles
              .map(
                (s) =>
                  `<button class="seg-btn" type="button" data-action="set-cache-style" data-value="${s.id}" aria-pressed="${settings.smartCacheStyle === s.id}">${s.label}</button>`,
              )
              .join("")}
          </div>
        </div>

        <div class="setting-block">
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

        <div class="setting-block">
          <div class="setting-kicker">Context cap override</div>
          <div class="segmented cols-5" data-seg-group="customCap">
            ${caps
              .map(
                (c) =>
                  `<button class="seg-btn" type="button" data-action="set-cap" data-value="${c.value}" aria-pressed="${String(settings.customAutoCompactTokens ?? "") === c.value}">${c.label}</button>`,
              )
              .join("")}
          </div>
        </div>

        <div class="setting-block">
          <div class="setting-kicker">Alert thresholds</div>
          <div class="segmented cols-3" data-seg-group="thresholds">
            <button class="seg-btn" type="button" data-action="set-thresholds" data-warn="0.6" data-crit="0.8" aria-pressed="${settings.warnThreshold === 0.6}">60/80</button>
            <button class="seg-btn" type="button" data-action="set-thresholds" data-warn="0.7" data-crit="0.85" aria-pressed="${settings.warnThreshold === 0.7}">70/85</button>
            <button class="seg-btn" type="button" data-action="set-thresholds" data-warn="0.8" data-crit="0.92" aria-pressed="${settings.warnThreshold === 0.8}">80/92</button>
          </div>
        </div>

        <a class="github-btn" href="${GITHUB_URL}" target="_blank" rel="noreferrer">
          ${LUCIDE_ICONS.star}
          <span>Star ContextHUD on GitHub</span>
        </a>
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
                    ? `<div class="bar-track" style="flex:none;width:100%;"><div class="bar-fill" data-severity="${vm.leadSeverity}" style="width:${pctWidth}%"></div></div>`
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

                ${settings.showSmartCache && vm.smartCache ? renderCacheExplain(vm.smartCache) : ""}
              </div>

              ${
                showSubagentsInline && vm.runningSubagents.length > 0
                  ? `<div class="section-header"><span>Running subagents</span><span class="num">${vm.runningSubagents.length}</span></div>
                     ${vm.runningSubagents.map((s) => renderAgentRow(s, expandedAgents.has(s.id))).join("")}`
                  : ""
              }

              ${
                showSubagentsInline && vm.completedSubagents.length > 0
                  ? `<button class="accordion-btn" type="button" data-action="toggle-completed" aria-expanded="${completedOpen}">
                       <span class="accordion-left">
                         ${completedOpen ? LUCIDE_ICONS.chevronDown : LUCIDE_ICONS.chevronRight}
                         <span>Completed subagents</span>
                       </span>
                       <span class="num">${vm.completedSubagents.length}</span>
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
            `
        }
      </div>
    </div>
  `;
}

function renderComposerBarHtml(
  vm: OverlayViewModel,
  settings: OverlaySettings,
  popoverMode: PopoverMode,
  compactNotice: { readonly kind: "ok" | "warn"; readonly text: string } | null,
  sideDockShowing: boolean,
): string {
  if (!vm.hasThread) {
    return `
      <div class="bar-dock">
        <div class="bar-scrim"></div>
        <div class="bar-group">
          <div class="ctx-row" style="justify-content:flex-end;">
            <button class="icon-btn" type="button" data-action="toggle-settings" aria-pressed="${popoverMode === "settings"}" title="ContextHUD settings">${LUCIDE_ICONS.settings}</button>
          </div>
        </div>
      </div>
    `;
  }

  const pctWidth = vm.leadContextPercent ?? 0;
  const showCachePill = settings.showSmartCache && settings.smartCacheStyle === "pill" && vm.smartCache;
  const showCacheBar = settings.showSmartCache && settings.smartCacheStyle === "bar" && vm.smartCache;

  const subPillHtml =
    vm.subagents.length > 0 && !sideDockShowing
      ? `<button class="sub-pill num" type="button" data-action="toggle-details" aria-expanded="${popoverMode === "details"}" title="${vm.subagents.length} subagent(s) in thread">
           ${vm.activeSubagentCount > 0 ? `<span class="pulse-dot"></span>` : LUCIDE_ICONS.layers}
           <span>${vm.activeSubagentCount > 0 ? `${vm.activeSubagentCount} live` : `${vm.subagents.length}`}</span>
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
    <div class="bar-dock">
      <div class="bar-scrim"></div>
      <div class="bar-group">
        <div class="ctx-row">
          <button class="ctx-hit-area" type="button" data-action="toggle-details" aria-expanded="${popoverMode === "details"}" title="${escapeHtml(barTitle)}">
            ${renderProviderIcon(vm.provider, 13)}
            <span class="ctx-pct num">${escapeHtml(vm.leadContextLabel)}</span>
            <div class="bar-track">
              <div class="bar-fill" data-severity="${vm.leadSeverity}" style="width:${pctWidth}%"></div>
            </div>
            ${settings.showTokenCount ? `<span class="ctx-tokens num">${escapeHtml(vm.leadContextDetail)}</span>` : ""}
          </button>

          <div class="bar-right">
            ${showCachePill && vm.smartCache ? renderCachePill(vm.smartCache, true) : ""}
            ${subPillHtml}
            ${
              settings.showCompactButton
                ? `<button class="action-chip" type="button" data-action="compact" title="Insert /compact into composer">${LUCIDE_ICONS.minimize}<span>Compact</span></button>`
                : ""
            }
            <button class="icon-btn" type="button" data-action="toggle-settings" aria-pressed="${popoverMode === "settings"}" title="ContextHUD settings">${LUCIDE_ICONS.settings}</button>
          </div>
        </div>

        ${
          showCacheBar && vm.smartCache
            ? `<div class="cache-bar-row" data-action="toggle-details" title="${escapeHtml(vm.smartCache.pillTitle)}">
                 <span class="cache-bar-label num" data-cache-state="${vm.smartCache.state}" data-cache-label>${escapeHtml(vm.smartCache.pillLabel)}</span>
                 <div class="bar-track cache-track">
                   <div class="bar-fill cache-fill" data-cache-state="${vm.smartCache.state}" style="width:${vm.smartCache.state === "cold" ? 100 : vm.smartCache.hitPercent}%"></div>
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

function renderCornerPillHtml(
  vm: OverlayViewModel,
  settings: OverlaySettings,
  popoverMode: PopoverMode,
  compactNotice: { readonly kind: "ok" | "warn"; readonly text: string } | null,
): string {
  const noticeHtml = compactNotice
    ? `<div class="notice" data-kind="${compactNotice.kind}">${LUCIDE_ICONS.alert}<span>${escapeHtml(compactNotice.text)}</span></div>`
    : "";

  if (!vm.hasThread) {
    return `
      ${noticeHtml}
      <button class="corner-pill" type="button" data-action="toggle-settings" title="ContextHUD settings">
        ${LUCIDE_ICONS.layers}
        <span class="muted">ContextHUD</span>
      </button>
    `;
  }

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
      : "";

  return `
    ${noticeHtml}
    <div style="display:inline-flex;align-items:center;gap:6px;pointer-events:auto;">
      <button class="corner-pill" type="button" data-action="toggle-details" aria-expanded="${popoverMode === "details"}" title="Lead context ${escapeHtml(vm.leadContextDetail)} · Total ${escapeHtml(vm.totalTokensLabel)}">
        ${renderProviderIcon(vm.provider, 13)}
        ${renderContextRing(vm.leadContextPercent, vm.leadSeverity)}
        <span class="num" style="font-weight:550;">${escapeHtml(vm.leadContextLabel)}</span>
        ${settings.showTokenCount ? `<span class="muted num" style="font-size:11px;">${escapeHtml(vm.leadContextDetail)}</span>` : ""}
        ${cacheHtml}
        ${subHtml}
      </button>
      <button class="icon-btn" style="background:color-mix(in srgb, var(--card, #18181b) 92%, transparent);border:1px solid var(--border, rgba(255,255,255,0.12));border-radius:999px;width:28px;height:28px;" type="button" data-action="toggle-settings" aria-pressed="${popoverMode === "settings"}" title="ContextHUD settings">
        ${LUCIDE_ICONS.settings}
      </button>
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

function mountOverlay(bridge: ContextHudBridge): void {
  if (window.__contexthudMounted) return;
  window.__contexthudMounted = true;

  const host = document.createElement("div");
  host.id = "contexthud-overlay-host";
  const shadow = host.attachShadow({ mode: "open" });

  const styleEl = document.createElement("style");
  styleEl.textContent = OVERLAY_CSS;

  const root = document.createElement("div");
  root.className = "root";
  const popoverSlot = document.createElement("div");
  popoverSlot.className = "popover-anchor";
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

  let settings: OverlaySettings = DEFAULT_OVERLAY_SETTINGS;
  let snapshot: ThreadSnapshot | null = null;
  let activeThreadId: string | null = null;
  let popoverMode: PopoverMode = "none";
  let completedOpen = false;
  const expandedAgents = new Set<string>();
  let compactNotice: { readonly kind: "ok" | "warn"; readonly text: string } | null = null;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  let anchorRaf: number | null = null;
  let composerAnchored = false;
  let sideDockRoom = false;
  let observedComposer: HTMLElement | null = null;

  const clearInlineCoords = (): void => {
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
  };

  const applyAnchorPosition = (): boolean => {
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

    if (resizeObserver && observedComposer !== composer) {
      if (observedComposer) resizeObserver.unobserve(observedComposer);
      observedComposer = composer;
      resizeObserver.observe(composer);
    }

    const rect = composer.getBoundingClientRect();
    if (rect.width < 180 || rect.height < 24 || rect.bottom <= 0) {
      clearInlineCoords();
      composerAnchored = false;
      return false;
    }

    const left = Math.max(8, Math.round(rect.left));
    const width = Math.min(Math.round(rect.width), Math.max(200, window.innerWidth - left - 8));
    const bottom = Math.max(12, Math.round(window.innerHeight - rect.top + 8));
    const maxPopHeight = Math.max(200, Math.min(480, Math.round(rect.top - 56)));

    host.style.top = "auto";
    host.style.right = "auto";
    host.style.left = `${left}px`;
    host.style.width = `${width}px`;
    host.style.bottom = `${bottom}px`;
    host.style.setProperty("--t3t-max-pop-h", `${maxPopHeight}px`);
    composerAnchored = true;

    const rightGutter = window.innerWidth - rect.right;
    if (settings.showSubagentSideDock && rightGutter >= 232) {
      const dockLeft = Math.round(rect.right + 14);
      const dockWidth = Math.min(252, Math.max(204, Math.round(rightGutter - 28)));
      const dockBottom = Math.max(14, Math.round(window.innerHeight - rect.bottom));
      const dockMaxHeight = Math.max(180, Math.min(440, Math.round(rect.bottom - 56)));
      subDockSlot.style.left = `${dockLeft}px`;
      subDockSlot.style.bottom = `${dockBottom}px`;
      subDockSlot.style.width = `${dockWidth}px`;
      subDockSlot.style.setProperty("--t3t-dock-max-h", `${dockMaxHeight}px`);
      sideDockRoom = true;
    } else {
      subDockSlot.removeAttribute("data-visible");
      sideDockRoom = false;
    }

    return true;
  };

  const renderSideDockOnly = (vm?: OverlayViewModel): void => {
    if (!settings.enabled || !composerAnchored || !sideDockRoom || !settings.showSubagentSideDock) {
      subDockSlot.removeAttribute("data-visible");
      subDockSlot.innerHTML = "";
      return;
    }
    const model = vm ?? buildOverlayViewModel(snapshot, settings);
    if (!model.hasThread || model.subagents.length === 0) {
      subDockSlot.removeAttribute("data-visible");
      subDockSlot.innerHTML = "";
      return;
    }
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

    if (!settings.enabled) {
      popoverSlot.innerHTML = "";
      barSlot.innerHTML = "";
      subDockSlot.removeAttribute("data-visible");
      subDockSlot.innerHTML = "";
      return;
    }

    const anchored = applyAnchorPosition();
    root.className = anchored ? "root composer-shell" : "root corner-shell";
    const vm = buildOverlayViewModel(snapshot, settings);
    const sideDockShowing =
      anchored && sideDockRoom && settings.showSubagentSideDock && vm.hasThread && vm.subagents.length > 0;
    barSlot.innerHTML = anchored
      ? renderComposerBarHtml(vm, settings, popoverMode, compactNotice, sideDockShowing)
      : renderCornerPillHtml(vm, settings, popoverMode, compactNotice);
    renderSideDockOnly(vm);
  };

  const renderPopoverOnly = (): void => {
    if (!settings.enabled || popoverMode === "none") {
      popoverSlot.innerHTML = "";
      return;
    }
    const existingBody = popoverSlot.querySelector<HTMLElement>(".pop-body");
    const prevScrollTop = existingBody?.scrollTop ?? 0;

    if (popoverMode === "settings") {
      popoverSlot.innerHTML = renderSettingsPopover(settings);
    } else {
      const vm = buildOverlayViewModel(snapshot, settings);
      const sideDockShowing =
        composerAnchored &&
        sideDockRoom &&
        settings.showSubagentSideDock &&
        vm.hasThread &&
        vm.subagents.length > 0;
      popoverSlot.innerHTML = renderDetailsPopover(
        vm,
        settings,
        completedOpen,
        expandedAgents,
        !sideDockShowing,
      );
    }

    const nextBody = popoverSlot.querySelector<HTMLElement>(".pop-body");
    if (nextBody && prevScrollTop > 0) {
      nextBody.scrollTop = prevScrollTop;
    }
  };

  const renderAll = (): void => {
    renderBarOnly();
    renderPopoverOnly();
  };

  const scheduleAnchor = (): void => {
    if (anchorRaf !== null) return;
    anchorRaf = window.requestAnimationFrame(() => {
      anchorRaf = null;
      const wasAnchored = composerAnchored;
      const hadDockRoom = sideDockRoom;
      const nowAnchored = applyAnchorPosition();
      if (wasAnchored !== nowAnchored || hadDockRoom !== sideDockRoom) {
        renderAll();
      }
    });
  };

  const resizeObserver =
    typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => scheduleAnchor()) : null;

  const tickSmartCache = (): void => {
    if (!snapshot?.smartCache || !settings.enabled || !settings.showSmartCache) return;
    const sc = buildSmartCacheViewModel(snapshot.smartCache, Date.now());
    if (!sc) return;

    const showTimer = sc.compactTimer.length > 0;
    shadow.querySelectorAll<HTMLElement>("[data-cache-label]").forEach((el) => {
      if (el.textContent !== sc.pillLabel) el.textContent = sc.pillLabel;
    });
    shadow.querySelectorAll<HTMLElement>("[data-cache-sep]").forEach((el) => {
      el.style.display = showTimer ? "" : "none";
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
      if (el.classList.contains("cache-pill") || el.classList.contains("cache-explain")) {
        el.title = sc.pillTitle;
      }
    });
  };
  window.setInterval(tickSmartCache, 1000);

  const persistSettings = (patch: Partial<OverlaySettings>, fullRender: boolean): void => {
    settings = { ...settings, ...patch };
    if (fullRender) renderAll();
    else renderBarOnly();
    void bridge.setSettings(patch).then((saved) => {
      settings = saved;
      if (popoverMode !== "settings") {
        renderAll();
      } else {
        renderBarOnly();
      }
    });
  };

  root.addEventListener("click", (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-action]");
    if (!target) return;
    const action = target.dataset["action"];

    if (action === "toggle-settings") {
      popoverMode = popoverMode === "settings" ? "none" : "settings";
      renderAll();
    } else if (action === "open-settings") {
      popoverMode = "settings";
      renderAll();
    } else if (action === "toggle-details") {
      popoverMode = popoverMode === "details" ? "none" : "details";
      renderAll();
    } else if (action === "close-popover") {
      popoverMode = "none";
      renderAll();
    } else if (action === "toggle-completed") {
      completedOpen = !completedOpen;
      renderPopoverOnly();
      renderSideDockOnly();
    } else if (action === "toggle-agent") {
      const id = target.dataset["agentId"];
      if (id) {
        if (expandedAgents.has(id)) expandedAgents.delete(id);
        else expandedAgents.add(id);
        renderPopoverOnly();
        renderSideDockOnly();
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
        | "showSmartCache"
        | "showCompactButton"
        | "showSubagentSideDock"
        | "useAutoCompactWindow"
        | undefined;
      if (!key) return;
      const nextVal = !settings[key];
      // Flip aria-checked in place so the switch spring animation runs smoothly.
      target.setAttribute("aria-checked", String(nextVal));
      persistSettings({ [key]: nextVal }, false);
    } else if (action === "set-bar-size") {
      const value = target.dataset["value"] as BarSize | undefined;
      if (!value) return;
      const group = target.closest("[data-seg-group]");
      group?.querySelectorAll(".seg-btn").forEach((b) => b.setAttribute("aria-pressed", String(b === target)));
      settings = { ...settings, barSize: value };
      root.setAttribute("data-bar-size", value);
      void bridge.setSettings({ barSize: value }).then((saved) => {
        settings = saved;
        root.setAttribute("data-bar-size", saved.barSize);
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
      persistSettings({ corner: value, expanded: false }, true);
    } else if (action === "set-cap") {
      const raw = (target.dataset["value"] ?? "").trim();
      const customAutoCompactTokens = raw.length > 0 ? Number.parseInt(raw, 10) : null;
      const group = target.closest("[data-seg-group]");
      group?.querySelectorAll(".seg-btn").forEach((b) => b.setAttribute("aria-pressed", String(b === target)));
      persistSettings({ customAutoCompactTokens }, false);
    } else if (action === "set-thresholds") {
      const warn = Number(target.dataset["warn"]);
      const crit = Number(target.dataset["crit"]);
      if (Number.isFinite(warn) && Number.isFinite(crit)) {
        const group = target.closest("[data-seg-group]");
        group?.querySelectorAll(".seg-btn").forEach((b) => b.setAttribute("aria-pressed", String(b === target)));
        persistSettings({ warnThreshold: warn, criticalThreshold: crit }, false);
      }
    }
  });

  // Close open popover when clicking outside the overlay or pressing Escape.
  document.addEventListener("pointerdown", (event) => {
    if (popoverMode === "none") return;
    const path = event.composedPath();
    if (!path.includes(host)) {
      popoverMode = "none";
      renderAll();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && popoverMode !== "none") {
      popoverMode = "none";
      renderAll();
    }
  });

  const syncRoute = (): void => {
    const parsed = parseActiveThreadRoute(window.location);
    const nextThreadId = parsed?.threadId ?? null;
    if (nextThreadId === activeThreadId) return;
    activeThreadId = nextThreadId;
    expandedAgents.clear();
    completedOpen = false;
    compactNotice = null;
    if (popoverMode === "details") popoverMode = "none";

    if (!nextThreadId) {
      snapshot = null;
      void bridge.unsubscribe();
      renderAll();
      return;
    }

    void bridge.subscribe(nextThreadId).then((initial) => {
      if (activeThreadId !== nextThreadId) return;
      snapshot = initial;
      if (popoverMode === "settings") renderBarOnly();
      else renderAll();
    });
  };

  bridge.onSnapshotUpdate((event) => {
    if (event.threadId !== activeThreadId) return;
    snapshot = event.snapshot;
    if (popoverMode === "settings") {
      renderBarOnly();
    } else {
      renderAll();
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

  if (typeof MutationObserver !== "undefined" && document.body) {
    const mo = new MutationObserver(() => {
      if (isComposerCorner(settings.corner)) {
        scheduleAnchor();
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }

  void bridge
    .getSettings()
    .then((loaded) => {
      settings = loaded;
      renderAll();
      syncRoute();
    })
    .catch(() => {
      renderAll();
      syncRoute();
    });
}

function init(): void {
  if (typeof window === "undefined") return;
  const bridge = window.__contexthud;
  if (!bridge) return;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => mountOverlay(bridge), { once: true });
  } else {
    mountOverlay(bridge);
  }
}

init();
