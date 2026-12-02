import type { ContextOccupancy, CumulativeUsage } from "./types.js";

function toNonNegInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : 0;
}

function toOptionalPositiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : null;
}

export function buildContextOccupancy(
  usedTokens: number | null | undefined,
  maxTokens: number | null | undefined,
): ContextOccupancy | null {
  if (typeof usedTokens !== "number" || !Number.isFinite(usedTokens) || usedTokens < 0) {
    return null;
  }
  const used = Math.trunc(usedTokens);
  const max = toOptionalPositiveInt(maxTokens);
  return {
    usedTokens: used,
    maxTokens: max,
    ratio: max !== null ? Math.min(used / max, 1) : null,
  };
}

export function addCumulative(a: CumulativeUsage, b: CumulativeUsage): CumulativeUsage {
  return {
    totalTokens: a.totalTokens + b.totalTokens,
    inputTokens: a.inputTokens + b.inputTokens,
    uncachedInputTokens: a.uncachedInputTokens + b.uncachedInputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    cacheCreationTokens: a.cacheCreationTokens + b.cacheCreationTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
    requestCount: a.requestCount + b.requestCount,
  };
}

/** Returns null when no usage items exist so unavailable data is never shown as zero. */
export function sumCumulative(
  items: readonly (CumulativeUsage | null | undefined)[],
): CumulativeUsage | null {
  let acc: CumulativeUsage | null = null;
  for (const item of items) {
    if (!item) continue;
    acc = acc ? addCumulative(acc, item) : item;
  }
  return acc;
}

/**
 * Normalizes T3 Code's `turnTokenUsage` payload.
 * In T3 Code v0.1.13, `inputTokens` already includes `cachedInputTokens` and `cacheCreationTokens`.
 */
export function fromT3TurnTokenUsage(raw: Record<string, unknown>): CumulativeUsage | null {
  const inputTokens = toNonNegInt(raw["inputTokens"]);
  const cachedInputTokens = toNonNegInt(raw["cachedInputTokens"]);
  const cacheCreationTokens = toNonNegInt(raw["cacheCreationTokens"]);
  const outputTokens = toNonNegInt(raw["outputTokens"]);
  const reasoningTokens = toNonNegInt(raw["reasoningTokens"] ?? raw["reasoningOutputTokens"]);

  const totalInput = Math.max(inputTokens, cachedInputTokens + cacheCreationTokens);
  const uncachedInputTokens = Math.max(0, totalInput - cachedInputTokens - cacheCreationTokens);
  const totalTokens = totalInput + outputTokens;

  if (totalTokens === 0 && raw["usageStatus"] === "partial") {
    return null;
  }

  return {
    totalTokens,
    inputTokens: totalInput,
    uncachedInputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens,
    reasoningTokens,
    requestCount: 1,
  };
}

/** Fallback when a T3 provider turn only records `tokenUsage` (without `turnTokenUsage`). */
export function fromT3TokenUsageFallback(raw: Record<string, unknown>): CumulativeUsage | null {
  const inputTokens = toNonNegInt(raw["inputTokens"]);
  const cachedInputTokens = toNonNegInt(raw["cachedInputTokens"]);
  const outputTokens = toNonNegInt(raw["outputTokens"]);
  const reasoningTokens = toNonNegInt(raw["reasoningOutputTokens"] ?? raw["reasoningTokens"]);
  const totalInput = Math.max(inputTokens, cachedInputTokens);
  const uncachedInputTokens = Math.max(0, totalInput - cachedInputTokens);
  const totalTokens = totalInput + outputTokens;

  if (totalTokens === 0) return null;

  return {
    totalTokens,
    inputTokens: totalInput,
    uncachedInputTokens,
    cachedInputTokens,
    cacheCreationTokens: 0,
    outputTokens,
    reasoningTokens,
    requestCount: 1,
  };
}

/**
 * Normalizes raw Claude Code JSONL `message.usage`.
 * Unlike T3's `turnTokenUsage`, Anthropic's `input_tokens` is uncached input only.
 */
export function fromClaudeMessageUsage(raw: Record<string, unknown>): {
  readonly cumulative: CumulativeUsage;
  readonly promptTokens: number;
} | null {
  const uncachedInputTokens = toNonNegInt(raw["input_tokens"]);
  const cacheCreationTokens = toNonNegInt(raw["cache_creation_input_tokens"]);
  const cachedInputTokens = toNonNegInt(raw["cache_read_input_tokens"]);
  const outputTokens = toNonNegInt(raw["output_tokens"]);

  const details = raw["output_tokens_details"];
  const reasoningTokens =
    details && typeof details === "object"
      ? toNonNegInt((details as Record<string, unknown>)["thinking_tokens"])
      : 0;

  const inputTokens = uncachedInputTokens + cacheCreationTokens + cachedInputTokens;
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

export function formatTokens(count: number | null | undefined): string {
  if (typeof count !== "number" || !Number.isFinite(count)) return "—";
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`;
  if (count >= 10_000) return `${Math.round(count / 1_000)}k`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(Math.trunc(count));
}

export function formatRatio(ratio: number | null | undefined): string {
  if (typeof ratio !== "number" || !Number.isFinite(ratio)) return "—";
  return `${Math.round(ratio * 100)}%`;
}
