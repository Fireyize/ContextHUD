import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  DEFAULT_OVERLAY_SETTINGS,
  EVENT_SETTINGS_UPDATE,
  EVENT_SUB_DOCK_STATE,
  type OverlaySettings,
  type SubDockStatePayload,
  type ThreadSnapshot,
} from "./contract.js";
import {
  computeSubDockDataSig,
  renderSubagentsSideDock,
} from "./hudShared.js";
import { buildOverlayViewModel } from "./model.js";

const DEFAULT_MAX_DOCK_HEIGHT = 360;
const MIN_DOCK_HEIGHT = 36;

export async function mountSubDockView(container: HTMLElement): Promise<void> {
  const frame = document.createElement("div");
  frame.className = "sub-dock-frame";

  const root = document.createElement("div");
  root.className = "root sub-dock-root";
  root.dataset.foreground = "true";

  const dockSlot = document.createElement("div");
  dockSlot.className = "sub-dock-mount";

  root.append(dockSlot);
  frame.append(root);
  container.replaceChildren(frame);

  let settings: OverlaySettings = DEFAULT_OVERLAY_SETTINGS;
  let visible = false;
  let paneIndex = 0;
  let maxDockHeight = DEFAULT_MAX_DOCK_HEIGHT;
  let snapshot: ThreadSnapshot | null = null;
  let completedOpen = false;
  const expandedAgents = new Set<string>();
  let lastDataSig = "";
  let lastReportedHeight = 0;
  let heightSyncRaf: number | null = null;

  const pushDockHeight = (): void => {
    if (!visible) return;
    const card = dockSlot.querySelector<HTMLElement>(".sub-dock-card");
    if (!card) return;
    // Measure natural card height + 2px cushion so bottom borders never clip at fractional DPI.
    const measured = Math.min(
      maxDockHeight,
      Math.max(MIN_DOCK_HEIGHT, Math.ceil(card.offsetHeight) + 2),
    );
    if (Math.abs(measured - lastReportedHeight) < 1) return;
    lastReportedHeight = measured;
    void invoke("set_sub_dock_height", { logicalHeight: measured }).catch(() => {});
  };

  const scheduleHeightSync = (): void => {
    if (heightSyncRaf !== null) return;
    heightSyncRaf = window.requestAnimationFrame(() => {
      heightSyncRaf = null;
      pushDockHeight();
    });
  };

  const syncDisclosureDom = (): void => {
    root.querySelectorAll<HTMLElement>('.sub-dock-card[data-dock-mode="done-only"]').forEach((card) => {
      card.setAttribute("data-expanded", String(completedOpen));
    });
    root.querySelectorAll<HTMLElement>('[data-action="toggle-completed"]').forEach((btn) => {
      btn.setAttribute("aria-expanded", String(completedOpen));
      btn.querySelectorAll<HTMLElement>(".chev, .chev-up").forEach((chev) => {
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

  const renderDock = (): void => {
    root.style.setProperty("--t3t-dock-max-h", `${maxDockHeight}px`);
    root.setAttribute("data-bar-size", settings.barSize);

    if (!visible || !snapshot) {
      dockSlot.innerHTML = "";
      lastDataSig = "";
      lastReportedHeight = 0;
      return;
    }

    const vm = buildOverlayViewModel(snapshot, settings);
    if (!vm.hasThread || !vm.hasTelemetry || vm.subagents.length === 0) {
      dockSlot.innerHTML = "";
      lastDataSig = "";
      lastReportedHeight = 0;
      return;
    }

    const nextSig = computeSubDockDataSig(vm);
    if (nextSig === lastDataSig && dockSlot.childElementCount > 0) {
      syncDisclosureDom();
      return;
    }

    lastDataSig = nextSig;
    const existingBody = dockSlot.querySelector<HTMLElement>(".sub-dock-body");
    const prevScrollTop = existingBody?.scrollTop ?? 0;
    dockSlot.innerHTML = renderSubagentsSideDock(vm, completedOpen, expandedAgents);
    const nextBody = dockSlot.querySelector<HTMLElement>(".sub-dock-body");
    if (nextBody && prevScrollTop > 0) {
      nextBody.scrollTop = prevScrollTop;
    }

    pushDockHeight();
    scheduleHeightSync();
  };

  const openDetailsPopover = (): void => {
    void invoke("open_or_toggle_popover", {
      paneIndex,
      mode: "details",
      trigger: "sub",
      align: "end",
      clickRatio: 1.0,
    }).catch(() => {});
  };

  root.addEventListener("click", (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-action]");
    if (!target) return;
    const action = target.dataset["action"];

    if (action === "open-dock-details") {
      openDetailsPopover();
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
      syncDisclosureDom();
    } else if (action === "toggle-agent") {
      openDetailsPopover();
    }
  });

  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(() => {
      scheduleHeightSync();
    });
    observer.observe(dockSlot);
  }

  const applyDockState = (payload: SubDockStatePayload): void => {
    visible = payload.visible;
    paneIndex = payload.paneIndex;
    maxDockHeight = Math.max(180, Math.min(DEFAULT_MAX_DOCK_HEIGHT, payload.maxHeight || DEFAULT_MAX_DOCK_HEIGHT));
    root.dataset.foreground = String(payload.foreground);
    snapshot = payload.snapshot;
    renderDock();
  };

  await listen<SubDockStatePayload>(EVENT_SUB_DOCK_STATE, (event) => {
    applyDockState(event.payload);
  });

  await listen<OverlaySettings>(EVENT_SETTINGS_UPDATE, (event) => {
    settings = event.payload;
    renderDock();
  });

  const [loadedSettings, initialState] = await Promise.all([
    invoke<OverlaySettings>("get_settings").catch(() => DEFAULT_OVERLAY_SETTINGS),
    invoke<SubDockStatePayload | null>("get_sub_dock_state").catch(() => null),
  ]);

  settings = loadedSettings;
  if (initialState) {
    applyDockState(initialState);
  } else {
    renderDock();
  }
}
