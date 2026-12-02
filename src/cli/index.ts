#!/usr/bin/env node
import {
  formatRatio,
  formatTokens,
  TelemetryMonitor,
  type AgentMetrics,
  type ThreadSnapshot,
} from "../telemetry/index.js";

function formatContext(agent: AgentMetrics): string {
  if (!agent.context) return "—";
  const used = formatTokens(agent.context.usedTokens);
  if (agent.context.maxTokens === null) return used;
  return `${formatRatio(agent.context.ratio)} (${used}/${formatTokens(agent.context.maxTokens)})`;
}

function formatCumulative(agent: AgentMetrics): string {
  if (!agent.cumulative) return "unavailable";
  return `${formatTokens(agent.cumulative.totalTokens)} (in ${formatTokens(agent.cumulative.inputTokens)}, out ${formatTokens(agent.cumulative.outputTokens)})`;
}

function printSnapshot(snapshot: ThreadSnapshot): void {
  const totalStr = snapshot.totals ? formatTokens(snapshot.totals.totalTokens) : "unavailable";
  console.log(`\n${snapshot.title} [${snapshot.provider}]`);
  console.log(
    `  Total processed: ${totalStr} | Agents: ${snapshot.totalAgentCount} (${snapshot.activeAgentCount} active)`,
  );

  const agents = [snapshot.parent, ...snapshot.subagents];
  for (const agent of agents) {
    const tag = agent.role === "parent" ? "Lead" : "Sub ";
    const model = agent.model ?? "unknown model";
    console.log(
      `  [${tag}] ${agent.title} (${model}, ${agent.status}) | ctx ${formatContext(agent)} | cum ${formatCumulative(agent)} | src=${agent.source}`,
    );
  }
}

function parseLimit(args: readonly string[], fallback: number): number {
  const idx = args.indexOf("--limit");
  if (idx === -1) return fallback;
  const parsed = Number(args[idx + 1]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function main(): void {
  const args = process.argv.slice(2);
  const command = args[0] ?? "inspect";

  if (command !== "inspect") {
    console.error(`Unknown command: ${command}`);
    console.error("Usage: t3tokens inspect [--subagents] [--thread <id>] [--limit <n>] [--json]");
    process.exitCode = 1;
    return;
  }

  const monitor = new TelemetryMonitor();
  const threadIdx = args.indexOf("--thread");
  const asJson = args.includes("--json");
  const onlySubagents = args.includes("--subagents");
  const limit = parseLimit(args, 5);

  let snapshots: readonly ThreadSnapshot[];
  if (threadIdx !== -1 && args[threadIdx + 1]) {
    const single = monitor.getThreadSnapshot(args[threadIdx + 1]!);
    snapshots = single ? [single] : [];
  } else if (onlySubagents) {
    snapshots = monitor.listThreadsWithSubagents(limit);
  } else {
    snapshots = monitor.listRecentThreads(limit);
  }

  if (asJson) {
    console.log(JSON.stringify(snapshots, null, 2));
    return;
  }

  if (snapshots.length === 0) {
    console.log("No matching threads found.");
    return;
  }

  for (const snapshot of snapshots) {
    printSnapshot(snapshot);
  }
}

main();
