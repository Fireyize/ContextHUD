#!/usr/bin/env node
import {
  disableContextHud,
  enableContextHud,
  getInstallStatus,
  InstallError,
  installContextHud,
  rollbackContextHud,
  runDoctor,
  uninstallContextHud,
} from "../installer/index.js";
import {
  formatRatio,
  formatTokens,
  TelemetryMonitor,
  type AgentMetrics,
  type ThreadSnapshot,
} from "../telemetry/index.js";
import { checkForUpdate, downloadAndStageUpdate } from "../updater/index.js";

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
  console.log(`ContextHUD — Live context occupancy and cumulative token usage for T3 Code

Usage:
  contexthud inspect [--subagents] [--thread <id>] [--limit <n>] [--json]
  contexthud install [--app-dir <path>] [--no-defer] [--no-relaunch] [--json]
  contexthud update [--remote] [--app-dir <path>] [--no-defer] [--no-relaunch] [--json]
  contexthud check-update [--json]
  contexthud status [--app-dir <path>] [--json]
  contexthud doctor [--app-dir <path>] [--json]
  contexthud disable
  contexthud enable
  contexthud rollback [--app-dir <path>]
  contexthud uninstall [--app-dir <path>]`);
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
    if (command === "check-update") {
      const { status } = await checkForUpdate();
      if (asJson) {
        console.log(JSON.stringify(status, null, 2));
      } else if (status.phase === "available") {
        console.log(
          `Update available: v${status.currentVersion} -> v${status.latestVersion} (${status.releaseUrl ?? ""})`,
        );
        console.log("Run `contexthud update --remote` or click Update inside T3 Code settings.");
      } else if (status.phase === "up_to_date") {
        console.log(`ContextHUD v${status.currentVersion} is up to date.`);
      } else if (status.phase === "shim_required") {
        console.log(status.error ?? `Update v${status.latestVersion} requires re-running install.`);
      } else {
        console.error(`Update check failed: ${status.error ?? "unknown error"}`);
        process.exitCode = 1;
      }
      return;
    }

    if (command === "update" && args.includes("--remote")) {
      const checked = await checkForUpdate();
      if (checked.status.phase === "up_to_date") {
        if (asJson) {
          console.log(JSON.stringify(checked.status, null, 2));
        } else {
          console.log(`ContextHUD v${checked.status.currentVersion} is already up to date.`);
        }
        return;
      }
      if (checked.status.phase !== "available" || !checked.manifest) {
        if (asJson) {
          console.log(JSON.stringify(checked.status, null, 2));
        } else {
          console.error(checked.status.error ?? `Cannot update (state: ${checked.status.phase}).`);
        }
        process.exitCode = 1;
        return;
      }
      const staged = await downloadAndStageUpdate(checked.manifest);
      if (asJson) {
        console.log(JSON.stringify(staged, null, 2));
      } else {
        console.log(`Verified and staged ContextHUD v${staged.version} into ${staged.runtimeDir}.`);
        console.log("Restart T3 Code to load the updated overlay.");
      }
      return;
    }

    if (command === "install" || command === "update") {
      const result = installContextHud({
        ...lifecycleOpts,
        preserveDisabled: command === "update",
        deferIfLocked: !args.includes("--no-defer"),
        relaunchOnDeferred: !args.includes("--no-relaunch"),
      });
      if (asJson) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.action === "deferred") {
        console.log(
          `ContextHUD staged for T3 Code ${result.t3Version ?? "unknown"} (${result.resourcesDir}).`,
        );
        console.log(
          result.deferredRelaunchExe
            ? "Close T3 Code now — ContextHUD will finish installing and reopen T3 Code automatically."
            : "Close T3 Code now — ContextHUD will finish installing automatically once T3 Code exits.",
        );
      } else {
        console.log(
          `ContextHUD ${result.action} for T3 Code ${result.t3Version ?? "unknown"} (${result.resourcesDir}).`,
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
        console.log(`ContextHUD:  ${status.installedVersion ?? "not installed"}`);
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
      const flagPath = disableContextHud();
      console.log(`ContextHUD disabled (safe-mode flag created at ${flagPath}). Restart T3 Code to apply.`);
      return;
    }

    if (command === "enable") {
      enableContextHud();
      console.log("ContextHUD re-enabled. Restart T3 Code to apply.");
      return;
    }

    if (command === "rollback") {
      const res = rollbackContextHud(lifecycleOpts);
      console.log(`Restored stock app.asar in ${res.resourcesDir}.`);
      return;
    }

    if (command === "uninstall") {
      const res = uninstallContextHud(lifecycleOpts);
      console.log(`Uninstalled ContextHUD and restored stock app.asar in ${res.resourcesDir}.`);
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
