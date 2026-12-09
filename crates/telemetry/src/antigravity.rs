use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Map, Value};

use crate::contract::{ContextOccupancy, CumulativeUsage};
use crate::math::{
    ParsedPromptUsage, build_context_occupancy, sum_cumulative, value_to_non_neg_u64,
};

static UUID_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
        .expect("valid uuid regex")
});
static CREATED_SUBAGENT_ID_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)"conversationId"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})""#,
    )
    .expect("valid created subagent regex")
});
static SENDER_ID_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\bsender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b")
        .expect("valid sender regex")
});
static SYSTEM_MESSAGE_CONTENT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?s)\[Message\][^\n]*?\bcontent=(.*?)(?:\r?\n</SYSTEM_MESSAGE>|$)")
        .expect("valid system message regex")
});

/// Aggregated metrics parsed from an Antigravity `transcript_full.jsonl` file.
#[derive(Debug, Clone, PartialEq)]
pub struct AntigravityTranscriptMetrics {
    pub model: Option<String>,
    pub context: Option<ContextOccupancy>,
    pub cumulative: Option<CumulativeUsage>,
    pub started_at: Option<String>,
    pub updated_at: Option<String>,
    pub initial_prompt: Option<String>,
}

/// Child subagent reference extracted from a parent Antigravity transcript.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AntigravityChildRef {
    pub conversation_id: String,
    pub title: String,
    pub prompt: Option<String>,
    pub status: String,
    pub started_at: Option<String>,
}

struct PendingInvocation {
    title: String,
    prompt: Option<String>,
}

fn as_non_empty_trimmed(value: Option<&Value>) -> Option<String> {
    let trimmed = value?.as_str()?.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

fn parse_step_usage(entry: &Map<String, Value>) -> Option<ParsedPromptUsage> {
    let uncached_input_tokens = value_to_non_neg_u64(entry.get("input_tokens"));
    let cached_input_tokens = value_to_non_neg_u64(entry.get("cache_read_tokens"));
    let cache_creation_tokens = value_to_non_neg_u64(entry.get("cache_creation_tokens"));
    let output_tokens = value_to_non_neg_u64(entry.get("output_tokens"));
    let reasoning_tokens = value_to_non_neg_u64(
        entry
            .get("thinking_tokens")
            .or_else(|| entry.get("reasoning_tokens")),
    );

    let input_tokens = uncached_input_tokens
        .saturating_add(cached_input_tokens)
        .saturating_add(cache_creation_tokens);
    let total_tokens = input_tokens.saturating_add(output_tokens);
    if total_tokens == 0 {
        return None;
    }

    Some(ParsedPromptUsage {
        prompt_tokens: input_tokens,
        cumulative: CumulativeUsage {
            total_tokens,
            input_tokens,
            uncached_input_tokens,
            cached_input_tokens,
            cache_creation_tokens,
            output_tokens,
            reasoning_tokens,
            request_count: 1,
        },
    })
}

/// Parses an Antigravity `transcript_full.jsonl` file.
/// Deduplicates by `step_index` so partial updates never double-count.
#[must_use]
pub fn parse_antigravity_transcript_content(
    content: &str,
    max_context_tokens: Option<u64>,
) -> AntigravityTranscriptMetrics {
    let mut by_step: HashMap<String, ParsedPromptUsage> = HashMap::new();
    let mut anon_idx: usize = 0;
    let mut last_model: Option<String> = None;
    let mut last_prompt_tokens: Option<u64> = None;
    let mut started_at: Option<String> = None;
    let mut updated_at: Option<String> = None;
    let mut initial_prompt: Option<String> = None;

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }

        let wants_prompt = initial_prompt.is_none() && line.contains("SYSTEM_MESSAGE");
        let has_tokens = line.contains("input_tokens");
        if !wants_prompt && !has_tokens {
            continue;
        }

        let Ok(Value::Object(entry)) = serde_json::from_str::<Value>(line) else {
            continue;
        };

        if wants_prompt && entry.get("type").and_then(Value::as_str) == Some("SYSTEM_MESSAGE") {
            if let Some(text) = entry.get("content").and_then(Value::as_str)
                && let Some(caps) = SYSTEM_MESSAGE_CONTENT_RE.captures(text)
                && let Some(matched) = caps.get(1)
            {
                let trimmed = matched.as_str().trim();
                if !trimmed.is_empty() {
                    initial_prompt = Some(trimmed.to_string());
                }
            }
            if !has_tokens {
                continue;
            }
        }

        let Some(usage) = parse_step_usage(&entry) else {
            continue;
        };

        if let Some(model) = entry
            .get("model")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            last_model = Some(model.to_string());
        }
        if let Some(ts) = entry
            .get("created_at")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            if started_at.is_none() {
                started_at = Some(ts.to_string());
            }
            updated_at = Some(ts.to_string());
        }

        let step_key = if let Some(step) = entry.get("step_index").and_then(Value::as_i64) {
            format!("step:{step}")
        } else {
            let key = format!("anon:{anon_idx}");
            anon_idx += 1;
            key
        };
        last_prompt_tokens = Some(usage.prompt_tokens);
        by_step.insert(step_key, usage);
    }

    let cumulative = sum_cumulative(by_step.values().map(|v| Some(v.cumulative)));
    let occupancy = build_context_occupancy(last_prompt_tokens, max_context_tokens);

    AntigravityTranscriptMetrics {
        model: last_model,
        context: occupancy,
        cumulative,
        started_at,
        updated_at,
        initial_prompt,
    }
}

fn record_planner_invocations(
    entry: &Map<String, Value>,
    seen_invoke_steps: &mut HashSet<i64>,
    pending_invocations: &mut VecDeque<PendingInvocation>,
) {
    let Some(tool_calls) = entry.get("tool_calls").and_then(Value::as_array) else {
        return;
    };
    let step_index = entry.get("step_index").and_then(Value::as_i64);
    if step_index.is_some_and(|idx| seen_invoke_steps.contains(&idx)) {
        return;
    }

    let mut added = false;
    for call in tool_calls {
        let Some(rec) = call.as_object() else {
            continue;
        };
        if rec.get("name").and_then(Value::as_str) != Some("invoke_subagent") {
            continue;
        }
        let args = rec.get("args").and_then(Value::as_object);
        let title = args
            .and_then(|a| {
                as_non_empty_trimmed(a.get("Role"))
                    .or_else(|| as_non_empty_trimmed(a.get("role")))
                    .or_else(|| as_non_empty_trimmed(a.get("TypeName")))
            })
            .unwrap_or_else(|| "Antigravity subagent".to_string());
        let prompt = args.and_then(|a| {
            as_non_empty_trimmed(a.get("Prompt")).or_else(|| as_non_empty_trimmed(a.get("prompt")))
        });
        pending_invocations.push_back(PendingInvocation { title, prompt });
        added = true;
    }

    if added && let Some(idx) = step_index {
        seen_invoke_steps.insert(idx);
    }
}

fn extract_legacy_invoke_candidates(entry: &Map<String, Value>) -> Vec<String> {
    let mut candidates = Vec::new();
    let mut seen = HashSet::new();
    for key in [
        "child_conversation_id",
        "childConversationId",
        "conversation_id",
        "conversationId",
    ] {
        if let Some(val) = entry
            .get(key)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            let lower = val.to_ascii_lowercase();
            if seen.insert(lower) {
                candidates.push(val.to_string());
            }
        }
    }

    if candidates.is_empty()
        && let Ok(serialized) = serde_json::to_string(entry)
    {
        for m in UUID_RE.find_iter(&serialized) {
            let lower = m.as_str().to_ascii_lowercase();
            if seen.insert(lower.clone()) {
                candidates.push(lower);
            }
        }
    }

    candidates
}

fn record_legacy_invoke_refs(
    entry: &Map<String, Value>,
    normalized_parent_id: Option<&str>,
    ordered_keys: &mut Vec<String>,
    refs: &mut HashMap<String, AntigravityChildRef>,
) {
    let candidates = extract_legacy_invoke_candidates(entry);
    let title = as_non_empty_trimmed(entry.get("role"))
        .or_else(|| as_non_empty_trimmed(entry.get("title")))
        .unwrap_or_else(|| "Antigravity subagent".to_string());
    let prompt = as_non_empty_trimmed(entry.get("prompt"));
    let raw_status = entry
        .get("status")
        .and_then(Value::as_str)
        .map_or_else(|| "completed".to_string(), str::to_ascii_lowercase);
    let status = match raw_status.as_str() {
        "done" | "completed" => "completed".to_string(),
        "running" | "pending" => "running".to_string(),
        _ => raw_status,
    };
    let started_at = entry
        .get("created_at")
        .and_then(Value::as_str)
        .map(str::to_string);

    for id in candidates {
        let key = id.to_ascii_lowercase();
        if normalized_parent_id == Some(key.as_str()) {
            continue;
        }
        refs.entry(key.clone()).or_insert_with(|| {
            ordered_keys.push(key);
            AntigravityChildRef {
                conversation_id: id,
                title: title.clone(),
                prompt: prompt.clone(),
                status: status.clone(),
                started_at: started_at.clone(),
            }
        });
    }
}

/// Extracts child subagent conversation references from a parent Antigravity
/// `transcript_full.jsonl` (`PLANNER_RESPONSE` + `GENERIC` creation records,
/// as well as legacy `INVOKE_SUBAGENT` steps).
#[must_use]
pub fn extract_antigravity_child_refs(
    content: &str,
    parent_conversation_id: Option<&str>,
) -> Vec<AntigravityChildRef> {
    let mut ordered_keys: Vec<String> = Vec::new();
    let mut refs: HashMap<String, AntigravityChildRef> = HashMap::new();
    let mut pending_invocations: VecDeque<PendingInvocation> = VecDeque::new();
    let mut seen_invoke_steps: HashSet<i64> = HashSet::new();
    let mut created_ref_ids: HashSet<String> = HashSet::new();
    let mut completed_senders: HashSet<String> = HashSet::new();
    let normalized_parent_id = parent_conversation_id.map(str::to_ascii_lowercase);

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }

        let has_invoke = line.contains("INVOKE_SUBAGENT") || line.contains("invoke_subagent");
        let has_created = line.contains("Created the following subagent");
        let has_system_sender = line.contains("SYSTEM_MESSAGE") && line.contains("sender=");
        if !has_invoke && !has_created && !has_system_sender {
            continue;
        }

        let Ok(Value::Object(entry)) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let entry_type = entry.get("type").and_then(Value::as_str);
        if entry_type == Some("USER_INPUT") {
            continue;
        }

        if entry_type == Some("SYSTEM_MESSAGE") {
            if let Some(text) = entry.get("content").and_then(Value::as_str)
                && let Some(caps) = SENDER_ID_RE.captures(text)
                && let Some(sender) = caps.get(1)
            {
                completed_senders.insert(sender.as_str().to_ascii_lowercase());
            }
            continue;
        }

        if entry_type == Some("PLANNER_RESPONSE") {
            record_planner_invocations(&entry, &mut seen_invoke_steps, &mut pending_invocations);
            continue;
        }

        if has_created
            && let Some(text) = entry.get("content").and_then(Value::as_str)
            && let Some(caps) = CREATED_SUBAGENT_ID_RE.captures(text)
            && let Some(m) = caps.get(1)
        {
            let id = m.as_str().to_ascii_lowercase();
            if normalized_parent_id.as_deref() == Some(id.as_str()) {
                continue;
            }
            let invocation = pending_invocations.pop_front();
            refs.entry(id.clone()).or_insert_with(|| {
                let (title, prompt) = match invocation {
                    Some(inv) => (inv.title, inv.prompt),
                    None => ("Antigravity subagent".to_string(), None),
                };
                ordered_keys.push(id.clone());
                created_ref_ids.insert(id.clone());
                AntigravityChildRef {
                    conversation_id: id,
                    title,
                    prompt,
                    status: "running".to_string(),
                    started_at: entry
                        .get("created_at")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                }
            });
            continue;
        }

        if has_invoke {
            record_legacy_invoke_refs(
                &entry,
                normalized_parent_id.as_deref(),
                &mut ordered_keys,
                &mut refs,
            );
        }
    }

    for id in &created_ref_ids {
        if completed_senders.contains(id)
            && let Some(existing) = refs.get_mut(id)
        {
            existing.status = "completed".to_string();
        }
    }

    ordered_keys
        .into_iter()
        .filter_map(|k| refs.remove(&k))
        .collect()
}

/// Reads and parses an Antigravity `transcript_full.jsonl` file from disk.
#[must_use]
pub fn read_antigravity_transcript_file(
    file_path: &Path,
    max_context_tokens: Option<u64>,
) -> Option<AntigravityTranscriptMetrics> {
    let content = fs::read_to_string(file_path).ok()?;
    Some(parse_antigravity_transcript_content(
        &content,
        max_context_tokens,
    ))
}

/// Resolves Antigravity transcripts under discovered `brain/` directories.
#[derive(Debug, Clone)]
pub struct AntigravityTranscriptIndex {
    brain_dirs: Vec<PathBuf>,
}

impl AntigravityTranscriptIndex {
    #[must_use]
    pub fn new(brain_dirs: Vec<PathBuf>) -> Self {
        Self { brain_dirs }
    }

    #[must_use]
    pub fn find_transcript(&self, conversation_id: &str) -> Option<PathBuf> {
        if conversation_id.is_empty() {
            return None;
        }
        for brain_dir in &self.brain_dirs {
            let candidate = brain_dir
                .join(conversation_id)
                .join(".system_generated")
                .join("logs")
                .join("transcript_full.jsonl");
            if candidate.exists() {
                return Some(candidate);
            }
        }
        None
    }

    #[must_use]
    pub fn find_child_refs(&self, parent_conversation_id: &str) -> Vec<AntigravityChildRef> {
        let Some(parent_file) = self.find_transcript(parent_conversation_id) else {
            return Vec::new();
        };
        let Ok(content) = fs::read_to_string(&parent_file) else {
            return Vec::new();
        };
        extract_antigravity_child_refs(&content, Some(parent_conversation_id))
            .into_iter()
            .filter(|r| self.find_transcript(&r.conversation_id).is_some())
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn parses_planner_response_with_dedupe_and_extracts_legacy_invoke_subagent_refs() {
        let child_id = "11111111-2222-3333-4444-555555555555";
        let parent_id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

        let parent_content = json!({
            "step_index": 2,
            "type": "INVOKE_SUBAGENT",
            "role": "Research Helper",
            "status": "DONE",
            "created_at": "2026-12-03T00:01:00Z",
            "child_conversation_id": child_id
        })
        .to_string();

        let refs = extract_antigravity_child_refs(&parent_content, Some(parent_id));
        assert_eq!(refs.len(), 1);
        assert_eq!(refs[0].conversation_id, child_id);
        assert_eq!(refs[0].title, "Research Helper");
        assert_eq!(refs[0].status, "completed");

        let child_content = [
            json!({
                "step_index": 1,
                "type": "PLANNER_RESPONSE",
                "model": "gemini-4-neon-high",
                "input_tokens": 5_000,
                "cache_read_tokens": 20_000,
                "output_tokens": 400,
                "created_at": "2026-12-03T00:01:05Z"
            })
            .to_string(),
            // Duplicate step_index replaces earlier partial line
            json!({
                "step_index": 1,
                "type": "PLANNER_RESPONSE",
                "model": "gemini-4-neon-high",
                "input_tokens": 5_000,
                "cache_read_tokens": 20_000,
                "output_tokens": 500,
                "created_at": "2026-12-03T00:01:06Z"
            })
            .to_string(),
            json!({
                "step_index": 2,
                "type": "PLANNER_RESPONSE",
                "model": "gemini-4-neon-high",
                "input_tokens": 2_000,
                "cache_read_tokens": 25_000,
                "output_tokens": 300,
                "created_at": "2026-12-03T00:01:12Z"
            })
            .to_string(),
        ]
        .join("\n");

        let parsed = parse_antigravity_transcript_content(&child_content, Some(1_000_000));
        assert_eq!(parsed.model.as_deref(), Some("gemini-4-neon-high"));
        assert_eq!(parsed.context.expect("context").used_tokens, 27_000);
        let cum = parsed.cumulative.expect("cumulative");
        assert_eq!(cum.input_tokens, 52_000);
        assert_eq!(cum.output_tokens, 800);
        assert_eq!(cum.request_count, 2);
    }

    #[test]
    fn pairs_planner_invocations_with_generic_creation_and_completion_messages() {
        let parent_conv = "6ddf9bc6-2711-4df4-b63c-cabd35bb0b9e";
        let child_a = "f6555f94-d99d-435d-b7e6-a60a4562d173";
        let child_b = "77777777-8888-9999-aaaa-bbbbbbbbbbbb";

        let parent_transcript = [
            json!({
                "step_index": 88,
                "source": "MODEL",
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "created_at": "2026-12-03T04:37:37Z",
                "tool_calls": [
                    { "name": "invoke_subagent", "args": { "Role": "HUD GIF Renderer", "Prompt": "Render HUD", "TypeName": "self" } },
                    { "name": "invoke_subagent", "args": { "Role": "Docs Checker", "Prompt": "Check docs", "TypeName": "research" } }
                ]
            })
            .to_string(),
            json!({
                "step_index": 90,
                "type": "GENERIC",
                "created_at": "2026-12-03T04:38:04Z",
                "content": format!("Created the following subagent:\n{{\n  \"conversationId\": \"{child_b}\"\n}}")
            })
            .to_string(),
            json!({
                "step_index": 91,
                "type": "GENERIC",
                "created_at": "2026-12-03T04:38:05Z",
                "content": format!("Created the following subagent:\n{{\n  \"conversationId\": \"{child_a}\"\n}}")
            })
            .to_string(),
            json!({
                "step_index": 124,
                "type": "SYSTEM_MESSAGE",
                "created_at": "2026-12-03T04:50:09Z",
                "content": format!("<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-03T04:50:09Z sender={child_a} priority=MESSAGE_PRIORITY_HIGH content=Done\n</SYSTEM_MESSAGE>")
            })
            .to_string(),
        ]
        .join("\n");

        let extracted = extract_antigravity_child_refs(&parent_transcript, Some(parent_conv));
        let ids: Vec<&str> = extracted
            .iter()
            .map(|r| r.conversation_id.as_str())
            .collect();
        assert_eq!(ids, vec![child_b, child_a]);
        assert_eq!(
            extracted
                .iter()
                .find(|r| r.conversation_id == child_a)
                .map(|r| r.status.as_str()),
            Some("completed")
        );
        assert_eq!(
            extracted
                .iter()
                .find(|r| r.conversation_id == child_b)
                .map(|r| r.status.as_str()),
            Some("running")
        );
    }
}
