import type { OverlaySettings } from "../shared/contract.js";
import { formatRatio, formatTokens } from "../telemetry/math.js";
import type { AgentMetrics, ContextOccupancy, CumulativeUsage, ThreadSnapshot } from "../telemetry/types.js";

export type ContextSeverity = "normal" | "warn" | "critical" | "unknown";

export interface AgentRowViewModel {
  readonly id: string;
  readonly role: "parent" | "subagent";
  readonly title: string;
  readonly model: string;
  readonly status: string;
  readonly isActive: boolean;
  readonly contextLabel: string;
  readonly contextDetail: string;
  readonly contextPercent: number | null;
  readonly severity: ContextSeverity;
  readonly cumulativeLabel: string;
  readonly breakdownLabel: string | null;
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
  readonly leadSeverity: ContextSeverity;
  readonly activeAgentCount: number;
  readonly totalAgentCount: number;
  readonly agentsBadge: string;
  readonly parent: AgentRowViewModel | null;
  readonly subagents: readonly AgentRowViewModel[];
}

const ACTIVE_STATUSES = new Set(["running", "starting", "queued", "preparing", "waiting"]);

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
} {
  if (!context) {
    return { label: "—", detail: "Unavailable", percent: null };
  }
  const used = formatTokens(context.usedTokens);
  if (context.maxTokens === null || context.ratio === null) {
    return { label: used, detail: `${used} / ?`, percent: null };
  }
  const pct = Math.min(100, Math.max(0, Math.round(context.ratio * 1000) / 10));
  return {
    label: formatRatio(context.ratio),
    detail: `${used} / ${formatTokens(context.maxTokens)}`,
    percent: pct,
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

function formatSourceLabel(source: AgentMetrics["source"]): string {
  switch (source) {
    case "sqlite_turns":
      return "SQLite";
    case "claude_transcript":
      return "Transcript";
    case "unavailable":
      return "No data";
  }
}

function buildAgentRow(agent: AgentMetrics, settings: OverlaySettings): AgentRowViewModel {
  const ctx = formatContextSummary(agent.context);
  return {
    id: agent.id,
    role: agent.role,
    title: agent.title,
    model: agent.model ?? "unknown model",
    status: agent.status,
    isActive: ACTIVE_STATUSES.has(agent.status),
    contextLabel: ctx.label,
    contextDetail: ctx.detail,
    contextPercent: ctx.percent,
    severity: getContextSeverity(agent.context, settings),
    cumulativeLabel: agent.cumulative ? formatTokens(agent.cumulative.totalTokens) : "—",
    breakdownLabel: settings.showCacheBreakdown ? formatBreakdown(agent.cumulative) : null,
    sourceLabel: formatSourceLabel(agent.source),
  };
}

export function buildOverlayViewModel(
  snapshot: ThreadSnapshot | null,
  settings: OverlaySettings,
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
      leadSeverity: "unknown",
      activeAgentCount: 0,
      totalAgentCount: 0,
      agentsBadge: "idle",
      parent: null,
      subagents: [],
    };
  }

  const parentRow = buildAgentRow(snapshot.parent, settings);
  const subagentRows = snapshot.subagents
    .map((sub) => buildAgentRow(sub, settings))
    .sort((a, b) => Number(b.isActive) - Number(a.isActive));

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
    leadSeverity: parentRow.severity,
    activeAgentCount: snapshot.activeAgentCount,
    totalAgentCount: snapshot.totalAgentCount,
    agentsBadge,
    parent: parentRow,
    subagents: subagentRows,
  };
}
