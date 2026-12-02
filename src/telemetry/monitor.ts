import { ClaudeTranscriptIndex, readClaudeTranscriptFile } from "./claudeTranscript.js";
import {
  buildContextOccupancy,
  fromT3TokenUsageFallback,
  fromT3TurnTokenUsage,
  sumCumulative,
} from "./math.js";
import { resolveClaudeProjectsDir, resolveT3SqlitePath } from "./paths.js";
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function extractContextFromProviderThreads(
  providerThreads: readonly ProviderThreadRow[],
): ContextOccupancy | null {
  for (const pt of providerThreads) {
    const cu = pt.payload["contextUsage"];
    if (!isRecord(cu)) continue;
    const occ = buildContextOccupancy(
      cu["usedTokens"] as number | undefined,
      cu["maxTokens"] as number | undefined,
    );
    if (occ) return occ;
  }
  return null;
}

function extractContextFromTurns(turns: readonly ProviderTurnRow[]): ContextOccupancy | null {
  for (let i = turns.length - 1; i >= 0; i--) {
    const tu = turns[i]!.payload["tokenUsage"];
    if (!isRecord(tu)) continue;
    const occ = buildContextOccupancy(
      tu["usedTokens"] as number | undefined,
      tu["maxTokens"] as number | undefined,
    );
    if (occ) return occ;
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

export class TelemetryMonitor {
  private readonly sqlitePath: string;
  private readonly transcriptIndex: ClaudeTranscriptIndex;

  constructor(options: TelemetryOptions = {}) {
    this.sqlitePath = options.sqlitePath ?? resolveT3SqlitePath();
    this.transcriptIndex = new ClaudeTranscriptIndex(
      options.claudeProjectsDir ?? resolveClaudeProjectsDir(),
    );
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

  private buildSnapshot(reader: T3SqliteReader, threadId: string): ThreadSnapshot | null {
    const thread = reader.getThread(threadId);
    if (!thread) return null;

    const parent = this.readAgentFromSqlite(reader, {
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

    const parentMaxTokens = parent.context?.maxTokens ?? null;
    const subagentRows = reader.getSubagents(threadId);
    const subagents = subagentRows.map((sub) =>
      this.readSubagent(reader, sub, parent.provider, parentMaxTokens),
    );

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

    const context =
      extractContextFromProviderThreads(providerThreads) ?? extractContextFromTurns(turns);
    const cumulative = extractCumulativeFromTurns(turns);
    const model = extractModelFromTurns(turns) ?? meta.fallbackModel;
    const provider = providerThreads[0]?.provider ?? meta.provider;
    const status =
      meta.role === "parent" ? (providerThreads[0]?.status ?? meta.status) : meta.status;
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
    parentMaxTokens: number | null,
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

    if (sub.provider === "claudeAgent") {
      const nativeId = extractNativeTaskId(sub);
      if (nativeId) {
        const transcriptPath = this.transcriptIndex.findByAgentId(nativeId);
        if (transcriptPath) {
          const sameProviderMax = parentProvider === "claudeAgent" ? parentMaxTokens : null;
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
              context: parsed.context,
              cumulative: parsed.cumulative,
              source: "claude_transcript",
              startedAt: sub.startedAt,
              completedAt: sub.completedAt,
              updatedAt: sub.updatedAt,
            };
          }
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
