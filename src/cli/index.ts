#!/usr/bin/env node
import {
  disableT3Tokens,
  enableT3Tokens,
  getInstallStatus,
  InstallError,
  installT3Tokens,
  rollbackT3Tokens,
  runDoctor,
  uninstallT3Tokens,
} from "../installer/index.js";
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

function getFlagValue(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function printHelp(): void {
  console.log(`T3Tokens — Live context occupancy and cumulative token usage for T3 Code

Usage:
  t3tokens inspect [--subagents] [--thread <id>] [--limit <n>] [--json]
  t3tokens install [--app-dir <path>] [--json]
  t3tokens update [--app-dir <path>] [--json]
  t3tokens status [--app-dir <path>] [--json]
  t3tokens doctor [--app-dir <path>] [--json]
  t3tokens disable
  t3tokens enable
  t3tokens rollback [--app-dir <path>]
  t3tokens uninstall [--app-dir <path>]`);
}

function runInspect(args: readonly string[], asJson: boolean): void {
  const monitor = new TelemetryMonitor();
  const threadId = getFlagValue(args, "--thread");
  const onlySubagents = args.includes("--subagents");
  const limit = parsePositiveInt(getFlagValue(args, "--limit"), 5);

  let snapshots: readonly ThreadSnapshot[];
  if (threadId) {
    const single = monitor.getThreadSnapshot(threadId);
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

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0] ?? "help";
  const asJson = args.includes("--json");
  const appDir = getFlagValue(args, "--app-dir");
  const lifecycleOpts = appDir ? { appDir } : {};

  if (command === "help" || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  if (command === "inspect") {
    runInspect(args, asJson);
    return;
  }

  try {
    if (command === "install" || command === "update") {
      const result = installT3Tokens({
        ...lifecycleOpts,
        preserveDisabled: command === "update",
      });
      if (asJson) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(
          `T3Tokens ${result.action} for T3 Code ${result.t3Version ?? "unknown"} (${result.resourcesDir}).`,
        );
        console.log(`Runtime staged at ${result.runtimeDir}. Restart T3 Code to load the overlay.`);
      }
      return;
    }

    if (command === "status") {
      const status = getInstallStatus(lifecycleOpts);
      if (asJson) {
        console.log(JSON.stringify(status, null, 2));
      } else {
        console.log(`State:       ${status.state}`);
        console.log(`T3 Code:     ${status.t3Version ?? "not detected"} (${status.resourcesDir ?? "—"})`);
        console.log(`T3Tokens:    ${status.installedVersion ?? "not installed"}`);
        console.log(`Shim:        ${status.shimInstalled ? "active" : "not installed"} | Backup: ${status.backupPresent ? "present" : "absent"}`);
        console.log(`Runtime:     ${status.runtimeReady ? "ready" : "missing"} | Safe-mode disabled: ${status.disabled ? "yes" : "no"}`);
        console.log(`SQLite DB:   ${status.sqliteExists ? "found" : "missing"}`);
      }
      return;
    }

    if (command === "doctor") {
      const report = await runDoctor(lifecycleOpts);
      if (asJson) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        for (const check of report.checks) {
          const tag = check.status === "ok" ? "[OK]  " : check.status === "warn" ? "[WARN]" : "[FAIL]";
          console.log(`${tag} ${check.name}: ${check.detail}`);
          if (check.hint) console.log(`       Hint: ${check.hint}`);
        }
      }
      if (!report.ok) process.exitCode = 1;
      return;
    }

    if (command === "disable") {
      const flagPath = disableT3Tokens();
      console.log(`T3Tokens disabled (safe-mode flag created at ${flagPath}). Restart T3 Code to apply.`);
      return;
    }

    if (command === "enable") {
      enableT3Tokens();
      console.log("T3Tokens re-enabled. Restart T3 Code to apply.");
      return;
    }

    if (command === "rollback") {
      const res = rollbackT3Tokens(lifecycleOpts);
      console.log(`Restored stock app.asar in ${res.resourcesDir}.`);
      return;
    }

    if (command === "uninstall") {
      const res = uninstallT3Tokens(lifecycleOpts);
      console.log(`Uninstalled T3Tokens and restored stock app.asar in ${res.resourcesDir}.`);
      return;
    }

    console.error(`Unknown command: ${command}`);
    printHelp();
    process.exitCode = 1;
  } catch (error) {
    if (error instanceof InstallError) {
      console.error(`[${error.code}] ${error.message}`);
    } else {
      console.error(error instanceof Error ? error.message : String(error));
    }
    process.exitCode = 1;
  }
}

void main();
