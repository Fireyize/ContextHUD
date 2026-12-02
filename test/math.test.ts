import { describe, expect, it } from "vitest";

import {
  buildContextOccupancy,
  formatRatio,
  formatTokens,
  fromClaudeMessageUsage,
  fromT3TurnTokenUsage,
  sumCumulative,
} from "../src/telemetry/index.js";

describe("telemetry math", () => {
  it("normalizes T3 turnTokenUsage without double-counting cached tokens", () => {
    const usage = fromT3TurnTokenUsage({
      inputTokens: 591_167,
      cachedInputTokens: 584_875,
      cacheCreationTokens: 6_284,
      outputTokens: 4_745,
      reasoningTokens: 707,
      usageStatus: "complete",
    });

    expect(usage).toEqual({
      totalTokens: 595_912,
      inputTokens: 591_167,
      uncachedInputTokens: 8,
      cachedInputTokens: 584_875,
      cacheCreationTokens: 6_284,
      outputTokens: 4_745,
      reasoningTokens: 707,
      requestCount: 1,
    });
  });

  it("treats empty partial T3 turns as unavailable (null) rather than zero", () => {
    expect(
      fromT3TurnTokenUsage({
        inputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 0,
        usageStatus: "partial",
      }),
    ).toBeNull();
  });

  it("normalizes raw Claude JSONL usage where input_tokens is uncached only", () => {
    const parsed = fromClaudeMessageUsage({
      input_tokens: 2,
      cache_creation_input_tokens: 24_969,
      cache_read_input_tokens: 10_000,
      output_tokens: 587,
      output_tokens_details: { thinking_tokens: 40 },
    });

    expect(parsed).toEqual({
      promptTokens: 34_971,
      cumulative: {
        totalTokens: 35_558,
        inputTokens: 34_971,
        uncachedInputTokens: 2,
        cachedInputTokens: 10_000,
        cacheCreationTokens: 24_969,
        outputTokens: 587,
        reasoningTokens: 40,
        requestCount: 1,
      },
    });
  });

  it("reports unavailable totals and unknown context windows as null", () => {
    expect(sumCumulative([null, undefined])).toBeNull();
    expect(buildContextOccupancy(50_000, null)).toEqual({
      usedTokens: 50_000,
      maxTokens: null,
      ratio: null,
    });
    expect(formatTokens(null)).toBe("—");
    expect(formatRatio(null)).toBe("—");
  });
});
