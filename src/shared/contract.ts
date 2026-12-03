import type { ThreadSnapshot } from "../telemetry/types.js";

export const CONTEXTHUD_VERSION = "0.1.0";

export const VIRTUAL_ROUTES = {
  uiScript: "/__contexthud/ui.js",
} as const;

export const IPC_CHANNELS = {
  getSnapshot: "contexthud:get-snapshot",
  listRecent: "contexthud:list-recent",
  subscribe: "contexthud:subscribe",
  unsubscribe: "contexthud:unsubscribe",
  getSettings: "contexthud:get-settings",
  setSettings: "contexthud:set-settings",
  snapshotUpdate: "contexthud:snapshot-update",
} as const;

export const ALLOWED_INVOKE_CHANNELS = new Set<string>([
  IPC_CHANNELS.getSnapshot,
  IPC_CHANNELS.listRecent,
  IPC_CHANNELS.subscribe,
  IPC_CHANNELS.unsubscribe,
  IPC_CHANNELS.getSettings,
  IPC_CHANNELS.setSettings,
]);

export const ALLOWED_EVENT_CHANNELS = new Set<string>([IPC_CHANNELS.snapshotUpdate]);

export type OverlayCorner =
  | "composer-top"
  | "composer-bar"
  | "bottom-right"
  | "bottom-left"
  | "top-right"
  | "top-left";

export type BarSize = "sm" | "md" | "lg";
export type SmartCacheStyle = "pill" | "bar";

export interface OverlaySettings {
  readonly enabled: boolean;
  readonly expanded: boolean;
  readonly corner: OverlayCorner;
  readonly barSize: BarSize;
  readonly showTokenCount: boolean;
  readonly showSmartCache: boolean;
  readonly smartCacheStyle: SmartCacheStyle;
  readonly showCompactButton: boolean;
  readonly showSubagentSideDock: boolean;
  readonly warnThreshold: number;
  readonly criticalThreshold: number;
  readonly showCacheBreakdown: boolean;
  readonly useAutoCompactWindow: boolean;
  readonly customAutoCompactTokens: number | null;
}

export const DEFAULT_OVERLAY_SETTINGS: OverlaySettings = {
  enabled: true,
  expanded: false,
  corner: "composer-top",
  barSize: "md",
  showTokenCount: true,
  showSmartCache: true,
  smartCacheStyle: "pill",
  showCompactButton: false,
  showSubagentSideDock: true,
  warnThreshold: 0.7,
  criticalThreshold: 0.85,
  showCacheBreakdown: true,
  useAutoCompactWindow: true,
  customAutoCompactTokens: null,
};

export interface SnapshotUpdateEvent {
  readonly threadId: string;
  readonly snapshot: ThreadSnapshot | null;
}

export interface ContextHudBridge {
  readonly version: string;
  getSnapshot(threadId: string): Promise<ThreadSnapshot | null>;
  listRecent(limit?: number): Promise<readonly ThreadSnapshot[]>;
  subscribe(threadId: string): Promise<ThreadSnapshot | null>;
  unsubscribe(): Promise<void>;
  getSettings(): Promise<OverlaySettings>;
  setSettings(patch: Partial<OverlaySettings>): Promise<OverlaySettings>;
  onSnapshotUpdate(callback: (event: SnapshotUpdateEvent) => void): () => void;
}
