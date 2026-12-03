import { fromT3TokenUsageFallback, fromT3TurnTokenUsage } from "./math.js";
import type { ProviderTurnRow } from "./sqliteReader.js";
import type { CacheTtlSource, SmartCacheInfo } from "./types.js";

export interface ObservedCacheEstimate {
  readonly ttlSeconds: number | null;
  readonly sampleCount: number;
}

interface TurnCacheSample {
  readonly providerThreadId: string;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly hitRatio: number;
  readonly startedAtMs: number | null;
  readonly completedAtMs: number | null;
  readonly lastTurnAt: string | null;
}

const MIN_CACHE_CONTEXT_TOKENS = 2_000;
const MIN_GAP_SECONDS = 15;
const MAX_GAP_SECONDS = 6 * 3600;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseTimestampMs(iso: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function extractTurnCacheSample(turn: ProviderTurnRow): TurnCacheSample | null {
  const ttu = turn.payload["turnTokenUsage"];
  const tu = turn.payload["tokenUsage"];
  const usage = isRecord(ttu)
    ? fromT3TurnTokenUsage(ttu)
    : isRecord(tu)
      ? fromT3TokenUsageFallback(tu)
      : null;

  if (!usage || usage.inputTokens <= 0) return null;

  const hitRatio = Math.min(1, Math.max(0, usage.cachedInputTokens / usage.inputTokens));
  const lastTurnAt = turn.completedAt ?? turn.startedAt;

  return {
    providerThreadId: turn.providerThreadId,
    inputTokens: usage.inputTokens,
    cachedInputTokens: usage.cachedInputTokens,
    hitRatio,
    startedAtMs: parseTimestampMs(turn.startedAt),
    completedAtMs: parseTimestampMs(turn.completedAt),
    lastTurnAt,
  };
}

/**
 * Infers an empirical cache window for a provider from real consecutive turn gaps
 * where cache either held (`hitRatio >= 0.4`) or rebuilt (`hitRatio < 0.15`).
 */
export function learnObservedCacheTtl(turns: readonly ProviderTurnRow[]): ObservedCacheEstimate {
  const byProviderThread = new Map<string, TurnCacheSample[]>();
  for (const turn of turns) {
    const sample = extractTurnCacheSample(turn);
    if (!sample) continue;
    const list = byProviderThread.get(sample.providerThreadId);
    if (list) list.push(sample);
    else byProviderThread.set(sample.providerThreadId, [sample]);
  }

  const heldGaps: number[] = [];
  const missedGaps: number[] = [];

  for (const samples of byProviderThread.values()) {
    for (let i = 1; i < samples.length; i++) {
      const prev = samples[i - 1]!;
      const next = samples[i]!;
      if (prev.inputTokens < MIN_CACHE_CONTEXT_TOKENS || next.inputTokens < MIN_CACHE_CONTEXT_TOKENS) {
        continue;
      }

      const prevEnd = prev.completedAtMs ?? prev.startedAtMs;
      const nextStart = next.startedAtMs ?? next.completedAtMs;
      if (prevEnd === null || nextStart === null) continue;

      const gapSeconds = (nextStart - prevEnd) / 1000;
      if (gapSeconds < MIN_GAP_SECONDS || gapSeconds > MAX_GAP_SECONDS) continue;

      if (next.hitRatio >= 0.4) {
        heldGaps.push(gapSeconds);
      } else if (next.hitRatio < 0.15 && next.cachedInputTokens < prev.inputTokens * 0.15) {
        missedGaps.push(gapSeconds);
      }
    }
  }

  const sampleCount = heldGaps.length + missedGaps.length;
  if (heldGaps.length === 0) {
    return { ttlSeconds: null, sampleCount };
  }

  const maxHeld = Math.max(...heldGaps);
  const higherMisses = missedGaps.filter((g) => g > maxHeld);

  if (higherMisses.length > 0) {
    const minMiss = Math.min(...higherMisses);
    const midpoint = Math.round(((maxHeld + minMiss) / 2) / 30) * 30;
    return { ttlSeconds: Math.max(60, midpoint), sampleCount };
  }

  if (heldGaps.length >= 2) {
    const conservative = Math.round(maxHeld / 30) * 30;
    return { ttlSeconds: Math.max(60, conservative), sampleCount };
  }

  return { ttlSeconds: null, sampleCount };
}

export function buildSmartCacheInfo(params: {
  readonly provider: string;
  readonly turns: readonly ProviderTurnRow[];
  readonly claudeTtl?: "1h" | "5m" | null;
  readonly observed?: ObservedCacheEstimate | null;
}): SmartCacheInfo | null {
  let latest: TurnCacheSample | null = null;
  for (let i = params.turns.length - 1; i >= 0; i--) {
    const sample = extractTurnCacheSample(params.turns[i]!);
    if (sample) {
      latest = sample;
      break;
    }
  }

  if (!latest) return null;

  let ttlSeconds: number | null = null;
  let ttlSource: CacheTtlSource = "none";
  let sampleCount = params.observed?.sampleCount ?? 0;

  const isClaude =
    params.provider.toLowerCase() === "claudeagent" || params.provider.toLowerCase() === "claude";

  if (isClaude && params.claudeTtl === "1h") {
    ttlSeconds = 3600;
    ttlSource = "exact_claude_1h";
  } else if (isClaude && params.claudeTtl === "5m") {
    ttlSeconds = 300;
    ttlSource = "exact_claude_5m";
  } else if (params.observed?.ttlSeconds !== null && params.observed?.ttlSeconds !== undefined) {
    ttlSeconds = params.observed.ttlSeconds;
    ttlSource = "observed";
    sampleCount = params.observed.sampleCount;
  }

  return {
    hitRatio: latest.hitRatio,
    lastTurnAt: latest.lastTurnAt,
    ttlSeconds,
    ttlSource,
    sampleCount,
  };
}
