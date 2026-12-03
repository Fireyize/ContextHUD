import os from "node:os";
import path from "node:path";

export function resolveContextHudHome(env: NodeJS.ProcessEnv = process.env): string {
  const custom = env["CONTEXTHUD_HOME"]?.trim();
  if (custom) return custom;
  const t3Home = env["T3_HOME"]?.trim() || path.join(os.homedir(), ".t3");
  return path.join(t3Home, "contexthud");
}

export function resolveRuntimeDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveContextHudHome(env), "runtime");
}

export function resolveSettingsPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveContextHudHome(env), "settings.json");
}

export function resolveReceiptPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveContextHudHome(env), "install-receipt.json");
}

export function resolveDisabledFlagPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveContextHudHome(env), "disabled");
}

export function resolveRuntimeLogPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveContextHudHome(env), "runtime.log");
}

export function resolveBackupsDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveContextHudHome(env), "backups");
}

export function resolveInstalledCliPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveContextHudHome(env), "contexthud.mjs");
}

export function resolvePendingJobPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveContextHudHome(env), "pending-install.json");
}
