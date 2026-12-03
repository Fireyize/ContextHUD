import fs from "node:fs";
import path from "node:path";

import { buildContextOccupancy, sumCumulative } from "./math.js";
import type { ContextOccupancy, CumulativeUsage } from "./types.js";

export interface AntigravityTranscriptMetrics {
  readonly model: string | null;
  readonly context: ContextOccupancy | null;
  readonly cumulative: CumulativeUsage | null;
  readonly startedAt: string | null;
  readonly updatedAt: string | null;
}

export interface AntigravityChildRef {
  readonly conversationId: string;
  readonly title: string;
  readonly status: string;
  readonly startedAt: string | null;
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function toNonNegInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : 0;
}

function parseStepUsage(entry: Record<string, unknown>): {
  readonly cumulative: CumulativeUsage;
  readonly promptTokens: number;
} | null {
  const uncachedInputTokens = toNonNegInt(entry["input_tokens"]);
  const cachedInputTokens = toNonNegInt(entry["cache_read_tokens"]);
  const cacheCreationTokens = toNonNegInt(entry["cache_creation_tokens"]);
  const outputTokens = toNonNegInt(entry["output_tokens"]);
  const reasoningTokens = toNonNegInt(entry["thinking_tokens"] ?? entry["reasoning_tokens"]);

  const inputTokens = uncachedInputTokens + cachedInputTokens + cacheCreationTokens;
  const totalTokens = inputTokens + outputTokens;
  if (totalTokens === 0) return null;

  return {
    promptTokens: inputTokens,
    cumulative: {
      totalTokens,
      inputTokens,
      uncachedInputTokens,
      cachedInputTokens,
      cacheCreationTokens,
      outputTokens,
      reasoningTokens,
      requestCount: 1,
    },
  };
}

/**
 * Parses an Antigravity `transcript_full.jsonl` file.
 * Deduplicates by `step_index` so partial updates never double-count.
 */
export function parseAntigravityTranscriptContent(
  content: string,
  maxContextTokens: number | null = null,
): AntigravityTranscriptMetrics {
  const byStep = new Map<
    string,
    { readonly cumulative: CumulativeUsage; readonly promptTokens: number }
  >();
  let anonIdx = 0;
  let lastModel: string | null = null;
  let lastPromptTokens: number | null = null;
  let startedAt: string | null = null;
  let updatedAt: string | null = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.includes("input_tokens")) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const entry = parsed as Record<string, unknown>;
    const usage = parseStepUsage(entry);
    if (!usage) continue;

    if (typeof entry["model"] === "string" && entry["model"].length > 0) {
      lastModel = entry["model"];
    }
    if (typeof entry["created_at"] === "string" && entry["created_at"].length > 0) {
      if (!startedAt) startedAt = entry["created_at"];
      updatedAt = entry["created_at"];
    }

    const stepKey =
      typeof entry["step_index"] === "number" ? `step:${entry["step_index"]}` : `anon:${anonIdx++}`;
    byStep.set(stepKey, usage);
    lastPromptTokens = usage.promptTokens;
  }

  const cumulative = sumCumulative(Array.from(byStep.values(), (v) => v.cumulative));
  const context = buildContextOccupancy(lastPromptTokens, maxContextTokens);
  return { model: lastModel, context, cumulative, startedAt, updatedAt };
}

/**
 * Extracts child subagent conversation references from a parent Antigravity
 * `transcript_full.jsonl` (`INVOKE_SUBAGENT` steps or tool call/result records).
 */
export function extractAntigravityChildRefs(
  content: string,
  parentConversationId?: string,
): readonly AntigravityChildRef[] {
  const refs = new Map<string, AntigravityChildRef>();

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (!line.includes("INVOKE_SUBAGENT") && !line.includes("invoke_subagent")) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const entry = parsed as Record<string, unknown>;
    if (entry["type"] === "USER_INPUT") continue;

    const candidates = new Set<string>();
    for (const key of ["child_conversation_id", "childConversationId", "conversation_id", "conversationId"]) {
      const val = entry[key];
      if (typeof val === "string" && val.length > 0) candidates.add(val);
    }

    if (candidates.size === 0) {
      const serialized = JSON.stringify(entry);
      const matches = serialized.match(UUID_RE) ?? [];
      for (const id of matches) {
        candidates.add(id.toLowerCase());
      }
    }

    const title =
      (typeof entry["role"] === "string" && entry["role"].trim()) ||
      (typeof entry["title"] === "string" && entry["title"].trim()) ||
      "Antigravity subagent";
    const rawStatus = typeof entry["status"] === "string" ? entry["status"].toLowerCase() : "completed";
    const status =
      rawStatus === "done" || rawStatus === "completed"
        ? "completed"
        : rawStatus === "running" || rawStatus === "pending"
          ? "running"
          : rawStatus;
    const startedAt = typeof entry["created_at"] === "string" ? entry["created_at"] : null;

    for (const id of candidates) {
      if (parentConversationId && id.toLowerCase() === parentConversationId.toLowerCase()) {
        continue;
      }
      if (!refs.has(id)) {
        refs.set(id, { conversationId: id, title, status, startedAt });
      }
    }
  }

  return Array.from(refs.values());
}

export function readAntigravityTranscriptFile(
  filePath: string,
  maxContextTokens: number | null = null,
): AntigravityTranscriptMetrics | null {
  try {
    const content = fs.readFileSync(filePath, "utf8");
    return parseAntigravityTranscriptContent(content, maxContextTokens);
  } catch {
    return null;
  }
}

export class AntigravityTranscriptIndex {
  private readonly brainDirs: readonly string[];

  constructor(brainDirs: readonly string[]) {
    this.brainDirs = brainDirs;
  }

  findTranscript(conversationId: string): string | null {
    if (!conversationId) return null;
    for (const brainDir of this.brainDirs) {
      const candidate = path.join(
        brainDir,
        conversationId,
        ".system_generated",
        "logs",
        "transcript_full.jsonl",
      );
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  findChildRefs(parentConversationId: string): readonly AntigravityChildRef[] {
    const parentFile = this.findTranscript(parentConversationId);
    if (!parentFile) return [];
    try {
      const content = fs.readFileSync(parentFile, "utf8");
      return extractAntigravityChildRefs(content, parentConversationId).filter(
        (ref) => this.findTranscript(ref.conversationId) !== null,
      );
    } catch {
      return [];
    }
  }
}
