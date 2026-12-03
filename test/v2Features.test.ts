import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";

import { DEFAULT_OVERLAY_SETTINGS } from "../src/shared/contract.js";
import {
  extractAntigravityChildRefs,
  parseAntigravityTranscriptContent,
} from "../src/telemetry/antigravityTranscript.js";
import {
  applyAutoCompactToContext,
  detectAutoCompactLimit,
  parseCodexAutoCompactLimit,
} from "../src/telemetry/autoCompact.js";
import {
  extractClaudeCacheTtlFromUsage,
  readClaudeSessionCacheTtl,
} from "../src/telemetry/claudeTranscript.js";
import { buildContextOccupancy } from "../src/telemetry/math.js";
import { TelemetryMonitor } from "../src/telemetry/monitor.js";
import { buildSmartCacheInfo, learnObservedCacheTtl } from "../src/telemetry/smartCache.js";
import type { ProviderTurnRow } from "../src/telemetry/sqliteReader.js";
import { buildOverlayViewModel, buildSmartCacheViewModel } from "../src/ui/model.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "contexthud-v2-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("autoCompact detection", () => {
  it("detects Claude autoCompactWindow, CLAUDE_CODE_DISABLE_1M_CONTEXT, and Codex TOML limits", () => {
    const dir = makeTempDir();
    const claudeSettings = path.join(dir, "settings.json");
    fs.writeFileSync(claudeSettings, JSON.stringify({ autoCompactWindow: 400_000 }), "utf8");

    const claudeDetected = detectAutoCompactLimit("claudeAgent", 1_000_000, {
      claudeSettingsPath: claudeSettings,
      env: {},
    });
    expect(claudeDetected).toEqual({ autoCompactTokens: 400_000, source: "claude_settings" });

    const occ = applyAutoCompactToContext(buildContextOccupancy(200_000, 1_000_000), claudeDetected);
    expect(occ?.maxTokens).toBe(400_000);
    expect(occ?.rawMaxTokens).toBe(1_000_000);
    expect(occ?.ratio).toBe(0.5);

    const disabled1m = detectAutoCompactLimit("claudeAgent", 1_000_000, {
      env: { CLAUDE_CODE_DISABLE_1M_CONTEXT: "1" },
    });
    expect(disabled1m).toEqual({ autoCompactTokens: 200_000, source: "claude_env" });

    expect(parseCodexAutoCompactLimit("# comment\nmodel_auto_compact_token_limit = 180000 # cap\n")).toBe(
      180_000,
    );
    const codexConfig = path.join(dir, "config.toml");
    fs.writeFileSync(codexConfig, "model_auto_compact_token_limit = 180000\n", "utf8");
    expect(
      detectAutoCompactLimit("codex", 258_400, { codexConfigPath: codexConfig, env: {} }),
    ).toEqual({ autoCompactTokens: 180_000, source: "codex_config" });
  });
});

describe("Smart Cache detection", () => {
  it("extracts exact 5m and 1h TTL from Claude usage payloads and session transcripts", () => {
    expect(
      extractClaudeCacheTtlFromUsage({
        cache_creation: { ephemeral_1h_input_tokens: 1200, ephemeral_5m_input_tokens: 0 },
      }),
    ).toBe("1h");
    expect(
      extractClaudeCacheTtlFromUsage({
        cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 500 },
      }),
    ).toBe("5m");

    const dir = makeTempDir();
    const sessionFile = path.join(dir, "session.jsonl");
    fs.writeFileSync(
      sessionFile,
      `${JSON.stringify({ message: { usage: { cache_creation: { ephemeral_1h_input_tokens: 800, ephemeral_5m_input_tokens: 0 } } } })}\n`,
      "utf8",
    );
    expect(readClaudeSessionCacheTtl(sessionFile)).toBe("1h");
  });

  it("learns observed cache TTL from consecutive turn gaps for non-Claude providers", () => {
    const mkTurn = (
      ordinal: number,
      startedAt: string,
      completedAt: string,
      inputTokens: number,
      cachedInputTokens: number,
    ): ProviderTurnRow => ({
      providerTurnId: `t-${ordinal}`,
      threadId: "th-1",
      providerThreadId: "pt-1",
      ordinal,
      status: "completed",
      startedAt,
      completedAt,
      payload: {
        turnTokenUsage: { inputTokens, cachedInputTokens, cacheCreationTokens: 0, outputTokens: 200 },
      },
    });

    const turns: ProviderTurnRow[] = [
      mkTurn(1, "2026-12-03T00:00:00Z", "2026-12-03T00:00:10Z", 50_000, 0),
      // 4m gap -> cache held (90%)
      mkTurn(2, "2026-12-03T00:04:10Z", "2026-12-03T00:04:20Z", 55_000, 49_500),
      // 12m gap -> cache expired (0%)
      mkTurn(3, "2026-12-03T00:16:20Z", "2026-12-03T00:16:30Z", 60_000, 0),
    ];

    const observed = learnObservedCacheTtl(turns);
    expect(observed.sampleCount).toBe(2);
    expect(observed.ttlSeconds).toBe(480); // midpoint of 240s held and 720s miss

    const info = buildSmartCacheInfo({
      provider: "codex",
      turns: turns.slice(0, 2),
      observed,
    });
    expect(info?.ttlSource).toBe("observed");
    expect(info?.hitRatio).toBeCloseTo(0.9, 2);

    const vm = buildSmartCacheViewModel(info, Date.parse("2026-12-03T00:06:20Z"));
    expect(vm?.state).toBe("warm");
    expect(vm?.hitLabel).toBe("90% hit");
    expect(vm?.statusLabel).toBe("~6m left");
  });
});

describe("Antigravity transcript fallback & monitor integration", () => {
  it("parses Antigravity PLANNER_RESPONSE steps with dedupe and extracts INVOKE_SUBAGENT refs", () => {
    const childId = "11111111-2222-3333-4444-555555555555";
    const parentId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

    const parentContent = [
      JSON.stringify({
        step_index: 2,
        type: "INVOKE_SUBAGENT",
        role: "Research Helper",
        status: "DONE",
        created_at: "2026-12-03T00:01:00Z",
        child_conversation_id: childId,
      }),
    ].join("\n");

    const refs = extractAntigravityChildRefs(parentContent, parentId);
    expect(refs).toHaveLength(1);
    expect(refs[0]?.conversationId).toBe(childId);
    expect(refs[0]?.title).toBe("Research Helper");

    const childContent = [
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        model: "gemini-4-neon-high",
        input_tokens: 5_000,
        cache_read_tokens: 20_000,
        output_tokens: 400,
        created_at: "2026-12-03T00:01:05Z",
      }),
      // Duplicate step_index replaces earlier partial line
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        model: "gemini-4-neon-high",
        input_tokens: 5_000,
        cache_read_tokens: 20_000,
        output_tokens: 500,
        created_at: "2026-12-03T00:01:06Z",
      }),
      JSON.stringify({
        step_index: 2,
        type: "PLANNER_RESPONSE",
        model: "gemini-4-neon-high",
        input_tokens: 2_000,
        cache_read_tokens: 25_000,
        output_tokens: 300,
        created_at: "2026-12-03T00:01:12Z",
      }),
    ].join("\n");

    const parsed = parseAntigravityTranscriptContent(childContent, 1_000_000);
    expect(parsed.model).toBe("gemini-4-neon-high");
    expect(parsed.context?.usedTokens).toBe(27_000);
    expect(parsed.cumulative?.inputTokens).toBe(52_000);
    expect(parsed.cumulative?.outputTokens).toBe(800);
    expect(parsed.cumulative?.requestCount).toBe(2);
  });

  it("handles /clear reset boundaries, Antigravity transcript subagents, and OpenCode turn-level context", () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, "statev2.sqlite");
    const brainDir = path.join(dir, "brain");
    const parentConv = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const childConv = "11111111-2222-3333-4444-555555555555";

    fs.mkdirSync(path.join(brainDir, parentConv, ".system_generated", "logs"), { recursive: true });
    fs.mkdirSync(path.join(brainDir, childConv, ".system_generated", "logs"), { recursive: true });

    fs.writeFileSync(
      path.join(brainDir, parentConv, ".system_generated", "logs", "transcript_full.jsonl"),
      `${JSON.stringify({
        step_index: 3,
        type: "INVOKE_SUBAGENT",
        role: "Transcript Worker",
        status: "DONE",
        child_conversation_id: childConv,
        created_at: "2026-12-03T00:02:00Z",
      })}\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(brainDir, childConv, ".system_generated", "logs", "transcript_full.jsonl"),
      `${JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        model: "gemini-4-neon",
        input_tokens: 4_000,
        cache_read_tokens: 16_000,
        output_tokens: 600,
        created_at: "2026-12-03T00:02:05Z",
      })}\n`,
      "utf8",
    );

    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE orchestration_v2_projection_threads (
        thread_id TEXT PRIMARY KEY,
        title TEXT,
        default_provider TEXT,
        updated_at TEXT,
        deleted_at TEXT
      );
      CREATE TABLE orchestration_v2_projection_provider_threads (
        provider_thread_id TEXT PRIMARY KEY,
        thread_id TEXT,
        provider TEXT,
        status TEXT,
        updated_at TEXT,
        payload_json TEXT
      );
      CREATE TABLE orchestration_v2_projection_provider_turns (
        provider_turn_id TEXT PRIMARY KEY,
        thread_id TEXT,
        provider_thread_id TEXT,
        ordinal INTEGER,
        status TEXT,
        started_at TEXT,
        completed_at TEXT,
        payload_json TEXT
      );
      CREATE TABLE orchestration_v2_projection_runs (
        run_id TEXT PRIMARY KEY,
        thread_id TEXT,
        ordinal INTEGER,
        payload_json TEXT
      );
      CREATE TABLE orchestration_v2_projection_subagents (
        subagent_id TEXT PRIMARY KEY,
        thread_id TEXT,
        child_thread_id TEXT,
        provider TEXT,
        origin TEXT,
        status TEXT,
        started_at TEXT,
        completed_at TEXT,
        updated_at TEXT,
        payload_json TEXT
      );
      CREATE TABLE orchestration_v2_projection_messages (
        message_id TEXT PRIMARY KEY,
        thread_id TEXT,
        role TEXT,
        created_at TEXT,
        updated_at TEXT,
        search_text TEXT,
        payload_json TEXT
      );
    `);

    // Thread 1: Antigravity parent + OpenCode child with null provider_thread contextUsage
    db.prepare(
      `INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, NULL)`,
    ).run("th-agy", "Antigravity + OpenCode", "antigravity", "2026-12-03T00:05:00Z");
    db.prepare(
      `INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      "pt-agy",
      "th-agy",
      "antigravity",
      "idle",
      "2026-12-03T00:05:00Z",
      JSON.stringify({
        nativeThreadRef: { driver: "antigravity", nativeId: parentConv },
        contextUsage: { usedTokens: 100_000, maxTokens: 1_000_000 },
      }),
    );
    db.prepare(
      `INSERT INTO orchestration_v2_projection_subagents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "sub-opencode",
      "th-agy",
      "thread:subagent:oc-1",
      "opencode",
      "app_owned",
      "completed",
      "2026-12-03T00:03:00Z",
      "2026-12-03T00:04:00Z",
      "2026-12-03T00:04:00Z",
      JSON.stringify({ title: "OpenCode helper" }),
    );
    db.prepare(
      `INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      "pt-oc",
      "thread:subagent:oc-1",
      "opencode",
      "idle",
      "2026-12-03T00:04:00Z",
      JSON.stringify({ contextUsage: null }),
    );
    db.prepare(
      `INSERT INTO orchestration_v2_projection_provider_turns VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "turn-oc-1",
      "thread:subagent:oc-1",
      "pt-oc",
      1,
      "completed",
      "2026-12-03T00:03:00Z",
      "2026-12-03T00:04:00Z",
      JSON.stringify({
        tokenUsage: { usedTokens: 74_365, maxTokens: 200_000, inputTokens: 74_365, outputTokens: 1_200 },
      }),
    );

    // Thread 2: Cleared Claude thread should reset live context to 0
    db.prepare(
      `INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, NULL)`,
    ).run("th-clear", "Cleared Claude thread", "claudeAgent", "2026-12-03T00:10:00Z");
    db.prepare(
      `INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      "pt-cl",
      "th-clear",
      "claudeAgent",
      "idle",
      "2026-12-03T00:09:00Z",
      JSON.stringify({ contextUsage: { usedTokens: 166_000, maxTokens: 1_000_000 } }),
    );
    db.prepare(
      `INSERT INTO orchestration_v2_projection_provider_turns VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "turn-cl-1",
      "th-clear",
      "pt-cl",
      1,
      "completed",
      "2026-12-03T00:08:00Z",
      "2026-12-03T00:08:30Z",
      JSON.stringify({
        turnTokenUsage: { inputTokens: 166_000, cachedInputTokens: 150_000, cacheCreationTokens: 0, outputTokens: 500 },
      }),
    );
    db.prepare(
      `INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "msg-clear",
      "th-clear",
      "user",
      "2026-12-03T00:10:00Z",
      "2026-12-03T00:10:00Z",
      "/clear",
      JSON.stringify({ text: "/clear" }),
    );
    db.close();

    const monitor = new TelemetryMonitor({
      sqlitePath: dbPath,
      antigravityBrainDirs: [brainDir],
      claudeProjectsDir: path.join(dir, "empty-claude"),
      claudeSettingsPath: path.join(dir, "missing-settings.json"),
      codexConfigPath: path.join(dir, "missing-codex.toml"),
      env: {},
    });

    const agySnap = monitor.getThreadSnapshot("th-agy");
    expect(agySnap).not.toBeNull();
    expect(agySnap?.subagents).toHaveLength(2);
    const ocSub = agySnap?.subagents.find((s) => s.provider === "opencode");
    expect(ocSub?.context?.usedTokens).toBe(74_365);
    expect(ocSub?.context?.maxTokens).toBe(200_000);
    const agySub = agySnap?.subagents.find((s) => s.source === "antigravity_transcript");
    expect(agySub?.title).toBe("Transcript Worker");
    expect(agySub?.cumulative?.totalTokens).toBe(20_600);

    const clearSnap = monitor.getThreadSnapshot("th-clear");
    expect(clearSnap?.parent.context?.usedTokens).toBe(0);
    expect(clearSnap?.parent.context?.ratio).toBe(0);

    // Custom UI cap override works cleanly in OverlayViewModel
    const vm = buildOverlayViewModel(agySnap, {
      ...DEFAULT_OVERLAY_SETTINGS,
      customAutoCompactTokens: 250_000,
    });
    expect(vm.leadContextLabel).toBe("40%");
    expect(vm.leadAutoCompactNote).toContain("Custom cap");
    expect(vm.completedSubagents).toHaveLength(2);
    expect(vm.runningSubagents).toHaveLength(0);
  });

  it("pairs Antigravity PLANNER_RESPONSE invoke_subagent calls with GENERIC creation records and enriches SQLite call_* subagents without duplicates", () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, "statev2.sqlite");
    const brainDir = path.join(dir, "brain");
    const parentConv = "6ddf9bc6-2711-4df4-b63c-cabd35bb0b9e";
    const childA = "f6555f94-d99d-435d-b7e6-a60a4562d173";
    const childB = "77777777-8888-9999-aaaa-bbbbbbbbbbbb";
    const unrelatedUuid = "99999999-1111-2222-3333-444444444444";

    for (const id of [parentConv, childA, childB]) {
      fs.mkdirSync(path.join(brainDir, id, ".system_generated", "logs"), { recursive: true });
    }

    const parentTranscript = [
      JSON.stringify({
        step_index: 88,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-03T04:37:37Z",
        model: "gemini-4-neon-high",
        input_tokens: 2970,
        cache_read_tokens: 138247,
        output_tokens: 2543,
        tool_calls: [
          {
            name: "invoke_subagent",
            args: {
              Role: "HUD GIF Renderer",
              Prompt: `Render the HUD bar using ref ${unrelatedUuid}`,
              TypeName: "self",
            },
          },
          {
            name: "invoke_subagent",
            args: {
              Role: "Docs Checker",
              Prompt: "Verify README links and screenshots",
              TypeName: "research",
            },
          },
        ],
      }),
      // Out-of-order creation records to prove child step-0 prompt matching disambiguates parallel subagents.
      JSON.stringify({
        step_index: 90,
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        created_at: "2026-12-03T04:38:04Z",
        content: `Created the following subagent:\n{\n  "conversationId": "${childB}"\n}`,
      }),
      JSON.stringify({
        step_index: 91,
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        created_at: "2026-12-03T04:38:05Z",
        content: `Created the following subagent:\n{\n  "conversationId": "${childA}"\n}`,
      }),
      JSON.stringify({
        step_index: 124,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        created_at: "2026-12-03T04:50:09Z",
        content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-03T04:50:09Z sender=${childA} priority=MESSAGE_PRIORITY_HIGH content=Done\n</SYSTEM_MESSAGE>`,
      }),
    ].join("\n");

    const extracted = extractAntigravityChildRefs(parentTranscript, parentConv);
    expect(extracted.map((r) => r.conversationId)).toEqual([childB, childA]);
    expect(extracted.find((r) => r.conversationId === childA)?.status).toBe("completed");
    expect(extracted.find((r) => r.conversationId === childB)?.status).toBe("running");

    fs.writeFileSync(
      path.join(brainDir, parentConv, ".system_generated", "logs", "transcript_full.jsonl"),
      `${parentTranscript}\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(brainDir, childA, ".system_generated", "logs", "transcript_full.jsonl"),
      [
        JSON.stringify({
          step_index: 0,
          source: "SYSTEM",
          type: "SYSTEM_MESSAGE",
          status: "DONE",
          created_at: "2026-12-03T04:38:05Z",
          content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-03T04:38:05Z sender=${parentConv} priority=MESSAGE_PRIORITY_HIGH content=Render the HUD bar using ref ${unrelatedUuid}\n</SYSTEM_MESSAGE>`,
        }),
        JSON.stringify({
          step_index: 1,
          source: "MODEL",
          type: "PLANNER_RESPONSE",
          status: "DONE",
          created_at: "2026-12-03T04:38:10Z",
          model: "gemini-4-neon-high",
          input_tokens: 2_538,
          cache_read_tokens: 155_074,
          output_tokens: 98,
        }),
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(brainDir, childB, ".system_generated", "logs", "transcript_full.jsonl"),
      [
        JSON.stringify({
          step_index: 0,
          source: "SYSTEM",
          type: "SYSTEM_MESSAGE",
          status: "DONE",
          created_at: "2026-12-03T04:38:04Z",
          content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-03T04:38:04Z sender=${parentConv} priority=MESSAGE_PRIORITY_HIGH content=Verify README links and screenshots\n</SYSTEM_MESSAGE>`,
        }),
        JSON.stringify({
          step_index: 1,
          source: "MODEL",
          type: "PLANNER_RESPONSE",
          status: "DONE",
          created_at: "2026-12-03T04:38:09Z",
          model: "gemini-4-neon-flash",
          input_tokens: 1_000,
          cache_read_tokens: 10_000,
          output_tokens: 200,
        }),
      ].join("\n"),
      "utf8",
    );

    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE orchestration_v2_projection_threads (
        thread_id TEXT PRIMARY KEY, title TEXT, default_provider TEXT, updated_at TEXT, deleted_at TEXT
      );
      CREATE TABLE orchestration_v2_projection_provider_threads (
        provider_thread_id TEXT PRIMARY KEY, thread_id TEXT, provider TEXT, status TEXT, updated_at TEXT, payload_json TEXT
      );
      CREATE TABLE orchestration_v2_projection_provider_turns (
        provider_turn_id TEXT PRIMARY KEY, thread_id TEXT, provider_thread_id TEXT, ordinal INTEGER,
        status TEXT, started_at TEXT, completed_at TEXT, payload_json TEXT
      );
      CREATE TABLE orchestration_v2_projection_runs (
        run_id TEXT PRIMARY KEY, thread_id TEXT, ordinal INTEGER, payload_json TEXT
      );
      CREATE TABLE orchestration_v2_projection_subagents (
        subagent_id TEXT PRIMARY KEY, thread_id TEXT, child_thread_id TEXT, provider TEXT, origin TEXT,
        status TEXT, started_at TEXT, completed_at TEXT, updated_at TEXT, payload_json TEXT
      );
      CREATE TABLE orchestration_v2_projection_messages (
        message_id TEXT PRIMARY KEY, thread_id TEXT, role TEXT, created_at TEXT, updated_at TEXT,
        search_text TEXT, payload_json TEXT
      );
    `);

    db.prepare(`INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, NULL)`).run(
      "th-real-agy",
      "Release Handoff",
      "antigravity",
      "2026-12-03T04:50:53Z",
    );
    db.prepare(`INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, ?, ?, ?, ?)`).run(
      "pt-real-agy",
      "th-real-agy",
      "antigravity",
      "idle",
      "2026-12-03T04:50:53Z",
      JSON.stringify({
        nativeThreadRef: { driver: "antigravity", nativeId: parentConv },
        contextUsage: { usedTokens: 160_186, maxTokens: 1_048_576 },
      }),
    );
    db.prepare(
      `INSERT INTO orchestration_v2_projection_subagents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "node:provider:antigravity:native-item:call_165933414480050609",
      "th-real-agy",
      "thread:subagent:1f2ce5ceda1cd7bc",
      "antigravity",
      "provider_native",
      "running",
      "2026-12-03T04:38:04.851Z",
      null,
      "2026-12-03T04:38:10.000Z",
      JSON.stringify({
        title: "HUD GIF Renderer",
        model: null,
        prompt: `Render the HUD bar using ref ${unrelatedUuid}`,
        nativeTaskRef: { driver: "antigravity", nativeId: "call_165933414480050609" },
      }),
    );
    db.prepare(
      `INSERT INTO orchestration_v2_projection_subagents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "node:provider:antigravity:native-item:call_999999999999999999",
      "th-real-agy",
      "thread:subagent:2a3b4c5d",
      "antigravity",
      "provider_native",
      "running",
      "2026-12-03T04:38:04.900Z",
      null,
      "2026-12-03T04:38:10.000Z",
      JSON.stringify({
        title: "Docs Checker",
        model: null,
        prompt: "Verify README links and screenshots",
        nativeTaskRef: { driver: "antigravity", nativeId: "call_999999999999999999" },
      }),
    );
    db.close();

    const monitor = new TelemetryMonitor({
      sqlitePath: dbPath,
      antigravityBrainDirs: [brainDir],
      claudeProjectsDir: path.join(dir, "empty-claude"),
      claudeSettingsPath: path.join(dir, "missing-settings.json"),
      codexConfigPath: path.join(dir, "missing-codex.toml"),
      env: {},
    });

    const snap = monitor.getThreadSnapshot("th-real-agy");
    expect(snap).not.toBeNull();
    // Both SQLite rows enriched in place with zero duplicate transcript-only rows.
    expect(snap?.subagents).toHaveLength(2);

    const gifSub = snap?.subagents.find((s) => s.title === "HUD GIF Renderer");
    expect(gifSub?.source).toBe("antigravity_transcript");
    expect(gifSub?.model).toBe("gemini-4-neon-high");
    expect(gifSub?.status).toBe("running");
    expect(gifSub?.context?.usedTokens).toBe(157_612);
    expect(gifSub?.context?.maxTokens).toBe(1_048_576);
    expect(gifSub?.cumulative?.totalTokens).toBe(157_710);

    const docsSub = snap?.subagents.find((s) => s.title === "Docs Checker");
    expect(docsSub?.source).toBe("antigravity_transcript");
    expect(docsSub?.model).toBe("gemini-4-neon-flash");
    expect(docsSub?.context?.usedTokens).toBe(11_000);
    expect(docsSub?.cumulative?.totalTokens).toBe(11_200);
  });
});
