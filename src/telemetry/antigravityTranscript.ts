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
  readonly initialPrompt: string | null;
}

export interface AntigravityChildRef {
  readonly conversationId: string;
  readonly title: string;
  readonly prompt: string | null;
  readonly status: string;
  readonly startedAt: string | null;
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const CREATED_SUBAGENT_ID_RE =
  /"conversationId"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/i;
const SENDER_ID_RE = /\bsender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i;
const SYSTEM_MESSAGE_CONTENT_RE =
  /\[Message\][^\n]*?\bcontent=([\s\S]*?)(?:\r?\n<\/SYSTEM_MESSAGE>|$)/;

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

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
  let initialPrompt: string | null = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const wantsPrompt = initialPrompt === null && line.includes("SYSTEM_MESSAGE");
    const hasTokens = line.includes("input_tokens");
    if (!wantsPrompt && !hasTokens) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const entry = parsed as Record<string, unknown>;

    if (wantsPrompt && entry["type"] === "SYSTEM_MESSAGE" && typeof entry["content"] === "string") {
      const match = SYSTEM_MESSAGE_CONTENT_RE.exec(entry["content"]);
      if (match?.[1]) {
        initialPrompt = asNonEmptyString(match[1]);
      }
      if (!hasTokens) continue;
    }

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
  return { model: lastModel, context, cumulative, startedAt, updatedAt, initialPrompt };
}

/**
 * Extracts child subagent conversation references from a parent Antigravity
 * `transcript_full.jsonl` (`PLANNER_RESPONSE` + `GENERIC` creation records,
 * as well as legacy `INVOKE_SUBAGENT` steps).
 */
export function extractAntigravityChildRefs(
  content: string,
  parentConversationId?: string,
): readonly AntigravityChildRef[] {
  const refs = new Map<string, AntigravityChildRef>();
  const pendingInvocations: { readonly title: string; readonly prompt: string | null }[] = [];
  const seenInvokeSteps = new Set<number>();
  const createdRefIds = new Set<string>();
  const completedSenders = new Set<string>();
  const normalizedParentId = parentConversationId?.toLowerCase();

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const hasInvoke = line.includes("INVOKE_SUBAGENT") || line.includes("invoke_subagent");
    const hasCreated = line.includes("Created the following subagent");
    const hasSystemSender = line.includes("SYSTEM_MESSAGE") && line.includes("sender=");
    if (!hasInvoke && !hasCreated && !hasSystemSender) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const entry = parsed as Record<string, unknown>;
    const entryType = entry["type"];
    if (entryType === "USER_INPUT") continue;

    if (entryType === "SYSTEM_MESSAGE") {
      if (typeof entry["content"] === "string") {
        const senderMatch = SENDER_ID_RE.exec(entry["content"]);
        if (senderMatch?.[1]) {
          completedSenders.add(senderMatch[1].toLowerCase());
        }
      }
      continue;
    }

    if (entryType === "PLANNER_RESPONSE") {
      const toolCalls = entry["tool_calls"];
      if (!Array.isArray(toolCalls)) continue;
      const stepIndex = typeof entry["step_index"] === "number" ? entry["step_index"] : null;
      if (stepIndex !== null && seenInvokeSteps.has(stepIndex)) continue;

      let added = false;
      for (const call of toolCalls) {
        if (!call || typeof call !== "object" || Array.isArray(call)) continue;
        const rec = call as Record<string, unknown>;
        if (rec["name"] !== "invoke_subagent") continue;
        const args =
          rec["args"] && typeof rec["args"] === "object" && !Array.isArray(rec["args"])
            ? (rec["args"] as Record<string, unknown>)
            : null;
        const title =
          asNonEmptyString(args?.["Role"]) ??
          asNonEmptyString(args?.["role"]) ??
          asNonEmptyString(args?.["TypeName"]) ??
          "Antigravity subagent";
        const prompt = asNonEmptyString(args?.["Prompt"]) ?? asNonEmptyString(args?.["prompt"]);
        pendingInvocations.push({ title, prompt });
        added = true;
      }
      if (added && stepIndex !== null) {
        seenInvokeSteps.add(stepIndex);
      }
      continue;
    }

    if (hasCreated && typeof entry["content"] === "string") {
      const idMatch = CREATED_SUBAGENT_ID_RE.exec(entry["content"]);
      if (idMatch?.[1]) {
        const id = idMatch[1].toLowerCase();
        if (normalizedParentId && id === normalizedParentId) continue;
        const invocation = pendingInvocations.shift();
        if (!refs.has(id)) {
          refs.set(id, {
            conversationId: id,
            title: invocation?.title ?? "Antigravity subagent",
            prompt: invocation?.prompt ?? null,
            status: "running",
            startedAt: typeof entry["created_at"] === "string" ? entry["created_at"] : null,
          });
          createdRefIds.add(id);
        }
        continue;
      }
    }

    if (!hasInvoke) continue;

    const candidates = new Set<string>();
    for (const key of [
      "child_conversation_id",
      "childConversationId",
      "conversation_id",
      "conversationId",
    ]) {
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
      asNonEmptyString(entry["role"]) ??
      asNonEmptyString(entry["title"]) ??
      "Antigravity subagent";
    const prompt = asNonEmptyString(entry["prompt"]);
    const rawStatus = typeof entry["status"] === "string" ? entry["status"].toLowerCase() : "completed";
    const status =
      rawStatus === "done" || rawStatus === "completed"
        ? "completed"
        : rawStatus === "running" || rawStatus === "pending"
          ? "running"
          : rawStatus;
    const startedAt = typeof entry["created_at"] === "string" ? entry["created_at"] : null;

    for (const id of candidates) {
      const key = id.toLowerCase();
      if (normalizedParentId && key === normalizedParentId) {
        continue;
      }
      if (!refs.has(key)) {
        refs.set(key, { conversationId: id, title, prompt, status, startedAt });
      }
    }
  }

  for (const id of createdRefIds) {
    if (!completedSenders.has(id)) continue;
    const existing = refs.get(id);
    if (existing) {
      refs.set(id, { ...existing, status: "completed" });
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
