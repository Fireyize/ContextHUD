import { DatabaseSync } from "node:sqlite";

export interface ThreadRow {
  readonly threadId: string;
  readonly title: string;
  readonly provider: string;
  readonly updatedAt: string | null;
}

export interface ProviderThreadRow {
  readonly providerThreadId: string;
  readonly threadId: string;
  readonly provider: string;
  readonly status: string;
  readonly payload: Record<string, unknown>;
}

export interface ProviderTurnRow {
  readonly providerTurnId: string;
  readonly threadId: string;
  readonly providerThreadId: string;
  readonly ordinal: number;
  readonly status: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly payload: Record<string, unknown>;
}

export interface SubagentRow {
  readonly subagentId: string;
  readonly threadId: string;
  readonly childThreadId: string | null;
  readonly provider: string;
  readonly origin: string | null;
  readonly status: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly updatedAt: string | null;
  readonly payload: Record<string, unknown>;
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string" || raw.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Strictly read-only reader for T3 Code's `statev2.sqlite`. */
export class T3SqliteReader {
  private readonly db: DatabaseSync;

  constructor(sqlitePath: string) {
    this.db = new DatabaseSync(sqlitePath, { readOnly: true });
  }

  close(): void {
    this.db.close();
  }

  listRecentThreads(limit = 20): readonly ThreadRow[] {
    const stmt = this.db.prepare(`
      SELECT thread_id, title, default_provider, updated_at
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL
        AND thread_id NOT LIKE 'thread:subagent:%'
      ORDER BY updated_at DESC
      LIMIT ?
    `);
    return stmt.all(limit).map((r) => ({
      threadId: asString(r["thread_id"]),
      title: asString(r["title"], "Untitled thread"),
      provider: asString(r["default_provider"], "unknown"),
      updatedAt: asNullableString(r["updated_at"]),
    }));
  }

  listThreadsWithSubagents(limit = 15): readonly ThreadRow[] {
    const stmt = this.db.prepare(`
      SELECT t.thread_id, t.title, t.default_provider, t.updated_at
      FROM orchestration_v2_projection_threads t
      WHERE t.deleted_at IS NULL
        AND EXISTS (
          SELECT 1 FROM orchestration_v2_projection_subagents s
          WHERE s.thread_id = t.thread_id
        )
      ORDER BY t.updated_at DESC
      LIMIT ?
    `);
    return stmt.all(limit).map((r) => ({
      threadId: asString(r["thread_id"]),
      title: asString(r["title"], "Untitled thread"),
      provider: asString(r["default_provider"], "unknown"),
      updatedAt: asNullableString(r["updated_at"]),
    }));
  }

  getThread(threadId: string): ThreadRow | null {
    const stmt = this.db.prepare(`
      SELECT thread_id, title, default_provider, updated_at
      FROM orchestration_v2_projection_threads
      WHERE thread_id = ?
      LIMIT 1
    `);
    const r = stmt.get(threadId);
    if (!r) return null;
    return {
      threadId: asString(r["thread_id"]),
      title: asString(r["title"], "Untitled thread"),
      provider: asString(r["default_provider"], "unknown"),
      updatedAt: asNullableString(r["updated_at"]),
    };
  }

  getProviderThreads(threadId: string): readonly ProviderThreadRow[] {
    const stmt = this.db.prepare(`
      SELECT provider_thread_id, thread_id, provider, status, payload_json
      FROM orchestration_v2_projection_provider_threads
      WHERE thread_id = ?
      ORDER BY updated_at DESC
    `);
    return stmt.all(threadId).map((r) => ({
      providerThreadId: asString(r["provider_thread_id"]),
      threadId: asString(r["thread_id"]),
      provider: asString(r["provider"], "unknown"),
      status: asString(r["status"], "unknown"),
      payload: parseJsonObject(r["payload_json"]),
    }));
  }

  getProviderTurns(threadId: string): readonly ProviderTurnRow[] {
    const stmt = this.db.prepare(`
      SELECT provider_turn_id, thread_id, provider_thread_id, ordinal, status, started_at, completed_at, payload_json
      FROM orchestration_v2_projection_provider_turns
      WHERE thread_id = ?
      ORDER BY ordinal ASC, rowid ASC
    `);
    return stmt.all(threadId).map((r) => ({
      providerTurnId: asString(r["provider_turn_id"]),
      threadId: asString(r["thread_id"]),
      providerThreadId: asString(r["provider_thread_id"]),
      ordinal: asNumber(r["ordinal"]),
      status: asString(r["status"], "unknown"),
      startedAt: asNullableString(r["started_at"]),
      completedAt: asNullableString(r["completed_at"]),
      payload: parseJsonObject(r["payload_json"]),
    }));
  }

  getLatestRunModel(threadId: string): string | null {
    const stmt = this.db.prepare(`
      SELECT payload_json
      FROM orchestration_v2_projection_runs
      WHERE thread_id = ?
      ORDER BY ordinal DESC
      LIMIT 1
    `);
    const r = stmt.get(threadId);
    if (!r) return null;
    const payload = parseJsonObject(r["payload_json"]);
    const selection = payload["modelSelection"];
    if (selection && typeof selection === "object") {
      const model = (selection as Record<string, unknown>)["model"];
      if (typeof model === "string" && model.length > 0) return model;
    }
    return null;
  }

  getSubagents(threadId: string): readonly SubagentRow[] {
    const stmt = this.db.prepare(`
      SELECT subagent_id, thread_id, child_thread_id, provider, origin, status, started_at, completed_at, updated_at, payload_json
      FROM orchestration_v2_projection_subagents
      WHERE thread_id = ?
      ORDER BY started_at ASC, rowid ASC
    `);
    return stmt.all(threadId).map((r) => ({
      subagentId: asString(r["subagent_id"]),
      threadId: asString(r["thread_id"]),
      childThreadId: asNullableString(r["child_thread_id"]),
      provider: asString(r["provider"], "unknown"),
      origin: asNullableString(r["origin"]),
      status: asString(r["status"], "unknown"),
      startedAt: asNullableString(r["started_at"]),
      completedAt: asNullableString(r["completed_at"]),
      updatedAt: asNullableString(r["updated_at"]),
      payload: parseJsonObject(r["payload_json"]),
    }));
  }

  /**
   * Recent turns for a single provider across threads, ordered chronologically per provider thread.
   * Used for empirical Smart Cache lifetime observation.
   */
  getRecentTurnsByProvider(provider: string, limit = 160): readonly ProviderTurnRow[] {
    try {
      const stmt = this.db.prepare(`
        SELECT pt.provider_turn_id, pt.thread_id, pt.provider_thread_id, pt.ordinal,
               pt.status, pt.started_at, pt.completed_at, pt.payload_json
        FROM orchestration_v2_projection_provider_turns pt
        JOIN orchestration_v2_projection_provider_threads pth
          ON pth.provider_thread_id = pt.provider_thread_id
        WHERE pth.provider = ?
        ORDER BY pt.rowid DESC
        LIMIT ?
      `);
      const rows = stmt.all(provider, limit).map((r) => ({
        providerTurnId: asString(r["provider_turn_id"]),
        threadId: asString(r["thread_id"]),
        providerThreadId: asString(r["provider_thread_id"]),
        ordinal: asNumber(r["ordinal"]),
        status: asString(r["status"], "unknown"),
        startedAt: asNullableString(r["started_at"]),
        completedAt: asNullableString(r["completed_at"]),
        payload: parseJsonObject(r["payload_json"]),
      }));
      return rows.reverse();
    } catch {
      return [];
    }
  }

  /**
   * Returns the latest `/clear` or `conversation_reset` message timestamp for a thread,
   * if the messages projection table is present.
   */
  getLatestClearTimestamp(threadId: string): string | null {
    try {
      const stmt = this.db.prepare(`
        SELECT created_at, updated_at, role, search_text, payload_json
        FROM orchestration_v2_projection_messages
        WHERE thread_id = ?
          AND (
            TRIM(COALESCE(search_text, '')) = '/clear'
            OR payload_json LIKE '%"conversation_reset"%'
            OR payload_json LIKE '%"local_command":"clear"%'
          )
        ORDER BY COALESCE(updated_at, created_at) DESC, rowid DESC
        LIMIT 1
      `);
      const r = stmt.get(threadId);
      if (!r) return null;
      return asNullableString(r["updated_at"]) ?? asNullableString(r["created_at"]);
    } catch {
      return null;
    }
  }
}
