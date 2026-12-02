import os from "node:os";
import path from "node:path";

export function resolveT3UserdataDir(env: NodeJS.ProcessEnv = process.env): string {
  const t3Home = env["T3_HOME"]?.trim();
  if (t3Home) return path.join(t3Home, "userdata");
  return path.join(os.homedir(), ".t3", "userdata");
}

export function resolveT3SqlitePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveT3UserdataDir(env), "statev2.sqlite");
}

export function resolveClaudeProjectsDir(env: NodeJS.ProcessEnv = process.env): string {
  const claudeDir = env["CLAUDE_CONFIG_DIR"]?.trim();
  if (claudeDir) return path.join(claudeDir, "projects");
  return path.join(os.homedir(), ".claude", "projects");
}
