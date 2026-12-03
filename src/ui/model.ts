import type { OverlaySettings } from "../shared/contract.js";
import { formatRatio, formatTokens } from "../telemetry/math.js";
import type {
  AgentMetrics,
  ContextOccupancy,
  CumulativeUsage,
  SmartCacheInfo,
  ThreadSnapshot,
} from "../telemetry/types.js";

export type ContextSeverity = "normal" | "warn" | "critical" | "unknown";
export type SmartCacheState = "warm" | "cooling" | "cold" | "unknown";

export interface BreakdownCell {
  readonly label: string;
  readonly value: string;
}

export interface SmartCacheViewModel {
  readonly state: SmartCacheState;
  readonly hitPercent: number;
  readonly hitLabel: string;
  readonly compactTimer: string;
  readonly statusLabel: string;
  readonly badgeLabel: string;
  readonly pillTitle: string;
}

export interface AgentRowViewModel {
  readonly id: string;
  readonly role: "parent" | "subagent";
  readonly title: string;
  readonly provider: string;
  readonly model: string;
  readonly status: string;
  readonly isActive: boolean;
  readonly contextLabel: string;
  readonly contextDetail: string;
  readonly contextPercent: number | null;
  readonly autoCompactNote: string | null;
  readonly severity: ContextSeverity;
  readonly cumulativeLabel: string;
  readonly breakdownLabel: string | null;
  readonly breakdownCells: readonly BreakdownCell[];
  readonly sourceLabel: string;
}

export interface OverlayViewModel {
  readonly hasThread: boolean;
  readonly title: string;
  readonly provider: string;
  readonly totalTokensLabel: string;
  readonly leadContextLabel: string;
  readonly leadContextDetail: string;
  readonly leadContextPercent: number | null;
  readonly leadAutoCompactNote: string | null;
  readonly leadSeverity: ContextSeverity;
  readonly activeAgentCount: number;
  readonly activeSubagentCount: number;
  readonly totalAgentCount: number;
  readonly agentsBadge: string;
  readonly smartCache: SmartCacheViewModel | null;
  readonly parent: AgentRowViewModel | null;
  readonly subagents: readonly AgentRowViewModel[];
  readonly runningSubagents: readonly AgentRowViewModel[];
  readonly completedSubagents: readonly AgentRowViewModel[];
}

const ACTIVE_STATUSES = new Set(["running", "starting", "queued", "preparing", "waiting"]);

export function resolveEffectiveContext(
  context: ContextOccupancy | null,
  settings: Pick<OverlaySettings, "useAutoCompactWindow" | "customAutoCompactTokens">,
): ContextOccupancy | null {
  if (!context) return null;
  const rawMax = context.rawMaxTokens ?? context.maxTokens;

  if (settings.customAutoCompactTokens !== null && settings.customAutoCompactTokens > 0) {
    const custom = settings.customAutoCompactTokens;
    return {
      usedTokens: context.usedTokens,
      maxTokens: custom,
      rawMaxTokens: rawMax,
      autoCompactTokens: custom,
      autoCompactSource: "user_override",
      ratio: Math.min(context.usedTokens / custom, 1),
    };
  }

  if (!settings.useAutoCompactWindow && rawMax !== null) {
    return {
      usedTokens: context.usedTokens,
      maxTokens: rawMax,
      rawMaxTokens: rawMax,
      autoCompactTokens: null,
      autoCompactSource: "catalog",
      ratio: Math.min(context.usedTokens / rawMax, 1),
    };
  }

  return context;
}

export function getContextSeverity(
  context: ContextOccupancy | null,
  settings: Pick<OverlaySettings, "warnThreshold" | "criticalThreshold">,
): ContextSeverity {
  if (!context || context.ratio === null) return "unknown";
  if (context.ratio >= settings.criticalThreshold) return "critical";
  if (context.ratio >= settings.warnThreshold) return "warn";
  return "normal";
}

export function formatContextSummary(context: ContextOccupancy | null): {
  readonly label: string;
  readonly detail: string;
  readonly percent: number | null;
  readonly autoCompactNote: string | null;
} {
  if (!context) {
    return { label: "—", detail: "Unavailable", percent: null, autoCompactNote: null };
  }
  const used = formatTokens(context.usedTokens);
  if (context.maxTokens === null || context.ratio === null) {
    return { label: used, detail: `${used} / ?`, percent: null, autoCompactNote: null };
  }
  const pct = Math.min(100, Math.max(0, Math.round(context.ratio * 1000) / 10));
  let autoCompactNote: string | null = null;
  if (
    context.autoCompactTokens &&
    context.rawMaxTokens &&
    context.autoCompactTokens < context.rawMaxTokens
  ) {
    const label =
      context.autoCompactSource === "user_override" ? "Custom cap" : "Auto-compact";
    autoCompactNote = `${label} · ${formatTokens(context.rawMaxTokens)} window`;
  } else if (context.autoCompactSource === "user_override" && context.autoCompactTokens) {
    autoCompactNote = "Custom cap";
  }

  return {
    label: formatRatio(context.ratio),
    detail: `${used} / ${formatTokens(context.maxTokens)}`,
    percent: pct,
    autoCompactNote,
  };
}

export function formatDurationShort(totalSeconds: number): string {
  const sec = Math.max(0, Math.trunc(totalSeconds));
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (mins < 60) {
    return remSec > 0 && mins < 10 ? `${mins}m ${remSec}s` : `${mins}m`;
  }
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0 ? `${hrs}h ${remMin}m` : `${hrs}h`;
}

export function buildSmartCacheViewModel(
  info: SmartCacheInfo | null | undefined,
  nowMs: number = Date.now(),
): SmartCacheViewModel | null {
  if (!info || info.hitRatio === null) return null;

  const hitPercent = Math.min(100, Math.max(0, Math.round(info.hitRatio * 100)));
  const hitPct = `${hitPercent}%`;
  const lastMs = info.lastTurnAt ? Date.parse(info.lastTurnAt) : NaN;
  const idleSec = Number.isFinite(lastMs) ? Math.max(0, (nowMs - lastMs) / 1000) : null;

  if (info.ttlSeconds !== null && idleSec !== null) {
    const remaining = info.ttlSeconds - idleSec;
    const isExact = info.ttlSource === "exact_claude_1h" || info.ttlSource === "exact_claude_5m";
    const badgeLabel =
      info.ttlSource === "exact_claude_1h"
        ? "1h TTL"
        : info.ttlSource === "exact_claude_5m"
          ? "5m TTL"
          : `~${formatDurationShort(info.ttlSeconds)} observed`;

    if (remaining > 0) {
      const state: SmartCacheState = remaining <= info.ttlSeconds * 0.2 ? "cooling" : "warm";
      const prefix = isExact ? "" : "~";
      const compactTimer = `${prefix}${formatDurationShort(remaining)}`;
      const statusLabel = `${compactTimer} left`;
      return {
        state,
        hitPercent,
        hitLabel: `${hitPct} hit`,
        compactTimer,
        statusLabel,
        badgeLabel,
        pillTitle: `Smart Cache: ${hitPct} hit · ${statusLabel} (${badgeLabel})`,
      };
    }

    return {
      state: "cold",
      hitPercent,
      hitLabel: `${hitPct} last`,
      compactTimer: "Cold",
      statusLabel: `Cold · ${formatDurationShort(idleSec)} idle`,
      badgeLabel,
      pillTitle: `Smart Cache: likely cold after ${formatDurationShort(idleSec)} idle (${badgeLabel})`,
    };
  }

  const state: SmartCacheState = info.hitRatio >= 0.4 ? "warm" : "cold";
  const compactTimer = idleSec !== null ? formatDurationShort(idleSec) : "Live";
  const statusLabel = idleSec !== null ? `${compactTimer} ago` : "Measured";
  return {
    state,
    hitPercent,
    hitLabel: `${hitPct} hit`,
    compactTimer,
    statusLabel,
    badgeLabel: "Live",
    pillTitle: `Smart Cache: ${hitPct} hit · last turn ${statusLabel}`,
  };
}

export function formatBreakdown(usage: CumulativeUsage | null): string | null {
  if (!usage) return null;
  const parts: string[] = [
    `uncached ${formatTokens(usage.uncachedInputTokens)}`,
    `cached ${formatTokens(usage.cachedInputTokens)}`,
  ];
  if (usage.cacheCreationTokens > 0) {
    parts.push(`write ${formatTokens(usage.cacheCreationTokens)}`);
  }
  parts.push(`out ${formatTokens(usage.outputTokens)}`);
  if (usage.reasoningTokens > 0) {
    parts.push(`think ${formatTokens(usage.reasoningTokens)}`);
  }
  return parts.join(" · ");
}

function buildBreakdownCells(usage: CumulativeUsage | null): readonly BreakdownCell[] {
  if (!usage) return [];
  const cells: BreakdownCell[] = [
    { label: "Uncached", value: formatTokens(usage.uncachedInputTokens) },
    { label: "Cached", value: formatTokens(usage.cachedInputTokens) },
    { label: "Output", value: formatTokens(usage.outputTokens) },
  ];
  if (usage.cacheCreationTokens > 0) {
    cells.push({ label: "Cache write", value: formatTokens(usage.cacheCreationTokens) });
  }
  if (usage.reasoningTokens > 0) {
    cells.push({ label: "Thinking", value: formatTokens(usage.reasoningTokens) });
  }
  cells.push({ label: "Turns", value: String(usage.requestCount) });
  return cells;
}

function formatSourceLabel(source: AgentMetrics["source"]): string {
  switch (source) {
    case "sqlite_turns":
      return "SQLite";
    case "claude_transcript":
      return "Claude log";
    case "antigravity_transcript":
      return "Antigravity log";
    case "unavailable":
      return "No data";
  }
}

function buildAgentRow(agent: AgentMetrics, settings: OverlaySettings): AgentRowViewModel {
  const effectiveContext = resolveEffectiveContext(agent.context, settings);
  const ctx = formatContextSummary(effectiveContext);
  return {
    id: agent.id,
    role: agent.role,
    title: agent.title,
    provider: agent.provider,
    model: agent.model ?? "unknown model",
    status: agent.status,
    isActive: ACTIVE_STATUSES.has(agent.status),
    contextLabel: ctx.label,
    contextDetail: ctx.detail,
    contextPercent: ctx.percent,
    autoCompactNote: ctx.autoCompactNote,
    severity: getContextSeverity(effectiveContext, settings),
    cumulativeLabel: agent.cumulative ? formatTokens(agent.cumulative.totalTokens) : "—",
    breakdownLabel: settings.showCacheBreakdown ? formatBreakdown(agent.cumulative) : null,
    breakdownCells: buildBreakdownCells(agent.cumulative),
    sourceLabel: formatSourceLabel(agent.source),
  };
}

export function buildOverlayViewModel(
  snapshot: ThreadSnapshot | null,
  settings: OverlaySettings,
  nowMs: number = Date.now(),
): OverlayViewModel {
  if (!snapshot) {
    return {
      hasThread: false,
      title: "No active thread",
      provider: "",
      totalTokensLabel: "—",
      leadContextLabel: "—",
      leadContextDetail: "Open a thread to inspect live usage",
      leadContextPercent: null,
      leadAutoCompactNote: null,
      leadSeverity: "unknown",
      activeAgentCount: 0,
      activeSubagentCount: 0,
      totalAgentCount: 0,
      agentsBadge: "idle",
      smartCache: null,
      parent: null,
      subagents: [],
      runningSubagents: [],
      completedSubagents: [],
    };
  }

  const parentRow = buildAgentRow(snapshot.parent, settings);
  const subagentRows = snapshot.subagents
    .map((sub) => buildAgentRow(sub, settings))
    .sort((a, b) => Number(b.isActive) - Number(a.isActive));

  const runningSubagents = subagentRows.filter((s) => s.isActive);
  const completedSubagents = subagentRows.filter((s) => !s.isActive);

  const agentsBadge =
    snapshot.activeAgentCount > 0
      ? `${snapshot.activeAgentCount} active · ${snapshot.totalAgentCount}`
      : snapshot.totalAgentCount === 1
        ? "1 agent"
        : `${snapshot.totalAgentCount} agents`;

  return {
    hasThread: true,
    title: snapshot.title,
    provider: snapshot.provider,
    totalTokensLabel: snapshot.totals ? formatTokens(snapshot.totals.totalTokens) : "—",
    leadContextLabel: parentRow.contextLabel,
    leadContextDetail: parentRow.contextDetail,
    leadContextPercent: parentRow.contextPercent,
    leadAutoCompactNote: parentRow.autoCompactNote,
    leadSeverity: parentRow.severity,
    activeAgentCount: snapshot.activeAgentCount,
    activeSubagentCount: runningSubagents.length,
    totalAgentCount: snapshot.totalAgentCount,
    agentsBadge,
    smartCache: buildSmartCacheViewModel(snapshot.smartCache, nowMs),
    parent: parentRow,
    subagents: subagentRows,
    runningSubagents,
    completedSubagents,
  };
}
