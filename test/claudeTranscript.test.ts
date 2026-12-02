import { describe, expect, it } from "vitest";

import { parseClaudeTranscriptContent } from "../src/telemetry/index.js";

describe("Claude subagent transcript parser", () => {
  it("deduplicates repeated streaming frames per message.id", () => {
    const lines = [
      JSON.stringify({
        message: {
          id: "msg_1",
          model: "claude-sonnet-4-6",
          usage: {
            input_tokens: 10,
            cache_creation_input_tokens: 1000,
            cache_read_input_tokens: 0,
            output_tokens: 50,
          },
        },
      }),
      JSON.stringify({
        message: {
          id: "msg_1",
          model: "claude-sonnet-4-6",
          usage: {
            input_tokens: 10,
            cache_creation_input_tokens: 1000,
            cache_read_input_tokens: 0,
            output_tokens: 200,
          },
        },
      }),
    ].join("\n");

    const parsed = parseClaudeTranscriptContent(lines, 200_000);
    expect(parsed.model).toBe("claude-sonnet-4-6");
    expect(parsed.cumulative?.requestCount).toBe(1);
    expect(parsed.cumulative?.outputTokens).toBe(200);
    expect(parsed.cumulative?.totalTokens).toBe(1_210);
    expect(parsed.context?.usedTokens).toBe(1_010);
  });

  it("drops context occupancy after compaction while preserving cumulative totals", () => {
    const lines = [
      JSON.stringify({
        message: {
          id: "msg_before_compact",
          model: "claude-opus-4-6",
          usage: {
            input_tokens: 500,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 180_000,
            output_tokens: 1_500,
          },
        },
      }),
      JSON.stringify({
        message: {
          id: "msg_after_compact",
          model: "claude-opus-4-6",
          usage: {
            input_tokens: 200,
            cache_creation_input_tokens: 14_000,
            cache_read_input_tokens: 0,
            output_tokens: 300,
          },
        },
      }),
    ].join("\n");

    const parsed = parseClaudeTranscriptContent(lines, 200_000);
    expect(parsed.context).toEqual({
      usedTokens: 14_200,
      maxTokens: 200_000,
      ratio: 14_200 / 200_000,
    });
    expect(parsed.cumulative?.inputTokens).toBe(194_700);
    expect(parsed.cumulative?.outputTokens).toBe(1_800);
    expect(parsed.cumulative?.totalTokens).toBe(196_500);
    expect(parsed.cumulative?.requestCount).toBe(2);
  });
});
