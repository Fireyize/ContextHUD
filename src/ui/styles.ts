export const OVERLAY_CSS = `
:host {
  position: fixed;
  z-index: 2147483000;
  font-family: "Inter Variable", var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif);
  color: var(--foreground, #f4f4f5);
  font-size: 12px;
  line-height: 1.4;
  letter-spacing: -0.006em;
  -webkit-font-smoothing: antialiased;
  pointer-events: none;
}

:host([data-corner="bottom-right"]) { right: 14px; bottom: 14px; }
:host([data-corner="bottom-left"])  { left: 14px;  bottom: 14px; }
:host([data-corner="top-right"])    { right: 14px; top: 44px; }
:host([data-corner="top-left"])     { left: 14px;  top: 44px; }
:host([data-corner="composer-top"]) { right: 14px; bottom: 14px; }
:host([data-corner="composer-bar"]) { right: 14px; bottom: 14px; }

*, *::before, *::after {
  box-sizing: border-box;
}

button, select {
  font-family: inherit;
  color: inherit;
}

.mono {
  font-family: var(--font-mono, ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace);
  font-variant-numeric: tabular-nums;
}

.muted {
  color: var(--muted-foreground, rgba(255, 255, 255, 0.56));
}

/* ── Collapsed Pill ───────────────────────────────────────────── */

.pill {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 28px;
  padding: 0 10px 0 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--card, #18181b) 92%, transparent);
  color: var(--card-foreground, var(--foreground, #f4f4f5));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.04);
  cursor: pointer;
  user-select: none;
  font-size: 11.5px;
  font-weight: 500;
  backdrop-filter: blur(12px);
  transition: border-color 140ms ease, background-color 140ms ease, transform 120ms ease;
}

.pill:hover {
  border-color: color-mix(in srgb, var(--foreground, #fff) 24%, transparent);
  background: var(--card, #18181b);
}

.pill:active {
  transform: scale(0.985);
}

.prov-icon {
  flex: none;
  display: block;
}

.ring-svg {
  flex: none;
  display: block;
}

.ring-track {
  stroke: color-mix(in srgb, var(--foreground, #fff) 14%, transparent);
}

.ring-fill {
  stroke: var(--muted-foreground, #9ca3af);
  transition: stroke-dashoffset 220ms ease, stroke 180ms ease;
}

.ring-fill[data-severity="normal"]   { stroke: var(--success, #22c55e); }
.ring-fill[data-severity="warn"]     { stroke: var(--warning, #f59e0b); }
.ring-fill[data-severity="critical"] { stroke: var(--destructive, #ef4444); }

.pill-ctx {
  font-weight: 600;
  font-size: 11.5px;
}

.pill-divider {
  width: 1px;
  height: 11px;
  background: var(--border, rgba(255, 255, 255, 0.12));
}

.pill-cache {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.56));
}

.pill-cache[data-state="warm"]    { color: var(--success, #22c55e); }
.pill-cache[data-state="cooling"] { color: var(--warning, #f59e0b); }
.pill-cache[data-state="cold"]    { color: var(--muted-foreground, rgba(255, 255, 255, 0.45)); }

.pill-sub {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--foreground, #f4f4f5);
}

.pulse-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--success, #22c55e);
  box-shadow: 0 0 0 0 color-mix(in srgb, var(--success, #22c55e) 55%, transparent);
  animation: t3t-pulse 1.8s infinite;
  flex: none;
}

@keyframes t3t-pulse {
  0%   { box-shadow: 0 0 0 0 color-mix(in srgb, var(--success, #22c55e) 50%, transparent); }
  70%  { box-shadow: 0 0 0 5px transparent; }
  100% { box-shadow: 0 0 0 0 transparent; }
}

/* ── Expanded Panel ───────────────────────────────────────────── */

.panel {
  pointer-events: auto;
  width: 360px;
  max-width: calc(100vw - 24px);
  max-height: min(500px, calc(100vh - 76px));
  display: flex;
  flex-direction: column;
  background: color-mix(in srgb, var(--popover, var(--card, #18181b)) 97%, transparent);
  color: var(--popover-foreground, var(--foreground, #f4f4f5));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
  border-radius: var(--radius-lg, 12px);
  box-shadow: 0 18px 42px rgba(0, 0, 0, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.04);
  overflow: hidden;
  backdrop-filter: blur(16px);
}

.header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border, rgba(255, 255, 255, 0.09));
}

.title-wrap {
  min-width: 0;
  flex: 1;
}

.title {
  font-weight: 600;
  font-size: 12.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.icon-btn {
  width: 24px;
  height: 24px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm, 6px);
  background: transparent;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.6));
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  transition: background-color 120ms ease, color 120ms ease;
}

.icon-btn:hover,
.icon-btn[aria-pressed="true"] {
  background: var(--muted, rgba(255, 255, 255, 0.08));
  color: var(--foreground, #f4f4f5);
}

/* ── Lead Overview Card ───────────────────────────────────────── */

.lead-section {
  padding: 11px 12px;
  border-bottom: 1px solid var(--border, rgba(255, 255, 255, 0.09));
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.lead-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.lead-pct-group {
  display: flex;
  align-items: baseline;
  gap: 7px;
  min-width: 0;
}

.lead-pct {
  font-size: 20px;
  font-weight: 650;
  letter-spacing: -0.02em;
  line-height: 1.1;
}

.lead-ratio {
  font-size: 11.5px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.58));
}

.compact-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 23px;
  padding: 0 8px;
  border-radius: var(--radius-sm, 6px);
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
  background: var(--secondary, rgba(255, 255, 255, 0.05));
  color: var(--secondary-foreground, var(--foreground, #f4f4f5));
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  flex: none;
  transition: background-color 120ms ease, border-color 120ms ease;
}

.compact-btn:hover {
  background: var(--muted, rgba(255, 255, 255, 0.1));
  border-color: color-mix(in srgb, var(--foreground, #fff) 22%, transparent);
}

.bar-track {
  height: 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--foreground, #fff) 10%, transparent);
  overflow: hidden;
}

.bar-track.thin {
  height: 3px;
}

.bar-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--primary, #818cf8);
  transition: width 220ms ease, background-color 180ms ease;
}

.bar-fill[data-severity="normal"]   { background: var(--success, #22c55e); }
.bar-fill[data-severity="warn"]     { background: var(--warning, #f59e0b); }
.bar-fill[data-severity="critical"] { background: var(--destructive, #ef4444); }

.cap-note {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.56));
}

.notice {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: var(--radius-sm, 6px);
  font-size: 11px;
  line-height: 1.3;
  background: color-mix(in srgb, var(--warning, #f59e0b) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--warning, #f59e0b) 32%, transparent);
  color: var(--foreground, #f4f4f5);
}

.notice[data-kind="ok"] {
  background: color-mix(in srgb, var(--success, #22c55e) 12%, transparent);
  border-color: color-mix(in srgb, var(--success, #22c55e) 32%, transparent);
}

.metrics-pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
}

.metric-tile {
  border-radius: var(--radius-sm, 8px);
  padding: 7px 9px;
  background: color-mix(in srgb, var(--muted, rgba(255, 255, 255, 0.05)) 75%, transparent);
  border: 1px solid color-mix(in srgb, var(--border, rgba(255, 255, 255, 0.08)) 70%, transparent);
  min-width: 0;
  text-align: left;
}

.metric-tile.clickable {
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.metric-tile.clickable:hover {
  border-color: color-mix(in srgb, var(--foreground, #fff) 20%, transparent);
}

.tile-kicker {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  font-size: 10px;
  font-weight: 500;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.56));
}

.tile-kicker-left {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.tile-main {
  font-size: 13.5px;
  font-weight: 600;
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tile-sub {
  font-size: 10.5px;
  margin-top: 1px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.56));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cache-accent[data-state="warm"]    { color: var(--success, #22c55e); }
.cache-accent[data-state="cooling"] { color: var(--warning, #f59e0b); }
.cache-accent[data-state="cold"]    { color: var(--muted-foreground, rgba(255, 255, 255, 0.56)); }

/* ── Scrollable Body & Custom Scrollbar ───────────────────────── */

.body {
  overflow-y: auto;
  padding: 8px 12px 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--foreground, #fff) 20%, transparent) transparent;
}

.body::-webkit-scrollbar {
  width: 6px;
}

.body::-webkit-scrollbar-track {
  background: transparent;
}

.body::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--foreground, #fff) 18%, transparent);
  border-radius: 999px;
}

.body::-webkit-scrollbar-thumb:hover {
  background: color-mix(in srgb, var(--foreground, #fff) 32%, transparent);
}

.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 2px 0;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.58));
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.accordion-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 8px;
  border-radius: var(--radius-sm, 7px);
  border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
  background: color-mix(in srgb, var(--muted, rgba(255, 255, 255, 0.04)) 65%, transparent);
  color: var(--muted-foreground, rgba(255, 255, 255, 0.72));
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.accordion-btn:hover {
  background: var(--muted, rgba(255, 255, 255, 0.08));
  color: var(--foreground, #f4f4f5);
}

.accordion-left {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

/* ── Agent Rows & Expandable Details ──────────────────────────── */

.agent-row {
  border: 1px solid var(--border, rgba(255, 255, 255, 0.09));
  border-radius: var(--radius-sm, 8px);
  background: color-mix(in srgb, var(--card, rgba(255, 255, 255, 0.02)) 70%, transparent);
  overflow: hidden;
  transition: border-color 120ms ease;
}

.agent-row:hover {
  border-color: color-mix(in srgb, var(--foreground, #fff) 18%, transparent);
}

.agent-row-btn {
  width: 100%;
  border: 0;
  background: transparent;
  padding: 7px 9px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  cursor: pointer;
  text-align: left;
}

.agent-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.agent-name {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
  font-weight: 500;
  font-size: 11.5px;
}

.agent-title-text {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.agent-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  font-size: 11px;
}

.agent-detail {
  padding: 7px 9px 8px;
  border-top: 1px solid var(--border, rgba(255, 255, 255, 0.07));
  background: color-mix(in srgb, var(--muted, rgba(255, 255, 255, 0.04)) 55%, transparent);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.detail-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 10.5px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.58));
}

.detail-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 5px;
}

.detail-cell {
  padding: 4px 6px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--background, #09090b) 45%, transparent);
}

.detail-cell-label {
  font-size: 9.5px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.52));
}

.detail-cell-value {
  font-size: 11px;
  font-weight: 600;
  margin-top: 1px;
}

/* ── Settings View ────────────────────────────────────────────── */

.settings-view {
  padding: 11px 12px;
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.setting-group {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.setting-label {
  font-size: 11.5px;
  font-weight: 500;
}

.setting-hint {
  font-size: 10.5px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.54));
}

.select-input {
  height: 27px;
  padding: 0 8px;
  border-radius: var(--radius-sm, 6px);
  border: 1px solid var(--border, rgba(255, 255, 255, 0.14));
  background: var(--secondary, #27272a);
  color: var(--foreground, #f4f4f5);
  font-size: 11.5px;
  cursor: pointer;
  outline: none;
}

.select-input:focus {
  border-color: var(--ring, var(--primary, #818cf8));
}

.chip-group {
  display: inline-flex;
  gap: 4px;
  flex-wrap: wrap;
}

.chip-btn {
  border: 1px solid var(--border, rgba(255, 255, 255, 0.13));
  background: transparent;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.75));
  border-radius: 6px;
  padding: 3px 8px;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.chip-btn:hover {
  background: var(--muted, rgba(255, 255, 255, 0.08));
  color: var(--foreground, #f4f4f5);
}

.chip-btn[aria-pressed="true"] {
  background: var(--primary, #818cf8);
  color: var(--primary-foreground, #ffffff);
  border-color: transparent;
}

.github-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  height: 29px;
  border-radius: var(--radius-sm, 7px);
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
  background: color-mix(in srgb, var(--muted, rgba(255, 255, 255, 0.06)) 80%, transparent);
  color: var(--foreground, #f4f4f5);
  font-size: 11.5px;
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.github-btn:hover {
  background: var(--muted, rgba(255, 255, 255, 0.12));
  border-color: color-mix(in srgb, var(--foreground, #fff) 24%, transparent);
}

/* ── Footer & Empty ───────────────────────────────────────────── */

.footer {
  padding: 6px 12px;
  border-top: 1px solid var(--border, rgba(255, 255, 255, 0.08));
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 10px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.48));
}

.empty {
  padding: 18px 12px;
  text-align: center;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.58));
  font-size: 11.5px;
}
`;
