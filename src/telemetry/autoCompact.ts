import fs from "node:fs";

import type { AutoCompactSource, ContextOccupancy } from "./types.js";

const CLAUDE_STANDARD_WINDOW = 200_000;

export interface AutoCompactDetection {
  readonly autoCompactTokens: number | null;
  readonly source: AutoCompactSource;
}

export interface AutoCompactLookupOptions {
  readonly claudeSettingsPath?: string;
  readonly codexConfigPath?: string;
  readonly env?: NodeJS.ProcessEnv;
}

function toPositiveInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.trunc(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function readJsonFile(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function parseCodexAutoCompactLimit(tomlContent: string): number | null {
  for (const rawLine of tomlContent.split(/\r?\n/)) {
    const stripped = rawLine.replace(/#.*$/, "").trim();
    if (!stripped) continue;
    const match = /^model_auto_compact_token_limit\s*=\s*(\d+)\s*$/.exec(stripped);
    if (match?.[1]) {
      return toPositiveInt(match[1]);
    }
  }
  return null;
}

function detectClaudeAutoCompact(
  rawMaxTokens: number | null,
  options: AutoCompactLookupOptions,
): AutoCompactDetection {
  const env = options.env ?? process.env;
  const settings = options.claudeSettingsPath ? readJsonFile(options.claudeSettingsPath) : null;
  const settingsEnv =
    settings && settings["env"] && typeof settings["env"] === "object"
      ? (settings["env"] as Record<string, unknown>)
      : null;

  const disable1m =
    env["CLAUDE_CODE_DISABLE_1M_CONTEXT"] === "1" ||
    settingsEnv?.["CLAUDE_CODE_DISABLE_1M_CONTEXT"] === "1";

  let effectiveCap = rawMaxTokens;
  let source: AutoCompactSource = "catalog";

  if (disable1m && (effectiveCap === null || effectiveCap > CLAUDE_STANDARD_WINDOW)) {
    effectiveCap = CLAUDE_STANDARD_WINDOW;
    source = "claude_env";
  }

  const configuredWindow = toPositiveInt(settings?.["autoCompactWindow"]);
  if (configuredWindow !== null && (effectiveCap === null || configuredWindow < effectiveCap)) {
    effectiveCap = configuredWindow;
    source = "claude_settings";
  }

  const pctRaw =
    env["CLAUDE_AUTOCOMPACT_PCT_OVERRIDE"] ??
    (typeof settingsEnv?.["CLAUDE_AUTOCOMPACT_PCT_OVERRIDE"] === "string" ||
    typeof settingsEnv?.["CLAUDE_AUTOCOMPACT_PCT_OVERRIDE"] === "number"
      ? String(settingsEnv["CLAUDE_AUTOCOMPACT_PCT_OVERRIDE"])
      : undefined);
  const pct = toPositiveInt(pctRaw);
  if (pct !== null && pct > 0 && pct < 100 && effectiveCap !== null) {
    const scaled = Math.trunc((effectiveCap * pct) / 100);
    if (scaled > 0 && scaled < effectiveCap) {
      effectiveCap = scaled;
      source = "claude_env";
    }
  }

  if (source === "catalog") {
    return { autoCompactTokens: null, source: "catalog" };
  }
  return { autoCompactTokens: effectiveCap, source };
}

function detectCodexAutoCompact(
  rawMaxTokens: number | null,
  options: AutoCompactLookupOptions,
): AutoCompactDetection {
  if (!options.codexConfigPath) {
    return { autoCompactTokens: null, source: "catalog" };
  }
  try {
    if (!fs.existsSync(options.codexConfigPath)) {
      return { autoCompactTokens: null, source: "catalog" };
    }
    const content = fs.readFileSync(options.codexConfigPath, "utf8");
    const limit = parseCodexAutoCompactLimit(content);
    if (limit !== null && (rawMaxTokens === null || limit < rawMaxTokens)) {
      return { autoCompactTokens: limit, source: "codex_config" };
    }
  } catch {
    // Ignore unreadable config.
  }
  return { autoCompactTokens: null, source: "catalog" };
}

export function detectAutoCompactLimit(
  provider: string,
  rawMaxTokens: number | null,
  options: AutoCompactLookupOptions = {},
): AutoCompactDetection {
  const normalized = provider.toLowerCase();
  if (normalized === "claudeagent" || normalized === "claude") {
    return detectClaudeAutoCompact(rawMaxTokens, options);
  }
  if (normalized === "codex") {
    return detectCodexAutoCompact(rawMaxTokens, options);
  }
  return { autoCompactTokens: null, source: "catalog" };
}

export function applyAutoCompactToContext(
  context: ContextOccupancy | null,
  detection: AutoCompactDetection,
): ContextOccupancy | null {
  if (!context) return null;
  const rawMax = context.rawMaxTokens ?? context.maxTokens;
  const limit = detection.autoCompactTokens;

  if (limit === null || (rawMax !== null && limit >= rawMax)) {
    return context;
  }

  return {
    usedTokens: context.usedTokens,
    maxTokens: limit,
    rawMaxTokens: rawMax,
    autoCompactTokens: limit,
    autoCompactSource: detection.source,
    ratio: Math.min(context.usedTokens / limit, 1),
  };
}
