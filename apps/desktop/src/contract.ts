export const CONTEXTHUD_VERSION = "0.3.4";
export const GITHUB_URL = "https://github.com/Fireyize/ContextHUD";

export const EVENT_PANE_UPDATE = "contexthud:pane-update";
export const EVENT_SNAPSHOT_UPDATE = "contexthud:snapshot-update";
export const EVENT_SETTINGS_UPDATE = "contexthud:settings-update";
export const EVENT_UPDATE_STATUS = "contexthud:update-status";
export const EVENT_POPOVER_STATE = "contexthud:popover-state";
export const EVENT_SUB_DOCK_STATE = "contexthud:sub-dock-state";
export const EVENT_TRAY_STATE = "contexthud:tray-state";

export type PopoverMode = "none" | "details" | "settings";
export type PopoverAlign = "start" | "cursor" | "end";
export type PopoverTrigger = "bar" | "cache" | "sub" | null;

export type AgentRole = "parent" | "subagent";

export type UsageSource =
  | "sqlite_turns"
  | "remote_stream"
  | "claude_transcript"
  | "antigravity_transcript"
  | "unavailable";

export type AutoCompactSource =
  | "claude_settings"
  | "claude_env"
  | "codex_config"
  | "user_override"
  | "catalog";

export interface ContextOccupancy {
  readonly usedTokens: number;
  readonly maxTokens: number | null;
  readonly rawMaxTokens?: number | null;
  readonly autoCompactTokens?: number | null;
  readonly autoCompactSource?: AutoCompactSource | null;
  readonly ratio: number | null;
}

export type CacheTtlSource = "exact_claude_1h" | "exact_claude_5m" | "observed" | "none";

export interface SmartCacheInfo {
  readonly hitRatio: number | null;
  readonly lastTurnAt: string | null;
  readonly ttlSeconds: number | null;
  readonly ttlSource: CacheTtlSource;
  readonly sampleCount: number;
}

export interface CumulativeUsage {
  readonly totalTokens: number;
  readonly inputTokens: number;
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly requestCount: number;
}

export interface AgentMetrics {
  readonly id: string;
  readonly role: AgentRole;
  readonly title: string;
  readonly provider: string;
  readonly model: string | null;
  readonly status: string;
  readonly origin: string | null;
  readonly context: ContextOccupancy | null;
  readonly cumulative: CumulativeUsage | null;
  readonly source: UsageSource;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly updatedAt: string | null;
}

export interface ThreadSnapshot {
  readonly threadId: string;
  readonly title: string;
  readonly projectName?: string | null;
  readonly provider: string;
  readonly updatedAt: string | null;
  readonly parent: AgentMetrics;
  readonly subagents: readonly AgentMetrics[];
  readonly totals: CumulativeUsage | null;
  readonly activeAgentCount: number;
  readonly totalAgentCount: number;
  readonly smartCache?: SmartCacheInfo | null;
}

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

export type UpdatePhase =
  | "idle"
  | "checking"
  | "up_to_date"
  | "available"
  | "downloading"
  | "installing"
  | "restarting"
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
  readonly progress: number | null;
}

export interface PanePayload {
  readonly paneIndex: number;
  readonly paneCount: number;
  readonly paneLabel: string;
  readonly threadTitle: string;
  readonly cardWidth: number;
  readonly cardHeight: number;
  readonly cardX: number;
  readonly cardY: number;
  readonly windowY: number;
  readonly dpiScale: number;
  readonly foreground: boolean;
  readonly cornerMaxWidth: number | null;
  readonly sideDockActive: boolean;
  readonly snapshot: ThreadSnapshot | null;
}

export interface SubDockStatePayload {
  readonly visible: boolean;
  readonly paneIndex: number;
  readonly maxHeight: number;
  readonly foreground: boolean;
  readonly snapshot: ThreadSnapshot | null;
}

export interface SnapshotUpdateEvent {
  readonly paneIndex?: number;
  readonly threadId: string;
  readonly snapshot: ThreadSnapshot | null;
}

export interface PopoverStatePayload {
  readonly openId: number;
  readonly mode: PopoverMode;
  readonly paneIndex: number;
  readonly trigger: PopoverTrigger;
  readonly align: PopoverAlign;
  readonly clickRatio: number;
  readonly maxHeight: number;
  readonly originCss: string;
  readonly showSubagentsInline: boolean;
  readonly pane: PanePayload | null;
}

export interface TrayMenuState {
  readonly attached: boolean;
  readonly paused: boolean;
  readonly autostartEnabled: boolean;
  readonly accessibilityTrusted: boolean;
  readonly version: string;
  readonly updateStatus: UpdateStatus;
}
