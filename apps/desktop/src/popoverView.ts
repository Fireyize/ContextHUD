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
  GITHUB_URL,
  type BarSize,
  type OverlayCorner,
  type OverlaySettings,
  type PanePayload,
  type PopoverMode,
  type PopoverStatePayload,
  type SmartCacheStyle,
  type SnapshotUpdateEvent,
  type ThreadSnapshot,
  type UpdateStatus,
} from "./contract.js";
import {
  barEndRoundedKey,
  copyCompactToClipboard,
  formatCapInput,
  isComposerCorner,
  parseCustomCapInput,
  PRESET_CAP_VALUES,
  renderDetailsPopover,
  renderSettingsPopover,
  renderUpdateJumpCue,
  renderUpdateSection,
  sideDockSubLabel,
  syncCacheDom,
  updatePhaseToStatusMark,
} from "./hudShared.js";
import { buildOverlayViewModel, buildSmartCacheViewModel } from "./model.js";
import { attachSpecularRim, type SpecularHandle } from "./specular.js";
import { StatusMarkController } from "./statusMark.js";

const DEFAULT_POPOVER_WIDTH = 348;
const DEFAULT_MAX_POP_HEIGHT = 460;

export async function mountPopoverView(container: HTMLElement): Promise<void> {
  const frame = document.createElement("div");
  frame.className = "popover-frame";

  const root = document.createElement("div");
  root.className = "root popover-root";

  const popoverSlot = document.createElement("div");
  popoverSlot.className = "popover-slot";

  root.append(popoverSlot);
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
    progress: null,
  };

  let openId = 0;
  let activePaneIndex = 0;
  let popoverMode: PopoverMode = "none";
  let maxPopHeight = DEFAULT_MAX_POP_HEIGHT;
  let originCss = "bottom right";
  let showSubagentsInline = true;
  let settingsPinned = false;
  let completedOpen = false;
  let moreDisplayOpen = false;
  const expandedAgents = new Set<string>();
  let compactCopied = false;
  let copiedTimer: ReturnType<typeof setTimeout> | null = null;

  let updateMark: StatusMarkController | null = null;
  let githubSpecular: SpecularHandle | null = null;
  let lastCommittedOpenId = 0;
  let lastCommittedWidth = 0;
  let lastCommittedHeight = 0;
  let layoutSyncRaf: number | null = null;
  let lastAnimatedKey = "";

  const setFocusable = (focusable: boolean): void => {
    void invoke("set_popover_focusable", { focusable }).catch(() => {});
  };

  const closePopover = (): void => {
    settingsPinned = false;
    setFocusable(false);
    void invoke("close_popover").catch(() => {});
  };

  const commitLayout = (force = false): void => {
    if (popoverMode === "none" || openId === 0) return;
    const popEl = popoverSlot.querySelector<HTMLElement>(".popover");
    if (!popEl) return;
    // Use offsetWidth/offsetHeight (untransformed layout size) so CSS scale(0.97)
    // during the pop-in animation never under-measures the popover window.
    const measuredW = Math.max(240, Math.ceil(popEl.offsetWidth || DEFAULT_POPOVER_WIDTH));
    const measuredH = Math.max(96, Math.ceil(popEl.offsetHeight) + 2);
    if (
      !force &&
      openId === lastCommittedOpenId &&
      Math.abs(measuredW - lastCommittedWidth) < 1 &&
      Math.abs(measuredH - lastCommittedHeight) < 1
    ) {
      return;
    }
    lastCommittedOpenId = openId;
    lastCommittedWidth = measuredW;
    lastCommittedHeight = measuredH;
    void invoke("commit_popover_layout", {
      openId,
      logicalWidth: measuredW,
      logicalHeight: measuredH,
    }).catch(() => {});
  };

  const scheduleLayoutSync = (force = false): void => {
    if (layoutSyncRaf !== null) {
      if (!force) return;
      window.cancelAnimationFrame(layoutSyncRaf);
      layoutSyncRaf = null;
    }
    layoutSyncRaf = window.requestAnimationFrame(() => {
      layoutSyncRaf = null;
      commitLayout(force);
    });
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
    scheduleLayoutSync();
    return true;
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
    scheduleLayoutSync();
  };

  const renderPopover = (forceCommit = false): void => {
    const popDir = originCss.startsWith("top") ? "down" : "up";
    frame.dataset.popDir = popDir;
    root.style.setProperty("--t3t-max-pop-h", `${maxPopHeight}px`);
    root.style.setProperty("--t3t-pop-origin", originCss);
    root.setAttribute("data-bar-size", settings.barSize);
    root.setAttribute("data-bar-end", settings[barEndRoundedKey(settings)] ? "round" : "flat");

    if (popoverMode === "none") {
      destroyUpdateMark();
      destroyGithubSpecular();
      setFocusable(false);
      popoverSlot.innerHTML = "";
      return;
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
      popoverSlot.innerHTML = renderDetailsPopover(
        vm,
        settings,
        completedOpen,
        expandedAgents,
        compactCopied,
        showSubagentsInline,
      );
    }

    const popEl = popoverSlot.querySelector<HTMLElement>(".popover");
    if (popEl) {
      popEl.style.transformOrigin = originCss;
      popEl.dataset.popDir = popDir;
      // Live updates rebuild this element; only a fresh open may replay the pop-in
      // animation, or every telemetry tick looks like the popover closing and reopening.
      const animKey = `${openId}:${popoverMode}`;
      if (animKey === lastAnimatedKey) {
        popEl.dataset.settled = "true";
      } else {
        lastAnimatedKey = animKey;
      }
    }

    const nextBody = popoverSlot.querySelector<HTMLElement>(".pop-body");
    if (nextBody && prevScrollTop > 0) {
      nextBody.scrollTop = prevScrollTop;
    }

    // Measure and commit synchronously so the window shows at exact size with zero jump.
    commitLayout(forceCommit);
    scheduleLayoutSync(false);
  };

  const persistSettings = (patch: Partial<OverlaySettings>): void => {
    settings = { ...settings, ...patch };
    if (popoverMode !== "settings") {
      renderPopover(false);
    }
    void invoke<OverlaySettings>("set_settings", { patch })
      .then((saved) => {
        settings = saved;
        if (popoverMode !== "settings") {
          renderPopover(false);
        }
      })
      .catch(() => {});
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
      scheduleLayoutSync();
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
    persistSettings({ customAutoCompactTokens: parsed });
  };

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

  window.addEventListener("keydown", (event) => {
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

    if (action === "open-settings") {
      void invoke("open_or_toggle_popover", {
        paneIndex: activePaneIndex,
        mode: "settings",
        trigger: null,
        align: "end",
        clickRatio: 1.0,
      }).catch(() => {});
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
      void copyCompactToClipboard().then((ok) => {
        if (!ok) return;
        compactCopied = true;
        if (copiedTimer) clearTimeout(copiedTimer);
        copiedTimer = setTimeout(() => {
          compactCopied = false;
          copiedTimer = null;
          if (popoverMode === "details") renderPopover(false);
        }, 2200);
        if (popoverMode === "details") renderPopover(false);
      });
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
      target.setAttribute("aria-checked", String(nextVal));
      if (key === "showSmartCache") {
        const wrap = popoverSlot.querySelector<HTMLElement>("[data-cache-style-wrap]");
        if (wrap) wrap.style.opacity = nextVal ? "" : "0.45";
      }
      persistSettings({ [key]: nextVal });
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
    } else if (action === "set-corner") {
      const value = target.dataset["value"] as OverlayCorner | undefined;
      if (!value) return;
      settingsPinned = true;
      popoverSlot.querySelectorAll<HTMLElement>('[data-action="set-corner"]').forEach((btn) => {
        const btnVal = btn.dataset["value"] as OverlayCorner;
        btn.setAttribute(
          "aria-pressed",
          String(isComposerCorner(value) ? isComposerCorner(btnVal) : btnVal === value),
        );
      });
      const dockSub = popoverSlot.querySelector<HTMLElement>("[data-side-dock-sub]");
      if (dockSub) dockSub.textContent = sideDockSubLabel(value);
      const barSizeWrap = popoverSlot.querySelector<HTMLElement>("[data-bar-size-wrap]");
      if (barSizeWrap) barSizeWrap.style.opacity = isComposerCorner(value) ? "" : "0.45";
      persistSettings({ corner: value, expanded: false });
    } else if (action === "toggle-more-display") {
      moreDisplayOpen = !moreDisplayOpen;
      target.setAttribute("aria-expanded", String(moreDisplayOpen));
      target.querySelector(".chev")?.setAttribute("data-open", String(moreDisplayOpen));
      popoverSlot
        .querySelector("[data-more-display-collapse]")
        ?.setAttribute("data-open", String(moreDisplayOpen));
      scheduleLayoutSync();
    } else if (action === "set-bar-size") {
      const value = target.dataset["value"] as BarSize | undefined;
      if (!value) return;
      const group = target.closest("[data-seg-group]");
      group?.querySelectorAll(".seg-btn").forEach((b) => {
        b.setAttribute("aria-pressed", String(b === target));
      });
      persistSettings({ barSize: value });
    } else if (action === "set-cache-style") {
      const value = target.dataset["value"] as SmartCacheStyle | undefined;
      if (!value) return;
      const group = target.closest("[data-seg-group]");
      group?.querySelectorAll(".seg-btn").forEach((b) => {
        b.setAttribute("aria-pressed", String(b === target));
      });
      persistSettings({ smartCacheStyle: value });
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
      persistSettings({ customAutoCompactTokens });
    } else if (action === "apply-custom-cap") {
      applyCustomCapFromInput();
    } else if (action === "scroll-to-updates") {
      const popBody = popoverSlot.querySelector<HTMLElement>(".pop-body");
      const section = popBody?.querySelector<HTMLElement>('[data-update-section="true"]');
      section?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } else if (action === "check-update") {
      updateStatus = { ...updateStatus, phase: "checking", error: null };
      if (!renderUpdateSectionInPlace()) renderPopover(false);
      void invoke<UpdateStatus>("check_for_updates")
        .then((next) => {
          updateStatus = next;
          if (!renderUpdateSectionInPlace()) renderPopover(false);
        })
        .catch(() => {});
    } else if (action === "install-update") {
      updateStatus = { ...updateStatus, phase: "downloading", progress: null, error: null };
      if (!renderUpdateSectionInPlace()) renderPopover(false);
      void invoke<UpdateStatus>("install_update")
        .then((next) => {
          updateStatus = next;
          if (!renderUpdateSectionInPlace()) renderPopover(false);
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

  frame.addEventListener("pointerleave", () => {
    if (!settingsPinned) return;
    settingsPinned = false;
    void invoke("release_popover_pin").catch(() => {});
  });

  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(() => {
      scheduleLayoutSync(false);
    });
    observer.observe(popoverSlot);
  }

  window.setInterval(() => {
    if (popoverMode !== "details" || !snapshot?.smartCache || !settings.showSmartCache) return;
    syncCacheDom(root, buildSmartCacheViewModel(snapshot.smartCache, Date.now()));
  }, 1000);

  const applyPopoverState = (state: PopoverStatePayload): void => {
    const openingFresh =
      state.mode !== "none" &&
      (state.openId !== openId || state.mode !== popoverMode || state.paneIndex !== activePaneIndex);
    openId = state.openId;
    activePaneIndex = state.paneIndex;
    popoverMode = state.mode;
    if (popoverMode !== "settings") {
      settingsPinned = false;
    }
    maxPopHeight = Math.max(180, Math.min(DEFAULT_MAX_POP_HEIGHT, state.maxHeight || DEFAULT_MAX_POP_HEIGHT));
    originCss = state.originCss || "bottom right";
    showSubagentsInline = state.showSubagentsInline;
    if (state.pane) {
      snapshot = state.pane.snapshot;
    } else if (state.mode === "none") {
      snapshot = null;
    }
    renderPopover(openingFresh);
  };

  await listen<PopoverStatePayload>(EVENT_POPOVER_STATE, (event) => {
    applyPopoverState(event.payload);
  });

  await listen<PanePayload>(EVENT_PANE_UPDATE, (event) => {
    if (popoverMode === "none" || event.payload.paneIndex !== activePaneIndex) return;
    if (event.payload.snapshot !== undefined) {
      snapshot = event.payload.snapshot;
    }
    if (popoverMode === "details") {
      renderPopover(false);
    }
  });

  await listen<SnapshotUpdateEvent>(EVENT_SNAPSHOT_UPDATE, (event) => {
    if (popoverMode === "none") return;
    if (event.payload.paneIndex !== undefined && event.payload.paneIndex !== activePaneIndex) return;
    snapshot = event.payload.snapshot;
    if (popoverMode === "details") {
      renderPopover(false);
    }
  });

  await listen<OverlaySettings>(EVENT_SETTINGS_UPDATE, (event) => {
    settings = event.payload;
    if (popoverMode === "details") {
      renderPopover(false);
    }
  });

  await listen<UpdateStatus>(EVENT_UPDATE_STATUS, (event) => {
    updateStatus = event.payload;
    if (!renderUpdateSectionInPlace() && popoverMode === "settings") {
      renderPopover(false);
    }
  });

  const [loadedSettings, loadedUpdate, initialState] = await Promise.all([
    invoke<OverlaySettings>("get_settings").catch(() => DEFAULT_OVERLAY_SETTINGS),
    invoke<UpdateStatus>("get_update_status").catch(() => updateStatus),
    invoke<PopoverStatePayload | null>("get_popover_state").catch(() => null),
  ]);

  settings = loadedSettings;
  updateStatus = loadedUpdate;
  if (initialState) {
    applyPopoverState(initialState);
  }
}
