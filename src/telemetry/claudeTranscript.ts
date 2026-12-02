import fs from "node:fs";
import path from "node:path";

import { buildContextOccupancy, fromClaudeMessageUsage, sumCumulative } from "./math.js";
import type { ContextOccupancy, CumulativeUsage } from "./types.js";

export interface ClaudeTranscriptMetrics {
  readonly model: string | null;
  readonly context: ContextOccupancy | null;
  readonly cumulative: CumulativeUsage | null;
}

const AGENT_FILE_RE = /^agent-([A-Za-z0-9_-]+)\.jsonl$/;

/**
 * Parses a Claude Code subagent JSONL transcript.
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

    const parsed = fromClaudeMessageUsage(usage as Record<string, unknown>);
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

  return { model: lastModel, context, cumulative };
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
 * Indexes `agent-<nativeId>.jsonl` files under `~/.claude/projects` on demand.
 * Refreshes once per lookup miss so newly spawned subagents are discovered live.
 */
export class ClaudeTranscriptIndex {
  private readonly projectsDir: string;
  private readonly filesByAgentId = new Map<string, string>();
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
        const match = AGENT_FILE_RE.exec(entry.name);
        if (match?.[1]) {
          this.filesByAgentId.set(match[1], fullPath);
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
