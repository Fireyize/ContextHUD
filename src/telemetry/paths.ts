import fs from "node:fs";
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

export function resolveClaudeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const claudeDir = env["CLAUDE_CONFIG_DIR"]?.trim();
  if (claudeDir) return claudeDir;
  return path.join(os.homedir(), ".claude");
}

export function resolveClaudeProjectsDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveClaudeConfigDir(env), "projects");
}

export function resolveClaudeSettingsPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveClaudeConfigDir(env), "settings.json");
}

export function resolveCodexConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const codexHome = env["CODEX_HOME"]?.trim();
  if (codexHome) return path.join(codexHome, "config.toml");
  return path.join(os.homedir(), ".codex", "config.toml");
}

/** Discovers Antigravity `brain/` directories under T3 userdata (plus optional env override). */
export function resolveAntigravityBrainDirs(env: NodeJS.ProcessEnv = process.env): readonly string[] {
  const dirs: string[] = [];
  const explicit = env["CONTEXTHUD_ANTIGRAVITY_BRAIN_DIR"]?.trim();
  if (explicit && fs.existsSync(explicit)) {
    dirs.push(explicit);
  }

  const providersRoot = path.join(resolveT3UserdataDir(env), "providers", "antigravity");
  try {
    if (fs.existsSync(providersRoot)) {
      for (const entry of fs.readdirSync(providersRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const brainDir = path.join(providersRoot, entry.name, "antigravity-acp", "brain");
        if (fs.existsSync(brainDir)) {
          dirs.push(brainDir);
        }
      }
    }
  } catch {
    // Best-effort discovery only.
  }

  return dirs;
}
