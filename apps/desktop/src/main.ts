import "./styles.css";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

const OVERLAY_EVENT = "contexthud:pane-update";

interface PanePayload {
  paneIndex: number;
  paneCount: number;
  threadTitle: string;
  cardWidth: number;
  cardHeight: number;
  cardX: number;
  cardY: number;
  dpiScale: number;
  foreground: boolean;
}

const hudEl = document.getElementById("hud");
const badgeEl = document.getElementById("pane-badge");
const titleEl = document.getElementById("thread-title");
const metricsEl = document.getElementById("metrics");

function currentPaneIndex(): number {
  const raw = new URLSearchParams(window.location.search).get("pane");
  const parsed = raw === null ? 0 : Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function render(payload: PanePayload): void {
  if (hudEl) {
    hudEl.dataset.foreground = String(payload.foreground);
  }
  if (badgeEl) {
    const label =
      payload.paneCount > 1
        ? `Pane ${payload.paneIndex + 1}/${payload.paneCount}`
        : `Pane ${payload.paneIndex + 1}`;
    badgeEl.textContent = label;
    badgeEl.dataset.split = String(payload.paneCount > 1);
  }
  if (titleEl) {
    titleEl.textContent =
      payload.threadTitle.trim().length > 0 ? payload.threadTitle : "Untitled thread";
  }
  if (metricsEl) {
    const dpiPct = Math.round(payload.dpiScale * 100);
    metricsEl.textContent = `${payload.cardWidth}×${payload.cardHeight} @ ${payload.cardX},${payload.cardY} · ${dpiPct}%`;
  }
}

async function init(): Promise<void> {
  const paneIndex = currentPaneIndex();

  await listen<PanePayload>(OVERLAY_EVENT, (event) => {
    if (event.payload.paneIndex === paneIndex) {
      render(event.payload);
    }
  });

  const initial = await invoke<PanePayload | null>("get_pane_state", { paneIndex });
  if (initial) {
    render(initial);
  }
}

void init();
