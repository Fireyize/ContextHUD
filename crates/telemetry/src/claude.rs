use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Map, Value};

use crate::contract::{ContextOccupancy, CumulativeUsage};
use crate::math::{
    ParsedPromptUsage, build_context_occupancy, from_claude_message_usage, sum_cumulative,
    value_to_non_neg_u64,
};

const DEFAULT_MAX_TAIL_BYTES: u64 = 128 * 1024;

static AGENT_FILE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^agent-([A-Za-z0-9_-]+)\.jsonl$").expect("valid agent regex"));
static SESSION_FILE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^([0-9a-f-]{8,})\.jsonl$").expect("valid session regex"));

/// Exact Anthropic ephemeral cache TTL detected from Claude JSONL payloads.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ClaudeCacheTtl {
    OneHour,
    FiveMinutes,
}

/// Aggregated metrics parsed from a Claude Code JSONL transcript.
#[derive(Debug, Clone, PartialEq)]
pub struct ClaudeTranscriptMetrics {
    pub model: Option<String>,
    pub context: Option<ContextOccupancy>,
    pub cumulative: Option<CumulativeUsage>,
    pub cache_ttl: Option<ClaudeCacheTtl>,
}

/// Extracts whether a Claude `usage.cache_creation` object used 1h or 5m ephemeral caching.
#[must_use]
pub fn extract_claude_cache_ttl_from_usage(usage: &Map<String, Value>) -> Option<ClaudeCacheTtl> {
    let cc = usage.get("cache_creation")?.as_object()?;
    let h1 = value_to_non_neg_u64(cc.get("ephemeral_1h_input_tokens"));
    let m5 = value_to_non_neg_u64(cc.get("ephemeral_5m_input_tokens"));
    if h1 > 0 {
        Some(ClaudeCacheTtl::OneHour)
    } else if m5 > 0 {
        Some(ClaudeCacheTtl::FiveMinutes)
    } else {
        None
    }
}

/// Parses a Claude Code JSONL transcript.
///
/// Claude CLI emits one line per content block for the same assistant message, so
/// this keeps the last usage record per `message.id` to avoid double-counting.
#[must_use]
pub fn parse_claude_transcript_content(
    content: &str,
    max_context_tokens: Option<u64>,
) -> ClaudeTranscriptMetrics {
    let mut by_message_id: HashMap<String, ParsedPromptUsage> = HashMap::new();
    let mut anonymous_index: usize = 0;
    let mut last_model: Option<String> = None;
    let mut last_prompt_tokens: Option<u64> = None;
    let mut last_cache_ttl: Option<ClaudeCacheTtl> = None;

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || !line.contains("\"usage\"") {
            continue;
        }

        let Ok(Value::Object(entry)) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let Some(msg_obj) = entry.get("message").and_then(Value::as_object) else {
            continue;
        };
        let Some(usage_obj) = msg_obj.get("usage").and_then(Value::as_object) else {
            continue;
        };

        if let Some(ttl) = extract_claude_cache_ttl_from_usage(usage_obj) {
            last_cache_ttl = Some(ttl);
        }

        let Some(parsed) = from_claude_message_usage(usage_obj) else {
            continue;
        };

        if let Some(model) = msg_obj
            .get("model")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            last_model = Some(model.to_string());
        }

        let msg_id = if let Some(id) = msg_obj
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            id.to_string()
        } else {
            let key = format!("anon:{anonymous_index}");
            anonymous_index += 1;
            key
        };

        last_prompt_tokens = Some(parsed.prompt_tokens);
        by_message_id.insert(msg_id, parsed);
    }

    let cumulative = sum_cumulative(by_message_id.values().map(|v| Some(v.cumulative)));
    let occupancy = build_context_occupancy(last_prompt_tokens, max_context_tokens);

    ClaudeTranscriptMetrics {
        model: last_model,
        context: occupancy,
        cumulative,
        cache_ttl: last_cache_ttl,
    }
}

/// Reads and parses a Claude JSONL transcript file from disk.
#[must_use]
pub fn read_claude_transcript_file(
    file_path: &Path,
    max_context_tokens: Option<u64>,
) -> Option<ClaudeTranscriptMetrics> {
    let content = fs::read_to_string(file_path).ok()?;
    Some(parse_claude_transcript_content(
        &content,
        max_context_tokens,
    ))
}

/// Fast tail scan of a parent Claude session transcript to detect 5-minute or 1-hour
/// ephemeral prompt caching without reading whole multi-MB files.
#[must_use]
pub fn read_claude_session_cache_ttl(
    file_path: &Path,
    max_tail_bytes: Option<u64>,
) -> Option<ClaudeCacheTtl> {
    let tail_limit = max_tail_bytes.unwrap_or(DEFAULT_MAX_TAIL_BYTES);
    let mut file = File::open(file_path).ok()?;
    let size = file.metadata().ok()?.len();
    if size == 0 {
        return None;
    }

    let start = size.saturating_sub(tail_limit);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf);

    for raw_line in text.lines().rev() {
        let line = raw_line.trim();
        if line.is_empty() || !line.contains("\"cache_creation\"") {
            continue;
        }
        let Ok(Value::Object(entry)) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let Some(usage) = entry
            .get("message")
            .and_then(Value::as_object)
            .and_then(|m| m.get("usage"))
            .and_then(Value::as_object)
        else {
            continue;
        };
        if let Some(ttl) = extract_claude_cache_ttl_from_usage(usage) {
            return Some(ttl);
        }
    }

    None
}

/// Indexes `agent-<nativeId>.jsonl` and `<sessionId>.jsonl` files under `~/.claude/projects`.
/// Refreshes once per lookup miss so newly spawned subagents and sessions are discovered live.
#[derive(Debug, Clone)]
pub struct ClaudeTranscriptIndex {
    projects_dir: PathBuf,
    files_by_agent_id: HashMap<String, PathBuf>,
    files_by_session_id: HashMap<String, PathBuf>,
    scanned_once: bool,
}

impl ClaudeTranscriptIndex {
    #[must_use]
    pub fn new(projects_dir: impl Into<PathBuf>) -> Self {
        Self {
            projects_dir: projects_dir.into(),
            files_by_agent_id: HashMap::new(),
            files_by_session_id: HashMap::new(),
            scanned_once: false,
        }
    }

    #[must_use]
    pub fn find_by_agent_id(&mut self, agent_id: &str) -> Option<PathBuf> {
        if let Some(cached) = self.files_by_agent_id.get(agent_id)
            && cached.exists()
        {
            return Some(cached.clone());
        }
        self.scan();
        self.files_by_agent_id.get(agent_id).cloned()
    }

    #[must_use]
    pub fn find_by_session_id(&mut self, session_id: &str) -> Option<PathBuf> {
        if let Some(cached) = self.files_by_session_id.get(session_id)
            && cached.exists()
        {
            return Some(cached.clone());
        }
        self.scan();
        self.files_by_session_id.get(session_id).cloned()
    }

    #[must_use]
    pub fn indexed_count(&mut self) -> usize {
        if !self.scanned_once {
            self.scan();
        }
        self.files_by_agent_id.len()
    }

    fn scan(&mut self) {
        if !self.projects_dir.exists() {
            self.scanned_once = true;
            return;
        }

        let mut stack = vec![self.projects_dir.clone()];
        while let Some(dir) = stack.pop() {
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let Ok(file_type) = entry.file_type() else {
                    continue;
                };
                let full_path = entry.path();
                if file_type.is_dir() {
                    stack.push(full_path);
                    continue;
                }
                if !file_type.is_file() {
                    continue;
                }
                let Some(name) = entry.file_name().to_str().map(str::to_string) else {
                    continue;
                };
                if let Some(caps) = AGENT_FILE_RE.captures(&name)
                    && let Some(id) = caps.get(1)
                {
                    self.files_by_agent_id
                        .insert(id.as_str().to_string(), full_path);
                    continue;
                }
                if let Some(caps) = SESSION_FILE_RE.captures(&name)
                    && let Some(id) = caps.get(1)
                {
                    self.files_by_session_id
                        .insert(id.as_str().to_string(), full_path);
                }
            }
        }
        self.scanned_once = true;
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn deduplicates_repeated_streaming_frames_per_message_id() {
        let lines = [
            json!({
                "message": {
                    "id": "msg_1",
                    "model": "claude-sonnet-4-6",
                    "usage": {
                        "input_tokens": 10,
                        "cache_creation_input_tokens": 1000,
                        "cache_read_input_tokens": 0,
                        "output_tokens": 50
                    }
                }
            })
            .to_string(),
            json!({
                "message": {
                    "id": "msg_1",
                    "model": "claude-sonnet-4-6",
                    "usage": {
                        "input_tokens": 10,
                        "cache_creation_input_tokens": 1000,
                        "cache_read_input_tokens": 0,
                        "output_tokens": 200
                    }
                }
            })
            .to_string(),
        ]
        .join("\n");

        let parsed = parse_claude_transcript_content(&lines, Some(200_000));
        assert_eq!(parsed.model.as_deref(), Some("claude-sonnet-4-6"));
        let cum = parsed.cumulative.expect("cumulative");
        assert_eq!(cum.request_count, 1);
        assert_eq!(cum.output_tokens, 200);
        assert_eq!(cum.total_tokens, 1_210);
        assert_eq!(parsed.context.expect("context").used_tokens, 1_010);
    }

    #[test]
    fn drops_context_occupancy_after_compaction_while_preserving_cumulative_totals() {
        let lines = [
            json!({
                "message": {
                    "id": "msg_before_compact",
                    "model": "claude-opus-4-6",
                    "usage": {
                        "input_tokens": 500,
                        "cache_creation_input_tokens": 0,
                        "cache_read_input_tokens": 180_000,
                        "output_tokens": 1_500
                    }
                }
            })
            .to_string(),
            json!({
                "message": {
                    "id": "msg_after_compact",
                    "model": "claude-opus-4-6",
                    "usage": {
                        "input_tokens": 200,
                        "cache_creation_input_tokens": 14_000,
                        "cache_read_input_tokens": 0,
                        "output_tokens": 300
                    }
                }
            })
            .to_string(),
        ]
        .join("\n");

        let parsed = parse_claude_transcript_content(&lines, Some(200_000));
        assert_eq!(
            parsed.context,
            Some(ContextOccupancy {
                used_tokens: 14_200,
                max_tokens: Some(200_000),
                raw_max_tokens: None,
                auto_compact_tokens: None,
                auto_compact_source: None,
                ratio: Some(14_200.0 / 200_000.0),
            })
        );
        let cum = parsed.cumulative.expect("cumulative");
        assert_eq!(cum.input_tokens, 194_700);
        assert_eq!(cum.output_tokens, 1_800);
        assert_eq!(cum.total_tokens, 196_500);
        assert_eq!(cum.request_count, 2);
    }

    #[test]
    fn extracts_exact_5m_and_1h_ttl_from_usage_and_session_transcripts() {
        let h1 = json!({ "cache_creation": { "ephemeral_1h_input_tokens": 1200, "ephemeral_5m_input_tokens": 0 } });
        assert_eq!(
            extract_claude_cache_ttl_from_usage(h1.as_object().expect("obj")),
            Some(ClaudeCacheTtl::OneHour)
        );
        let m5 = json!({ "cache_creation": { "ephemeral_1h_input_tokens": 0, "ephemeral_5m_input_tokens": 500 } });
        assert_eq!(
            extract_claude_cache_ttl_from_usage(m5.as_object().expect("obj")),
            Some(ClaudeCacheTtl::FiveMinutes)
        );

        let dir = tempfile::tempdir().expect("tempdir");
        let session_file = dir.path().join("session.jsonl");
        let line = json!({
            "message": {
                "usage": {
                    "cache_creation": {
                        "ephemeral_1h_input_tokens": 800,
                        "ephemeral_5m_input_tokens": 0
                    }
                }
            }
        });
        fs::write(&session_file, format!("{line}\n")).expect("write session");
        assert_eq!(
            read_claude_session_cache_ttl(&session_file, None),
            Some(ClaudeCacheTtl::OneHour)
        );
    }
}
