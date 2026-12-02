export const OVERLAY_CSS = `
:host {
  all: initial;
  position: fixed;
  z-index: 2147483000;
  font-family: var(--font-sans, ui-sans-serif, system-ui, -apple-system, sans-serif);
  color: var(--foreground, #f5f5f5);
  font-size: 12px;
  line-height: 1.4;
  pointer-events: none;
}

:host([data-corner="bottom-right"]) { right: 14px; bottom: 14px; }
:host([data-corner="bottom-left"])  { left: 14px;  bottom: 14px; }
:host([data-corner="top-right"])    { right: 14px; top: 44px; }
:host([data-corner="top-left"])     { left: 14px;  top: 44px; }

* { box-sizing: border-box; }

.pill {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 0 11px;
  border-radius: 999px;
  background: var(--card, rgba(24, 24, 27, 0.94));
  color: var(--card-foreground, var(--foreground, #f5f5f5));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.14));
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.28);
  cursor: pointer;
  user-select: none;
  font: inherit;
  backdrop-filter: blur(10px);
  transition: border-color 120ms ease, transform 120ms ease;
}

.pill:hover {
  border-color: var(--ring, var(--primary, #818cf8));
}

.dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex: none;
  background: var(--muted-foreground, #9ca3af);
}

.dot[data-severity="normal"]   { background: var(--success, #22c55e); }
.dot[data-severity="warn"]     { background: var(--warning, #f59e0b); }
.dot[data-severity="critical"] { background: var(--destructive, #ef4444); }

.mono {
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-variant-numeric: tabular-nums;
}

.muted {
  color: var(--muted-foreground, rgba(255, 255, 255, 0.62));
}

.sep {
  opacity: 0.35;
}

.panel {
  pointer-events: auto;
  width: 372px;
  max-width: calc(100vw - 28px);
  max-height: min(520px, calc(100vh - 80px));
  display: flex;
  flex-direction: column;
  background: var(--popover, var(--card, #18181b));
  color: var(--popover-foreground, var(--foreground, #f5f5f5));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.14));
  border-radius: var(--radius-lg, var(--radius, 10px));
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.38);
  overflow: hidden;
  backdrop-filter: blur(12px);
}

.header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border, rgba(255, 255, 255, 0.1));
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

.subtitle {
  font-size: 11px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.6));
  display: flex;
  align-items: center;
  gap: 6px;
}

.icon-btn {
  width: 24px;
  height: 24px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm, 6px);
  background: transparent;
  color: var(--muted-foreground, inherit);
  cursor: pointer;
  display: grid;
  place-items: center;
  font: inherit;
  padding: 0;
}

.icon-btn:hover,
.icon-btn[aria-pressed="true"] {
  background: var(--muted, rgba(255, 255, 255, 0.08));
  color: var(--foreground, inherit);
}

.summary-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border, rgba(255, 255, 255, 0.1));
}

.stat {
  background: var(--muted, rgba(255, 255, 255, 0.05));
  border-radius: var(--radius-sm, 6px);
  padding: 7px 8px;
  min-width: 0;
}

.stat-label {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.6));
}

.stat-value {
  font-size: 14px;
  font-weight: 600;
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.stat-sub {
  font-size: 10px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.58));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bar-track {
  height: 4px;
  border-radius: 999px;
  background: var(--border, rgba(255, 255, 255, 0.12));
  margin-top: 5px;
  overflow: hidden;
}

.bar-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--primary, #818cf8);
  transition: width 180ms ease;
}

.bar-fill[data-severity="normal"]   { background: var(--success, #22c55e); }
.bar-fill[data-severity="warn"]     { background: var(--warning, #f59e0b); }
.bar-fill[data-severity="critical"] { background: var(--destructive, #ef4444); }

.body {
  overflow-y: auto;
  padding: 8px 12px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.section-label {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.58));
}

.agent-card {
  border: 1px solid var(--border, rgba(255, 255, 255, 0.1));
  border-radius: var(--radius-sm, 7px);
  padding: 8px 9px;
  background: var(--card, rgba(255, 255, 255, 0.02));
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.agent-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.agent-name {
  font-weight: 500;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  display: flex;
  align-items: center;
  gap: 6px;
}

.badge {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--secondary, rgba(255, 255, 255, 0.08));
  color: var(--secondary-foreground, var(--muted-foreground, inherit));
  white-space: nowrap;
  flex: none;
}

.agent-metrics {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
}

.breakdown {
  font-size: 10.5px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.58));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.settings {
  padding: 10px 12px;
  border-bottom: 1px solid var(--border, rgba(255, 255, 255, 0.1));
  background: var(--muted, rgba(255, 255, 255, 0.04));
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
}

.corner-group {
  display: inline-flex;
  gap: 4px;
}

.chip-btn {
  border: 1px solid var(--border, rgba(255, 255, 255, 0.14));
  background: transparent;
  color: inherit;
  border-radius: 5px;
  padding: 2px 7px;
  font: inherit;
  font-size: 10.5px;
  cursor: pointer;
}

.chip-btn[aria-pressed="true"] {
  background: var(--primary, #818cf8);
  color: var(--primary-foreground, #ffffff);
  border-color: transparent;
}

.footer {
  padding: 6px 12px;
  border-top: 1px solid var(--border, rgba(255, 255, 255, 0.08));
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 10px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.5));
}

.empty {
  padding: 14px 4px;
  text-align: center;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.6));
}
`;
