import {
  buildContextOccupancy,
  fromT3TokenUsageFallback,
  fromT3TurnTokenUsage,
  sumCumulative,
} from "../telemetry/math.js";
import { buildSmartCacheInfo, learnObservedCacheTtl } from "../telemetry/smartCache.js";
import type { ProviderTurnRow } from "../telemetry/sqliteReader.js";
import type {
  AgentMetrics,
  ContextOccupancy,
  CumulativeUsage,
  ThreadSnapshot,
  UsageSource,
} from "../telemetry/types.js";

const MAX_CACHED_THREADS = 40;
const ACTIVE_STATUSES = new Set(["running", "starting", "queued", "preparing", "waiting", "pending"]);
const RELEVANT_FRAME_MARKERS = [
  '"projection"',
  '"provider-thread.updated"',
  '"provider-turn.updated"',
  '"subagent.updated"',
  '"message.updated"',
  '"run.created"',
  '"run.updated"',
  '"thread.',
] as const;

interface RemoteProviderThread {
  readonly id: string;
  readonly driver: string | null;
  readonly providerInstanceId: string | null;
  readonly appThreadId: string | null;
  readonly status: string;
  readonly contextUsage: Record<string, unknown> | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

interface RemoteProviderTurn {
  readonly id: string;
  readonly providerThreadId: string;
  readonly ordinal: number;
  readonly status: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly model: string | null;
  readonly tokenUsage: Record<string, unknown> | null;
  readonly turnTokenUsage: Record<string, unknown> | null;
  readonly raw: Record<string, unknown>;
}

interface RemoteSubagent {
  readonly id: string;
  readonly threadId: string;
  readonly origin: string | null;
  readonly driver: string | null;
  readonly providerInstanceId: string | null;
  readonly providerThreadId: string | null;
  readonly childThreadId: string | null;
  readonly title: string;
  readonly model: string | null;
  readonly status: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly updatedAt: string | null;
}

interface RemoteRun {
  readonly id: string;
  readonly ordinal: number;
  readonly providerInstanceId: string | null;
  readonly model: string | null;
}

interface RemoteThreadState {
  threadId: string;
  title: string;
  providerInstanceId: string | null;
  modelSelectionModel: string | null;
  activeProviderThreadId: string | null;
  updatedAt: string | null;
  latestClearAt: string | null;
  providerThreads: Record<string, RemoteProviderThread>;
  providerTurns: Record<string, RemoteProviderTurn>;
  subagents: Record<string, RemoteSubagent>;
  runs: Record<string, RemoteRun>;
  lastTouchedMs: number;
}

export interface SerializedRemoteTelemetryState {
  readonly threads: readonly RemoteThreadState[];
}

interface ContextHudWsTapState {
  installed: boolean;
  onFrame: ((data: unknown) => void) | null;
  getState: (() => SerializedRemoteTelemetryState) | null;
}

const WS_TAP_KEY = "__contexthudWsTap";

let sharedTextDecoder: TextDecoder | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asPositiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : null;
}

function extractModelFromSelection(sel: unknown): string | null {
  if (!isRecord(sel)) return null;
  return asNonEmptyString(sel["model"]);
}

function isIdKey(key: string): boolean {
  return key === "id" || key.endsWith("Id");
}

function isIdsKey(key: string): boolean {
  return key.endsWith("Ids");
}

function decodeInternedObject(obj: Record<string, unknown>, ids: readonly unknown[]): void {
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (typeof val === "number") {
      if (isIdKey(key) && val >= 0 && val < ids.length) {
        obj[key] = ids[val];
      }
    } else if (Array.isArray(val)) {
      if (isIdsKey(key)) {
        for (let i = 0; i < val.length; i += 1) {
          const entry = val[i];
          if (typeof entry === "number" && entry >= 0 && entry < ids.length) {
            val[i] = ids[entry];
          }
        }
      }
    } else if (key === "item" && isRecord(val)) {
      decodeInternedObject(val, ids);
    }
  }
}

/**
 * Decodes T3 Code's string-interned snapshot `ids` table in place on a freshly parsed projection.
 * Mirrors T3's client-side `hH` decoder for `id`, `*Id`, `*Ids`, and nested `item` objects.
 */
export function decodeProjectionIds(
  projection: Record<string, unknown>,
  ids: readonly unknown[],
): void {
  for (const key of Object.keys(projection)) {
    const val = projection[key];
    if (Array.isArray(val)) {
      for (const el of val) {
        if (isRecord(el)) decodeInternedObject(el, ids);
      }
    } else if (isRecord(val)) {
      decodeInternedObject(val, ids);
    }
  }
}

function decodeFrameToText(rawData: unknown): string | null {
  if (typeof rawData === "string") return rawData;
  if (rawData instanceof ArrayBuffer) {
    sharedTextDecoder ??= new TextDecoder();
    return sharedTextDecoder.decode(rawData);
  }
  if (ArrayBuffer.isView(rawData)) {
    sharedTextDecoder ??= new TextDecoder();
    return sharedTextDecoder.decode(rawData);
  }
  return null;
}

function parseProviderThread(raw: Record<string, unknown>): RemoteProviderThread | null {
  const id = asNonEmptyString(raw["id"]);
  if (!id) return null;
  return {
    id,
    driver: asNonEmptyString(raw["driver"]),
    providerInstanceId: asNonEmptyString(raw["providerInstanceId"]),
    appThreadId: asNonEmptyString(raw["appThreadId"]),
    status: asNonEmptyString(raw["status"]) ?? "idle",
    contextUsage: isRecord(raw["contextUsage"]) ? raw["contextUsage"] : null,
    createdAt: asNonEmptyString(raw["createdAt"]),
    updatedAt: asNonEmptyString(raw["updatedAt"]),
  };
}

function parseProviderTurn(
  raw: Record<string, unknown>,
  existing?: RemoteProviderTurn,
): RemoteProviderTurn | null {
  const id = asNonEmptyString(raw["id"]);
  const providerThreadId = asNonEmptyString(raw["providerThreadId"]) ?? existing?.providerThreadId;
  if (!id || !providerThreadId) return null;
  const ordinal =
    typeof raw["ordinal"] === "number" && Number.isFinite(raw["ordinal"])
      ? Math.trunc(raw["ordinal"])
      : (existing?.ordinal ?? 0);
  const tokenUsage = isRecord(raw["tokenUsage"])
    ? raw["tokenUsage"]
    : (existing?.tokenUsage ?? null);
  const turnTokenUsage = isRecord(raw["turnTokenUsage"])
    ? raw["turnTokenUsage"]
    : (existing?.turnTokenUsage ?? null);
  return {
    id,
    providerThreadId,
    ordinal,
    status: asNonEmptyString(raw["status"]) ?? existing?.status ?? "completed",
    startedAt: asNonEmptyString(raw["startedAt"]) ?? existing?.startedAt ?? null,
    completedAt: asNonEmptyString(raw["completedAt"]) ?? existing?.completedAt ?? null,
    model: asNonEmptyString(raw["model"]) ?? existing?.model ?? null,
    tokenUsage,
    turnTokenUsage,
    raw,
  };
}

function parseSubagent(
  raw: Record<string, unknown>,
  fallbackThreadId: string,
  existing?: RemoteSubagent,
): RemoteSubagent | null {
  const id = asNonEmptyString(raw["id"]);
  if (!id) return null;
  const model =
    asNonEmptyString(raw["executedModel"]) ??
    asNonEmptyString(raw["model"]) ??
    extractModelFromSelection(raw["modelSelection"]) ??
    existing?.model ??
    null;
  return {
    id,
    threadId: asNonEmptyString(raw["threadId"]) ?? existing?.threadId ?? fallbackThreadId,
    origin: asNonEmptyString(raw["origin"]) ?? existing?.origin ?? null,
    driver: asNonEmptyString(raw["driver"]) ?? existing?.driver ?? null,
    providerInstanceId:
      asNonEmptyString(raw["providerInstanceId"]) ?? existing?.providerInstanceId ?? null,
    providerThreadId:
      asNonEmptyString(raw["providerThreadId"]) ?? existing?.providerThreadId ?? null,
    childThreadId: asNonEmptyString(raw["childThreadId"]) ?? existing?.childThreadId ?? null,
    title: asNonEmptyString(raw["title"]) ?? existing?.title ?? id,
    model,
    status: asNonEmptyString(raw["status"]) ?? existing?.status ?? "idle",
    startedAt: asNonEmptyString(raw["startedAt"]) ?? existing?.startedAt ?? null,
    completedAt: asNonEmptyString(raw["completedAt"]) ?? existing?.completedAt ?? null,
    updatedAt: asNonEmptyString(raw["updatedAt"]) ?? existing?.updatedAt ?? null,
  };
}

function parseRun(raw: Record<string, unknown>): RemoteRun | null {
  const id = asNonEmptyString(raw["id"]);
  if (!id) return null;
  const ordinal =
    typeof raw["ordinal"] === "number" && Number.isFinite(raw["ordinal"])
      ? Math.trunc(raw["ordinal"])
      : 0;
  return {
    id,
    ordinal,
    providerInstanceId: asNonEmptyString(raw["providerInstanceId"]),
    model: extractModelFromSelection(raw["modelSelection"]),
  };
}

function isClearMessage(raw: Record<string, unknown>): boolean {
  return raw["role"] === "user" && typeof raw["text"] === "string" && raw["text"].trim() === "/clear";
}

function pickLaterIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  const ma = Date.parse(a);
  const mb = Date.parse(b);
  if (!Number.isFinite(ma)) return b;
  if (!Number.isFinite(mb)) return a;
  return mb >= ma ? b : a;
}

function buildContextWithStreamAutoCompact(
  usedTokens: number | null | undefined,
  maxTokens: number | null | undefined,
  autoCompactThreshold: unknown,
): ContextOccupancy | null {
  const base = buildContextOccupancy(usedTokens, maxTokens);
  if (!base) return null;
  const threshold = asPositiveInt(autoCompactThreshold);
  const rawMax = base.rawMaxTokens ?? base.maxTokens;
  if (threshold !== null && (rawMax === null || threshold < rawMax)) {
    return {
      usedTokens: base.usedTokens,
      maxTokens: threshold,
      rawMaxTokens: rawMax,
      autoCompactTokens: threshold,
      autoCompactSource: "catalog",
      ratio: Math.min(base.usedTokens / threshold, 1),
    };
  }
  return base;
}

function extractContextFromRemotePt(pt: RemoteProviderThread): ContextOccupancy | null {
  if (!pt.contextUsage) return null;
  return buildContextWithStreamAutoCompact(
    pt.contextUsage["usedTokens"] as number | undefined,
    pt.contextUsage["maxTokens"] as number | undefined,
    pt.contextUsage["autoCompactThreshold"],
  );
}

function extractContextFromRemoteTurns(turns: readonly RemoteProviderTurn[]): ContextOccupancy | null {
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const tu = turns[i]!.tokenUsage;
    if (!tu) continue;
    const used =
      typeof tu["usedTokens"] === "number"
        ? tu["usedTokens"]
        : typeof tu["inputTokens"] === "number"
          ? tu["inputTokens"]
          : undefined;
    const occ = buildContextWithStreamAutoCompact(
      used,
      tu["maxTokens"] as number | undefined,
      tu["autoCompactThreshold"],
    );
    if (occ) return occ;
  }
  return null;
}

function isRemoteTurnReset(turn: RemoteProviderTurn): boolean {
  const raw = turn.raw;
  if (raw["local_command"] === "clear") return true;
  if (raw["trigger"] === "clear") return true;
  if (raw["type"] === "conversation_reset") return true;
  const cmd = raw["command"];
  return typeof cmd === "string" && cmd.trim() === "/clear";
}

function getLastUsageTurnMs(turns: readonly RemoteProviderTurn[]): number | null {
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i]!;
    if (turn.turnTokenUsage || turn.tokenUsage) {
      const iso = turn.completedAt ?? turn.startedAt;
      if (!iso) return null;
      const ms = Date.parse(iso);
      return Number.isFinite(ms) ? ms : null;
    }
  }
  return null;
}

function extractModelFromRemoteTurns(turns: readonly RemoteProviderTurn[]): string | null {
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i]!;
    if (turn.turnTokenUsage) {
      const models = turn.turnTokenUsage["models"];
      if (Array.isArray(models)) {
        const first = models.find((m) => typeof m === "string" && m.length > 0);
        if (typeof first === "string") return first;
      }
    }
    if (turn.model) return turn.model;
  }
  return null;
}

function extractCumulativeFromRemoteTurns(turns: readonly RemoteProviderTurn[]): CumulativeUsage | null {
  const perTurn: (CumulativeUsage | null)[] = [];
  for (const turn of turns) {
    if (turn.turnTokenUsage) {
      perTurn.push(fromT3TurnTokenUsage(turn.turnTokenUsage));
      continue;
    }
    if (turn.tokenUsage) {
      perTurn.push(fromT3TokenUsageFallback(turn.tokenUsage));
    }
  }
  return sumCumulative(perTurn);
}

function extractStreamClaudeTtl(
  provider: string,
  turns: readonly RemoteProviderTurn[],
): "1h" | "5m" | null {
  const lower = provider.toLowerCase();
  if (lower !== "claudeagent" && lower !== "claude") return null;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const ttlMs = asPositiveInt(turns[i]!.tokenUsage?.["promptCacheTtlMs"]);
    if (ttlMs !== null) {
      return ttlMs >= 3_000_000 ? "1h" : "5m";
    }
  }
  return null;
}

function toProviderTurnRow(turn: RemoteProviderTurn, threadId: string): ProviderTurnRow {
  const payload: Record<string, unknown> = {};
  if (turn.turnTokenUsage) payload["turnTokenUsage"] = turn.turnTokenUsage;
  if (turn.tokenUsage) payload["tokenUsage"] = turn.tokenUsage;
  return {
    providerTurnId: turn.id,
    providerThreadId: turn.providerThreadId,
    threadId,
    ordinal: turn.ordinal,
    status: turn.status,
    startedAt: turn.startedAt,
    completedAt: turn.completedAt,
    payload,
  };
}

function sortProviderThreads(
  pts: readonly RemoteProviderThread[],
  activeProviderThreadId: string | null,
): RemoteProviderThread[] {
  return [...pts].sort((a, b) => {
    if (activeProviderThreadId) {
      if (a.id === activeProviderThreadId && b.id !== activeProviderThreadId) return -1;
      if (b.id === activeProviderThreadId && a.id !== activeProviderThreadId) return 1;
    }
    const ta = Date.parse(a.updatedAt ?? a.createdAt ?? "") || 0;
    const tb = Date.parse(b.updatedAt ?? b.createdAt ?? "") || 0;
    return tb - ta;
  });
}

function sortTurns(turns: readonly RemoteProviderTurn[]): RemoteProviderTurn[] {
  return [...turns].sort((a, b) => {
    if (a.ordinal !== b.ordinal) return a.ordinal - b.ordinal;
    const ta = Date.parse(a.startedAt ?? a.completedAt ?? "") || 0;
    const tb = Date.parse(b.startedAt ?? b.completedAt ?? "") || 0;
    return ta - tb;
  });
}

function resolveProviderName(
  driver: string | null,
  providerInstanceId: string | null,
  fallback: string,
): string {
  return driver ?? providerInstanceId ?? fallback;
}

export class RemoteTelemetryStore {
  private readonly threads = new Map<string, RemoteThreadState>();
  private readonly listeners = new Set<(threadId: string) => void>();

  exportState(): SerializedRemoteTelemetryState {
    return { threads: Array.from(this.threads.values()) };
  }

  importState(data: SerializedRemoteTelemetryState | null | undefined): void {
    if (!data || !Array.isArray(data.threads)) return;
    for (const entry of data.threads) {
      if (entry && typeof entry.threadId === "string" && entry.threadId.length > 0) {
        this.threads.set(entry.threadId, entry);
      }
    }
    this.evictIfNeeded();
  }

  subscribe(listener: (threadId: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  hasThread(threadId: string): boolean {
    return this.threads.has(threadId);
  }

  ingestRawFrame(rawData: unknown): readonly string[] {
    const text = decodeFrameToText(rawData);
    if (!text || !text.includes('"Chunk"')) return [];
    let relevant = false;
    for (const marker of RELEVANT_FRAME_MARKERS) {
      if (text.includes(marker)) {
        relevant = true;
        break;
      }
    }
    if (!relevant) return [];

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return [];
    }

    const messages = Array.isArray(parsed) ? parsed : [parsed];
    const touched = new Set<string>();

    for (const msg of messages) {
      if (!isRecord(msg) || msg["_tag"] !== "Chunk" || !Array.isArray(msg["values"])) {
        continue;
      }
      for (const value of msg["values"]) {
        if (!isRecord(value)) continue;
        const threadId = this.applyStreamItem(value);
        if (threadId) touched.add(threadId);
      }
    }

    if (touched.size === 0) return [];
    this.evictIfNeeded();

    // Also notify any parent thread whose subagent references an updated childThreadId.
    const notifyIds = new Set<string>(touched);
    for (const state of this.threads.values()) {
      for (const sub of Object.values(state.subagents)) {
        if (sub.childThreadId && touched.has(sub.childThreadId)) {
          notifyIds.add(state.threadId);
        }
      }
    }

    for (const id of notifyIds) {
      for (const listener of this.listeners) {
        try {
          listener(id);
        } catch {
          // Never allow listener errors to disrupt WebSocket ingestion.
        }
      }
    }
    return Array.from(notifyIds);
  }

  private applyStreamItem(item: Record<string, unknown>): string | null {
    if (item["kind"] === "snapshot" && isRecord(item["projection"])) {
      const projection = item["projection"];
      if (Array.isArray(item["ids"])) {
        decodeProjectionIds(projection, item["ids"]);
      }
      return this.applySnapshotProjection(projection);
    }
    if (item["kind"] === "event" && isRecord(item["event"])) {
      return this.applyEvent(item["event"]);
    }
    return null;
  }

  private applySnapshotProjection(projection: Record<string, unknown>): string | null {
    const thread = projection["thread"];
    if (!isRecord(thread)) return null;
    const threadId = asNonEmptyString(thread["id"]);
    if (!threadId) return null;

    const providerThreads: Record<string, RemoteProviderThread> = {};
    if (Array.isArray(projection["providerThreads"])) {
      for (const raw of projection["providerThreads"]) {
        if (!isRecord(raw)) continue;
        const pt = parseProviderThread(raw);
        if (pt) providerThreads[pt.id] = pt;
      }
    }

    const providerTurns: Record<string, RemoteProviderTurn> = {};
    if (Array.isArray(projection["providerTurns"])) {
      for (const raw of projection["providerTurns"]) {
        if (!isRecord(raw)) continue;
        const turn = parseProviderTurn(raw);
        if (turn) providerTurns[turn.id] = turn;
      }
    }

    const subagents: Record<string, RemoteSubagent> = {};
    if (Array.isArray(projection["subagents"])) {
      for (const raw of projection["subagents"]) {
        if (!isRecord(raw)) continue;
        const sub = parseSubagent(raw, threadId);
        if (sub) subagents[sub.id] = sub;
      }
    }

    const runs: Record<string, RemoteRun> = {};
    if (Array.isArray(projection["runs"])) {
      for (const raw of projection["runs"]) {
        if (!isRecord(raw)) continue;
        const run = parseRun(raw);
        if (run) runs[run.id] = run;
      }
    }

    let latestClearAt: string | null = null;
    if (Array.isArray(projection["messages"])) {
      for (const raw of projection["messages"]) {
        if (!isRecord(raw)) continue;
        if (isClearMessage(raw)) {
          latestClearAt = pickLaterIso(
            latestClearAt,
            asNonEmptyString(raw["createdAt"]) ?? asNonEmptyString(raw["updatedAt"]),
          );
        }
      }
    }

    const state: RemoteThreadState = {
      threadId,
      title: asNonEmptyString(thread["title"]) ?? "Untitled thread",
      providerInstanceId: asNonEmptyString(thread["providerInstanceId"]),
      modelSelectionModel: extractModelFromSelection(thread["modelSelection"]),
      activeProviderThreadId: asNonEmptyString(thread["activeProviderThreadId"]),
      updatedAt: asNonEmptyString(thread["updatedAt"]) ?? asNonEmptyString(projection["updatedAt"]),
      latestClearAt,
      providerThreads,
      providerTurns,
      subagents,
      runs,
      lastTouchedMs: Date.now(),
    };

    this.threads.set(threadId, state);
    return threadId;
  }

  private applyEvent(event: Record<string, unknown>): string | null {
    const type = asNonEmptyString(event["type"]);
    const threadId = asNonEmptyString(event["threadId"]);
    const payload = event["payload"];
    if (!type || !threadId || !isRecord(payload)) return null;

    let state = this.threads.get(threadId);
    if (!state) {
      if (type === "thread.created") {
        state = {
          threadId,
          title: asNonEmptyString(payload["title"]) ?? "Untitled thread",
          providerInstanceId: asNonEmptyString(payload["providerInstanceId"]),
          modelSelectionModel: extractModelFromSelection(payload["modelSelection"]),
          activeProviderThreadId: asNonEmptyString(payload["activeProviderThreadId"]),
          updatedAt: asNonEmptyString(payload["updatedAt"]) ?? asNonEmptyString(event["occurredAt"]),
          latestClearAt: null,
          providerThreads: {},
          providerTurns: {},
          subagents: {},
          runs: {},
          lastTouchedMs: Date.now(),
        };
        this.threads.set(threadId, state);
        return threadId;
      }
      return null;
    }

    const occurredAt = asNonEmptyString(event["occurredAt"]);
    let mutated = false;

    if (type === "provider-thread.updated") {
      const pt = parseProviderThread(payload);
      if (pt) {
        state.providerThreads[pt.id] = pt;
        if (pt.appThreadId === threadId && pt.status !== "archived" && pt.status !== "closed") {
          state.activeProviderThreadId = pt.id;
        }
        mutated = true;
      }
    } else if (type === "provider-turn.updated") {
      const id = asNonEmptyString(payload["id"]);
      const existing = id ? state.providerTurns[id] : undefined;
      const turn = parseProviderTurn(payload, existing);
      if (turn) {
        state.providerTurns[turn.id] = turn;
        mutated = true;
      }
    } else if (type === "subagent.updated") {
      const id = asNonEmptyString(payload["id"]);
      const existing = id ? state.subagents[id] : undefined;
      const sub = parseSubagent(payload, threadId, existing);
      if (sub) {
        state.subagents[sub.id] = sub;
        mutated = true;
      }
    } else if (type === "run.created" || type === "run.updated") {
      const run = parseRun(payload);
      if (run) {
        state.runs[run.id] = run;
        mutated = true;
      }
    } else if (type === "message.updated") {
      if (isClearMessage(payload)) {
        state.latestClearAt = pickLaterIso(
          state.latestClearAt,
          asNonEmptyString(payload["createdAt"]) ?? occurredAt,
        );
        mutated = true;
      }
    } else if (type.startsWith("thread.") && payload["id"] === threadId) {
      const title = asNonEmptyString(payload["title"]);
      if (title) state.title = title;
      const activePt = asNonEmptyString(payload["activeProviderThreadId"]);
      if (activePt) state.activeProviderThreadId = activePt;
      const model = extractModelFromSelection(payload["modelSelection"]);
      if (model) state.modelSelectionModel = model;
      mutated = true;
    }

    if (!mutated) return null;
    if (occurredAt) state.updatedAt = occurredAt;
    state.lastTouchedMs = Date.now();
    return threadId;
  }

  private evictIfNeeded(): void {
    while (this.threads.size > MAX_CACHED_THREADS) {
      let oldestId: string | null = null;
      let oldestTime = Infinity;
      for (const [id, st] of this.threads) {
        if (st.lastTouchedMs < oldestTime) {
          oldestTime = st.lastTouchedMs;
          oldestId = id;
        }
      }
      if (!oldestId) break;
      this.threads.delete(oldestId);
    }
  }

  private collectObservedTurnsForProvider(provider: string): ProviderTurnRow[] {
    const target = provider.toLowerCase();
    const rows: ProviderTurnRow[] = [];
    for (const st of this.threads.values()) {
      const matchingPtIds = new Set<string>();
      for (const pt of Object.values(st.providerThreads)) {
        const ptProvider = resolveProviderName(pt.driver, pt.providerInstanceId, "").toLowerCase();
        if (ptProvider === target) matchingPtIds.add(pt.id);
      }
      if (matchingPtIds.size === 0) continue;
      const ordered = sortTurns(
        Object.values(st.providerTurns).filter((t) => matchingPtIds.has(t.providerThreadId)),
      );
      for (const t of ordered) {
        rows.push(toProviderTurnRow(t, st.threadId));
      }
    }
    return rows;
  }

  private buildAgentMetrics(
    pts: readonly RemoteProviderThread[],
    turns: readonly RemoteProviderTurn[],
    meta: {
      readonly id: string;
      readonly role: "parent" | "subagent";
      readonly title: string;
      readonly provider: string;
      readonly status: string;
      readonly origin: string | null;
      readonly startedAt: string | null;
      readonly completedAt: string | null;
      readonly updatedAt: string | null;
      readonly fallbackModel: string | null;
      readonly latestClearAt: string | null;
    },
  ): AgentMetrics {
    const latestPt = pts[0];
    const provider = resolveProviderName(
      latestPt?.driver ?? null,
      latestPt?.providerInstanceId ?? null,
      meta.provider,
    );

    let context: ContextOccupancy | null = null;
    const latestTurn = turns.length > 0 ? turns[turns.length - 1] : undefined;
    const clearMs = meta.latestClearAt ? Date.parse(meta.latestClearAt) : NaN;
    const lastUsageMs = getLastUsageTurnMs(turns);

    const clearedAfterLastUsage =
      (Number.isFinite(clearMs) && (lastUsageMs === null || clearMs > lastUsageMs)) ||
      (latestTurn !== undefined && isRemoteTurnReset(latestTurn));

    const latestPtHasTurns = latestPt
      ? turns.some((t) => t.providerThreadId === latestPt.id)
      : false;
    const freshSessionReset =
      pts.length > 1 &&
      latestPt !== undefined &&
      extractContextFromRemotePt(latestPt) === null &&
      !latestPtHasTurns;

    if (clearedAfterLastUsage || freshSessionReset) {
      let prior: ContextOccupancy | null = null;
      for (const pt of pts) {
        prior = extractContextFromRemotePt(pt);
        if (prior) break;
      }
      prior ??= extractContextFromRemoteTurns(turns);
      context = buildContextOccupancy(0, prior?.rawMaxTokens ?? prior?.maxTokens ?? null);
    } else if (latestPt) {
      const latestPtTurns = turns.filter((t) => t.providerThreadId === latestPt.id);
      context =
        extractContextFromRemotePt(latestPt) ??
        extractContextFromRemoteTurns(latestPtTurns);
      if (!context) {
        for (const pt of pts) {
          context = extractContextFromRemotePt(pt);
          if (context) break;
        }
      }
      context ??= extractContextFromRemoteTurns(turns);
    } else {
      context = extractContextFromRemoteTurns(turns);
    }

    const cumulative = extractCumulativeFromRemoteTurns(turns);
    const model = extractModelFromRemoteTurns(turns) ?? meta.fallbackModel;
    const status = meta.role === "parent" ? (latestPt?.status ?? meta.status) : meta.status;
    const source: UsageSource =
      cumulative !== null || context !== null ? "remote_stream" : "unavailable";

    return {
      id: meta.id,
      role: meta.role,
      title: meta.title,
      provider,
      model,
      status,
      origin: meta.origin,
      context,
      cumulative,
      source,
      startedAt: meta.startedAt,
      completedAt: meta.completedAt,
      updatedAt: meta.updatedAt,
    };
  }

  getSnapshot(threadId: string, visited = new Set<string>()): ThreadSnapshot | null {
    if (visited.has(threadId)) return null;
    const state = this.threads.get(threadId);
    if (!state) return null;
    visited.add(threadId);

    const allPts = Object.values(state.providerThreads);
    const subagentList = Object.values(state.subagents);
    const subagentPtIds = new Set<string>();
    for (const sub of subagentList) {
      if (sub.providerThreadId && sub.providerThreadId !== state.activeProviderThreadId) {
        subagentPtIds.add(sub.providerThreadId);
      }
    }

    const parentPtsRaw = allPts.filter(
      (pt) =>
        (pt.appThreadId === null || pt.appThreadId === threadId) && !subagentPtIds.has(pt.id),
    );
    const parentPts = sortProviderThreads(
      parentPtsRaw.length > 0 ? parentPtsRaw : allPts,
      state.activeProviderThreadId,
    );
    const parentPtIds = new Set(parentPts.map((pt) => pt.id));

    const allTurns = Object.values(state.providerTurns);
    const parentTurns = sortTurns(
      parentPtIds.size > 0
        ? allTurns.filter((t) => parentPtIds.has(t.providerThreadId))
        : allTurns,
    );

    const orderedRuns = Object.values(state.runs).sort((a, b) => b.ordinal - a.ordinal);
    const latestRunModel = orderedRuns.find((r) => r.model)?.model ?? state.modelSelectionModel;

    const parent = this.buildAgentMetrics(parentPts, parentTurns, {
      id: state.threadId,
      role: "parent",
      title: state.title,
      provider: state.providerInstanceId ?? "unknown",
      status: "idle",
      origin: null,
      startedAt: null,
      completedAt: null,
      updatedAt: state.updatedAt,
      fallbackModel: latestRunModel,
      latestClearAt: state.latestClearAt,
    });

    const subagents: AgentMetrics[] = subagentList.map((sub) => {
      const subProvider = resolveProviderName(sub.driver, sub.providerInstanceId, parent.provider);
      if (sub.childThreadId) {
        const childSnap = this.getSnapshot(sub.childThreadId, visited);
        if (childSnap && childSnap.parent.source !== "unavailable") {
          return {
            ...childSnap.parent,
            id: sub.id,
            role: "subagent",
            title: sub.title,
            status: sub.status,
            origin: sub.origin,
            startedAt: sub.startedAt ?? childSnap.parent.startedAt,
            completedAt: sub.completedAt ?? childSnap.parent.completedAt,
            updatedAt: sub.updatedAt ?? childSnap.parent.updatedAt,
          };
        }
      }
      if (sub.providerThreadId && state.providerThreads[sub.providerThreadId]) {
        const subPt = state.providerThreads[sub.providerThreadId]!;
        const subTurns = sortTurns(
          allTurns.filter((t) => t.providerThreadId === sub.providerThreadId),
        );
        return this.buildAgentMetrics([subPt], subTurns, {
          id: sub.id,
          role: "subagent",
          title: sub.title,
          provider: subProvider,
          status: sub.status,
          origin: sub.origin,
          startedAt: sub.startedAt,
          completedAt: sub.completedAt,
          updatedAt: sub.updatedAt,
          fallbackModel: sub.model,
          latestClearAt: null,
        });
      }
      return {
        id: sub.id,
        role: "subagent",
        title: sub.title,
        provider: subProvider,
        model: sub.model,
        status: sub.status,
        origin: sub.origin,
        context: null,
        cumulative: null,
        source: "unavailable",
        startedAt: sub.startedAt,
        completedAt: sub.completedAt,
        updatedAt: sub.updatedAt,
      };
    });

    const claudeTtl = extractStreamClaudeTtl(parent.provider, parentTurns);
    const parentTurnRows = parentTurns.map((t) => toProviderTurnRow(t, state.threadId));
    const observed =
      claudeTtl === null
        ? learnObservedCacheTtl(this.collectObservedTurnsForProvider(parent.provider))
        : null;
    const smartCache = buildSmartCacheInfo({
      provider: parent.provider,
      turns: parentTurnRows,
      claudeTtl,
      observed,
    });

    const allAgents: readonly AgentMetrics[] = [parent, ...subagents];
    const activeAgentCount = allAgents.filter((a) => ACTIVE_STATUSES.has(a.status)).length;
    const totals = sumCumulative(allAgents.map((a) => a.cumulative));

    return {
      threadId: state.threadId,
      title: state.title,
      provider: parent.provider,
      updatedAt: state.updatedAt,
      parent,
      subagents,
      totals,
      activeAgentCount,
      totalAgentCount: allAgents.length,
      smartCache,
    };
  }
}

let activeStore: RemoteTelemetryStore | null = null;

/**
 * Installs a strictly passive, read-only WebSocket message observer on `globalThis.WebSocket`.
 * Idempotent across hot-reloads: existing sockets keep forwarding incoming frames to the active
 * store, and previously captured remote thread state transfers seamlessly to the new UI bundle.
 */
export function installPassiveWebSocketObserver(
  win: Record<string, unknown> = globalThis as Record<string, unknown>,
): RemoteTelemetryStore {
  if (!activeStore) {
    activeStore = new RemoteTelemetryStore();
  }
  const store = activeStore;

  const existingTap = win[WS_TAP_KEY] as ContextHudWsTapState | undefined;
  if (existingTap?.installed) {
    if (existingTap.getState) {
      try {
        store.importState(existingTap.getState());
      } catch {
        // Never fail boot on hot-reload state transfer.
      }
    }
    existingTap.onFrame = (data) => {
      store.ingestRawFrame(data);
    };
    existingTap.getState = () => store.exportState();
    return store;
  }

  const tap: ContextHudWsTapState = {
    installed: true,
    onFrame: (data) => {
      store.ingestRawFrame(data);
    },
    getState: () => store.exportState(),
  };
  win[WS_TAP_KEY] = tap;

  const NativeWebSocket = win["WebSocket"] as
    | (new (url: string | URL, protocols?: string | string[]) => WebSocket)
    | undefined;
  if (typeof NativeWebSocket !== "function") {
    return store;
  }

  try {
    const ObservedWebSocket = new Proxy(NativeWebSocket, {
      construct(target, args, newTarget) {
        const ws = Reflect.construct(target, args, newTarget) as WebSocket;
        try {
          ws.addEventListener("message", (event: MessageEvent) => {
            try {
              tap.onFrame?.(event.data);
            } catch {
              // Fail-open: never disrupt T3 Code's WebSocket stream.
            }
          });
        } catch {
          // Ignore environments with non-standard WebSocket mocks.
        }
        return ws;
      },
    });
    win["WebSocket"] = ObservedWebSocket;
  } catch {
    // Fail-open if WebSocket is non-configurable.
  }

  return store;
}

export function getRemoteTelemetryStore(): RemoteTelemetryStore {
  if (!activeStore) {
    activeStore = new RemoteTelemetryStore();
  }
  return activeStore;
}

export function resetRemoteTelemetryStoreForTests(): void {
  activeStore = null;
}
