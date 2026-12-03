import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import { TelemetryMonitor } from "../src/telemetry/index.js";

const tempDirs: string[] = [];

function createFixtureDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "contexthud-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("TelemetryMonitor", () => {
  it("combines SQLite turns for parent/Codex subagents with JSONL transcripts for Claude native subagents", () => {
    const dir = createFixtureDir();
    const sqlitePath = path.join(dir, "statev2.sqlite");
    const claudeProjectsDir = path.join(dir, "claude-projects");
    const subagentDir = path.join(claudeProjectsDir, "proj-a", "sess-1", "subagents");
    fs.mkdirSync(subagentDir, { recursive: true });

    fs.writeFileSync(
      path.join(subagentDir, "agent-native123.jsonl"),
      JSON.stringify({
        agentId: "native123",
        message: {
          id: "msg_sub_1",
          model: "claude-sonnet-4-6",
          usage: {
            input_tokens: 100,
            cache_creation_input_tokens: 20_000,
            cache_read_input_tokens: 5_000,
            output_tokens: 900,
          },
        },
      }) + "\n",
      "utf8",
    );

    const db = new DatabaseSync(sqlitePath);
    db.exec(`
      CREATE TABLE orchestration_v2_projection_threads (
        thread_id TEXT, title TEXT, default_provider TEXT, updated_at TEXT, deleted_at TEXT
      );
      CREATE TABLE orchestration_v2_projection_provider_threads (
        provider_thread_id TEXT, thread_id TEXT, provider TEXT, status TEXT, updated_at TEXT, payload_json TEXT
      );
      CREATE TABLE orchestration_v2_projection_provider_turns (
        provider_turn_id TEXT, thread_id TEXT, provider_thread_id TEXT, ordinal INTEGER,
        status TEXT, started_at TEXT, completed_at TEXT, payload_json TEXT
      );
      CREATE TABLE orchestration_v2_projection_runs (
        run_id TEXT, thread_id TEXT, ordinal INTEGER, payload_json TEXT
      );
      CREATE TABLE orchestration_v2_projection_subagents (
        subagent_id TEXT, thread_id TEXT, child_thread_id TEXT, provider TEXT, origin TEXT,
        status TEXT, started_at TEXT, completed_at TEXT, updated_at TEXT, payload_json TEXT
      );
    `);

    db.prepare(
      `INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, NULL)`,
    ).run("thread-main", "Feature build", "claudeAgent", "2026-12-02T20:00:00.000Z");

    db.prepare(
      `INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      "pt-main",
      "thread-main",
      "claudeAgent",
      "running",
      "2026-12-02T20:00:00.000Z",
      JSON.stringify({ contextUsage: { usedTokens: 120_000, maxTokens: 1_000_000 } }),
    );

    db.prepare(
      `INSERT INTO orchestration_v2_projection_provider_turns VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "turn-1",
      "thread-main",
      "pt-main",
      1,
      "completed",
      "2026-12-02T19:59:00.000Z",
      "2026-12-02T20:00:00.000Z",
      JSON.stringify({
        turnTokenUsage: {
          inputTokens: 100_000,
          cachedInputTokens: 90_000,
          cacheCreationTokens: 5_000,
          outputTokens: 2_000,
          reasoningTokens: 100,
          models: ["claude-opus-4-6"],
          usageStatus: "complete",
        },
      }),
    );

    // Claude provider_native subagent: no rows in provider_turns (T3 drops them) -> resolved via JSONL
    db.prepare(
      `INSERT INTO orchestration_v2_projection_subagents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "sub-claude-native",
      "thread-main",
      "thread:subagent:1",
      "claudeAgent",
      "provider_native",
      "running",
      "2026-12-02T19:59:30.000Z",
      null,
      "2026-12-02T20:00:00.000Z",
      JSON.stringify({
        title: "Frontend audit",
        model: "claude-sonnet-4-6",
        nativeTaskRef: { driver: "claudeAgent", nativeId: "native123" },
      }),
    );

    // Codex app_owned subagent: has its own child provider_threads & provider_turns
    db.prepare(
      `INSERT INTO orchestration_v2_projection_subagents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "sub-codex",
      "thread-main",
      "thread:subagent:2",
      "codex",
      "app_owned",
      "completed",
      "2026-12-02T19:59:10.000Z",
      "2026-12-02T19:59:50.000Z",
      "2026-12-02T19:59:50.000Z",
      JSON.stringify({ title: "Backend tests", model: "gpt-6.2-sol" }),
    );

    db.prepare(
      `INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      "pt-codex-child",
      "thread:subagent:2",
      "codex",
      "idle",
      "2026-12-02T19:59:50.000Z",
      JSON.stringify({ contextUsage: { usedTokens: 40_000, maxTokens: 258_400 } }),
    );

    db.prepare(
      `INSERT INTO orchestration_v2_projection_provider_turns VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "turn-codex-1",
      "thread:subagent:2",
      "pt-codex-child",
      1,
      "completed",
      "2026-12-02T19:59:10.000Z",
      "2026-12-02T19:59:50.000Z",
      JSON.stringify({
        turnTokenUsage: {
          inputTokens: 80_000,
          cachedInputTokens: 70_000,
          cacheCreationTokens: 0,
          outputTokens: 1_500,
          reasoningTokens: 50,
          models: ["gpt-6.2-sol"],
          usageStatus: "complete",
        },
      }),
    );

    db.close();

    const monitor = new TelemetryMonitor({ sqlitePath, claudeProjectsDir });
    const snapshot = monitor.getThreadSnapshot("thread-main");

    expect(snapshot).not.toBeNull();
    expect(snapshot!.activeAgentCount).toBe(2);
    expect(snapshot!.totalAgentCount).toBe(3);

    expect(snapshot!.parent.source).toBe("sqlite_turns");
    expect(snapshot!.parent.context?.usedTokens).toBe(120_000);
    expect(snapshot!.parent.cumulative?.totalTokens).toBe(102_000);

    const claudeSub = snapshot!.subagents.find((s) => s.id === "sub-claude-native")!;
    expect(claudeSub.source).toBe("claude_transcript");
    expect(claudeSub.context?.usedTokens).toBe(25_100);
    expect(claudeSub.context?.maxTokens).toBe(1_000_000);
    expect(claudeSub.cumulative?.totalTokens).toBe(26_000);

    const codexSub = snapshot!.subagents.find((s) => s.id === "sub-codex")!;
    expect(codexSub.source).toBe("sqlite_turns");
    expect(codexSub.context?.usedTokens).toBe(40_000);
    expect(codexSub.cumulative?.totalTokens).toBe(81_500);

    expect(snapshot!.totals?.totalTokens).toBe(102_000 + 26_000 + 81_500);
  });
});
