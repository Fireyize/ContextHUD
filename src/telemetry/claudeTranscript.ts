import fs from "node:fs";
import path from "node:path";

import { buildContextOccupancy, fromClaudeMessageUsage, sumCumulative } from "./math.js";
import type { ContextOccupancy, CumulativeUsage } from "./types.js";

export type ClaudeCacheTtl = "1h" | "5m" | null;

export interface ClaudeTranscriptMetrics {
  readonly model: string | null;
  readonly context: ContextOccupancy | null;
  readonly cumulative: CumulativeUsage | null;
  readonly cacheTtl: ClaudeCacheTtl;
}

const AGENT_FILE_RE = /^agent-([A-Za-z0-9_-]+)\.jsonl$/;
const SESSION_FILE_RE = /^([0-9a-f-]{8,})\.jsonl$/i;

export function extractClaudeCacheTtlFromUsage(usage: Record<string, unknown>): ClaudeCacheTtl {
  const cc = usage["cache_creation"];
  if (!cc || typeof cc !== "object" || Array.isArray(cc)) return null;
  const obj = cc as Record<string, unknown>;
  const h1 = typeof obj["ephemeral_1h_input_tokens"] === "number" ? obj["ephemeral_1h_input_tokens"] : 0;
  const m5 = typeof obj["ephemeral_5m_input_tokens"] === "number" ? obj["ephemeral_5m_input_tokens"] : 0;
  if (h1 > 0) return "1h";
  if (m5 > 0) return "5m";
  if ("ephemeral_1h_input_tokens" in obj || "ephemeral_5m_input_tokens" in obj) {
    // Both keys exist on Anthropic payloads; if both are 0 on a pure cache-read turn, keep looking.
    return null;
  }
  return null;
}

/**
 * Parses a Claude Code JSONL transcript.
 * Claude CLI emits one line per content block for the same assistant message, so
 * we keep the last usage record per `message.id` to avoid double-counting.
 */
export function parseClaudeTranscriptContent(
  content: string,
  maxContextTokens: number | null = null,
): ClaudeTranscriptMetrics {
  const byMessageId = new Map<
    string,
    { readonly cumulative: CumulativeUsage; readonly promptTokens: number }
  >();
  let anonymousIndex = 0;
  let lastModel: string | null = null;
  let lastPromptTokens: number | null = null;
  let lastCacheTtl: ClaudeCacheTtl = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.includes('"usage"')) continue;

    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    if (!entry || typeof entry !== "object") continue;
    const msg = (entry as Record<string, unknown>)["message"];
    if (!msg || typeof msg !== "object") continue;

    const msgObj = msg as Record<string, unknown>;
    const usage = msgObj["usage"];
    if (!usage || typeof usage !== "object") continue;

    const usageObj = usage as Record<string, unknown>;
    const ttl = extractClaudeCacheTtlFromUsage(usageObj);
    if (ttl) lastCacheTtl = ttl;

    const parsed = fromClaudeMessageUsage(usageObj);
    if (!parsed) continue;

    const model = msgObj["model"];
    if (typeof model === "string" && model.length > 0) {
      lastModel = model;
    }

    const msgId =
      typeof msgObj["id"] === "string" && msgObj["id"].length > 0
        ? msgObj["id"]
        : `anon:${anonymousIndex++}`;

    byMessageId.set(msgId, parsed);
    lastPromptTokens = parsed.promptTokens;
  }

  const cumulative = sumCumulative(Array.from(byMessageId.values(), (v) => v.cumulative));
  const context = buildContextOccupancy(lastPromptTokens, maxContextTokens);

  return { model: lastModel, context, cumulative, cacheTtl: lastCacheTtl };
}

export function readClaudeTranscriptFile(
  filePath: string,
  maxContextTokens: number | null = null,
): ClaudeTranscriptMetrics | null {
  try {
    const content = fs.readFileSync(filePath, "utf8");
    return parseClaudeTranscriptContent(content, maxContextTokens);
  } catch {
    return null;
  }
}

/**
 * Fast tail scan of a parent Claude session transcript to detect whether the
 * account is on 5-minute or 1-hour ephemeral prompt caching without reading whole multi-MB files.
 */
export function readClaudeSessionCacheTtl(filePath: string, maxTailBytes = 128 * 1024): ClaudeCacheTtl {
  let fd: number | null = null;
  try {
    const stat = fs.statSync(filePath);
    const start = Math.max(0, stat.size - maxTailBytes);
    const len = stat.size - start;
    if (len <= 0) return null;

    fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    const text = buf.toString("utf8");

    const lines = text.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]?.trim();
      if (!line || !line.includes('"cache_creation"')) continue;
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (!entry || typeof entry !== "object") continue;
      const msg = (entry as Record<string, unknown>)["message"];
      if (!msg || typeof msg !== "object") continue;
      const usage = (msg as Record<string, unknown>)["usage"];
      if (!usage || typeof usage !== "object") continue;
      const ttl = extractClaudeCacheTtlFromUsage(usage as Record<string, unknown>);
      if (ttl) return ttl;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Indexes `agent-<nativeId>.jsonl` and `<sessionId>.jsonl` files under `~/.claude/projects`.
 * Refreshes once per lookup miss so newly spawned subagents and sessions are discovered live.
 */
export class ClaudeTranscriptIndex {
  private readonly projectsDir: string;
  private readonly filesByAgentId = new Map<string, string>();
  private readonly filesBySessionId = new Map<string, string>();
  private scannedOnce = false;

  constructor(projectsDir: string) {
    this.projectsDir = projectsDir;
  }

  findByAgentId(agentId: string): string | null {
    const cached = this.filesByAgentId.get(agentId);
    if (cached && fs.existsSync(cached)) return cached;

    this.scan();
    return this.filesByAgentId.get(agentId) ?? null;
  }

  findBySessionId(sessionId: string): string | null {
    const cached = this.filesBySessionId.get(sessionId);
    if (cached && fs.existsSync(cached)) return cached;

    this.scan();
    return this.filesBySessionId.get(sessionId) ?? null;
  }

  private scan(): void {
    if (!fs.existsSync(this.projectsDir)) {
      this.scannedOnce = true;
      return;
    }

    const stack: string[] = [this.projectsDir];
    while (stack.length > 0) {
      const dir = stack.pop()!;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          stack.push(fullPath);
          continue;
        }
        if (!entry.isFile()) continue;
        const agentMatch = AGENT_FILE_RE.exec(entry.name);
        if (agentMatch?.[1]) {
          this.filesByAgentId.set(agentMatch[1], fullPath);
          continue;
        }
        const sessionMatch = SESSION_FILE_RE.exec(entry.name);
        if (sessionMatch?.[1]) {
          this.filesBySessionId.set(sessionMatch[1], fullPath);
        }
      }
    }
    this.scannedOnce = true;
  }

  get indexedCount(): number {
    if (!this.scannedOnce) this.scan();
    return this.filesByAgentId.size;
  }
}
