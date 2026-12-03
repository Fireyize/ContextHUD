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

/** Current context window fill. May drop after compaction or /clear. */
export interface ContextOccupancy {
  readonly usedTokens: number;
  /** Effective context limit driving `ratio` (auto-compact limit when active, else catalog max). */
  readonly maxTokens: number | null;
  /** Full model catalog window when an auto-compact limit narrows `maxTokens`. */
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

/** Cumulative token consumption across execution. Never resets on compaction. */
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
  readonly provider: string;
  readonly updatedAt: string | null;
  readonly parent: AgentMetrics;
  readonly subagents: readonly AgentMetrics[];
  readonly totals: CumulativeUsage | null;
  readonly activeAgentCount: number;
  readonly totalAgentCount: number;
  readonly smartCache?: SmartCacheInfo | null;
}

export interface TelemetryOptions {
  readonly sqlitePath?: string;
  readonly claudeProjectsDir?: string;
  readonly claudeSettingsPath?: string;
  readonly codexConfigPath?: string;
  readonly antigravityBrainDirs?: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
}
