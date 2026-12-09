use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, OptionalExtension, Row, params};
use serde_json::{Map, Value};
use thiserror::Error;

const BUSY_TIMEOUT: Duration = Duration::from_millis(250);

/// Errors returned when opening or reading T3 Code's `statev2.sqlite`.
#[derive(Debug, Error)]
pub enum SqliteError {
    #[error("SQLite database does not exist yet: {0}")]
    NotFound(String),
    #[error("SQLite error: {0}")]
    Rusqlite(#[from] rusqlite::Error),
}

/// Row from `orchestration_v2_projection_threads`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadRow {
    pub thread_id: String,
    pub title: String,
    pub project_name: Option<String>,
    pub provider: String,
    pub updated_at: Option<String>,
}

/// Row from `orchestration_v2_projection_provider_threads`.
#[derive(Debug, Clone, PartialEq)]
pub struct ProviderThreadRow {
    pub provider_thread_id: String,
    pub thread_id: String,
    pub provider: String,
    pub status: String,
    pub payload: Map<String, Value>,
}

/// Row from `orchestration_v2_projection_provider_turns`.
#[derive(Debug, Clone, PartialEq)]
pub struct ProviderTurnRow {
    pub provider_turn_id: String,
    pub thread_id: String,
    pub provider_thread_id: String,
    pub ordinal: i64,
    pub status: String,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub payload: Map<String, Value>,
}

/// Row from `orchestration_v2_projection_subagents`.
#[derive(Debug, Clone, PartialEq)]
pub struct SubagentRow {
    pub subagent_id: String,
    pub thread_id: String,
    pub child_thread_id: Option<String>,
    pub provider: String,
    pub origin: Option<String>,
    pub status: String,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub updated_at: Option<String>,
    pub payload: Map<String, Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProjectJoinKind {
    None,
    /// `orchestration_v2_projection_projects` joined by `project_id` with a `title` or `name` column.
    ProjectsTitle,
    ProjectsName,
    ProjectsWorkspaceRoot,
}

fn parse_json_object(raw: Option<&str>) -> Map<String, Value> {
    let Some(text) = raw else {
        return Map::new();
    };
    if text.is_empty() {
        return Map::new();
    }
    match serde_json::from_str::<Value>(text) {
        Ok(Value::Object(map)) => map,
        _ => Map::new(),
    }
}

fn non_empty_string(raw: Option<String>) -> Option<String> {
    raw.filter(|s| !s.is_empty())
}

fn non_empty_or(raw: Option<String>, fallback: &str) -> String {
    match raw {
        Some(s) if !s.is_empty() => s,
        _ => fallback.to_string(),
    }
}

fn normalize_project_label(raw: Option<String>) -> Option<String> {
    let trimmed = raw?.trim().to_string();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.contains('/') || trimmed.contains('\\') {
        let base = trimmed
            .trim_end_matches(['/', '\\'])
            .rsplit(['/', '\\'])
            .next()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        return base.map(str::to_string);
    }
    Some(trimmed)
}

fn table_columns(conn: &Connection, table: &str) -> Vec<String> {
    let sql = format!("PRAGMA table_info({table})");
    let Ok(mut stmt) = conn.prepare(&sql) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(1)) else {
        return Vec::new();
    };
    rows.flatten().collect()
}

fn detect_project_join(conn: &Connection) -> ProjectJoinKind {
    let thread_cols = table_columns(conn, "orchestration_v2_projection_threads");
    if !thread_cols.iter().any(|c| c == "project_id") {
        return ProjectJoinKind::None;
    }
    let project_cols = table_columns(conn, "orchestration_v2_projection_projects");
    if !project_cols.iter().any(|c| c == "project_id") {
        return ProjectJoinKind::None;
    }
    if project_cols.iter().any(|c| c == "title") {
        ProjectJoinKind::ProjectsTitle
    } else if project_cols.iter().any(|c| c == "name") {
        ProjectJoinKind::ProjectsName
    } else if project_cols.iter().any(|c| c == "workspace_root") {
        ProjectJoinKind::ProjectsWorkspaceRoot
    } else {
        ProjectJoinKind::None
    }
}

fn map_thread_row(row: &Row<'_>, has_project: bool) -> rusqlite::Result<ThreadRow> {
    let thread_id = row.get::<_, Option<String>>(0)?.unwrap_or_default();
    let title = non_empty_or(row.get::<_, Option<String>>(1)?, "Untitled thread");
    let provider = non_empty_or(row.get::<_, Option<String>>(2)?, "unknown");
    let updated_at = non_empty_string(row.get::<_, Option<String>>(3)?);
    let project_name = if has_project {
        normalize_project_label(row.get::<_, Option<String>>(4)?)
    } else {
        None
    };
    Ok(ThreadRow {
        thread_id,
        title,
        project_name,
        provider,
        updated_at,
    })
}

fn map_provider_turn_row(row: &Row<'_>) -> rusqlite::Result<ProviderTurnRow> {
    let payload_raw = row.get::<_, Option<String>>(7)?;
    Ok(ProviderTurnRow {
        provider_turn_id: row.get::<_, Option<String>>(0)?.unwrap_or_default(),
        thread_id: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
        provider_thread_id: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
        ordinal: row.get::<_, Option<i64>>(3)?.unwrap_or(0),
        status: non_empty_or(row.get::<_, Option<String>>(4)?, "unknown"),
        started_at: non_empty_string(row.get::<_, Option<String>>(5)?),
        completed_at: non_empty_string(row.get::<_, Option<String>>(6)?),
        payload: parse_json_object(payload_raw.as_deref()),
    })
}

/// Strictly read-only, WAL-safe reader for T3 Code's `statev2.sqlite`.
pub struct T3SqliteReader {
    conn: Connection,
    project_join: ProjectJoinKind,
}

impl T3SqliteReader {
    /// Opens `sqlite_path` strictly read-only with a short busy timeout so T3 Code is never locked or blocked.
    ///
    /// # Errors
    /// Returns `SqliteError::NotFound` if the database file does not exist, or `SqliteError::Rusqlite`
    /// if SQLite fails to open the file.
    pub fn open(sqlite_path: &Path) -> Result<Self, SqliteError> {
        if !sqlite_path.exists() {
            return Err(SqliteError::NotFound(sqlite_path.display().to_string()));
        }
        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let conn = Connection::open_with_flags(sqlite_path, flags)?;
        let _ = conn.busy_timeout(BUSY_TIMEOUT);
        let _ = conn.pragma_update(None, "query_only", "ON");
        let project_join = detect_project_join(&conn);
        Ok(Self { conn, project_join })
    }

    /// Opens `sqlite_path` read-only, returning `None` gracefully when the database does not exist
    /// or cannot be opened mid-write.
    #[must_use]
    pub fn open_if_available(sqlite_path: &Path) -> Option<Self> {
        Self::open(sqlite_path).ok()
    }

    fn thread_select_prefix(&self) -> (&'static str, bool) {
        match self.project_join {
            ProjectJoinKind::None => (
                "SELECT t.thread_id, t.title, t.default_provider, t.updated_at \
                 FROM orchestration_v2_projection_threads t",
                false,
            ),
            ProjectJoinKind::ProjectsTitle => (
                "SELECT t.thread_id, t.title, t.default_provider, t.updated_at, p.title \
                 FROM orchestration_v2_projection_threads t \
                 LEFT JOIN orchestration_v2_projection_projects p ON p.project_id = t.project_id",
                true,
            ),
            ProjectJoinKind::ProjectsName => (
                "SELECT t.thread_id, t.title, t.default_provider, t.updated_at, p.name \
                 FROM orchestration_v2_projection_threads t \
                 LEFT JOIN orchestration_v2_projection_projects p ON p.project_id = t.project_id",
                true,
            ),
            ProjectJoinKind::ProjectsWorkspaceRoot => (
                "SELECT t.thread_id, t.title, t.default_provider, t.updated_at, p.workspace_root \
                 FROM orchestration_v2_projection_threads t \
                 LEFT JOIN orchestration_v2_projection_projects p ON p.project_id = t.project_id",
                true,
            ),
        }
    }

    /// Lists recent top-level (non-deleted, non-subagent) threads ordered by `updated_at DESC`.
    #[must_use]
    pub fn list_recent_threads(&self, limit: usize) -> Vec<ThreadRow> {
        let (prefix, has_project) = self.thread_select_prefix();
        let sql = format!(
            "{prefix} \
             WHERE t.deleted_at IS NULL \
               AND t.thread_id NOT LIKE 'thread:subagent:%' \
             ORDER BY t.updated_at DESC \
             LIMIT ?1"
        );
        let Ok(mut stmt) = self.conn.prepare(&sql) else {
            return Vec::new();
        };
        let limit_i64 = i64::try_from(limit).unwrap_or(i64::MAX);
        let Ok(rows) = stmt.query_map(params![limit_i64], |r| map_thread_row(r, has_project))
        else {
            return Vec::new();
        };
        rows.flatten().collect()
    }

    /// Lists recent non-deleted threads that have at least one subagent row.
    #[must_use]
    pub fn list_threads_with_subagents(&self, limit: usize) -> Vec<ThreadRow> {
        let (prefix, has_project) = self.thread_select_prefix();
        let sql = format!(
            "{prefix} \
             WHERE t.deleted_at IS NULL \
               AND EXISTS ( \
                 SELECT 1 FROM orchestration_v2_projection_subagents s \
                 WHERE s.thread_id = t.thread_id \
               ) \
             ORDER BY t.updated_at DESC \
             LIMIT ?1"
        );
        let Ok(mut stmt) = self.conn.prepare(&sql) else {
            return Vec::new();
        };
        let limit_i64 = i64::try_from(limit).unwrap_or(i64::MAX);
        let Ok(rows) = stmt.query_map(params![limit_i64], |r| map_thread_row(r, has_project))
        else {
            return Vec::new();
        };
        rows.flatten().collect()
    }

    /// Looks up a single thread row by `thread_id`.
    #[must_use]
    pub fn get_thread(&self, thread_id: &str) -> Option<ThreadRow> {
        let (prefix, has_project) = self.thread_select_prefix();
        let sql = format!("{prefix} WHERE t.thread_id = ?1 LIMIT 1");
        let mut stmt = self.conn.prepare(&sql).ok()?;
        stmt.query_row(params![thread_id], |r| map_thread_row(r, has_project))
            .optional()
            .ok()
            .flatten()
    }

    /// Lists provider thread rows for `thread_id`, newest first.
    #[must_use]
    pub fn get_provider_threads(&self, thread_id: &str) -> Vec<ProviderThreadRow> {
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT provider_thread_id, thread_id, provider, status, payload_json \
             FROM orchestration_v2_projection_provider_threads \
             WHERE thread_id = ?1 \
             ORDER BY updated_at DESC",
        ) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map(params![thread_id], |row| {
            let payload_raw = row.get::<_, Option<String>>(4)?;
            Ok(ProviderThreadRow {
                provider_thread_id: row.get::<_, Option<String>>(0)?.unwrap_or_default(),
                thread_id: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                provider: non_empty_or(row.get::<_, Option<String>>(2)?, "unknown"),
                status: non_empty_or(row.get::<_, Option<String>>(3)?, "unknown"),
                payload: parse_json_object(payload_raw.as_deref()),
            })
        }) else {
            return Vec::new();
        };
        rows.flatten().collect()
    }

    /// Lists provider turn rows for `thread_id`, ordered chronologically.
    #[must_use]
    pub fn get_provider_turns(&self, thread_id: &str) -> Vec<ProviderTurnRow> {
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT provider_turn_id, thread_id, provider_thread_id, ordinal, status, \
                    started_at, completed_at, payload_json \
             FROM orchestration_v2_projection_provider_turns \
             WHERE thread_id = ?1 \
             ORDER BY ordinal ASC, rowid ASC",
        ) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map(params![thread_id], map_provider_turn_row) else {
            return Vec::new();
        };
        rows.flatten().collect()
    }

    /// Extracts the selected model from the latest run row for `thread_id`.
    #[must_use]
    pub fn get_latest_run_model(&self, thread_id: &str) -> Option<String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT payload_json \
                 FROM orchestration_v2_projection_runs \
                 WHERE thread_id = ?1 \
                 ORDER BY ordinal DESC \
                 LIMIT 1",
            )
            .ok()?;
        let payload_raw: Option<String> = stmt
            .query_row(params![thread_id], |row| row.get::<_, Option<String>>(0))
            .optional()
            .ok()
            .flatten()
            .flatten();
        let payload = parse_json_object(payload_raw.as_deref());
        payload
            .get("modelSelection")
            .and_then(Value::as_object)
            .and_then(|sel| sel.get("model"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    }

    /// Lists subagent rows belonging to `thread_id`, ordered by `started_at ASC, rowid ASC`.
    #[must_use]
    pub fn get_subagents(&self, thread_id: &str) -> Vec<SubagentRow> {
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT subagent_id, thread_id, child_thread_id, provider, origin, status, \
                    started_at, completed_at, updated_at, payload_json \
             FROM orchestration_v2_projection_subagents \
             WHERE thread_id = ?1 \
             ORDER BY started_at ASC, rowid ASC",
        ) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map(params![thread_id], |row| {
            let payload_raw = row.get::<_, Option<String>>(9)?;
            Ok(SubagentRow {
                subagent_id: row.get::<_, Option<String>>(0)?.unwrap_or_default(),
                thread_id: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                child_thread_id: non_empty_string(row.get::<_, Option<String>>(2)?),
                provider: non_empty_or(row.get::<_, Option<String>>(3)?, "unknown"),
                origin: non_empty_string(row.get::<_, Option<String>>(4)?),
                status: non_empty_or(row.get::<_, Option<String>>(5)?, "unknown"),
                started_at: non_empty_string(row.get::<_, Option<String>>(6)?),
                completed_at: non_empty_string(row.get::<_, Option<String>>(7)?),
                updated_at: non_empty_string(row.get::<_, Option<String>>(8)?),
                payload: parse_json_object(payload_raw.as_deref()),
            })
        }) else {
            return Vec::new();
        };
        rows.flatten().collect()
    }

    /// Recent turns for a single provider across threads, ordered chronologically.
    /// Used for empirical Smart Cache lifetime observation.
    #[must_use]
    pub fn get_recent_turns_by_provider(
        &self,
        provider: &str,
        limit: usize,
    ) -> Vec<ProviderTurnRow> {
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT pt.provider_turn_id, pt.thread_id, pt.provider_thread_id, pt.ordinal, \
                    pt.status, pt.started_at, pt.completed_at, pt.payload_json \
             FROM orchestration_v2_projection_provider_turns pt \
             JOIN orchestration_v2_projection_provider_threads pth \
               ON pth.provider_thread_id = pt.provider_thread_id \
             WHERE pth.provider = ?1 \
             ORDER BY pt.rowid DESC \
             LIMIT ?2",
        ) else {
            return Vec::new();
        };
        let limit_i64 = i64::try_from(limit).unwrap_or(i64::MAX);
        let Ok(rows) = stmt.query_map(params![provider, limit_i64], map_provider_turn_row) else {
            return Vec::new();
        };
        let mut collected: Vec<ProviderTurnRow> = rows.flatten().collect();
        collected.reverse();
        collected
    }

    /// Returns the latest `/clear` or `conversation_reset` message timestamp for a thread,
    /// if `orchestration_v2_projection_messages` is present.
    #[must_use]
    pub fn get_latest_clear_timestamp(&self, thread_id: &str) -> Option<String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT created_at, updated_at \
                 FROM orchestration_v2_projection_messages \
                 WHERE thread_id = ?1 \
                   AND ( \
                     TRIM(COALESCE(search_text, '')) = '/clear' \
                     OR payload_json LIKE '%\"conversation_reset\"%' \
                     OR payload_json LIKE '%\"local_command\":\"clear\"%' \
                   ) \
                 ORDER BY COALESCE(updated_at, created_at) DESC, rowid DESC \
                 LIMIT 1",
            )
            .ok()?;
        let row = stmt
            .query_row(params![thread_id], |r| {
                Ok((
                    non_empty_string(r.get::<_, Option<String>>(0)?),
                    non_empty_string(r.get::<_, Option<String>>(1)?),
                ))
            })
            .optional()
            .ok()
            .flatten()?;
        row.1.or(row.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handles_missing_database_gracefully() {
        let dir = tempfile::tempdir().expect("tempdir");
        let missing = dir.path().join("missing.sqlite");
        assert!(matches!(
            T3SqliteReader::open(&missing),
            Err(SqliteError::NotFound(_))
        ));
        assert!(T3SqliteReader::open_if_available(&missing).is_none());
    }

    #[test]
    fn opens_wal_database_strictly_read_only_and_reads_optional_project_names() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db_path = dir.path().join("statev2.sqlite");

        // Keep writer open in WAL mode to prove concurrent read-only access never blocks or mutates.
        let writer = Connection::open(&db_path).expect("open writer");
        writer
            .execute_batch(
                "PRAGMA journal_mode = WAL;
                 CREATE TABLE orchestration_v2_projection_projects (
                   project_id TEXT PRIMARY KEY,
                   name TEXT,
                   workspace_root TEXT
                 );
                 CREATE TABLE orchestration_v2_projection_threads (
                   thread_id TEXT PRIMARY KEY,
                   project_id TEXT,
                   title TEXT,
                   default_provider TEXT,
                   updated_at TEXT,
                   deleted_at TEXT
                 );
                 INSERT INTO orchestration_v2_projection_projects VALUES ('p1', 'ContextHUD', 'C:\\repo\\ContextHUD');
                 INSERT INTO orchestration_v2_projection_threads VALUES ('t1', 'p1', 'Standalone Port', 'claudeAgent', '2026-12-09T10:00:00Z', NULL);
                 INSERT INTO orchestration_v2_projection_threads VALUES ('thread:subagent:1', 'p1', 'Child', 'claudeAgent', '2026-12-09T10:01:00Z', NULL);
                 INSERT INTO orchestration_v2_projection_threads VALUES ('t-del', 'p1', 'Deleted', 'codex', '2026-12-09T10:02:00Z', '2026-12-09T10:03:00Z');",
            )
            .expect("seed db");

        let reader = T3SqliteReader::open(&db_path).expect("open reader");
        let recent = reader.list_recent_threads(10);
        assert_eq!(recent.len(), 1);
        assert_eq!(recent[0].thread_id, "t1");
        assert_eq!(recent[0].title, "Standalone Port");
        assert_eq!(recent[0].project_name.as_deref(), Some("ContextHUD"));
        assert_eq!(reader.get_latest_clear_timestamp("t1"), None);

        // Verify the connection truly rejects any write attempt.
        let write_attempt = reader.conn.execute(
            "INSERT INTO orchestration_v2_projection_threads VALUES ('x', 'p1', 'x', 'x', 'x', NULL)",
            [],
        );
        assert!(write_attempt.is_err());

        drop(reader);
        drop(writer);
    }
}
