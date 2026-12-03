import { afterEach, describe, expect, it } from "vitest";

import {
  decodeProjectionIds,
  hydrateRemoteThreadFromIndexedDb,
  installPassiveWebSocketObserver,
  isThreadSnapshotFetchUrl,
  RemoteTelemetryStore,
  resetRemoteTelemetryStoreForTests,
} from "../src/ui/remoteTelemetry.js";

afterEach(() => {
  resetRemoteTelemetryStoreForTests();
});

describe("decodeProjectionIds", () => {
  it("resolves string-interned id, *Id, *Ids, and nested item fields", () => {
    const ids = ["thread-pi", "pt-1", "turn-1", "handoff-a", "handoff-b", "node-1"];
    const projection: Record<string, unknown> = {
      thread: { id: 0, activeProviderThreadId: 1, title: "Pi Chat" },
      providerThreads: [{ id: 1, appThreadId: 0, handoffIds: [3, 4], status: "active" }],
      providerTurns: [{ id: 2, providerThreadId: 1, ordinal: 1 }],
      visibleTurnItems: [{ id: 2, item: { id: 5, providerThreadId: 1 } }],
    };

    decodeProjectionIds(projection, ids);

    expect(projection["thread"]).toEqual({
      id: "thread-pi",
      activeProviderThreadId: "pt-1",
      title: "Pi Chat",
    });
    expect(projection["providerThreads"]).toEqual([
      {
        id: "pt-1",
        appThreadId: "thread-pi",
        handoffIds: ["handoff-a", "handoff-b"],
        status: "active",
      },
    ]);
    expect(projection["providerTurns"]).toEqual([
      { id: "turn-1", providerThreadId: "pt-1", ordinal: 1 },
    ]);
    expect(projection["visibleTurnItems"]).toEqual([
      { id: "turn-1", item: { id: "node-1", providerThreadId: "pt-1" } },
    ]);
  });
});

describe("RemoteTelemetryStore", () => {
  it("parses interned Effect RPC Chunk snapshots (including ArrayBuffer frames) into ThreadSnapshots", () => {
    const store = new RemoteTelemetryStore();
    const chunk = {
      _tag: "Chunk",
      requestId: 7,
      values: [
        {
          kind: "snapshot",
          snapshotSequence: 12,
          ids: ["thread-pi", "pt-claude", "turn-1", "turn-2", "sub-1"],
          projection: {
            thread: {
              id: 0,
              title: "Raspberry Pi Build",
              providerInstanceId: "claudeAgent",
              activeProviderThreadId: 1,
              updatedAt: "2026-12-03T12:10:00Z",
            },
            providerThreads: [
              {
                id: 1,
                driver: "claudeAgent",
                providerInstanceId: "claudeAgent",
                appThreadId: 0,
                status: "active",
                contextUsage: {
                  usedTokens: 120_000,
                  maxTokens: 1_000_000,
                  autoCompactThreshold: 200_000,
                },
                createdAt: "2026-12-03T12:00:00Z",
                updatedAt: "2026-12-03T12:10:00Z",
              },
            ],
            providerTurns: [
              {
                id: 2,
                providerThreadId: 1,
                ordinal: 1,
                status: "completed",
                startedAt: "2026-12-03T12:01:00Z",
                completedAt: "2026-12-03T12:02:00Z",
                model: "claude-opus-4-6",
                tokenUsage: {
                  usedTokens: 80_000,
                  maxTokens: 1_000_000,
                  promptCacheTtlMs: 3_600_000,
                  updatedAt: "2026-12-03T12:02:00Z",
                },
                turnTokenUsage: {
                  usageScope: "main_agent",
                  usageStatus: "complete",
                  inputTokens: 80_000,
                  cachedInputTokens: 0,
                  cacheCreationTokens: 75_000,
                  outputTokens: 2_000,
                  models: ["claude-opus-4-6"],
                },
              },
              {
                id: 3,
                providerThreadId: 1,
                ordinal: 2,
                status: "completed",
                startedAt: "2026-12-03T12:08:00Z",
                completedAt: "2026-12-03T12:10:00Z",
                tokenUsage: {
                  usedTokens: 120_000,
                  maxTokens: 1_000_000,
                  promptCacheTtlMs: 3_600_000,
                  updatedAt: "2026-12-03T12:10:00Z",
                },
                turnTokenUsage: {
                  usageScope: "main_agent",
                  usageStatus: "complete",
                  inputTokens: 120_000,
                  cachedInputTokens: 108_000,
                  cacheCreationTokens: 8_000,
                  outputTokens: 3_000,
                  models: ["claude-opus-4-6"],
                },
              },
            ],
            subagents: [
              {
                id: 4,
                threadId: 0,
                origin: "provider_native",
                driver: "claudeAgent",
                providerInstanceId: "claudeAgent",
                title: "Remote Explorer",
                model: "claude-sonnet-4-6",
                status: "running",
                startedAt: "2026-12-03T12:09:00Z",
                completedAt: null,
                updatedAt: "2026-12-03T12:10:00Z",
              },
            ],
            runs: [],
            messages: [],
          },
        },
      ],
    };

    const bytes = new TextEncoder().encode(JSON.stringify([chunk])).buffer;
    const touched = store.ingestRawFrame(bytes);
    expect(touched).toEqual(["thread-pi"]);

    const snap = store.getSnapshot("thread-pi");
    expect(snap).not.toBeNull();
    expect(snap!.title).toBe("Raspberry Pi Build");
    expect(snap!.provider).toBe("claudeAgent");
    expect(snap!.parent.model).toBe("claude-opus-4-6");
    expect(snap!.parent.source).toBe("remote_stream");
    expect(snap!.parent.context).toEqual({
      usedTokens: 120_000,
      maxTokens: 200_000,
      rawMaxTokens: 1_000_000,
      autoCompactTokens: 200_000,
      autoCompactSource: "catalog",
      ratio: 0.6,
    });
    expect(snap!.parent.cumulative).toEqual({
      totalTokens: 205_000,
      inputTokens: 200_000,
      uncachedInputTokens: 9_000,
      cachedInputTokens: 108_000,
      cacheCreationTokens: 83_000,
      outputTokens: 5_000,
      reasoningTokens: 0,
      requestCount: 2,
    });
    expect(snap!.subagents).toHaveLength(1);
    expect(snap!.subagents[0]?.title).toBe("Remote Explorer");
    expect(snap!.activeAgentCount).toBe(1);
    expect(snap!.smartCache).toMatchObject({
      hitRatio: 0.9,
      ttlSeconds: 3600,
      ttlSource: "exact_claude_1h",
    });
  });

  it("applies live event deltas, preserves turn tokenUsage across partial updates, handles /clear, and enriches child subagents", () => {
    const store = new RemoteTelemetryStore();
    const notified: string[] = [];
    store.subscribe((id) => notified.push(id));

    // Parent snapshot with a delegated child thread subagent.
    store.ingestRawFrame(
      JSON.stringify({
        _tag: "Chunk",
        requestId: 1,
        values: [
          {
            kind: "snapshot",
            projection: {
              thread: {
                id: "thread-parent",
                title: "Parent Remote",
                providerInstanceId: "codex",
                activeProviderThreadId: "pt-p",
              },
              providerThreads: [
                {
                  id: "pt-p",
                  driver: "codex",
                  appThreadId: "thread-parent",
                  status: "active",
                  contextUsage: { usedTokens: 50_000, maxTokens: 200_000 },
                },
              ],
              providerTurns: [
                {
                  id: "t-1",
                  providerThreadId: "pt-p",
                  ordinal: 1,
                  status: "running",
                  startedAt: "2026-12-03T12:00:00Z",
                  tokenUsage: {
                    usedTokens: 50_000,
                    maxTokens: 200_000,
                    inputTokens: 50_000,
                    cachedInputTokens: 40_000,
                    outputTokens: 1_000,
                  },
                },
              ],
              subagents: [
                {
                  id: "sub-child",
                  threadId: "thread-parent",
                  origin: "app_owned",
                  driver: "codex",
                  childThreadId: "thread-child",
                  title: "Delegated Worker",
                  status: "running",
                },
              ],
              runs: [],
              messages: [],
            },
          },
        ],
      }),
    );

    // Partial provider-turn.updated omits tokenUsage -> existing tokenUsage is preserved.
    store.ingestRawFrame(
      JSON.stringify({
        _tag: "Chunk",
        requestId: 1,
        values: [
          {
            kind: "event",
            sequence: 2,
            event: {
              type: "provider-turn.updated",
              threadId: "thread-parent",
              occurredAt: "2026-12-03T12:01:00Z",
              payload: {
                id: "t-1",
                providerThreadId: "pt-p",
                ordinal: 1,
                status: "completed",
                completedAt: "2026-12-03T12:01:00Z",
                model: "gpt-5.4",
              },
            },
          },
        ],
      }),
    );

    let snap = store.getSnapshot("thread-parent")!;
    expect(snap.parent.model).toBe("gpt-5.4");
    expect(snap.parent.cumulative?.totalTokens).toBe(51_000);

    // Child thread snapshot arrives -> enriches parent's subagent and notifies parent thread too.
    notified.length = 0;
    store.ingestRawFrame(
      JSON.stringify({
        _tag: "Chunk",
        requestId: 2,
        values: [
          {
            kind: "snapshot",
            projection: {
              thread: { id: "thread-child", title: "Worker", activeProviderThreadId: "pt-c" },
              providerThreads: [
                {
                  id: "pt-c",
                  driver: "codex",
                  appThreadId: "thread-child",
                  status: "active",
                  contextUsage: { usedTokens: 25_000, maxTokens: 200_000 },
                },
              ],
              providerTurns: [
                {
                  id: "tc-1",
                  providerThreadId: "pt-c",
                  ordinal: 1,
                  status: "completed",
                  turnTokenUsage: {
                    usageScope: "main_agent",
                    usageStatus: "complete",
                    inputTokens: 25_000,
                    cachedInputTokens: 10_000,
                    outputTokens: 2_000,
                  },
                },
              ],
              subagents: [],
              runs: [],
              messages: [],
            },
          },
        ],
      }),
    );

    expect(notified).toContain("thread-child");
    expect(notified).toContain("thread-parent");
    snap = store.getSnapshot("thread-parent")!;
    expect(snap.subagents[0]?.context?.usedTokens).toBe(25_000);
    expect(snap.subagents[0]?.source).toBe("remote_stream");
    expect(snap.totals?.totalTokens).toBe(78_000);

    // /clear message resets lead context to 0 while keeping prior maxTokens.
    store.ingestRawFrame(
      JSON.stringify({
        _tag: "Chunk",
        requestId: 1,
        values: [
          {
            kind: "event",
            sequence: 3,
            event: {
              type: "message.updated",
              threadId: "thread-parent",
              occurredAt: "2026-12-03T12:05:00Z",
              payload: {
                id: "m-clear",
                role: "user",
                text: "/clear",
                createdAt: "2026-12-03T12:05:00Z",
              },
            },
          },
        ],
      }),
    );

    snap = store.getSnapshot("thread-parent")!;
    expect(snap.parent.context).toEqual({ usedTokens: 0, maxTokens: 200_000, ratio: 0 });

    // Irrelevant frames (Pong, Exit, malformed JSON) are safely ignored.
    expect(store.ingestRawFrame('{"_tag":"Pong"}')).toEqual([]);
    expect(store.ingestRawFrame("not-json")).toEqual([]);
    expect(store.ingestRawFrame({ invalid: true })).toEqual([]);
  });
});

describe("installPassiveWebSocketObserver", () => {
  it("wraps global WebSocket passively, preserves instanceof/constants, and transfers state across hot-reload", () => {
    class FakeWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readonly url: string;
      private readonly listeners = new Map<string, Array<(evt: { data: unknown }) => void>>();

      constructor(url: string) {
        this.url = url;
      }

      addEventListener(type: string, fn: (evt: { data: unknown }) => void): void {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }

      emitMessage(data: unknown): void {
        for (const fn of this.listeners.get("message") ?? []) {
          fn({ data });
        }
      }
    }

    const fakeWin: Record<string, unknown> = { WebSocket: FakeWebSocket };
    const store1 = installPassiveWebSocketObserver(fakeWin);

    const WsCtor = fakeWin["WebSocket"] as typeof FakeWebSocket;
    expect(WsCtor.OPEN).toBe(1);
    const socket = new WsCtor("ws://raspberrypi.local:3773/ws");
    expect(socket instanceof FakeWebSocket).toBe(true);
    expect(socket instanceof WsCtor).toBe(true);

    socket.emitMessage(
      JSON.stringify({
        _tag: "Chunk",
        requestId: 1,
        values: [
          {
            kind: "snapshot",
            projection: {
              thread: { id: "remote-1", title: "Pi Session", activeProviderThreadId: "pt-1" },
              providerThreads: [
                {
                  id: "pt-1",
                  driver: "claudeAgent",
                  appThreadId: "remote-1",
                  status: "idle",
                  contextUsage: { usedTokens: 42_000, maxTokens: 200_000 },
                },
              ],
              providerTurns: [],
              subagents: [],
              runs: [],
              messages: [],
            },
          },
        ],
      }),
    );

    expect(store1.getSnapshot("remote-1")?.parent.context?.usedTokens).toBe(42_000);

    // Simulate hot-reload of ui.js: fresh module store re-attaches to existing tap & inherits cached threads.
    resetRemoteTelemetryStoreForTests();
    const store2 = installPassiveWebSocketObserver(fakeWin);
    expect(fakeWin["WebSocket"]).toBe(WsCtor);
    expect(store2.getSnapshot("remote-1")?.parent.context?.usedTokens).toBe(42_000);

    // Existing open socket continues delivering new frames to the reloaded store.
    socket.emitMessage(
      JSON.stringify({
        _tag: "Chunk",
        requestId: 1,
        values: [
          {
            kind: "event",
            sequence: 2,
            event: {
              type: "provider-thread.updated",
              threadId: "remote-1",
              occurredAt: "2026-12-03T12:20:00Z",
              payload: {
                id: "pt-1",
                driver: "claudeAgent",
                appThreadId: "remote-1",
                status: "active",
                contextUsage: { usedTokens: 84_000, maxTokens: 200_000 },
              },
            },
          },
        ],
      }),
    );
    expect(store2.getSnapshot("remote-1")?.parent.context?.usedTokens).toBe(84_000);
  });

  it("passively observes window.fetch thread snapshots and upgrades a v0.2.3 WS-only tap on hot-reload", async () => {
    expect(isThreadSnapshotFetchUrl("/api/orchestration/threads/t-1")).toBe(true);
    expect(
      isThreadSnapshotFetchUrl(
        "http://100.64.0.10:3773/api/orchestration/threads/t-1/bounded?deferWork=true&compactIds=true",
      ),
    ).toBe(true);
    expect(isThreadSnapshotFetchUrl("/proxy/env-a/api/orchestration/threads/t-1")).toBe(true);
    expect(isThreadSnapshotFetchUrl("/api/orchestration/threads/t-1/transcript")).toBe(false);
    expect(isThreadSnapshotFetchUrl("/api/orchestration/threads/t-1/history?cursor=1")).toBe(
      false,
    );
    expect(isThreadSnapshotFetchUrl("/api/orchestration/shell")).toBe(false);

    const boundedBody = JSON.stringify({
      snapshotSequence: 9,
      ids: ["thread-http-1", "pt-http-1", "turn-http-1"],
      projection: {
        thread: {
          id: 0,
          title: "HTTP Bounded Remote",
          providerInstanceId: "claudeAgent",
          activeProviderThreadId: 1,
        },
        providerThreads: [
          {
            id: 1,
            driver: "claudeAgent",
            appThreadId: 0,
            status: "idle",
            contextUsage: { usedTokens: 64_000, maxTokens: 200_000 },
          },
        ],
        providerTurns: [
          {
            id: 2,
            providerThreadId: 1,
            ordinal: 1,
            status: "completed",
            turnTokenUsage: {
              usageScope: "main_agent",
              usageStatus: "complete",
              inputTokens: 64_000,
              cachedInputTokens: 48_000,
              outputTokens: 1_500,
              models: ["claude-sonnet-4-6"],
            },
          },
        ],
        subagents: [],
        runs: [],
        messages: [],
      },
    });

    const nativeFetch = async (input: unknown) => {
      const url = typeof input === "string" ? input : String((input as { url?: string }).url ?? "");
      if (url.includes("/bounded")) {
        return new Response(boundedBody, {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/transcript")) {
        return new Response(JSON.stringify({ projection: { thread: { id: "should-ignore" } } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    // Simulate a running v0.2.3 window that already had __contexthudWsTap without fetchInstalled.
    const fakeWin: Record<string, unknown> = {
      fetch: nativeFetch,
      __contexthudWsTap: {
        installed: true,
        onFrame: null,
        getState: () => ({ threads: [] }),
      },
    };

    const store = installPassiveWebSocketObserver(fakeWin);
    const wrappedFetch = fakeWin["fetch"] as typeof nativeFetch;
    expect(wrappedFetch).not.toBe(nativeFetch);

    // Caller still receives an untouched, unread Response body.
    const res = await wrappedFetch(
      "http://phoenix.local:3773/api/orchestration/threads/thread-http-1/bounded?compactIds=true",
    );
    expect(res.status).toBe(200);
    const callerJson = (await res.json()) as { snapshotSequence: number };
    expect(callerJson.snapshotSequence).toBe(9);

    // Non-snapshot endpoint is ignored.
    await wrappedFetch("http://phoenix.local:3773/api/orchestration/threads/thread-http-1/transcript");
    await new Promise((resolve) => setTimeout(resolve, 0));

    const snap = store.getSnapshot("thread-http-1");
    expect(snap).not.toBeNull();
    expect(snap?.parent.context?.usedTokens).toBe(64_000);
    expect(snap?.parent.model).toBe("claude-sonnet-4-6");
    expect(snap?.parent.cumulative?.totalTokens).toBe(65_500);
    expect(store.getSnapshot("should-ignore")).toBeNull();

    // Subsequent hot-reload does not double-wrap window.fetch.
    resetRemoteTelemetryStoreForTests();
    const store2 = installPassiveWebSocketObserver(fakeWin);
    expect(fakeWin["fetch"]).toBe(wrappedFetch);
    expect(store2.getSnapshot("thread-http-1")?.parent.context?.usedTokens).toBe(64_000);
  });
});

describe("RemoteTelemetryStore live-event fallback & IndexedDB hydration", () => {
  it("initializes state from live delta events without a prior snapshot and merges cached IDB history safely", () => {
    const store = new RemoteTelemetryStore();

    // Irrelevant message.updated does not create an empty shell.
    expect(
      store.ingestRawFrame(
        JSON.stringify({
          _tag: "Chunk",
          requestId: 1,
          values: [
            {
              kind: "event",
              sequence: 1,
              event: {
                type: "message.updated",
                threadId: "thread-empty",
                occurredAt: "2026-12-03T13:00:00Z",
                payload: { id: "m-1", role: "assistant", text: "hello" },
              },
            },
          ],
        }),
      ),
    ).toEqual([]);
    expect(store.hasThread("thread-empty")).toBe(false);

    // Live provider-turn.updated arrives without prior snapshot -> initializes shell and renders usage.
    const touched = store.ingestRawFrame(
      JSON.stringify({
        _tag: "Chunk",
        requestId: 1,
        values: [
          {
            kind: "event",
            sequence: 5,
            event: {
              type: "provider-turn.updated",
              threadId: "thread-delta",
              occurredAt: "2026-12-03T13:05:00Z",
              payload: {
                id: "turn-2",
                providerThreadId: "pt-1",
                ordinal: 2,
                status: "completed",
                startedAt: "2026-12-03T13:04:00Z",
                completedAt: "2026-12-03T13:05:00Z",
                model: "gpt-5.4",
                tokenUsage: { usedTokens: 90_000, maxTokens: 200_000 },
                turnTokenUsage: {
                  usageScope: "main_agent",
                  usageStatus: "complete",
                  inputTokens: 90_000,
                  cachedInputTokens: 70_000,
                  outputTokens: 2_000,
                  models: ["gpt-5.4"],
                },
              },
            },
          },
        ],
      }),
    );
    expect(touched).toEqual(["thread-delta"]);
    expect(store.hasFullSnapshot("thread-delta")).toBe(false);
    expect(store.getSnapshot("thread-delta")?.parent.context?.usedTokens).toBe(90_000);

    // Cached IndexedDB snapshot arrives with older turn-1 -> merges historical turn-1 while preserving newer live turn-2!
    const cachedRecord = JSON.stringify({
      schemaVersion: 5,
      environmentId: "env-pc",
      threadId: "thread-delta",
      snapshot: {
        snapshotSequence: 3,
        projection: {
          thread: {
            id: "thread-delta",
            title: "Motion Graphics",
            providerInstanceId: "codex",
            activeProviderThreadId: "pt-1",
            updatedAt: "2026-12-03T13:02:00Z",
          },
          providerThreads: [
            {
              id: "pt-1",
              driver: "codex",
              appThreadId: "thread-delta",
              status: "idle",
              contextUsage: { usedTokens: 40_000, maxTokens: 200_000 },
              updatedAt: "2026-12-03T13:02:00Z",
            },
          ],
          providerTurns: [
            {
              id: "turn-1",
              providerThreadId: "pt-1",
              ordinal: 1,
              status: "completed",
              startedAt: "2026-12-03T13:01:00Z",
              completedAt: "2026-12-03T13:02:00Z",
              turnTokenUsage: {
                usageScope: "main_agent",
                usageStatus: "complete",
                inputTokens: 40_000,
                cachedInputTokens: 0,
                outputTokens: 1_000,
                models: ["gpt-5.4"],
              },
            },
          ],
          subagents: [],
          runs: [],
          messages: [],
        },
      },
    });

    const ingested = store.ingestCachedThreadRecord(cachedRecord, "thread-delta");
    expect(ingested.threadId).toBe("thread-delta");
    expect(store.hasFullSnapshot("thread-delta")).toBe(true);

    const merged = store.getSnapshot("thread-delta")!;
    expect(merged.title).toBe("Motion Graphics");
    expect(merged.parent.cumulative?.requestCount).toBe(2);
    expect(merged.parent.cumulative?.totalTokens).toBe(41_000 + 92_000);

    // Subsequent stale cache ingest is ignored once a full snapshot is present.
    expect(store.ingestCachedThreadRecord(cachedRecord, "thread-delta").threadId).toBeNull();
  });

  it("hydrates idle remote threads and delegated child threads from IndexedDB read-only without upgrading", async () => {
    const records = new Map<string, string>();
    records.set(
      "env-pc:thread-idle",
      JSON.stringify({
        schemaVersion: 5,
        environmentId: "env-pc",
        threadId: "thread-idle",
        snapshot: {
          snapshotSequence: 10,
          projection: {
            thread: {
              id: "thread-idle",
              title: "Older PC Chat",
              providerInstanceId: "claudeAgent",
              activeProviderThreadId: "pt-main",
            },
            providerThreads: [
              {
                id: "pt-main",
                driver: "claudeAgent",
                appThreadId: "thread-idle",
                status: "idle",
                contextUsage: { usedTokens: 110_000, maxTokens: 200_000 },
              },
            ],
            providerTurns: [
              {
                id: "t-1",
                providerThreadId: "pt-main",
                ordinal: 1,
                status: "completed",
                turnTokenUsage: {
                  usageScope: "main_agent",
                  usageStatus: "complete",
                  inputTokens: 110_000,
                  cachedInputTokens: 90_000,
                  outputTokens: 3_000,
                  models: ["claude-opus-4-6"],
                },
              },
            ],
            subagents: [
              {
                id: "sub-1",
                threadId: "thread-idle",
                origin: "app_owned",
                driver: "claudeAgent",
                childThreadId: "thread-child-idle",
                title: "Cached Worker",
                status: "completed",
              },
            ],
            runs: [],
            messages: [],
          },
        },
      }),
    );
    records.set(
      "env-pc:thread-child-idle",
      JSON.stringify({
        schemaVersion: 5,
        environmentId: "env-pc",
        threadId: "thread-child-idle",
        snapshot: {
          snapshotSequence: 4,
          projection: {
            thread: { id: "thread-child-idle", title: "Cached Worker", activeProviderThreadId: "pt-c" },
            providerThreads: [
              {
                id: "pt-c",
                driver: "claudeAgent",
                appThreadId: "thread-child-idle",
                status: "idle",
                contextUsage: { usedTokens: 30_000, maxTokens: 200_000 },
              },
            ],
            providerTurns: [],
            subagents: [],
            runs: [],
            messages: [],
          },
        },
      }),
    );

    let closedCount = 0;
    const makeReq = <T,>(result: T): IDBRequest<T> => {
      const listeners = new Map<string, Array<() => void>>();
      const req = {
        result,
        error: null,
        addEventListener(type: string, cb: () => void) {
          const list = listeners.get(type) ?? [];
          list.push(cb);
          listeners.set(type, list);
        },
      };
      queueMicrotask(() => {
        for (const cb of listeners.get("success") ?? []) cb();
      });
      return req as unknown as IDBRequest<T>;
    };

    const fakeDb = {
      objectStoreNames: { contains: (name: string) => name === "thread" },
      addEventListener() {},
      close() {
        closedCount += 1;
      },
      transaction(_name: string, mode: string) {
        expect(mode).toBe("readonly");
        return {
          objectStore() {
            return {
              get: (key: string) => makeReq(records.get(key)),
              getAllKeys: () => makeReq(Array.from(records.keys())),
            };
          },
        };
      },
    };

    const fakeIdb = {
      databases: async () => [{ name: "t3code:connection-runtime", version: 5 }],
      open(name: string, version?: number) {
        expect(name).toBe("t3code:connection-runtime");
        expect(version).toBeUndefined();
        return makeReq(fakeDb);
      },
    } as unknown as IDBFactory;

    // 1. Direct environmentId match hydrates parent AND delegated child thread, then closes handle.
    const store1 = new RemoteTelemetryStore();
    const ok1 = await hydrateRemoteThreadFromIndexedDb(store1, {
      threadId: "thread-idle",
      environmentId: "env-pc",
      indexedDb: fakeIdb,
    });
    expect(ok1).toBe(true);
    expect(closedCount).toBe(1);
    const snap1 = store1.getSnapshot("thread-idle")!;
    expect(snap1.title).toBe("Older PC Chat");
    expect(snap1.parent.context?.usedTokens).toBe(110_000);
    expect(snap1.subagents[0]?.context?.usedTokens).toBe(30_000);

    // 2. Mismatched route environmentId still finds thread via getAllKeys suffix fallback.
    const store2 = new RemoteTelemetryStore();
    const ok2 = await hydrateRemoteThreadFromIndexedDb(store2, {
      threadId: "thread-idle",
      environmentId: "env-other",
      indexedDb: fakeIdb,
    });
    expect(ok2).toBe(true);
    expect(store2.getSnapshot("thread-idle")?.parent.context?.usedTokens).toBe(110_000);

    // 3. When DB does not exist in databases(), open() is never called.
    let openCalled = false;
    const missingIdb = {
      databases: async () => [],
      open() {
        openCalled = true;
        return makeReq(fakeDb);
      },
    } as unknown as IDBFactory;
    const store3 = new RemoteTelemetryStore();
    expect(
      await hydrateRemoteThreadFromIndexedDb(store3, {
        threadId: "thread-idle",
        environmentId: "env-pc",
        indexedDb: missingIdb,
      }),
    ).toBe(false);
    expect(openCalled).toBe(false);

    // 4. If upgradeneeded ever fires, transaction is aborted immediately and returns false.
    let aborted = false;
    const upgradeIdb = {
      open() {
        const listeners = new Map<string, Array<() => void>>();
        const req = {
          result: fakeDb,
          transaction: {
            abort() {
              aborted = true;
            },
          },
          addEventListener(type: string, cb: () => void) {
            const list = listeners.get(type) ?? [];
            list.push(cb);
            listeners.set(type, list);
          },
        };
        queueMicrotask(() => {
          for (const cb of listeners.get("upgradeneeded") ?? []) cb();
        });
        return req;
      },
    } as unknown as IDBFactory;
    const store4 = new RemoteTelemetryStore();
    expect(
      await hydrateRemoteThreadFromIndexedDb(store4, {
        threadId: "thread-idle",
        environmentId: "env-pc",
        indexedDb: upgradeIdb,
      }),
    ).toBe(false);
    expect(aborted).toBe(true);
  });
});
