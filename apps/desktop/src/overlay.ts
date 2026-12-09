import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  CONTEXTHUD_VERSION,
  DEFAULT_OVERLAY_SETTINGS,
  EVENT_PANE_UPDATE,
  EVENT_POPOVER_STATE,
  EVENT_SETTINGS_UPDATE,
  EVENT_SNAPSHOT_UPDATE,
  EVENT_UPDATE_STATUS,
  type OverlaySettings,
  type PanePayload,
  type PopoverMode,
  type PopoverStatePayload,
  type PopoverTrigger,
  type SnapshotUpdateEvent,
  type ThreadSnapshot,
  type UpdateStatus,
} from "./contract.js";
import {
  barEndRoundedKey,
  copyCompactToClipboard,
  escapeHtml,
  getCacheIcon,
  hasPendingUpdateBadge,
  renderLeadBarFill,
  syncCacheDom,
} from "./hudShared.js";
import { LUCIDE_ICONS, renderProviderIcon } from "./icons.js";
import { formatRatio, formatTokens } from "./math.js";
import {
  buildOverlayViewModel,
  buildSmartCacheViewModel,
  type OverlayViewModel,
  type SmartCacheViewModel,
} from "./model.js";

const COMPACT_MIN_HEIGHT = 40;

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

function computeBarSig(
  vm: OverlayViewModel,
  settings: OverlaySettings,
  compactCopied: boolean,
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
    settings.showCompactButton ? (compactCopied ? "C" : "1") : "0",
    hasUpdateBadge ? "1" : "0",
  ].join("|");
}

function renderComposerBarHtml(
  vm: OverlayViewModel,
  settings: OverlaySettings,
  popoverMode: PopoverMode,
  popoverTrigger: PopoverTrigger,
  compactCopied: boolean,
  hasUpdateBadge: boolean,
  initialPctWidth?: number,
): string {
  const pctWidth = vm.hasTelemetry ? (initialPctWidth ?? vm.leadContextPercent ?? 0) : 0;
  const showCachePill =
    vm.hasTelemetry && settings.showSmartCache && settings.smartCacheStyle === "pill" && vm.smartCache;
  const showCacheBar =
    vm.hasTelemetry && settings.showSmartCache && settings.smartCacheStyle === "bar" && vm.smartCache;
  const barSig = computeBarSig(vm, settings, compactCopied, hasUpdateBadge);

  const subPillHtml =
    vm.hasTelemetry && vm.subagents.length > 0
      ? `<button class="sub-pill num" type="button" data-action="toggle-details" data-trigger="sub" data-sub-pill aria-expanded="${popoverMode === "details" && popoverTrigger === "sub"}" title="${vm.subagents.length} subagent(s) in thread">
           ${vm.activeSubagentCount > 0 ? `<span class="pulse-dot"></span>` : LUCIDE_ICONS.layers}
           <span data-sub-pill-text>${vm.activeSubagentCount > 0 ? `${vm.activeSubagentCount} live` : `${vm.subagents.length}`}</span>
         </button>`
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

  const compactBtnHtml = settings.showCompactButton
    ? compactCopied
      ? `<button class="action-chip" type="button" data-action="compact" data-copied="true" title="Copied /compact — paste into composer">${LUCIDE_ICONS.check}<span>Copied</span></button>`
      : `<button class="action-chip" type="button" data-action="compact" title="Copy /compact to clipboard">${LUCIDE_ICONS.minimize}<span>Compact</span></button>`
    : "";

  return `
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
            ${compactBtnHtml}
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

  const barSlot = document.createElement("div");
  barSlot.className = "bar-slot";

  root.append(barSlot);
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
  let popoverTrigger: PopoverTrigger = null;
  let compactCopied = false;
  let copiedTimer: ReturnType<typeof setTimeout> | null = null;

  let lastAnimatedThreadId: string | null = null;
  let displayedPct: number | null = null;
  let displayedUsed: number | null = null;
  let barAnimRaf: number | null = null;
  let shimmerTimer: ReturnType<typeof setTimeout> | null = null;
  let lastReportedHeight = 0;
  let heightSyncRaf: number | null = null;

  const pushBarHeight = (): void => {
    const dock = barSlot.querySelector<HTMLElement>(".bar-dock");
    const rectHeight = dock ? dock.getBoundingClientRect().height : root.getBoundingClientRect().height;
    // Add 2px logical cushion so bottom 1px borders never clip at fractional DPI scales.
    const targetHeight = Math.max(COMPACT_MIN_HEIGHT, Math.ceil(rectHeight) + 2);
    if (Math.abs(targetHeight - lastReportedHeight) < 1) return;
    lastReportedHeight = targetHeight;
    void invoke("set_bar_height", {
      paneLabel,
      logicalHeight: targetHeight,
    }).catch(() => {});
  };

  const scheduleHeightSync = (): void => {
    if (heightSyncRaf !== null) return;
    heightSyncRaf = window.requestAnimationFrame(() => {
      heightSyncRaf = null;
      pushBarHeight();
    });
  };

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

  const renderBar = (): void => {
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
    const nextSig = computeBarSig(vm, settings, compactCopied, updateBadge);
    const existingDock = barSlot.querySelector<HTMLElement>(".bar-dock");

    if (sameThread && existingDock && existingDock.dataset["barSig"] === nextSig) {
      const hit = barSlot.querySelector<HTMLElement>(".ctx-hit-area");
      if (hit) {
        hit.setAttribute(
          "aria-expanded",
          String(popoverMode === "details" && popoverTrigger === "bar"),
        );
      }
      const subBtn = barSlot.querySelector<HTMLElement>("[data-sub-pill]");
      if (subBtn) {
        subBtn.setAttribute(
          "aria-expanded",
          String(popoverMode === "details" && popoverTrigger === "sub"),
        );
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
      syncCacheDom(root, vm.smartCache);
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
        compactCopied,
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

  root.addEventListener("click", (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-action]");
    if (!target) return;
    const action = target.dataset["action"];

    if (action === "toggle-settings") {
      void invoke("open_or_toggle_popover", {
        paneIndex,
        mode: "settings",
        trigger: null,
        align: "end",
        clickRatio: 1.0,
      }).catch(() => {});
    } else if (action === "toggle-details") {
      const triggerAttr = target.dataset["trigger"];
      const trigger: PopoverTrigger =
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
      const clickRatio = relX / barWidth;

      void invoke("open_or_toggle_popover", {
        paneIndex,
        mode: "details",
        trigger,
        align: "cursor",
        clickRatio,
      }).catch(() => {});
    } else if (action === "compact") {
      void copyCompactToClipboard().then((ok) => {
        if (!ok) return;
        compactCopied = true;
        if (copiedTimer) clearTimeout(copiedTimer);
        copiedTimer = setTimeout(() => {
          compactCopied = false;
          copiedTimer = null;
          renderBar();
        }, 2200);
        renderBar();
      });
    }
  });

  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(() => {
      scheduleHeightSync();
    });
    observer.observe(barSlot);
  }

  window.setInterval(() => {
    if (!snapshot?.smartCache || !settings.showSmartCache) return;
    syncCacheDom(root, buildSmartCacheViewModel(snapshot.smartCache, Date.now()));
  }, 1000);

  const applyPanePayload = (payload: PanePayload): void => {
    if (payload.paneIndex !== paneIndex) return;
    paneLabel = payload.paneLabel || `overlay-${paneIndex}`;
    root.dataset.foreground = String(payload.foreground);
    if (payload.snapshot !== undefined) {
      snapshot = payload.snapshot;
    }
    renderBar();
  };

  const applyPopoverState = (state: PopoverStatePayload): void => {
    if (state.mode !== "none" && state.paneIndex === paneIndex) {
      popoverMode = state.mode;
      popoverTrigger = state.trigger;
    } else {
      popoverMode = "none";
      popoverTrigger = null;
    }
    renderBar();
  };

  await listen<PanePayload>(EVENT_PANE_UPDATE, (event) => {
    applyPanePayload(event.payload);
  });

  await listen<SnapshotUpdateEvent>(EVENT_SNAPSHOT_UPDATE, (event) => {
    if (event.payload.paneIndex !== undefined && event.payload.paneIndex !== paneIndex) return;
    snapshot = event.payload.snapshot;
    renderBar();
  });

  await listen<OverlaySettings>(EVENT_SETTINGS_UPDATE, (event) => {
    settings = event.payload;
    renderBar();
  });

  await listen<UpdateStatus>(EVENT_UPDATE_STATUS, (event) => {
    updateStatus = event.payload;
    renderBar();
  });

  await listen<PopoverStatePayload>(EVENT_POPOVER_STATE, (event) => {
    applyPopoverState(event.payload);
  });

  const [loadedSettings, loadedUpdate, initialPane, initialPopover] = await Promise.all([
    invoke<OverlaySettings>("get_settings").catch(() => DEFAULT_OVERLAY_SETTINGS),
    invoke<UpdateStatus>("get_update_status").catch(() => updateStatus),
    invoke<PanePayload | null>("get_pane_state", { paneIndex }).catch(() => null),
    invoke<PopoverStatePayload | null>("get_popover_state").catch(() => null),
  ]);

  settings = loadedSettings;
  updateStatus = loadedUpdate;
  if (initialPopover) {
    applyPopoverState(initialPopover);
  }
  if (initialPane) {
    applyPanePayload(initialPane);
  } else {
    renderBar();
  }
}
