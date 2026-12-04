import type { ThreadSnapshot } from "../telemetry/types.js";

export const CONTEXTHUD_VERSION = "0.2.7";
export const CONTEXTHUD_SHIM_VERSION = 2;
export const CONTEXTHUD_PRELOAD_VERSION = 3;
export const CONTEXTHUD_REPO = "Fireyize/ContextHUD";
export const DEFAULT_UPDATE_MANIFEST_URL = `https://github.com/${CONTEXTHUD_REPO}/releases/latest/download/manifest.json`;

export function releaseManifestUrlForVersion(
  version: string,
  repo: string = CONTEXTHUD_REPO,
): string {
  const clean = version.trim().replace(/^v/, "");
  return `https://github.com/${repo}/releases/download/v${clean}/manifest.json`;
}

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
  getUpdateStatus: "contexthud:get-update-status",
  checkUpdate: "contexthud:check-update",
  applyUpdate: "contexthud:apply-update",
  relaunchApp: "contexthud:relaunch-app",
  uninstall: "contexthud:uninstall",
  updateStatus: "contexthud:update-status",
} as const;

export const ALLOWED_INVOKE_CHANNELS = new Set<string>([
  IPC_CHANNELS.getSnapshot,
  IPC_CHANNELS.listRecent,
  IPC_CHANNELS.subscribe,
  IPC_CHANNELS.unsubscribe,
  IPC_CHANNELS.getSettings,
  IPC_CHANNELS.setSettings,
  IPC_CHANNELS.getUpdateStatus,
  IPC_CHANNELS.checkUpdate,
  IPC_CHANNELS.applyUpdate,
  IPC_CHANNELS.relaunchApp,
  IPC_CHANNELS.uninstall,
]);

export const ALLOWED_EVENT_CHANNELS = new Set<string>([
  IPC_CHANNELS.snapshotUpdate,
  IPC_CHANNELS.updateStatus,
]);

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
  readonly hidden: boolean;
  readonly expanded: boolean;
  readonly corner: OverlayCorner;
  readonly barSize: BarSize;
  readonly showTokenCount: boolean;
  readonly showPercent: boolean;
  readonly showProviderIcon: boolean;
  readonly showBarBreakdown: boolean;
  readonly roundedBarEnd: boolean;
  readonly roundedBarEndColorCoded: boolean;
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
  hidden: false,
  expanded: false,
  corner: "composer-top",
  barSize: "lg",
  showTokenCount: true,
  showPercent: true,
  showProviderIcon: true,
  showBarBreakdown: false,
  roundedBarEnd: true,
  roundedBarEndColorCoded: false,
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

export type UpdatePhase =
  | "idle"
  | "checking"
  | "up_to_date"
  | "available"
  | "downloading"
  | "staged"
  | "updated"
  | "shim_required"
  | "error";

export interface UpdateStatus {
  readonly phase: UpdatePhase;
  readonly currentVersion: string;
  readonly latestVersion: string | null;
  readonly releaseUrl: string | null;
  readonly notes: string | null;
  readonly checkedAt: number | null;
  readonly error: string | null;
  readonly minShimVersion: number | null;
  readonly hotReloadToken?: string | null;
}

export interface UninstallResult {
  readonly ok: boolean;
  readonly action: "uninstalled" | "deferred" | "error";
  readonly message: string;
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
  getUpdateStatus?(): Promise<UpdateStatus>;
  checkForUpdates?(): Promise<UpdateStatus>;
  applyUpdate?(): Promise<UpdateStatus>;
  relaunchApp?(): Promise<void>;
  uninstall?(): Promise<UninstallResult>;
  onUpdateStatus?(callback: (status: UpdateStatus) => void): () => void;
}
