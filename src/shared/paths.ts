import os from "node:os";
import path from "node:path";

export function resolveT3TokensHome(env: NodeJS.ProcessEnv = process.env): string {
  const custom = env["T3TOKENS_HOME"]?.trim();
  if (custom) return custom;
  return path.join(os.homedir(), ".t3tokens");
}

export function resolveRuntimeDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveT3TokensHome(env), "runtime");
}

export function resolveSettingsPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveT3TokensHome(env), "settings.json");
}

export function resolveReceiptPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveT3TokensHome(env), "install-receipt.json");
}

export function resolveDisabledFlagPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveT3TokensHome(env), "disabled");
}

export function resolveRuntimeLogPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveT3TokensHome(env), "runtime.log");
}

export function resolveBackupsDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveT3TokensHome(env), "backups");
}
