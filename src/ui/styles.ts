export const OVERLAY_CSS = `
:host {
  position: fixed;
  z-index: 2147483000;
  color-scheme: dark light;
  font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", system-ui, sans-serif);
  color: var(--foreground, #f4f4f5);
  font-size: 12px;
  line-height: 1.4;
  letter-spacing: -0.008em;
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

button, a {
  font-family: inherit;
  color: inherit;
}

.num {
  font-variant-numeric: tabular-nums;
}

.muted {
  color: var(--muted-foreground, rgba(255, 255, 255, 0.54));
}

.prov-icon {
  flex: none;
  display: block;
}

/* ── Shared Progress Bars (customizable height) ───────────────── */

.bar-track {
  flex: 1;
  min-width: 48px;
  height: 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--foreground, #fff) 10%, transparent);
  overflow: hidden;
  transition: height 180ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.root[data-bar-size="sm"] .bar-track { height: 4px; }
.root[data-bar-size="md"] .bar-track { height: 7px; }
.root[data-bar-size="lg"] .bar-track { height: 10px; }

.bar-track.cache-track { height: 4.5px; }
.root[data-bar-size="sm"] .bar-track.cache-track { height: 3px; }
.root[data-bar-size="md"] .bar-track.cache-track { height: 4.5px; }
.root[data-bar-size="lg"] .bar-track.cache-track { height: 6.5px; }

.bar-track.sub-track {
  height: 4px;
  flex: none;
  width: 100%;
}

.bar-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--primary, #818cf8);
  transition: width 260ms cubic-bezier(0.2, 0.8, 0.2, 1), background-color 180ms ease;
}

.bar-fill[data-severity="normal"]   { background: var(--success, #22c55e); }
.bar-fill[data-severity="warn"]     { background: var(--warning, #f59e0b); }
.bar-fill[data-severity="critical"] { background: var(--destructive, #ef4444); }

.bar-fill.cache-fill[data-cache-state="warm"]    { background: var(--success, #22c55e); }
.bar-fill.cache-fill[data-cache-state="warming"] { background: var(--info, #38bdf8); }
.bar-fill.cache-fill[data-cache-state="cooling"] { background: var(--warning, #f59e0b); }
.bar-fill.cache-fill[data-cache-state="cold"]    { background: var(--destructive, #ef4444); }

/* ── Smart Cache Pill ─────────────────────────────────────────── */

.cache-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px 0 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 550;
  white-space: nowrap;
  flex: none;
  cursor: pointer;
  border: 1px solid color-mix(in srgb, var(--foreground, #fff) 10%, transparent);
  background: color-mix(in srgb, var(--muted, #27272a) 72%, transparent);
  color: var(--muted-foreground, rgba(255, 255, 255, 0.65));
  transition: background-color 160ms ease, border-color 160ms ease, color 160ms ease, filter 120ms ease;
}

.cache-pill:hover {
  filter: brightness(1.1);
}

.cache-pill[data-cache-state="warm"] {
  background: color-mix(in srgb, var(--success, #22c55e) 14%, var(--card, #18181b));
  border-color: color-mix(in srgb, var(--success, #22c55e) 32%, transparent);
  color: var(--success, #22c55e);
}

.cache-pill[data-cache-state="warming"] {
  background: color-mix(in srgb, var(--info, #38bdf8) 13%, var(--card, #18181b));
  border-color: color-mix(in srgb, var(--info, #38bdf8) 30%, transparent);
  color: var(--info, #38bdf8);
}

.cache-pill[data-cache-state="cooling"] {
  background: color-mix(in srgb, var(--warning, #f59e0b) 15%, var(--card, #18181b));
  border-color: color-mix(in srgb, var(--warning, #f59e0b) 35%, transparent);
  color: var(--warning, #f59e0b);
}

.cache-pill[data-cache-state="cold"] {
  background: color-mix(in srgb, var(--destructive, #ef4444) 15%, var(--card, #18181b));
  border-color: color-mix(in srgb, var(--destructive, #ef4444) 36%, transparent);
  color: var(--destructive, #ef4444);
}

.cache-pill-sep {
  opacity: 0.45;
}

.cache-pill-timer {
  opacity: 0.88;
  font-weight: 450;
}

.cache-pill-icon {
  display: inline-flex;
  align-items: center;
  flex: none;
}

/* ── Composer-Anchored Bar Mode ───────────────────────────────── */

.composer-shell {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.popover-anchor {
  display: flex;
  justify-content: flex-end;
  width: 100%;
}

.bar-dock {
  position: relative;
  width: 100%;
}

.bar-scrim {
  position: absolute;
  left: -10px;
  right: -10px;
  top: -30px;
  bottom: -10px;
  background: linear-gradient(
    to bottom,
    transparent 0%,
    color-mix(in srgb, var(--background, #0b0b0d) 80%, transparent) 44%,
    var(--background, #0b0b0d) 78%,
    var(--background, #0b0b0d) 100%
  );
  pointer-events: none;
  z-index: 0;
}

.bar-group {
  position: relative;
  z-index: 1;
  pointer-events: auto;
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 4px 6px 4px 6px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--card, #16161a) 90%, var(--background, #0b0b0d));
  border: 1px solid color-mix(in srgb, var(--border, rgba(255, 255, 255, 0.1)) 90%, transparent);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.04);
  backdrop-filter: blur(14px);
}

.ctx-row {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 28px;
}

.ctx-hit-area {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 28px;
  padding: 2px 7px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  cursor: pointer;
  transition: background-color 120ms ease;
}

.ctx-hit-area:hover,
.ctx-hit-area[aria-expanded="true"] {
  background: color-mix(in srgb, var(--foreground, #fff) 7%, transparent);
}

.ctx-pct {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--foreground, #f4f4f5);
  min-width: 28px;
  text-align: left;
  letter-spacing: -0.015em;
  white-space: nowrap;
}

.ctx-tokens {
  font-size: 11.5px;
  font-weight: 450;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.58));
  white-space: nowrap;
  flex: none;
}

.bar-right {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  flex: none;
}

.sub-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.1));
  background: color-mix(in srgb, var(--muted, #27272a) 72%, transparent);
  color: var(--foreground, #f4f4f5);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  flex: none;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.sub-pill:hover,
.sub-pill[aria-expanded="true"] {
  background: var(--muted, rgba(255, 255, 255, 0.1));
  border-color: color-mix(in srgb, var(--foreground, #fff) 20%, transparent);
}

.action-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.11));
  background: color-mix(in srgb, var(--muted, #27272a) 68%, transparent);
  color: var(--muted-foreground, rgba(255, 255, 255, 0.78));
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  flex: none;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.action-chip:hover {
  background: var(--muted, rgba(255, 255, 255, 0.11));
  color: var(--foreground, #f4f4f5);
  border-color: color-mix(in srgb, var(--foreground, #fff) 20%, transparent);
}

.icon-btn {
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.58));
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  flex: none;
  transition: background-color 120ms ease, color 120ms ease;
}

.icon-btn:hover,
.icon-btn[aria-pressed="true"] {
  background: var(--muted, rgba(255, 255, 255, 0.09));
  color: var(--foreground, #f4f4f5);
}

.cache-bar-row {
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 18px;
  padding: 0 7px 2px;
  cursor: pointer;
}

.cache-bar-label {
  font-size: 11px;
  font-weight: 500;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.62));
  white-space: nowrap;
  flex: none;
}

.cache-bar-label[data-cache-state="warm"]    { color: var(--success, #22c55e); }
.cache-bar-label[data-cache-state="warming"] { color: var(--info, #38bdf8); }
.cache-bar-label[data-cache-state="cooling"] { color: var(--warning, #f59e0b); }
.cache-bar-label[data-cache-state="cold"]    { color: var(--destructive, #ef4444); }

.cache-bar-meta {
  font-size: 11px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.56));
  white-space: nowrap;
}

.cache-bar-spacer {
  width: 28px;
  flex: none;
}

/* ── Corner Floating Pill (Bottom-Right & Corner Modes) ───────── */

.corner-shell {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
}

:host([data-corner="bottom-left"]) .corner-shell,
:host([data-corner="top-left"]) .corner-shell {
  align-items: flex-start;
}

:host([data-corner="top-right"]) .corner-shell,
:host([data-corner="top-left"]) .corner-shell {
  flex-direction: column-reverse;
}

.corner-pill {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 0 10px 0 9px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--card, #18181b) 94%, transparent);
  color: var(--card-foreground, var(--foreground, #f4f4f5));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.04);
  cursor: pointer;
  user-select: none;
  font-size: 12px;
  font-weight: 500;
  backdrop-filter: blur(14px);
  transition: border-color 140ms ease, background-color 140ms ease, transform 120ms ease;
}

.corner-pill:hover {
  border-color: color-mix(in srgb, var(--foreground, #fff) 22%, transparent);
  background: var(--card, #18181b);
}

.corner-pill:active {
  transform: scale(0.985);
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

.pill-sep {
  width: 1px;
  height: 12px;
  background: var(--border, rgba(255, 255, 255, 0.12));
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

/* ── Floating Popovers (Settings & Details/Subagents) ─────────── */

.popover {
  pointer-events: auto;
  width: 348px;
  max-width: calc(100vw - 28px);
  max-height: var(--t3t-max-pop-h, min(460px, calc(100vh - 110px)));
  display: flex;
  flex-direction: column;
  background: color-mix(in srgb, var(--popover, var(--card, #18181b)) 97%, transparent);
  color: var(--popover-foreground, var(--foreground, #f4f4f5));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
  border-radius: calc(var(--radius, 10px) + 2px);
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.04);
  overflow: hidden;
  backdrop-filter: blur(16px);
  animation: t3t-pop 140ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

@keyframes t3t-pop {
  from { opacity: 0; transform: translateY(4px) scale(0.985); }
  to   { opacity: 1; transform: translateY(0) scale(1); }
}

.pop-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border, rgba(255, 255, 255, 0.08));
}

.pop-title {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  font-weight: 550;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pop-body {
  overflow-y: auto;
  padding: 11px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--foreground, #fff) 18%, transparent) transparent;
}

.pop-body::-webkit-scrollbar { width: 5px; }
.pop-body::-webkit-scrollbar-track { background: transparent; }
.pop-body::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--foreground, #fff) 18%, transparent);
  border-radius: 999px;
}

/* ── Animated Toggle Switches ─────────────────────────────────── */

.toggle-list {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  cursor: pointer;
  user-select: none;
  border: 0;
  background: transparent;
  padding: 0;
  width: 100%;
  text-align: left;
}

.toggle-meta {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.toggle-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--foreground, #f4f4f5);
}

.toggle-sub {
  font-size: 10.5px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.52));
}

.switch {
  position: relative;
  width: 34px;
  height: 19px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--foreground, #fff) 16%, transparent);
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
  transition: background-color 180ms cubic-bezier(0.2, 0.8, 0.2, 1), border-color 180ms ease;
  flex: none;
  display: inline-block;
}

.switch::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 13px;
  height: 13px;
  border-radius: 999px;
  background: var(--foreground, #f4f4f5);
  opacity: 0.72;
  transition: transform 200ms cubic-bezier(0.34, 1.45, 0.64, 1), opacity 160ms ease, background-color 160ms ease;
}

.toggle-row[aria-checked="true"] .switch {
  background: var(--success, #22c55e);
  border-color: transparent;
}

.toggle-row[aria-checked="true"] .switch::after {
  transform: translateX(15px);
  background: #ffffff;
  opacity: 1;
}

/* ── Custom Segmented Controls (zero native <select>) ─────────── */

.setting-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 9px;
  border-top: 1px solid var(--border, rgba(255, 255, 255, 0.08));
}

.setting-kicker {
  font-size: 11px;
  font-weight: 500;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.56));
}

.segmented {
  display: grid;
  gap: 3px;
  padding: 3px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--muted, #27272a) 85%, transparent);
  border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
}

.segmented.cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.segmented.cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.segmented.cols-5 { grid-template-columns: repeat(5, minmax(0, 1fr)); }

.seg-btn {
  border: 0;
  border-radius: 6px;
  padding: 5px 6px;
  font-size: 11px;
  font-weight: 500;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.62));
  background: transparent;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, color 140ms ease, box-shadow 140ms ease;
}

.seg-btn:hover {
  color: var(--foreground, #f4f4f5);
}

.seg-btn[aria-pressed="true"] {
  background: var(--card, #18181b);
  color: var(--foreground, #f4f4f5);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
}

.pos-stack {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pos-full {
  width: 100%;
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.1));
  background: color-mix(in srgb, var(--muted, #27272a) 65%, transparent);
  color: var(--muted-foreground, rgba(255, 255, 255, 0.72));
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}

.pos-full:hover {
  color: var(--foreground, #f4f4f5);
}

.pos-full[aria-pressed="true"] {
  background: var(--card, #18181b);
  color: var(--foreground, #f4f4f5);
  border-color: color-mix(in srgb, var(--success, #22c55e) 45%, var(--border, rgba(255, 255, 255, 0.2)));
}

/* ── Details & Subagents Popover Content ──────────────────────── */

.detail-lead {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.detail-lead-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.detail-pct-group {
  display: flex;
  align-items: baseline;
  gap: 7px;
  min-width: 0;
}

.detail-pct {
  font-size: 19px;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.1;
}

.detail-ratio {
  font-size: 11.5px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.56));
}

.detail-pills-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.cap-note {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.52));
}

.total-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 9px;
  border-radius: 7px;
  background: color-mix(in srgb, var(--muted, rgba(255, 255, 255, 0.05)) 60%, transparent);
  font-size: 11.5px;
}

.stacked-bar {
  display: flex;
  height: 8px;
  border-radius: 999px;
  overflow: hidden;
  gap: 2px;
  background: color-mix(in srgb, var(--foreground, #fff) 8%, transparent);
}

.seg-cached   { background: var(--success, #22c55e); }
.seg-uncached { background: var(--info, #38bdf8); }
.seg-write    { background: var(--warning, #f59e0b); }
.seg-output   { background: var(--chart-4, #a855f7); }
.seg-thinking { background: var(--chart-5, #ec4899); }

.breakdown-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bk-row {
  display: grid;
  grid-template-columns: 78px minmax(0, 1fr) 74px;
  align-items: center;
  gap: 8px;
  font-size: 11px;
}

.bk-row.compact {
  grid-template-columns: 68px minmax(0, 1fr) 64px;
  gap: 6px;
  font-size: 10.5px;
}

.bk-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.62));
  white-space: nowrap;
}

.bk-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex: none;
}

.bk-track {
  height: 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--foreground, #fff) 8%, transparent);
  overflow: hidden;
}

.bk-row.compact .bk-track {
  height: 5px;
}

.bk-fill {
  height: 100%;
  border-radius: 999px;
  transition: width 220ms ease;
}

.bk-val {
  text-align: right;
  font-weight: 500;
  white-space: nowrap;
}

.bk-pct {
  color: var(--muted-foreground, rgba(255, 255, 255, 0.48));
  font-weight: 400;
  margin-left: 3px;
}

.cache-explain {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  font-size: 11px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
  background: color-mix(in srgb, var(--muted, rgba(255, 255, 255, 0.05)) 55%, transparent);
}

.cache-explain-title {
  font-weight: 550;
}

.cache-explain[data-cache-state="warm"] .cache-explain-title    { color: var(--success, #22c55e); }
.cache-explain[data-cache-state="warming"] .cache-explain-title { color: var(--info, #38bdf8); }
.cache-explain[data-cache-state="cooling"] .cache-explain-title { color: var(--warning, #f59e0b); }
.cache-explain[data-cache-state="cold"] .cache-explain-title    { color: var(--destructive, #ef4444); }

/* ── Floating Right-Margin Subagents Dock ─────────────────────── */

.sub-dock-slot {
  position: fixed;
  z-index: 2147482999;
  pointer-events: none;
  display: none;
  flex-direction: column;
  justify-content: flex-end;
}

.sub-dock-slot[data-visible="true"] {
  display: flex;
}

.sub-dock-card {
  pointer-events: auto;
  width: 100%;
  max-height: var(--t3t-dock-max-h, 400px);
  display: flex;
  flex-direction: column;
  border-radius: 11px;
  background: color-mix(in srgb, var(--card, #16161a) 90%, var(--background, #0b0b0d));
  border: 1px solid color-mix(in srgb, var(--border, rgba(255, 255, 255, 0.1)) 92%, transparent);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.38), inset 0 1px 0 rgba(255, 255, 255, 0.04);
  backdrop-filter: blur(14px);
  overflow: hidden;
}

.sub-dock-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px 7px;
  border-bottom: 1px solid var(--border, rgba(255, 255, 255, 0.07));
  font-size: 11px;
  font-weight: 600;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.64));
}

.sub-dock-live {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--success, #22c55e);
  font-weight: 550;
}

.sub-dock-body {
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--foreground, #fff) 16%, transparent) transparent;
}

.sub-dock-body::-webkit-scrollbar { width: 4px; }
.sub-dock-body::-webkit-scrollbar-track { background: transparent; }
.sub-dock-body::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--foreground, #fff) 16%, transparent);
  border-radius: 999px;
}

.sub-dock-item {
  border-radius: 8px;
  background: color-mix(in srgb, var(--muted, rgba(255, 255, 255, 0.05)) 58%, transparent);
  border: 1px solid color-mix(in srgb, var(--border, rgba(255, 255, 255, 0.08)) 90%, transparent);
  overflow: hidden;
}

.sub-dock-item[data-done="true"] {
  opacity: 0.78;
}

.sub-dock-item-btn {
  width: 100%;
  border: 0;
  background: transparent;
  padding: 7px 8px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  cursor: pointer;
  text-align: left;
}

.sub-dock-item-btn:hover {
  background: color-mix(in srgb, var(--foreground, #fff) 4%, transparent);
}

.sub-dock-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 10px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.54));
}

.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
  font-weight: 550;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.54));
  letter-spacing: 0.02em;
  padding-top: 4px;
}

.accordion-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
  background: color-mix(in srgb, var(--muted, rgba(255, 255, 255, 0.04)) 60%, transparent);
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

.agent-row {
  border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
  border-radius: 8px;
  background: color-mix(in srgb, var(--card, rgba(255, 255, 255, 0.02)) 65%, transparent);
  overflow: hidden;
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
  gap: 5px;
  flex: none;
  font-size: 11px;
}

.agent-detail {
  padding: 7px 9px 8px;
  border-top: 1px solid var(--border, rgba(255, 255, 255, 0.07));
  background: color-mix(in srgb, var(--muted, rgba(255, 255, 255, 0.04)) 45%, transparent);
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
  color: var(--muted-foreground, rgba(255, 255, 255, 0.56));
}

.notice {
  pointer-events: auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 9px;
  border-radius: 7px;
  font-size: 11px;
  line-height: 1.3;
  background: color-mix(in srgb, var(--warning, #f59e0b) 14%, var(--card, #18181b));
  border: 1px solid color-mix(in srgb, var(--warning, #f59e0b) 34%, transparent);
  color: var(--foreground, #f4f4f5);
}

.notice[data-kind="ok"] {
  background: color-mix(in srgb, var(--success, #22c55e) 14%, var(--card, #18181b));
  border-color: color-mix(in srgb, var(--success, #22c55e) 34%, transparent);
}

.github-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  height: 28px;
  border-radius: 7px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.1));
  background: color-mix(in srgb, var(--muted, rgba(255, 255, 255, 0.05)) 75%, transparent);
  color: var(--muted-foreground, rgba(255, 255, 255, 0.8));
  font-size: 11.5px;
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease;
}

.github-btn:hover {
  background: var(--muted, rgba(255, 255, 255, 0.1));
  border-color: color-mix(in srgb, var(--foreground, #fff) 20%, transparent);
  color: var(--foreground, #f4f4f5);
}
`;
