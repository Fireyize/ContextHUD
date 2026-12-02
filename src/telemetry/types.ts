export type AgentRole = "parent" | "subagent";

export type UsageSource = "sqlite_turns" | "claude_transcript" | "unavailable";

/** Current context window fill. May drop after compaction. */
export interface ContextOccupancy {
  readonly usedTokens: number;
  readonly maxTokens: number | null;
  readonly ratio: number | null;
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
}

export interface TelemetryOptions {
  readonly sqlitePath?: string;
  readonly claudeProjectsDir?: string;
}
