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
  position: relative;
  flex: 1;
  min-width: 28px;
  height: 10px;
  border-radius: 999px;
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--foreground, #fff) 8%, transparent) 0%,
    color-mix(in srgb, var(--foreground, #fff) 14%, transparent) 52%,
    color-mix(in srgb, var(--foreground, #fff) 7%, transparent) 100%
  );
  box-shadow:
    inset 0 1px 2px rgba(0, 0, 0, 0.34),
    inset 0 0 0 1px color-mix(in srgb, var(--foreground, #fff) 6%, transparent);
  overflow: hidden;
  transition: height 200ms cubic-bezier(0.22, 1, 0.36, 1), background 240ms ease;
}

.bar-track[data-severity="normal"] {
  background: linear-gradient(
    90deg,
    color-mix(in srgb, #10b981 12%, color-mix(in srgb, var(--foreground, #fff) 7%, transparent)) 0%,
    color-mix(in srgb, #34d399 10%, color-mix(in srgb, var(--foreground, #fff) 10%, transparent)) 55%,
    color-mix(in srgb, var(--foreground, #fff) 7%, transparent) 100%
  );
}

.bar-track[data-severity="warn"] {
  background: linear-gradient(
    90deg,
    color-mix(in srgb, #f59e0b 14%, color-mix(in srgb, var(--foreground, #fff) 7%, transparent)) 0%,
    color-mix(in srgb, #fb923c 11%, color-mix(in srgb, var(--foreground, #fff) 10%, transparent)) 55%,
    color-mix(in srgb, var(--foreground, #fff) 7%, transparent) 100%
  );
}

.bar-track[data-severity="critical"] {
  background: linear-gradient(
    90deg,
    color-mix(in srgb, #ef4444 16%, color-mix(in srgb, var(--foreground, #fff) 7%, transparent)) 0%,
    color-mix(in srgb, #f43f5e 12%, color-mix(in srgb, var(--foreground, #fff) 10%, transparent)) 55%,
    color-mix(in srgb, var(--foreground, #fff) 7%, transparent) 100%
  );
}

.root[data-bar-size="sm"] .bar-track { height: 5px; }
.root[data-bar-size="md"] .bar-track { height: 7px; }
.root[data-bar-size="lg"] .bar-track { height: 10px; }

.bar-track.cache-track { height: 5px; }
.root[data-bar-size="sm"] .bar-track.cache-track { height: 3.5px; }
.root[data-bar-size="md"] .bar-track.cache-track { height: 5px; }
.root[data-bar-size="lg"] .bar-track.cache-track { height: 6.5px; }

.bar-track.sub-track {
  height: 6px;
  flex: none;
  width: 100%;
}

.bar-track.sub-mini-track {
  height: 5px;
  flex: none;
  width: 36px;
  min-width: 36px;
}

.bar-fill {
  position: relative;
  height: 100%;
  border-radius: 999px;
  overflow: hidden;
  background: linear-gradient(90deg, #4f46e5 0%, #6366f1 50%, #a5b4fc 100%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28);
  transition: width 460ms cubic-bezier(0.22, 1, 0.36, 1), background 260ms ease, box-shadow 260ms ease;
}

.bar-fill[data-severity="normal"] {
  background: linear-gradient(90deg, #0d9488 0%, #10b981 42%, #34d399 78%, #6ee7b7 100%);
  box-shadow:
    0 0 12px color-mix(in srgb, #10b981 40%, transparent),
    inset 0 1px 0 rgba(255, 255, 255, 0.34);
}
.bar-fill[data-severity="warn"] {
  background: linear-gradient(90deg, #d97706 0%, #f59e0b 45%, #fb923c 80%, #fde047 100%);
  box-shadow:
    0 0 12px color-mix(in srgb, #f59e0b 42%, transparent),
    inset 0 1px 0 rgba(255, 255, 255, 0.34);
}
.bar-fill[data-severity="critical"] {
  background: linear-gradient(90deg, #be123c 0%, #ef4444 45%, #f43f5e 78%, #fda4af 100%);
  box-shadow:
    0 0 14px color-mix(in srgb, #ef4444 46%, transparent),
    inset 0 1px 0 rgba(255, 255, 255, 0.32);
}

.root[data-bar-end="flat"] .lead-fill {
  border-radius: 0;
}

.bar-fill[data-breakdown="true"] {
  display: flex;
  background: transparent;
  box-shadow: 0 0 10px color-mix(in srgb, var(--foreground, #fff) 10%, transparent);
}

.bar-seg {
  height: 100%;
  min-width: 3px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.3);
  transition: width 420ms cubic-bezier(0.22, 1, 0.36, 1), filter 150ms ease;
}

.bar-seg + .bar-seg {
  border-left: 1px solid color-mix(in srgb, var(--background, #0b0b0d) 65%, transparent);
}

.ctx-hit-area:hover .bar-seg {
  filter: brightness(1.08);
}

.bar-fill.is-rising::after {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: linear-gradient(
    90deg,
    transparent 0%,
    rgba(255, 255, 255, 0.5) 50%,
    transparent 100%
  );
  animation: t3t-bar-sheen 740ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
}

@keyframes t3t-bar-sheen {
  from { transform: translateX(-100%); opacity: 0.95; }
  to   { transform: translateX(130%); opacity: 0; }
}

.bar-fill.cache-fill[data-cache-state="warm"]    { background: linear-gradient(90deg, #0d9488 0%, #10b981 48%, #6ee7b7 100%); }
.bar-fill.cache-fill[data-cache-state="warming"] { background: linear-gradient(90deg, #0369a1 0%, #0ea5e9 52%, #7dd3fc 100%); }
.bar-fill.cache-fill[data-cache-state="cooling"] { background: linear-gradient(90deg, #d97706 0%, #f59e0b 52%, #fde047 100%); }
.bar-fill.cache-fill[data-cache-state="cold"]    { background: linear-gradient(90deg, #b91c1c 0%, #ef4444 52%, #fca5a5 100%); }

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
  transition: background-color 160ms ease, border-color 160ms ease, color 160ms ease, filter 140ms ease, transform 130ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.cache-pill:hover {
  filter: brightness(1.1);
}

.cache-pill:active {
  transform: scale(0.96);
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
  position: relative;
  z-index: 4;
  display: flex;
  justify-content: flex-end;
  width: 100%;
}

.popover-anchor[data-align="center"] {
  justify-content: center;
}

.popover-anchor[data-align="cursor"] {
  justify-content: flex-start;
}

.popover-anchor[data-align="cursor"] .popover {
  margin-left: clamp(
    0px,
    calc(var(--t3t-pop-ratio, 0.5) * 100% - 174px),
    max(0px, calc(100% - 348px))
  );
  transform-origin: var(--t3t-pop-origin, bottom center);
}

.bar-dock {
  position: relative;
  z-index: 1;
  width: 100%;
}

.bar-scrim {
  position: absolute;
  left: -14px;
  right: -14px;
  top: -32px;
  bottom: -6px;
  background: linear-gradient(
    to bottom,
    transparent 0%,
    color-mix(in srgb, var(--background, #0b0b0d) 64%, transparent) 30%,
    color-mix(in srgb, var(--background, #0b0b0d) 92%, transparent) 58%,
    color-mix(in srgb, var(--background, #0b0b0d) 78%, transparent) 80%,
    transparent 100%
  );
  -webkit-mask-image: linear-gradient(to right, transparent 0%, #000 18px, #000 calc(100% - 18px), transparent 100%);
  mask-image: linear-gradient(to right, transparent 0%, #000 18px, #000 calc(100% - 18px), transparent 100%);
  pointer-events: none;
  z-index: 0;
}

.bar-group {
  position: relative;
  z-index: 1;
  pointer-events: auto;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 4px 6px 4px 6px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--card, #16161a) 90%, var(--background, #0b0b0d));
  border: 1px solid color-mix(in srgb, var(--border, rgba(255, 255, 255, 0.1)) 90%, transparent);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.05);
  backdrop-filter: blur(14px);
  transition: border-color 180ms ease, box-shadow 180ms ease;
}

.bar-group:hover {
  border-color: color-mix(in srgb, var(--foreground, #fff) 16%, transparent);
}

.ctx-row {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 28px;
  min-width: 0;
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
  transition: background-color 150ms ease, transform 120ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.ctx-hit-area:hover,
.ctx-hit-area[aria-expanded="true"] {
  background: color-mix(in srgb, var(--foreground, #fff) 7%, transparent);
}

.ctx-hit-area:active {
  transform: scale(0.992);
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
  transition: border-color 140ms ease, background-color 140ms ease, transform 130ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.sub-pill:hover,
.sub-pill[aria-expanded="true"] {
  background: var(--muted, rgba(255, 255, 255, 0.1));
  border-color: color-mix(in srgb, var(--foreground, #fff) 20%, transparent);
}

.sub-pill:active {
  transform: scale(0.95);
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
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease, transform 130ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.action-chip:hover {
  background: var(--muted, rgba(255, 255, 255, 0.11));
  color: var(--foreground, #f4f4f5);
  border-color: color-mix(in srgb, var(--foreground, #fff) 20%, transparent);
}

.action-chip:active {
  transform: scale(0.95);
}

.icon-btn {
  position: relative;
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
  transition: background-color 140ms ease, color 140ms ease, transform 140ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.icon-btn svg {
  transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
}

.icon-btn:hover,
.icon-btn[aria-pressed="true"] {
  background: var(--muted, rgba(255, 255, 255, 0.09));
  color: var(--foreground, #f4f4f5);
}

.icon-btn:active {
  transform: scale(0.92);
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

.cache-label-short { display: none; }

/* Corner pill shrink steps when it would collide with the composer (see syncCornerFit). */
:host([data-squeeze="1"]) .corner-pill .cache-label-full { display: none; }
:host([data-squeeze="1"]) .corner-pill .cache-label-short { display: inline; }
:host([data-squeeze="2"]) .corner-pill .cache-label-full,
:host([data-squeeze="2"]) .corner-pill .cache-label-short,
:host([data-squeeze="2"]) .corner-pill .cache-pill-sep,
:host([data-squeeze="3"]) .corner-pill .cache-label-full,
:host([data-squeeze="3"]) .corner-pill .cache-label-short,
:host([data-squeeze="3"]) .corner-pill .cache-pill-sep,
:host([data-squeeze="3"]) .corner-pill [data-lead-tokens] { display: none; }

.corner-pill:hover {
  border-color: color-mix(in srgb, var(--foreground, #fff) 22%, transparent);
  background: var(--card, #18181b);
}

.corner-pill:active {
  transform: scale(0.985);
}

.restore-chip {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--card, #18181b) 88%, transparent);
  color: var(--muted-foreground, rgba(255, 255, 255, 0.72));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.24);
  cursor: pointer;
  user-select: none;
  font-size: 11px;
  font-weight: 500;
  opacity: 0.58;
  backdrop-filter: blur(12px);
  transition: opacity 150ms ease, border-color 140ms ease, color 140ms ease, background-color 140ms ease, transform 120ms ease;
}

.restore-chip:hover {
  opacity: 1;
  color: var(--foreground, #f4f4f5);
  border-color: color-mix(in srgb, var(--foreground, #fff) 22%, transparent);
  background: var(--card, #18181b);
}

.restore-chip:active {
  transform: scale(0.96);
}

.manage-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.manage-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
  background: color-mix(in srgb, var(--muted, #27272a) 72%, transparent);
  color: var(--foreground, #f4f4f5);
  font-size: 11px;
  font-weight: 550;
  cursor: pointer;
  flex: none;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease, transform 120ms ease;
}

.manage-btn:hover:not(:disabled) {
  background: var(--muted, rgba(255, 255, 255, 0.12));
  border-color: color-mix(in srgb, var(--foreground, #fff) 22%, transparent);
}

.manage-btn:active:not(:disabled) {
  transform: scale(0.96);
}

.manage-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.manage-btn[data-tone="danger"] {
  border-color: color-mix(in srgb, var(--destructive, #ef4444) 36%, transparent);
  background: color-mix(in srgb, var(--destructive, #ef4444) 12%, transparent);
  color: var(--destructive, #ef4444);
}

.manage-btn[data-tone="danger"]:hover:not(:disabled) {
  border-color: var(--destructive, #ef4444);
  background: color-mix(in srgb, var(--destructive, #ef4444) 22%, transparent);
  color: var(--foreground, #f4f4f5);
}

.uninstall-confirm {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 8px 9px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--destructive, #ef4444) 34%, transparent);
  background: color-mix(in srgb, var(--destructive, #ef4444) 9%, var(--card, #18181b));
}

.uninstall-confirm-copy {
  font-size: 11px;
  line-height: 1.35;
  color: var(--foreground, #f4f4f5);
}

.uninstall-confirm-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.uninstall-status {
  font-size: 11px;
  line-height: 1.35;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.72));
}

.uninstall-status[data-tone="err"] {
  color: var(--destructive, #ef4444);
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
  transform-origin: bottom center;
  animation: t3t-pop 190ms cubic-bezier(0.16, 1, 0.3, 1);
}

.popover-anchor[data-align="end"] .popover {
  transform-origin: bottom right;
}

.popover[data-pinned="true"] {
  position: fixed;
  margin: 0 !important;
  max-height: none;
  animation: none;
}

@keyframes t3t-pop {
  from { opacity: 0; transform: translateY(7px) scale(0.97); }
  to   { opacity: 1; transform: translateY(0) scale(1); }
}

.sub-collapse {
  flex: none;
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition:
    grid-template-rows 170ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 130ms ease,
    visibility 0s linear 170ms;
}

.sub-collapse[data-open="true"] {
  grid-template-rows: 1fr;
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transition:
    grid-template-rows 170ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 140ms ease,
    visibility 0s;
}

.sub-collapse-inner {
  min-height: 0;
  overflow: hidden;
}

.chev {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
}

.chev[data-open="true"] {
  transform: rotate(90deg);
}

.chev-up {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
}

.chev-up[data-open="true"] {
  transform: rotate(180deg);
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
  overflow-x: hidden;
  padding: 11px 12px 14px;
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

/* ── Categorized Settings Sections ────────────────────────────── */

.settings-group {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.settings-group-title {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.5));
  padding-left: 2px;
}

.settings-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 9px 10px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--muted, #27272a) 44%, transparent);
  border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
}

.settings-divider {
  height: 1px;
  background: var(--border, rgba(255, 255, 255, 0.07));
  margin: 1px 0;
}

.more-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.62));
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: color 140ms ease;
}

.more-toggle:hover {
  color: var(--foreground, #f4f4f5);
}

[data-more-display-collapse] {
  margin-top: -8px;
}

.more-display-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 10px;
}

.settings-sub-control {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.setting-kicker {
  font-size: 11px;
  font-weight: 500;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.62));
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
  transition: background-color 160ms ease, color 160ms ease, box-shadow 160ms ease, transform 120ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.seg-btn:hover {
  color: var(--foreground, #f4f4f5);
}

.seg-btn:active {
  transform: scale(0.96);
}

.seg-btn[aria-pressed="true"] {
  background: var(--card, #18181b);
  color: var(--foreground, #f4f4f5);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.06);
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

.custom-cap-row {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 2px;
}

.custom-cap-input {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.1));
  background: color-mix(in srgb, var(--background, #09090b) 55%, var(--card, #18181b));
  color: var(--foreground, #f4f4f5);
  font-family: inherit;
  font-size: 11.5px;
  outline: none;
  transition: border-color 140ms ease, background-color 140ms ease;
}

.custom-cap-input::placeholder {
  color: var(--muted-foreground, rgba(255, 255, 255, 0.44));
}

.custom-cap-input:focus {
  border-color: color-mix(in srgb, var(--foreground, #fff) 34%, transparent);
}

.custom-cap-input[data-active="true"] {
  border-color: color-mix(in srgb, var(--success, #22c55e) 50%, var(--border, rgba(255, 255, 255, 0.2)));
}

.custom-cap-input[data-invalid="true"] {
  border-color: var(--destructive, #ef4444);
}

.custom-cap-apply {
  flex: none;
  height: 28px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
  background: color-mix(in srgb, var(--muted, #27272a) 75%, transparent);
  color: var(--foreground, #f4f4f5);
  font-size: 11px;
  font-weight: 550;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, transform 120ms ease;
}

.custom-cap-apply:hover {
  background: var(--muted, rgba(255, 255, 255, 0.12));
  border-color: color-mix(in srgb, var(--foreground, #fff) 22%, transparent);
}

.custom-cap-apply:active {
  transform: scale(0.96);
}

.custom-cap-error {
  font-size: 10.5px;
  color: var(--destructive, #ef4444);
  padding-left: 2px;
}

.custom-cap-error[hidden] {
  display: none;
}

[data-update-jump-slot]:empty,
[data-update-slot]:empty {
  display: none;
}

.update-jump-pill {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 10px;
  border-radius: 9px;
  border: 1px solid color-mix(in srgb, var(--success, #22c55e) 34%, var(--border, rgba(255, 255, 255, 0.1)));
  background: color-mix(in srgb, var(--success, #22c55e) 10%, var(--card, #18181b));
  color: var(--foreground, #f4f4f5);
  font-size: 11.5px;
  font-weight: 550;
  cursor: pointer;
  text-align: left;
  transition: background-color 150ms ease, border-color 150ms ease, transform 120ms ease;
}

.update-jump-pill:hover {
  background: color-mix(in srgb, var(--success, #22c55e) 16%, var(--card, #18181b));
  border-color: color-mix(in srgb, var(--success, #22c55e) 52%, transparent);
}

.update-jump-pill:active {
  transform: scale(0.985);
}

.update-jump-pill[data-tone="err"] {
  border-color: color-mix(in srgb, var(--destructive, #ef4444) 38%, transparent);
  background: color-mix(in srgb, var(--destructive, #ef4444) 10%, var(--card, #18181b));
}

.update-jump-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--success, #22c55e);
  flex: none;
}

.update-jump-pill[data-tone="err"] .update-jump-dot {
  background: var(--destructive, #ef4444);
}

.update-jump-text {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.update-jump-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10.5px;
  font-weight: 500;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.68));
  flex: none;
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
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--border, rgba(255, 255, 255, 0.08)) 90%, transparent);
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--muted, rgba(255, 255, 255, 0.05)) 72%, transparent) 0%,
    color-mix(in srgb, var(--foreground, #fff) 7%, transparent) 55%,
    color-mix(in srgb, var(--muted, rgba(255, 255, 255, 0.04)) 50%, transparent) 100%
  );
  font-size: 11.5px;
}

.stacked-bar {
  display: flex;
  height: 8px;
  border-radius: 999px;
  overflow: hidden;
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--foreground, #fff) 7%, transparent) 0%,
    color-mix(in srgb, var(--foreground, #fff) 12%, transparent) 100%
  );
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.28);
}

.stacked-seg {
  height: 100%;
  min-width: 4px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28);
  transition: width 420ms cubic-bezier(0.22, 1, 0.36, 1), filter 150ms ease;
}

.stacked-seg:hover {
  filter: brightness(1.14);
}

.stacked-seg + .stacked-seg {
  border-left: 1.5px solid color-mix(in srgb, var(--popover, #18181b) 88%, transparent);
}

.seg-cached   { background: linear-gradient(90deg, #0d9488 0%, #10b981 48%, #6ee7b7 100%); }
.seg-uncached { background: linear-gradient(90deg, #0369a1 0%, #0ea5e9 50%, #7dd3fc 100%); }
.seg-write    { background: linear-gradient(90deg, #d97706 0%, #f59e0b 52%, #fde047 100%); }
.seg-output   { background: linear-gradient(90deg, #7e22ce 0%, #a855f7 52%, #d8b4fe 100%); }
.seg-thinking { background: linear-gradient(90deg, #be185d 0%, #ec4899 52%, #f9a8d4 100%); }

.breakdown-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.bk-row {
  display: grid;
  grid-template-columns: 82px minmax(0, 1fr) 82px;
  align-items: center;
  gap: 8px;
  font-size: 11px;
}

.bk-row[data-zero="true"] {
  opacity: 0.46;
}

.bk-row.compact {
  grid-template-columns: 70px minmax(0, 1fr) 68px;
  gap: 6px;
  font-size: 10.5px;
}

.bk-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.68));
  white-space: nowrap;
}

.bk-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex: none;
}

.bk-dot.seg-cached   { background: #10b981; }
.bk-dot.seg-uncached { background: #0ea5e9; }
.bk-dot.seg-write    { background: #f59e0b; }
.bk-dot.seg-output   { background: #a855f7; }
.bk-dot.seg-thinking { background: #ec4899; }

.bk-track {
  container-type: inline-size;
  height: 8px;
  border-radius: 999px;
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--foreground, #fff) 7%, transparent) 0%,
    color-mix(in srgb, var(--foreground, #fff) 12%, transparent) 100%
  );
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.28);
  overflow: hidden;
}

.bk-row.compact .bk-track {
  height: 7px;
}

.bk-fill {
  height: 100%;
  border-radius: 999px;
  background-size: 100cqw 100%;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28);
  transition: width 380ms cubic-bezier(0.22, 1, 0.36, 1);
}

.bk-fill[data-nonzero="true"] {
  min-width: 8px;
}

.bk-row.compact .bk-fill[data-nonzero="true"] {
  min-width: 7px;
}

.bk-val {
  display: inline-flex;
  align-items: baseline;
  justify-content: flex-end;
  gap: 4px;
  font-weight: 550;
  white-space: nowrap;
}

.bk-pct {
  min-width: 26px;
  text-align: right;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.48));
  font-weight: 450;
}

.cache-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 8px;
  margin-top: 2px;
  border-top: 1px solid var(--border, rgba(255, 255, 255, 0.07));
  font-size: 11px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.6));
}

.cache-footer-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cache-footer-icon {
  display: inline-flex;
  align-items: center;
  flex: none;
}

.cache-footer[data-cache-state="warm"] .cache-footer-icon,
.cache-footer[data-cache-state="warm"] .cache-footer-label    { color: var(--success, #22c55e); }
.cache-footer[data-cache-state="warming"] .cache-footer-icon,
.cache-footer[data-cache-state="warming"] .cache-footer-label { color: var(--info, #38bdf8); }
.cache-footer[data-cache-state="cooling"] .cache-footer-icon,
.cache-footer[data-cache-state="cooling"] .cache-footer-label { color: var(--warning, #f59e0b); }
.cache-footer[data-cache-state="cold"] .cache-footer-icon,
.cache-footer[data-cache-state="cold"] .cache-footer-label    { color: var(--destructive, #ef4444); }

.cache-footer-label {
  font-weight: 550;
}

.cache-footer-ttl {
  font-size: 10px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.48));
  white-space: nowrap;
  flex: none;
}

/* ── Floating Right-Margin Subagents Dock ─────────────────────── */

.sub-dock-slot {
  position: fixed;
  z-index: 2;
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
  max-height: var(--t3t-dock-max-h, 360px);
  display: flex;
  flex-direction: column;
  border-radius: 11px;
  background: color-mix(in srgb, var(--card, #16161a) 92%, var(--background, #0b0b0d));
  border: 1px solid color-mix(in srgb, var(--border, rgba(255, 255, 255, 0.1)) 92%, transparent);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.05);
  backdrop-filter: blur(14px);
  overflow: hidden;
  transition: border-color 160ms ease, box-shadow 160ms ease;
}

.sub-dock-card:hover {
  border-color: color-mix(in srgb, var(--foreground, #fff) 16%, transparent);
}

.sub-dock-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  font-size: 11px;
  font-weight: 600;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.72));
  border-bottom: 1px solid transparent;
  transition: border-color 170ms ease;
  flex: none;
}

.sub-dock-card[data-expanded="true"] .sub-dock-head {
  border-bottom-color: var(--border, rgba(255, 255, 255, 0.07));
}

.sub-dock-head-btn {
  width: 100%;
  border: 0;
  background: transparent;
  cursor: pointer;
  text-align: left;
  transition: background-color 140ms ease, color 140ms ease;
}

.sub-dock-head-btn:hover {
  background: color-mix(in srgb, var(--foreground, #fff) 4%, transparent);
  color: var(--foreground, #f4f4f5);
}

.sub-dock-head-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.sub-dock-head-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  font-weight: 500;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.54));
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
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--foreground, #fff) 16%, transparent) transparent;
}

.sub-dock-card[data-dock-mode="done-only"] .sub-dock-body {
  max-height: calc(var(--t3t-dock-max-h, 360px) - 36px);
}

.sub-dock-body::-webkit-scrollbar { width: 4px; }
.sub-dock-body::-webkit-scrollbar-track { background: transparent; }
.sub-dock-body::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--foreground, #fff) 16%, transparent);
  border-radius: 999px;
}

.sub-dock-live-list {
  padding: 7px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sub-dock-item {
  border-radius: 8px;
  background: color-mix(in srgb, var(--muted, rgba(255, 255, 255, 0.05)) 56%, transparent);
  border: 1px solid color-mix(in srgb, var(--border, rgba(255, 255, 255, 0.08)) 90%, transparent);
  overflow: hidden;
  transition: border-color 140ms ease, background-color 140ms ease;
}

.sub-dock-item:hover {
  border-color: color-mix(in srgb, var(--foreground, #fff) 16%, transparent);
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
  transition: background-color 140ms ease;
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

/* Unified flat completed section inside the dock or popover */
.sub-section-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 10px;
  border: 0;
  border-top: 1px solid var(--border, rgba(255, 255, 255, 0.07));
  background: color-mix(in srgb, var(--foreground, #fff) 2.5%, transparent);
  color: var(--muted-foreground, rgba(255, 255, 255, 0.62));
  font-size: 10.5px;
  font-weight: 550;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease;
}

.sub-section-toggle:hover {
  background: color-mix(in srgb, var(--foreground, #fff) 6%, transparent);
  color: var(--foreground, #f4f4f5);
}

.sub-done-list {
  display: flex;
  flex-direction: column;
}

.sub-done-row {
  border-top: 1px solid color-mix(in srgb, var(--border, rgba(255, 255, 255, 0.06)) 85%, transparent);
}

.sub-done-row:first-child {
  border-top: 0;
}

.sub-done-row-btn {
  width: 100%;
  border: 0;
  background: transparent;
  padding: 6px 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 7px;
  cursor: pointer;
  text-align: left;
  transition: background-color 130ms ease;
}

.sub-done-row-btn:hover {
  background: color-mix(in srgb, var(--foreground, #fff) 5%, transparent);
}

.sub-done-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
  font-size: 11px;
  color: color-mix(in srgb, var(--foreground, #f4f4f5) 84%, transparent);
}

.sub-done-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  font-size: 10.5px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.56));
}

/* Unified accordion card inside Details popover */
.sub-group {
  border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
  border-radius: 9px;
  background: color-mix(in srgb, var(--muted, rgba(255, 255, 255, 0.04)) 46%, transparent);
  overflow: hidden;
}

.sub-group .sub-section-toggle {
  border-top: 0;
  border-bottom: 1px solid transparent;
  padding: 7px 10px;
  font-size: 11px;
  transition: background-color 140ms ease, color 140ms ease, border-color 170ms ease;
}

.sub-group[data-open="true"] .sub-section-toggle {
  border-bottom-color: var(--border, rgba(255, 255, 255, 0.07));
}

.sub-group-scroll {
  max-height: 210px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--foreground, #fff) 16%, transparent) transparent;
}

.sub-group-scroll::-webkit-scrollbar { width: 4px; }
.sub-group-scroll::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--foreground, #fff) 16%, transparent);
  border-radius: 999px;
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
  padding: 7px 10px 8px;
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
  position: relative;
  isolation: isolate;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex: none;
  width: 100%;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.1));
  text-decoration: none;
  cursor: pointer;
  user-select: none;
  color: var(--foreground, #f4f4f5);
  background: color-mix(in srgb, var(--foreground, #ffffff) 3.5%, var(--card, #18181b));
  box-shadow: 0 8px 22px -14px rgba(0, 0, 0, 0.5);
  transition:
    transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1),
    background-color 180ms ease,
    border-color 180ms ease;
}

.github-btn[data-specular-gl="true"] {
  border-color: transparent;
}

.github-btn:hover {
  background: color-mix(in srgb, var(--foreground, #ffffff) 6%, var(--card, #18181b));
  border-color: color-mix(in srgb, var(--foreground, #ffffff) 22%, transparent);
}

.github-btn[data-specular-gl="true"]:hover {
  border-color: transparent;
}

.github-btn:active {
  transform: scale(0.985);
}

.github-btn-canvas {
  position: absolute;
  inset: -24px;
  z-index: 1;
  display: block;
  width: calc(100% + 48px);
  height: calc(100% + 48px);
  pointer-events: none;
}

.github-btn-left {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
}

.github-btn-star {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  color: #fbbf24;
  transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1), filter 220ms ease;
}

.github-btn:hover .github-btn-star {
  transform: scale(1.12) rotate(-8deg);
  filter: drop-shadow(0 0 6px rgba(251, 191, 36, 0.6));
}

.github-btn-copy {
  display: flex;
  flex-direction: column;
  gap: 1.5px;
  min-width: 0;
  flex: 1;
}

.github-btn-title {
  font-size: 12px;
  font-weight: 580;
  color: var(--foreground, #f4f4f5);
  letter-spacing: -0.012em;
  line-height: 1.25;
}

.github-btn-sub {
  font-size: 10.5px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.62));
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.github-btn-arrow {
  position: relative;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.48));
  flex: none;
  transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1), color 180ms ease;
}

.github-btn:hover .github-btn-arrow {
  transform: translate(1.5px, -1.5px);
  color: var(--foreground, #f4f4f5);
}

.update-dot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--success, #22c55e);
  box-shadow: 0 0 0 1.5px var(--card, #18181b);
  pointer-events: none;
}

.update-card {
  display: flex;
  flex-direction: column;
}

.update-card[data-featured="true"] {
  border-color: color-mix(in srgb, var(--success, #22c55e) 34%, var(--border, rgba(255, 255, 255, 0.12)));
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--success, #22c55e) 8%, var(--card, #18181b)) 0%,
    color-mix(in srgb, var(--muted, #27272a) 35%, transparent) 100%
  );
}

.update-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 10px;
}

.update-lead {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  flex: 1;
}

.update-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.update-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 550;
  color: var(--foreground, #f4f4f5);
}

.update-ver {
  font-size: 10.5px;
  font-weight: 500;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.56));
}

.update-sub {
  font-size: 11px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.62));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.update-sub[data-tone="ok"] {
  color: var(--success, #22c55e);
}

.update-sub[data-tone="err"] {
  color: var(--destructive, #ef4444);
}

.update-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
  background: color-mix(in srgb, var(--muted, #27272a) 72%, transparent);
  color: var(--foreground, #f4f4f5);
  font-size: 11px;
  font-weight: 550;
  text-decoration: none;
  cursor: pointer;
  flex: none;
  transition: background-color 140ms ease, border-color 140ms ease, transform 120ms ease;
}

.update-btn:hover:not(:disabled) {
  background: var(--muted, rgba(255, 255, 255, 0.12));
  border-color: color-mix(in srgb, var(--foreground, #fff) 22%, transparent);
}

.update-btn:active:not(:disabled) {
  transform: scale(0.96);
}

.update-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.update-cta-wrap {
  padding: 0 10px 10px;
}

.update-cta-btn {
  position: relative;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  height: 30px;
  padding: 0 12px;
  border-radius: 7px;
  border: 1px solid color-mix(in srgb, var(--success, #22c55e) 48%, transparent);
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--success, #22c55e) 22%, transparent) 0%,
    color-mix(in srgb, var(--success, #22c55e) 13%, transparent) 100%
  );
  color: var(--foreground, #f4f4f5);
  font-size: 11.5px;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
  box-shadow: inset 0 1px 0 color-mix(in srgb, #fff 12%, transparent);
  transition:
    background-color 150ms ease,
    border-color 150ms ease,
    box-shadow 160ms ease,
    transform 120ms cubic-bezier(0.22, 1, 0.36, 1);
}

.update-cta-btn::after {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(
    110deg,
    transparent 25%,
    color-mix(in srgb, #fff 14%, transparent) 50%,
    transparent 75%
  );
  transform: translateX(-120%);
  transition: transform 520ms cubic-bezier(0.22, 1, 0.36, 1);
  pointer-events: none;
}

.update-cta-btn:hover:not(:disabled) {
  border-color: var(--success, #22c55e);
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--success, #22c55e) 30%, transparent) 0%,
    color-mix(in srgb, var(--success, #22c55e) 18%, transparent) 100%
  );
  box-shadow:
    inset 0 1px 0 color-mix(in srgb, #fff 16%, transparent),
    0 2px 10px color-mix(in srgb, var(--success, #22c55e) 18%, transparent);
}

.update-cta-btn:hover:not(:disabled)::after {
  transform: translateX(120%);
}

.update-cta-btn:active:not(:disabled) {
  transform: scale(0.98);
}

.update-cta-btn:disabled {
  opacity: 0.72;
  cursor: default;
}

.update-cta-spin {
  display: inline-flex;
  align-items: center;
  animation: t3t-spin 900ms linear infinite;
}

@keyframes t3t-spin {
  from { transform: rotate(0deg); }
  to   { transform: rotate(360deg); }
}

.update-link {
  display: inline-block;
  margin-top: 2px;
  font-size: 10.5px;
  color: var(--muted-foreground, rgba(255, 255, 255, 0.62));
  text-decoration: underline;
  text-underline-offset: 2px;
}

.update-link:hover {
  color: var(--foreground, #f4f4f5);
}

.status-mark {
  --sm-size: 20px;
  --sm-stroke: 2;
  --sm-color: var(--foreground, #f4f4f5);
  --sm-done: var(--success, #22c55e);
  --sm-error: var(--destructive, #ef4444);
  --sm-fill: 0.08;
  --sm-draw: 240ms;
  --sm-muted: 0.55;
  --sm-check-delay: 120ms;
  --sm-ease-out: cubic-bezier(0.23, 1, 0.32, 1);
  --sm-ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);

  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  line-height: 1;
}

.status-mark__glyph {
  flex: none;
  overflow: visible;
  color: var(--sm-color);
  transition: color 200ms ease;
}

.status-mark[data-status="done"] .status-mark__glyph {
  color: var(--sm-done);
}

.status-mark[data-status="failed"] .status-mark__glyph {
  color: var(--sm-error);
}

.status-mark__track {
  fill: currentColor;
  stroke: currentColor;
  stroke-width: var(--sm-stroke);
  fill-opacity: 0;
  stroke-opacity: 0;
  transition: fill-opacity 180ms ease, stroke-opacity 200ms ease;
}

.status-mark[data-status="running"] .status-mark__track {
  stroke-opacity: 0.2;
}

.status-mark[data-status="done"] .status-mark__track,
.status-mark[data-status="failed"] .status-mark__track {
  fill-opacity: var(--sm-fill);
}

.status-mark__ring {
  fill: none;
  stroke: currentColor;
  stroke-width: var(--sm-stroke);
  stroke-linecap: round;
  opacity: var(--sm-muted);
  transition: opacity 200ms ease;
}

.status-mark[data-status="running"] .status-mark__ring,
.status-mark[data-status="done"] .status-mark__ring,
.status-mark[data-status="failed"] .status-mark__ring {
  opacity: 1;
}

.status-mark__check,
.status-mark__cross {
  fill: none;
  stroke: currentColor;
  stroke-width: var(--sm-stroke);
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-dasharray: 1 2;
  stroke-dashoffset: 1.05;
  opacity: 0;
  transition:
    stroke-dashoffset 160ms var(--sm-ease-out),
    opacity 0ms linear 160ms;
}

.status-mark[data-status="done"] .status-mark__check,
.status-mark[data-status="failed"] .status-mark__cross,
.status-mark[data-status="cancelled"] .status-mark__cross {
  stroke-dashoffset: 0;
  opacity: 1;
  transition:
    stroke-dashoffset var(--sm-draw) var(--sm-ease-out) var(--sm-check-delay),
    opacity 0ms linear var(--sm-check-delay);
}

@keyframes sm-breathe {
  50% {
    opacity: 0.45;
  }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }

  .status-mark[data-indeterminate] .status-mark__ring {
    animation: sm-breathe 1400ms var(--sm-ease-in-out) infinite !important;
  }

  .status-mark__check,
  .status-mark__cross {
    stroke-dashoffset: 0;
  }
}
`;
