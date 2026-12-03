import {
  AntigravityTranscriptIndex,
  readAntigravityTranscriptFile,
  type AntigravityChildRef,
  type AntigravityTranscriptMetrics,
} from "./antigravityTranscript.js";
import {
  applyAutoCompactToContext,
  detectAutoCompactLimit,
  type AutoCompactLookupOptions,
} from "./autoCompact.js";
import {
  ClaudeTranscriptIndex,
  readClaudeSessionCacheTtl,
  readClaudeTranscriptFile,
} from "./claudeTranscript.js";
import {
  buildContextOccupancy,
  fromT3TokenUsageFallback,
  fromT3TurnTokenUsage,
  sumCumulative,
} from "./math.js";
import {
  resolveAntigravityBrainDirs,
  resolveClaudeProjectsDir,
  resolveClaudeSettingsPath,
  resolveCodexConfigPath,
  resolveT3SqlitePath,
} from "./paths.js";
import {
  buildSmartCacheInfo,
  learnObservedCacheTtl,
  type ObservedCacheEstimate,
} from "./smartCache.js";
import {
  type ProviderThreadRow,
  type ProviderTurnRow,
  type SubagentRow,
  T3SqliteReader,
} from "./sqliteReader.js";
import type {
  AgentMetrics,
  ContextOccupancy,
  CumulativeUsage,
  TelemetryOptions,
  ThreadSnapshot,
  UsageSource,
} from "./types.js";

const ACTIVE_STATUSES = new Set(["running", "starting", "queued", "preparing", "waiting"]);
const OBSERVED_CACHE_TTL_MS = 60_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function extractNativeThreadId(pt: ProviderThreadRow | undefined): string | null {
  if (!pt) return null;
  const ref = pt.payload["nativeThreadRef"];
  if (isRecord(ref) && typeof ref["nativeId"] === "string" && ref["nativeId"].length > 0) {
    return ref["nativeId"];
  }
  return null;
}

function extractContextFromProviderThread(pt: ProviderThreadRow): ContextOccupancy | null {
  const cu = pt.payload["contextUsage"];
  if (!isRecord(cu)) return null;
  return buildContextOccupancy(
    cu["usedTokens"] as number | undefined,
    cu["maxTokens"] as number | undefined,
  );
}

function extractContextFromProviderThreads(
  providerThreads: readonly ProviderThreadRow[],
): ContextOccupancy | null {
  for (const pt of providerThreads) {
    const occ = extractContextFromProviderThread(pt);
    if (occ) return occ;
  }
  return null;
}

/**
 * Extracts context occupancy from the latest token-bearing turn.
 * Handles OpenCode subagent turns where `contextUsage` on `provider_threads` is null
 * and `tokenUsage` may populate `usedTokens` or `inputTokens`.
 */
function extractContextFromTurns(turns: readonly ProviderTurnRow[]): ContextOccupancy | null {
  for (let i = turns.length - 1; i >= 0; i--) {
    const tu = turns[i]!.payload["tokenUsage"];
    if (!isRecord(tu)) continue;
    const used =
      typeof tu["usedTokens"] === "number"
        ? tu["usedTokens"]
        : typeof tu["inputTokens"] === "number"
          ? tu["inputTokens"]
          : undefined;
    const occ = buildContextOccupancy(used, tu["maxTokens"] as number | undefined);
    if (occ) return occ;
  }
  return null;
}

function isTurnResetEvent(turn: ProviderTurnRow): boolean {
  if (turn.payload["local_command"] === "clear") return true;
  if (turn.payload["trigger"] === "clear") return true;
  if (turn.payload["type"] === "conversation_reset") return true;
  const cmd = turn.payload["command"];
  if (typeof cmd === "string" && cmd.trim() === "/clear") return true;
  return false;
}

function getLastUsageTurnTimestamp(turns: readonly ProviderTurnRow[]): number | null {
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!;
    if (isRecord(turn.payload["turnTokenUsage"]) || isRecord(turn.payload["tokenUsage"])) {
      const iso = turn.completedAt ?? turn.startedAt;
      if (iso) {
        const ms = Date.parse(iso);
        if (Number.isFinite(ms)) return ms;
      }
      return null;
    }
  }
  return null;
}

function extractModelFromTurns(turns: readonly ProviderTurnRow[]): string | null {
  for (let i = turns.length - 1; i >= 0; i--) {
    const ttu = turns[i]!.payload["turnTokenUsage"];
    if (!isRecord(ttu)) continue;
    const models = ttu["models"];
    if (Array.isArray(models)) {
      const first = models.find((m) => typeof m === "string" && m.length > 0);
      if (typeof first === "string") return first;
    }
  }
  return null;
}

function extractCumulativeFromTurns(turns: readonly ProviderTurnRow[]): CumulativeUsage | null {
  const perTurn: (CumulativeUsage | null)[] = [];
  for (const turn of turns) {
    const ttu = turn.payload["turnTokenUsage"];
    if (isRecord(ttu)) {
      perTurn.push(fromT3TurnTokenUsage(ttu));
      continue;
    }
    const tu = turn.payload["tokenUsage"];
    if (isRecord(tu)) {
      perTurn.push(fromT3TokenUsageFallback(tu));
    }
  }
  return sumCumulative(perTurn);
}

function extractSubagentModel(sub: SubagentRow): string | null {
  if (typeof sub.payload["model"] === "string" && sub.payload["model"].length > 0) {
    return sub.payload["model"];
  }
  const sel = sub.payload["modelSelection"];
  if (isRecord(sel) && typeof sel["model"] === "string" && sel["model"].length > 0) {
    return sel["model"];
  }
  return null;
}

function extractNativeTaskId(sub: SubagentRow): string | null {
  const ref = sub.payload["nativeTaskRef"];
  if (isRecord(ref) && typeof ref["nativeId"] === "string" && ref["nativeId"].length > 0) {
    return ref["nativeId"];
  }
  return null;
}

function extractSubagentTitle(sub: SubagentRow): string {
  if (typeof sub.payload["title"] === "string" && sub.payload["title"].length > 0) {
    return sub.payload["title"];
  }
  return sub.subagentId;
}

function extractSubagentPrompt(sub: SubagentRow): string | null {
  if (typeof sub.payload["prompt"] === "string") {
    const trimmed = sub.payload["prompt"].trim();
    if (trimmed.length > 0) return trimmed;
  }
  return null;
}

interface AntigravityChildCandidate {
  readonly ref: AntigravityChildRef;
  readonly parsed: AntigravityTranscriptMetrics;
}

function parseIsoMs(iso: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function promptsMatch(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const na = a.trim();
  const nb = b.trim();
  if (!na || !nb) return false;
  return na === nb || na.startsWith(nb) || nb.startsWith(na);
}

function pickClosestCandidate(
  candidates: readonly AntigravityChildCandidate[],
  targetMs: number | null,
  maxDeltaMs: number | null = null,
): AntigravityChildCandidate | null {
  if (candidates.length === 0) return null;
  if (targetMs === null) {
    return maxDeltaMs === null ? candidates[0]! : null;
  }
  let best: AntigravityChildCandidate | null = null;
  let bestDelta = Infinity;
  for (const c of candidates) {
    const cMs = parseIsoMs(c.ref.startedAt ?? c.parsed.startedAt);
    if (cMs === null) continue;
    const delta = Math.abs(cMs - targetMs);
    if (delta < bestDelta) {
      bestDelta = delta;
      best = c;
    }
  }
  if (best && (maxDeltaMs === null || bestDelta <= maxDeltaMs)) {
    return best;
  }
  return maxDeltaMs === null ? candidates[0]! : null;
}

function matchAntigravityCandidate(
  sub: SubagentRow,
  candidates: readonly AntigravityChildCandidate[],
  claimedIds: ReadonlySet<string>,
): AntigravityChildCandidate | null {
  const available = candidates.filter((c) => !claimedIds.has(c.ref.conversationId.toLowerCase()));
  if (available.length === 0) return null;

  const subPrompt = extractSubagentPrompt(sub);
  const subTitle = extractSubagentTitle(sub).trim().toLowerCase();
  const subStartMs = parseIsoMs(sub.startedAt);

  if (subPrompt) {
    const byPrompt = available.filter(
      (c) => promptsMatch(subPrompt, c.parsed.initialPrompt) || promptsMatch(subPrompt, c.ref.prompt),
    );
    if (byPrompt.length > 0) {
      return pickClosestCandidate(byPrompt, subStartMs);
    }
  }

  const byTitle = available.filter((c) => c.ref.title.trim().toLowerCase() === subTitle);
  if (byTitle.length === 1) {
    return byTitle[0]!;
  }
  if (byTitle.length > 1) {
    return pickClosestCandidate(byTitle, subStartMs);
  }

  return pickClosestCandidate(available, subStartMs, 15_000);
}

export class TelemetryMonitor {
  private readonly sqlitePath: string;
  private readonly transcriptIndex: ClaudeTranscriptIndex;
  private readonly antigravityIndex: AntigravityTranscriptIndex;
  private readonly autoCompactOptions: AutoCompactLookupOptions;
  private readonly observedCacheByProvider = new Map<
    string,
    { readonly computedAt: number; readonly estimate: ObservedCacheEstimate }
  >();

  constructor(options: TelemetryOptions = {}) {
    const env = options.env ?? process.env;
    this.sqlitePath = options.sqlitePath ?? resolveT3SqlitePath(env);
    this.transcriptIndex = new ClaudeTranscriptIndex(
      options.claudeProjectsDir ?? resolveClaudeProjectsDir(env),
    );
    this.antigravityIndex = new AntigravityTranscriptIndex(
      options.antigravityBrainDirs ?? resolveAntigravityBrainDirs(env),
    );
    this.autoCompactOptions = {
      claudeSettingsPath: options.claudeSettingsPath ?? resolveClaudeSettingsPath(env),
      codexConfigPath: options.codexConfigPath ?? resolveCodexConfigPath(env),
      env,
    };
  }

  listRecentThreads(limit = 20): readonly ThreadSnapshot[] {
    const reader = new T3SqliteReader(this.sqlitePath);
    try {
      return reader
        .listRecentThreads(limit)
        .map((row) => this.buildSnapshot(reader, row.threadId))
        .filter((s): s is ThreadSnapshot => s !== null);
    } finally {
      reader.close();
    }
  }

  listThreadsWithSubagents(limit = 15): readonly ThreadSnapshot[] {
    const reader = new T3SqliteReader(this.sqlitePath);
    try {
      return reader
        .listThreadsWithSubagents(limit)
        .map((row) => this.buildSnapshot(reader, row.threadId))
        .filter((s): s is ThreadSnapshot => s !== null);
    } finally {
      reader.close();
    }
  }

  getThreadSnapshot(threadId: string): ThreadSnapshot | null {
    const reader = new T3SqliteReader(this.sqlitePath);
    try {
      return this.buildSnapshot(reader, threadId);
    } finally {
      reader.close();
    }
  }

  private getObservedCacheEstimate(
    reader: T3SqliteReader,
    provider: string,
  ): ObservedCacheEstimate {
    const now = Date.now();
    const cached = this.observedCacheByProvider.get(provider);
    if (cached && now - cached.computedAt < OBSERVED_CACHE_TTL_MS) {
      return cached.estimate;
    }
    const recentTurns = reader.getRecentTurnsByProvider(provider);
    const estimate = learnObservedCacheTtl(recentTurns);
    this.observedCacheByProvider.set(provider, { computedAt: now, estimate });
    return estimate;
  }

  private applyAutoCompact(provider: string, context: ContextOccupancy | null): ContextOccupancy | null {
    if (!context) return null;
    const rawMax = context.rawMaxTokens ?? context.maxTokens;
    const detected = detectAutoCompactLimit(provider, rawMax, this.autoCompactOptions);
    return applyAutoCompactToContext(context, detected);
  }

  private buildSnapshot(reader: T3SqliteReader, threadId: string): ThreadSnapshot | null {
    const thread = reader.getThread(threadId);
    if (!thread) return null;

    const parentProviderThreads = reader.getProviderThreads(thread.threadId);
    const parentTurns = reader.getProviderTurns(thread.threadId);
    const parent = this.readAgentFromSqliteData(reader, parentProviderThreads, parentTurns, {
      id: thread.threadId,
      role: "parent",
      title: thread.title,
      provider: thread.provider,
      status: "idle",
      origin: null,
      startedAt: null,
      completedAt: null,
      updatedAt: thread.updatedAt,
      fallbackModel: reader.getLatestRunModel(thread.threadId),
    });

    const parentRawMax = parent.context?.rawMaxTokens ?? parent.context?.maxTokens ?? null;
    // Keep all subagents for the thread across mid-thread provider handoffs (#47140).
    const subagentRows = reader.getSubagents(threadId);

    // Load Antigravity child transcripts once so they can enrich SQLite rows whose
    // nativeTaskRef holds a tool-call ID (`call_...`) rather than the child conversation UUID.
    const antigravityCandidates: AntigravityChildCandidate[] = [];
    const seenCandidateIds = new Set<string>();
    for (const pt of parentProviderThreads) {
      if (pt.provider !== "antigravity") continue;
      const parentNativeId = extractNativeThreadId(pt);
      if (!parentNativeId) continue;
      const ptMaxTokens =
        extractContextFromProviderThread(pt)?.maxTokens ??
        (parent.provider === "antigravity" ? parentRawMax : null);
      for (const ref of this.antigravityIndex.findChildRefs(parentNativeId)) {
        const key = ref.conversationId.toLowerCase();
        if (seenCandidateIds.has(key)) continue;
        const filePath = this.antigravityIndex.findTranscript(ref.conversationId);
        if (!filePath) continue;
        const parsed = readAntigravityTranscriptFile(filePath, ptMaxTokens);
        if (!parsed) continue;
        seenCandidateIds.add(key);
        antigravityCandidates.push({ ref, parsed });
      }
    }

    const claimedAntigravityIds = new Set<string>();
    for (const sub of subagentRows) {
      const nid = extractNativeTaskId(sub);
      if (nid) claimedAntigravityIds.add(nid.toLowerCase());
      if (sub.childThreadId) claimedAntigravityIds.add(sub.childThreadId.toLowerCase());
    }

    const subagents: AgentMetrics[] = subagentRows.map((sub) => {
      const resolved = this.readSubagent(reader, sub, parent.provider, parentRawMax);
      if (resolved.source !== "unavailable" || sub.provider !== "antigravity") {
        return resolved;
      }
      const matched = matchAntigravityCandidate(sub, antigravityCandidates, claimedAntigravityIds);
      if (!matched) return resolved;
      claimedAntigravityIds.add(matched.ref.conversationId.toLowerCase());
      if (!matched.parsed.cumulative && !matched.parsed.context) {
        return resolved;
      }
      return {
        ...resolved,
        model: matched.parsed.model ?? resolved.model,
        context: this.applyAutoCompact(sub.provider, matched.parsed.context),
        cumulative: matched.parsed.cumulative,
        source: "antigravity_transcript",
        startedAt: sub.startedAt ?? matched.parsed.startedAt ?? matched.ref.startedAt,
        updatedAt: matched.parsed.updatedAt ?? sub.updatedAt,
      };
    });

    // Discover transcript-only Antigravity subagents (#31298) with dedupe against SQLite rows.
    for (const { ref, parsed } of antigravityCandidates) {
      const key = ref.conversationId.toLowerCase();
      if (claimedAntigravityIds.has(key)) continue;
      claimedAntigravityIds.add(key);
      if (!parsed.cumulative && !parsed.context) continue;
      subagents.push({
        id: `antigravity-transcript:${ref.conversationId}`,
        role: "subagent",
        title: ref.title,
        provider: "antigravity",
        model: parsed.model,
        status: ref.status,
        origin: "provider_native",
        context: this.applyAutoCompact("antigravity", parsed.context),
        cumulative: parsed.cumulative,
        source: "antigravity_transcript",
        startedAt: parsed.startedAt ?? ref.startedAt,
        completedAt: ref.status === "completed" ? parsed.updatedAt : null,
        updatedAt: parsed.updatedAt,
      });
    }

    // Smart Cache info for the active lead thread.
    let claudeTtl: "1h" | "5m" | null = null;
    if (parent.provider === "claudeAgent") {
      const latestClaudePt = parentProviderThreads.find((pt) => pt.provider === "claudeAgent");
      const nativeSessionId = extractNativeThreadId(latestClaudePt);
      if (nativeSessionId) {
        const sessionFile = this.transcriptIndex.findBySessionId(nativeSessionId);
        if (sessionFile) {
          claudeTtl = readClaudeSessionCacheTtl(sessionFile);
        }
      }
    }
    const observed =
      claudeTtl === null ? this.getObservedCacheEstimate(reader, parent.provider) : null;
    const smartCache = buildSmartCacheInfo({
      provider: parent.provider,
      turns: parentTurns,
      claudeTtl,
      observed,
    });

    const allAgents: readonly AgentMetrics[] = [parent, ...subagents];
    const activeAgentCount = allAgents.filter((a) => ACTIVE_STATUSES.has(a.status)).length;
    const totals = sumCumulative(allAgents.map((a) => a.cumulative));

    return {
      threadId: thread.threadId,
      title: thread.title,
      provider: parent.provider,
      updatedAt: thread.updatedAt,
      parent,
      subagents,
      totals,
      activeAgentCount,
      totalAgentCount: allAgents.length,
      smartCache,
    };
  }

  private readAgentFromSqlite(
    reader: T3SqliteReader,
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
    },
  ): AgentMetrics {
    const providerThreads = reader.getProviderThreads(meta.id);
    const turns = reader.getProviderTurns(meta.id);
    return this.readAgentFromSqliteData(reader, providerThreads, turns, meta);
  }

  private readAgentFromSqliteData(
    reader: T3SqliteReader,
    providerThreads: readonly ProviderThreadRow[],
    turns: readonly ProviderTurnRow[],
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
    },
  ): AgentMetrics {
    const latestPt = providerThreads[0];
    const provider = latestPt?.provider ?? meta.provider;

    // Detect /clear or fresh conversation reset so stale pre-clear context never lingers (#29951).
    let rawContext: ContextOccupancy | null = null;
    const latestTurn = turns.length > 0 ? turns[turns.length - 1] : undefined;
    const clearIso = meta.role === "parent" ? reader.getLatestClearTimestamp(meta.id) : null;
    const clearMs = clearIso ? Date.parse(clearIso) : NaN;
    const lastUsageMs = getLastUsageTurnTimestamp(turns);

    const clearedAfterLastUsage =
      (Number.isFinite(clearMs) && (lastUsageMs === null || clearMs > lastUsageMs)) ||
      (latestTurn !== undefined && isTurnResetEvent(latestTurn));

    // Also check if the newest provider_thread has 0 turns and null contextUsage after an earlier one.
    const latestPtHasTurns = latestPt
      ? turns.some((t) => t.providerThreadId === latestPt.providerThreadId)
      : false;
    const freshSessionReset =
      providerThreads.length > 1 &&
      latestPt !== undefined &&
      extractContextFromProviderThread(latestPt) === null &&
      !latestPtHasTurns;

    if (clearedAfterLastUsage || freshSessionReset) {
      const prior =
        extractContextFromProviderThreads(providerThreads) ?? extractContextFromTurns(turns);
      rawContext = buildContextOccupancy(0, prior?.maxTokens ?? null);
    } else if (latestPt) {
      const latestPtTurns = turns.filter((t) => t.providerThreadId === latestPt.providerThreadId);
      rawContext =
        extractContextFromProviderThread(latestPt) ??
        extractContextFromTurns(latestPtTurns) ??
        extractContextFromProviderThreads(providerThreads) ??
        extractContextFromTurns(turns);
    } else {
      rawContext = extractContextFromTurns(turns);
    }

    const context = this.applyAutoCompact(provider, rawContext);
    const cumulative = extractCumulativeFromTurns(turns);
    const model = extractModelFromTurns(turns) ?? meta.fallbackModel;
    const status = meta.role === "parent" ? (latestPt?.status ?? meta.status) : meta.status;
    const source: UsageSource =
      cumulative !== null || context !== null ? "sqlite_turns" : "unavailable";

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

  private readSubagent(
    reader: T3SqliteReader,
    sub: SubagentRow,
    parentProvider: string,
    parentRawMax: number | null,
  ): AgentMetrics {
    const title = extractSubagentTitle(sub);
    const subModel = extractSubagentModel(sub);

    if (sub.childThreadId) {
      const fromSqlite = this.readAgentFromSqlite(reader, {
        id: sub.childThreadId,
        role: "subagent",
        title,
        provider: sub.provider,
        status: sub.status,
        origin: sub.origin,
        startedAt: sub.startedAt,
        completedAt: sub.completedAt,
        updatedAt: sub.updatedAt,
        fallbackModel: subModel,
      });
      if (fromSqlite.source !== "unavailable") {
        return { ...fromSqlite, id: sub.subagentId };
      }
    }

    const nativeId = extractNativeTaskId(sub);

    if (sub.provider === "claudeAgent" && nativeId) {
      const transcriptPath = this.transcriptIndex.findByAgentId(nativeId);
      if (transcriptPath) {
        const sameProviderMax = parentProvider === "claudeAgent" ? parentRawMax : null;
        const parsed = readClaudeTranscriptFile(transcriptPath, sameProviderMax);
        if (parsed && (parsed.cumulative || parsed.context)) {
          return {
            id: sub.subagentId,
            role: "subagent",
            title,
            provider: sub.provider,
            model: parsed.model ?? subModel,
            status: sub.status,
            origin: sub.origin,
            context: this.applyAutoCompact(sub.provider, parsed.context),
            cumulative: parsed.cumulative,
            source: "claude_transcript",
            startedAt: sub.startedAt,
            completedAt: sub.completedAt,
            updatedAt: sub.updatedAt,
          };
        }
      }
    }

    if (sub.provider === "antigravity" && nativeId) {
      const transcriptPath = this.antigravityIndex.findTranscript(nativeId);
      if (transcriptPath) {
        const sameProviderMax = parentProvider === "antigravity" ? parentRawMax : null;
        const parsed = readAntigravityTranscriptFile(transcriptPath, sameProviderMax);
        if (parsed && (parsed.cumulative || parsed.context)) {
          return {
            id: sub.subagentId,
            role: "subagent",
            title,
            provider: sub.provider,
            model: parsed.model ?? subModel,
            status: sub.status,
            origin: sub.origin,
            context: this.applyAutoCompact(sub.provider, parsed.context),
            cumulative: parsed.cumulative,
            source: "antigravity_transcript",
            startedAt: sub.startedAt,
            completedAt: sub.completedAt,
            updatedAt: sub.updatedAt,
          };
        }
      }
    }

    return {
      id: sub.subagentId,
      role: "subagent",
      title,
      provider: sub.provider,
      model: subModel,
      status: sub.status,
      origin: sub.origin,
      context: null,
      cumulative: null,
      source: "unavailable",
      startedAt: sub.startedAt,
      completedAt: sub.completedAt,
      updatedAt: sub.updatedAt,
    };
  }
}
