use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use chrono::Utc;
use serde_json::Value;

use crate::antigravity::{
    AntigravityChildRef, AntigravityTranscriptIndex, AntigravityTranscriptMetrics,
    read_antigravity_transcript_file,
};
use crate::auto_compact::{
    AutoCompactLookupOptions, apply_auto_compact_to_context, detect_auto_compact_limit,
};
use crate::claude::{
    ClaudeCacheTtl, ClaudeTranscriptIndex, read_claude_session_cache_ttl,
    read_claude_transcript_file,
};
use crate::contract::{
    AgentMetrics, AgentRole, ContextOccupancy, CumulativeUsage, TelemetrySnapshot, ThreadSnapshot,
    UsageSource,
};
use crate::matcher::{ComposerMatchQuery, match_thread_row};
use crate::math::{
    build_context_occupancy, from_t3_token_usage_fallback, from_t3_turn_token_usage,
    parse_timestamp_ms, sum_cumulative, value_to_optional_non_neg_u64,
    value_to_optional_positive_u64,
};
use crate::paths::{
    EnvLookup, ProcessEnv, resolve_antigravity_brain_dirs_with, resolve_claude_projects_dir_with,
    resolve_claude_settings_path_with, resolve_codex_config_path_with, resolve_t3_sqlite_path_with,
};
use crate::smart_cache::{ObservedCacheEstimate, build_smart_cache_info, learn_observed_cache_ttl};
use crate::sqlite::{ProviderThreadRow, ProviderTurnRow, SubagentRow, T3SqliteReader};

const OBSERVED_CACHE_TTL: Duration = Duration::from_secs(60);
const ANTIGRAVITY_TIMESTAMP_MATCH_WINDOW_MS: i64 = 15_000;
const RECENT_PROVIDER_TURNS_LIMIT: usize = 160;

/// Configuration overrides for `TelemetryMonitor` (all optional; defaults resolve from env/home).
#[derive(Debug, Clone, Default)]
pub struct TelemetryOptions {
    pub sqlite_path: Option<PathBuf>,
    pub claude_projects_dir: Option<PathBuf>,
    pub claude_settings_path: Option<PathBuf>,
    pub codex_config_path: Option<PathBuf>,
    pub antigravity_brain_dirs: Option<Vec<PathBuf>>,
    pub env: Option<HashMap<String, String>>,
}

struct CachedObservedEstimate {
    computed_at: Instant,
    estimate: ObservedCacheEstimate,
}

struct AgentMeta {
    id: String,
    role: AgentRole,
    title: String,
    provider: String,
    status: String,
    origin: Option<String>,
    started_at: Option<String>,
    completed_at: Option<String>,
    updated_at: Option<String>,
    fallback_model: Option<String>,
}

struct AntigravityChildCandidate {
    child_ref: AntigravityChildRef,
    parsed: AntigravityTranscriptMetrics,
}

fn is_active_status(status: &str) -> bool {
    matches!(
        status,
        "running" | "starting" | "queued" | "preparing" | "waiting"
    )
}

fn extract_native_thread_id(pt: &ProviderThreadRow) -> Option<&str> {
    pt.payload
        .get("nativeThreadRef")
        .and_then(Value::as_object)
        .and_then(|r| r.get("nativeId"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
}

fn extract_context_from_provider_thread(pt: &ProviderThreadRow) -> Option<ContextOccupancy> {
    let cu = pt.payload.get("contextUsage")?.as_object()?;
    let used = value_to_optional_non_neg_u64(cu.get("usedTokens"));
    let max = value_to_optional_positive_u64(cu.get("maxTokens"));
    build_context_occupancy(used, max)
}

fn extract_context_from_provider_threads(
    provider_threads: &[ProviderThreadRow],
) -> Option<ContextOccupancy> {
    provider_threads
        .iter()
        .find_map(extract_context_from_provider_thread)
}

/// Extracts context occupancy from the latest token-bearing turn.
/// Handles `OpenCode` subagent turns where `contextUsage` on `provider_threads` is null
/// and `tokenUsage` may populate `usedTokens` or `inputTokens`.
fn extract_context_from_turns(turns: &[ProviderTurnRow]) -> Option<ContextOccupancy> {
    for turn in turns.iter().rev() {
        let Some(tu) = turn.payload.get("tokenUsage").and_then(Value::as_object) else {
            continue;
        };
        let used = value_to_optional_non_neg_u64(tu.get("usedTokens"))
            .or_else(|| value_to_optional_non_neg_u64(tu.get("inputTokens")));
        let max = value_to_optional_positive_u64(tu.get("maxTokens"));
        if let Some(occ) = build_context_occupancy(used, max) {
            return Some(occ);
        }
    }
    None
}

fn is_turn_reset_event(turn: &ProviderTurnRow) -> bool {
    if turn.payload.get("local_command").and_then(Value::as_str) == Some("clear") {
        return true;
    }
    if turn.payload.get("trigger").and_then(Value::as_str) == Some("clear") {
        return true;
    }
    if turn.payload.get("type").and_then(Value::as_str) == Some("conversation_reset") {
        return true;
    }
    turn.payload
        .get("command")
        .and_then(Value::as_str)
        .is_some_and(|cmd| cmd.trim() == "/clear")
}

fn get_last_usage_turn_timestamp(turns: &[ProviderTurnRow]) -> Option<i64> {
    for turn in turns.iter().rev() {
        let has_usage = turn
            .payload
            .get("turnTokenUsage")
            .is_some_and(Value::is_object)
            || turn.payload.get("tokenUsage").is_some_and(Value::is_object);
        if has_usage {
            let iso = turn.completed_at.as_deref().or(turn.started_at.as_deref());
            return parse_timestamp_ms(iso);
        }
    }
    None
}

fn extract_model_from_turns(turns: &[ProviderTurnRow]) -> Option<String> {
    for turn in turns.iter().rev() {
        let Some(models) = turn
            .payload
            .get("turnTokenUsage")
            .and_then(Value::as_object)
            .and_then(|ttu| ttu.get("models"))
            .and_then(Value::as_array)
        else {
            continue;
        };
        if let Some(first) = models
            .iter()
            .filter_map(Value::as_str)
            .find(|s| !s.is_empty())
        {
            return Some(first.to_string());
        }
    }
    None
}

fn extract_cumulative_from_turns(turns: &[ProviderTurnRow]) -> Option<CumulativeUsage> {
    sum_cumulative(turns.iter().map(|turn| {
        if let Some(ttu) = turn
            .payload
            .get("turnTokenUsage")
            .and_then(Value::as_object)
        {
            from_t3_turn_token_usage(ttu)
        } else if let Some(tu) = turn.payload.get("tokenUsage").and_then(Value::as_object) {
            from_t3_token_usage_fallback(tu)
        } else {
            None
        }
    }))
}

fn extract_subagent_model(sub: &SubagentRow) -> Option<String> {
    if let Some(model) = sub
        .payload
        .get("model")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        return Some(model.to_string());
    }
    sub.payload
        .get("modelSelection")
        .and_then(Value::as_object)
        .and_then(|sel| sel.get("model"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn extract_native_task_id(sub: &SubagentRow) -> Option<&str> {
    sub.payload
        .get("nativeTaskRef")
        .and_then(Value::as_object)
        .and_then(|r| r.get("nativeId"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
}

fn extract_subagent_title(sub: &SubagentRow) -> String {
    sub.payload
        .get("title")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map_or_else(|| sub.subagent_id.clone(), str::to_string)
}

fn extract_subagent_prompt(sub: &SubagentRow) -> Option<String> {
    let trimmed = sub.payload.get("prompt")?.as_str()?.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

fn prompts_match(a: Option<&str>, b: Option<&str>) -> bool {
    let (Some(a), Some(b)) = (a, b) else {
        return false;
    };
    let na = a.trim();
    let nb = b.trim();
    if na.is_empty() || nb.is_empty() {
        return false;
    }
    na == nb || na.starts_with(nb) || nb.starts_with(na)
}

fn pick_closest_candidate<'a>(
    candidates: &[&'a AntigravityChildCandidate],
    target_ms: Option<i64>,
    max_delta_ms: Option<i64>,
) -> Option<&'a AntigravityChildCandidate> {
    if candidates.is_empty() {
        return None;
    }
    let Some(target) = target_ms else {
        return max_delta_ms.is_none().then_some(candidates[0]);
    };

    let mut best: Option<&'a AntigravityChildCandidate> = None;
    let mut best_delta = i64::MAX;
    for &cand in candidates {
        let cand_ms = parse_timestamp_ms(
            cand.child_ref
                .started_at
                .as_deref()
                .or(cand.parsed.started_at.as_deref()),
        );
        let Some(c_ms) = cand_ms else {
            continue;
        };
        let delta = (c_ms - target).abs();
        if delta < best_delta {
            best_delta = delta;
            best = Some(cand);
        }
    }

    if let Some(matched) = best
        && max_delta_ms.is_none_or(|limit| best_delta <= limit)
    {
        return Some(matched);
    }
    max_delta_ms.is_none().then_some(candidates[0])
}

fn match_antigravity_candidate<'a>(
    sub: &SubagentRow,
    candidates: &'a [AntigravityChildCandidate],
    claimed_ids: &HashSet<String>,
) -> Option<&'a AntigravityChildCandidate> {
    let available: Vec<&'a AntigravityChildCandidate> = candidates
        .iter()
        .filter(|c| !claimed_ids.contains(&c.child_ref.conversation_id.to_ascii_lowercase()))
        .collect();
    if available.is_empty() {
        return None;
    }

    let sub_prompt = extract_subagent_prompt(sub);
    let sub_title = extract_subagent_title(sub).trim().to_ascii_lowercase();
    let sub_start_ms = parse_timestamp_ms(sub.started_at.as_deref());

    if let Some(prompt) = sub_prompt.as_deref() {
        let by_prompt: Vec<&'a AntigravityChildCandidate> = available
            .iter()
            .copied()
            .filter(|c| {
                prompts_match(Some(prompt), c.parsed.initial_prompt.as_deref())
                    || prompts_match(Some(prompt), c.child_ref.prompt.as_deref())
            })
            .collect();
        if !by_prompt.is_empty() {
            return pick_closest_candidate(&by_prompt, sub_start_ms, None);
        }
    }

    let by_title: Vec<&'a AntigravityChildCandidate> = available
        .iter()
        .copied()
        .filter(|c| c.child_ref.title.trim().to_ascii_lowercase() == sub_title)
        .collect();
    if by_title.len() == 1 {
        return Some(by_title[0]);
    }
    if by_title.len() > 1 {
        return pick_closest_candidate(&by_title, sub_start_ms, None);
    }

    pick_closest_candidate(
        &available,
        sub_start_ms,
        Some(ANTIGRAVITY_TIMESTAMP_MATCH_WINDOW_MS),
    )
}

/// Passive, read-only telemetry monitor combining T3 Code's `statev2.sqlite` with local
/// Claude and Antigravity transcripts, auto-compact detection, and Smart Cache telemetry.
pub struct TelemetryMonitor {
    sqlite_path: PathBuf,
    transcript_index: ClaudeTranscriptIndex,
    antigravity_index: AntigravityTranscriptIndex,
    auto_compact_options: AutoCompactLookupOptions,
    observed_cache_by_provider: HashMap<String, CachedObservedEstimate>,
}

impl TelemetryMonitor {
    /// Creates a `TelemetryMonitor` with optional path/environment overrides.
    #[must_use]
    pub fn new(options: TelemetryOptions) -> Self {
        let process_env = ProcessEnv;
        let env: &dyn EnvLookup = match &options.env {
            Some(custom) => custom,
            None => &process_env,
        };

        let sqlite_path = options
            .sqlite_path
            .unwrap_or_else(|| resolve_t3_sqlite_path_with(env));
        let claude_projects_dir = options
            .claude_projects_dir
            .unwrap_or_else(|| resolve_claude_projects_dir_with(env));
        let antigravity_brain_dirs = options
            .antigravity_brain_dirs
            .unwrap_or_else(|| resolve_antigravity_brain_dirs_with(env));
        let claude_settings_path = options
            .claude_settings_path
            .unwrap_or_else(|| resolve_claude_settings_path_with(env));
        let codex_config_path = options
            .codex_config_path
            .unwrap_or_else(|| resolve_codex_config_path_with(env));

        Self {
            sqlite_path,
            transcript_index: ClaudeTranscriptIndex::new(claude_projects_dir),
            antigravity_index: AntigravityTranscriptIndex::new(antigravity_brain_dirs),
            auto_compact_options: AutoCompactLookupOptions {
                claude_settings_path: Some(claude_settings_path),
                codex_config_path: Some(codex_config_path),
                env: options.env,
            },
            observed_cache_by_provider: HashMap::new(),
        }
    }

    /// Creates a `TelemetryMonitor` using standard platform paths from the process environment.
    #[must_use]
    pub fn with_defaults() -> Self {
        Self::new(TelemetryOptions::default())
    }

    /// Polls a full `TelemetrySnapshot` of the most recent threads.
    /// Returns `sqlite_available = false` with an empty list if T3 Code's DB doesn't exist yet.
    #[must_use]
    pub fn snapshot(&mut self, limit: usize) -> TelemetrySnapshot {
        let captured_at_ms = Utc::now().timestamp_millis();
        let Some(reader) = T3SqliteReader::open_if_available(&self.sqlite_path) else {
            return TelemetrySnapshot::unavailable(captured_at_ms);
        };
        let threads = reader
            .list_recent_threads(limit)
            .into_iter()
            .filter_map(|row| self.build_snapshot(&reader, &row.thread_id))
            .collect();
        TelemetrySnapshot {
            threads,
            captured_at_ms,
            sqlite_available: true,
        }
    }

    /// Lists snapshots for the most recently updated top-level threads.
    #[must_use]
    pub fn list_recent_threads(&mut self, limit: usize) -> Vec<ThreadSnapshot> {
        let Some(reader) = T3SqliteReader::open_if_available(&self.sqlite_path) else {
            return Vec::new();
        };
        reader
            .list_recent_threads(limit)
            .into_iter()
            .filter_map(|row| self.build_snapshot(&reader, &row.thread_id))
            .collect()
    }

    /// Lists snapshots for recent threads that have at least one subagent.
    #[must_use]
    pub fn list_threads_with_subagents(&mut self, limit: usize) -> Vec<ThreadSnapshot> {
        let Some(reader) = T3SqliteReader::open_if_available(&self.sqlite_path) else {
            return Vec::new();
        };
        reader
            .list_threads_with_subagents(limit)
            .into_iter()
            .filter_map(|row| self.build_snapshot(&reader, &row.thread_id))
            .collect()
    }

    /// Builds a live `ThreadSnapshot` for a specific `thread_id`.
    #[must_use]
    pub fn get_thread_snapshot(&mut self, thread_id: &str) -> Option<ThreadSnapshot> {
        let reader = T3SqliteReader::open_if_available(&self.sqlite_path)?;
        self.build_snapshot(&reader, thread_id)
    }

    /// Polls recent threads and resolves a tracked composer pane query to its live `ThreadSnapshot`.
    #[must_use]
    pub fn resolve_composer(
        &mut self,
        query: &ComposerMatchQuery<'_>,
        limit: usize,
    ) -> Option<ThreadSnapshot> {
        self.resolve_composers(std::slice::from_ref(query), limit)
            .into_iter()
            .next()
            .flatten()
    }

    /// Matches a batch of visible split-pane composer queries against recent SQLite `ThreadRow`s
    /// and builds full `ThreadSnapshot`s only for the matched threads.
    #[must_use]
    pub fn resolve_composers(
        &mut self,
        queries: &[ComposerMatchQuery<'_>],
        limit: usize,
    ) -> Vec<Option<ThreadSnapshot>> {
        if queries.is_empty() {
            return Vec::new();
        }
        let Some(reader) = T3SqliteReader::open_if_available(&self.sqlite_path) else {
            return vec![None; queries.len()];
        };
        let rows = reader.list_recent_threads(limit);
        let mut built: HashMap<String, Option<ThreadSnapshot>> = HashMap::new();

        queries
            .iter()
            .map(|query| {
                let matched = match_thread_row(&rows, query)?;
                built
                    .entry(matched.thread_id.clone())
                    .or_insert_with(|| self.build_snapshot(&reader, &matched.thread_id))
                    .clone()
            })
            .collect()
    }

    fn get_observed_cache_estimate(
        &mut self,
        reader: &T3SqliteReader,
        provider: &str,
    ) -> ObservedCacheEstimate {
        let now = Instant::now();
        if let Some(cached) = self.observed_cache_by_provider.get(provider)
            && now.duration_since(cached.computed_at) < OBSERVED_CACHE_TTL
        {
            return cached.estimate;
        }
        let recent_turns =
            reader.get_recent_turns_by_provider(provider, RECENT_PROVIDER_TURNS_LIMIT);
        let estimate = learn_observed_cache_ttl(&recent_turns);
        self.observed_cache_by_provider.insert(
            provider.to_string(),
            CachedObservedEstimate {
                computed_at: now,
                estimate,
            },
        );
        estimate
    }

    fn apply_auto_compact(
        &self,
        provider: &str,
        context: Option<ContextOccupancy>,
    ) -> Option<ContextOccupancy> {
        let ctx = context?;
        let raw_max = ctx.raw_max_tokens.or(ctx.max_tokens);
        let detected = detect_auto_compact_limit(provider, raw_max, &self.auto_compact_options);
        apply_auto_compact_to_context(Some(ctx), detected)
    }

    fn load_antigravity_candidates(
        &self,
        parent_provider_threads: &[ProviderThreadRow],
        parent_provider: &str,
        parent_raw_max: Option<u64>,
    ) -> Vec<AntigravityChildCandidate> {
        let mut candidates = Vec::new();
        let mut seen_ids = HashSet::new();

        for pt in parent_provider_threads {
            if pt.provider != "antigravity" {
                continue;
            }
            let Some(parent_native_id) = extract_native_thread_id(pt) else {
                continue;
            };
            let pt_max_tokens = extract_context_from_provider_thread(pt)
                .and_then(|c| c.max_tokens)
                .or_else(|| {
                    (parent_provider == "antigravity")
                        .then_some(parent_raw_max)
                        .flatten()
                });

            for child_ref in self.antigravity_index.find_child_refs(parent_native_id) {
                let key = child_ref.conversation_id.to_ascii_lowercase();
                if seen_ids.contains(&key) {
                    continue;
                }
                let Some(file_path) = self
                    .antigravity_index
                    .find_transcript(&child_ref.conversation_id)
                else {
                    continue;
                };
                let Some(parsed) = read_antigravity_transcript_file(&file_path, pt_max_tokens)
                else {
                    continue;
                };
                seen_ids.insert(key);
                candidates.push(AntigravityChildCandidate { child_ref, parsed });
            }
        }

        candidates
    }

    fn resolve_smart_cache(
        &mut self,
        reader: &T3SqliteReader,
        parent_provider: &str,
        parent_provider_threads: &[ProviderThreadRow],
        parent_turns: &[ProviderTurnRow],
    ) -> Option<crate::contract::SmartCacheInfo> {
        let mut claude_ttl: Option<ClaudeCacheTtl> = None;
        if parent_provider == "claudeAgent"
            && let Some(latest_claude_pt) = parent_provider_threads
                .iter()
                .find(|pt| pt.provider == "claudeAgent")
            && let Some(native_session_id) = extract_native_thread_id(latest_claude_pt)
            && let Some(session_file) = self.transcript_index.find_by_session_id(native_session_id)
        {
            claude_ttl = read_claude_session_cache_ttl(&session_file, None);
        }

        let observed = if claude_ttl.is_none() {
            Some(self.get_observed_cache_estimate(reader, parent_provider))
        } else {
            None
        };

        build_smart_cache_info(parent_provider, parent_turns, claude_ttl, observed)
    }

    fn collect_subagents(
        &mut self,
        reader: &T3SqliteReader,
        thread_id: &str,
        parent_provider: &str,
        parent_raw_max: Option<u64>,
        parent_provider_threads: &[ProviderThreadRow],
    ) -> Vec<AgentMetrics> {
        // Keep all subagents for the thread across mid-thread provider handoffs.
        let subagent_rows = reader.get_subagents(thread_id);
        let antigravity_candidates = self.load_antigravity_candidates(
            parent_provider_threads,
            parent_provider,
            parent_raw_max,
        );

        let mut claimed_antigravity_ids: HashSet<String> = HashSet::new();
        for sub in &subagent_rows {
            if let Some(nid) = extract_native_task_id(sub) {
                claimed_antigravity_ids.insert(nid.to_ascii_lowercase());
            }
            if let Some(child_id) = &sub.child_thread_id {
                claimed_antigravity_ids.insert(child_id.to_ascii_lowercase());
            }
        }

        let mut subagents: Vec<AgentMetrics> = subagent_rows
            .iter()
            .map(|sub| {
                let mut resolved = self.read_subagent(reader, sub, parent_provider, parent_raw_max);
                if resolved.source != UsageSource::Unavailable || sub.provider != "antigravity" {
                    return resolved;
                }
                let Some(matched) = match_antigravity_candidate(
                    sub,
                    &antigravity_candidates,
                    &claimed_antigravity_ids,
                ) else {
                    return resolved;
                };
                claimed_antigravity_ids
                    .insert(matched.child_ref.conversation_id.to_ascii_lowercase());
                if matched.parsed.cumulative.is_none() && matched.parsed.context.is_none() {
                    return resolved;
                }
                resolved.model = matched.parsed.model.clone().or(resolved.model);
                resolved.context =
                    self.apply_auto_compact(&sub.provider, matched.parsed.context.clone());
                resolved.cumulative = matched.parsed.cumulative;
                resolved.source = UsageSource::AntigravityTranscript;
                resolved.started_at = sub
                    .started_at
                    .clone()
                    .or_else(|| matched.parsed.started_at.clone())
                    .or_else(|| matched.child_ref.started_at.clone());
                resolved.updated_at = matched
                    .parsed
                    .updated_at
                    .clone()
                    .or_else(|| sub.updated_at.clone());
                resolved
            })
            .collect();

        // Discover transcript-only Antigravity subagents with dedupe against SQLite rows.
        for candidate in &antigravity_candidates {
            let key = candidate.child_ref.conversation_id.to_ascii_lowercase();
            if !claimed_antigravity_ids.insert(key) {
                continue;
            }
            if candidate.parsed.cumulative.is_none() && candidate.parsed.context.is_none() {
                continue;
            }
            let completed_at = (candidate.child_ref.status == "completed")
                .then(|| candidate.parsed.updated_at.clone())
                .flatten();
            subagents.push(AgentMetrics {
                id: format!(
                    "antigravity-transcript:{}",
                    candidate.child_ref.conversation_id
                ),
                role: AgentRole::Subagent,
                title: candidate.child_ref.title.clone(),
                provider: "antigravity".to_string(),
                model: candidate.parsed.model.clone(),
                status: candidate.child_ref.status.clone(),
                origin: Some("provider_native".to_string()),
                context: self.apply_auto_compact("antigravity", candidate.parsed.context.clone()),
                cumulative: candidate.parsed.cumulative,
                source: UsageSource::AntigravityTranscript,
                started_at: candidate
                    .parsed
                    .started_at
                    .clone()
                    .or_else(|| candidate.child_ref.started_at.clone()),
                completed_at,
                updated_at: candidate.parsed.updated_at.clone(),
            });
        }

        subagents
    }

    fn build_snapshot(
        &mut self,
        reader: &T3SqliteReader,
        thread_id: &str,
    ) -> Option<ThreadSnapshot> {
        let thread = reader.get_thread(thread_id)?;
        let parent_provider_threads = reader.get_provider_threads(&thread.thread_id);
        let parent_turns = reader.get_provider_turns(&thread.thread_id);

        let parent = self.read_agent_from_sqlite_data(
            reader,
            &parent_provider_threads,
            &parent_turns,
            AgentMeta {
                id: thread.thread_id.clone(),
                role: AgentRole::Parent,
                title: thread.title.clone(),
                provider: thread.provider.clone(),
                status: "idle".to_string(),
                origin: None,
                started_at: None,
                completed_at: None,
                updated_at: thread.updated_at.clone(),
                fallback_model: reader.get_latest_run_model(&thread.thread_id),
            },
        );

        let parent_raw_max = parent
            .context
            .as_ref()
            .and_then(|c| c.raw_max_tokens.or(c.max_tokens));

        let subagents = self.collect_subagents(
            reader,
            thread_id,
            &parent.provider,
            parent_raw_max,
            &parent_provider_threads,
        );

        let smart_cache = self.resolve_smart_cache(
            reader,
            &parent.provider,
            &parent_provider_threads,
            &parent_turns,
        );

        let total_agent_count = 1 + subagents.len();
        let active_agent_count = usize::from(is_active_status(&parent.status))
            + subagents
                .iter()
                .filter(|a| is_active_status(&a.status))
                .count();
        let totals = sum_cumulative(
            std::iter::once(parent.cumulative).chain(subagents.iter().map(|s| s.cumulative)),
        );

        Some(ThreadSnapshot {
            thread_id: thread.thread_id,
            title: thread.title,
            project_name: thread.project_name,
            provider: parent.provider.clone(),
            updated_at: thread.updated_at,
            parent,
            subagents,
            totals,
            active_agent_count,
            total_agent_count,
            smart_cache,
        })
    }

    fn read_agent_from_sqlite(&self, reader: &T3SqliteReader, meta: AgentMeta) -> AgentMetrics {
        let provider_threads = reader.get_provider_threads(&meta.id);
        let turns = reader.get_provider_turns(&meta.id);
        self.read_agent_from_sqlite_data(reader, &provider_threads, &turns, meta)
    }

    fn read_agent_from_sqlite_data(
        &self,
        reader: &T3SqliteReader,
        provider_threads: &[ProviderThreadRow],
        turns: &[ProviderTurnRow],
        meta: AgentMeta,
    ) -> AgentMetrics {
        let latest_pt = provider_threads.first();
        let provider = latest_pt
            .map(|pt| pt.provider.clone())
            .unwrap_or(meta.provider);

        // Detect /clear or fresh conversation reset so stale pre-clear context never lingers.
        let latest_turn = turns.last();
        let clear_ms = if meta.role == AgentRole::Parent {
            parse_timestamp_ms(reader.get_latest_clear_timestamp(&meta.id).as_deref())
        } else {
            None
        };
        let last_usage_ms = get_last_usage_turn_timestamp(turns);

        let cleared_after_last_usage = clear_ms
            .is_some_and(|c_ms| last_usage_ms.is_none_or(|u_ms| c_ms > u_ms))
            || latest_turn.is_some_and(is_turn_reset_event);

        let latest_pt_has_turns = latest_pt.is_some_and(|pt| {
            turns
                .iter()
                .any(|t| t.provider_thread_id == pt.provider_thread_id)
        });
        let fresh_session_reset = provider_threads.len() > 1
            && latest_pt.is_some_and(|pt| extract_context_from_provider_thread(pt).is_none())
            && !latest_pt_has_turns;

        let raw_context = if cleared_after_last_usage || fresh_session_reset {
            let prior = extract_context_from_provider_threads(provider_threads)
                .or_else(|| extract_context_from_turns(turns));
            build_context_occupancy(Some(0), prior.and_then(|c| c.max_tokens))
        } else if let Some(pt) = latest_pt {
            let latest_pt_turns: Vec<ProviderTurnRow> = turns
                .iter()
                .filter(|t| t.provider_thread_id == pt.provider_thread_id)
                .cloned()
                .collect();
            // The latest turn's `tokenUsage` is live and updates mid-turn. The provider
            // thread's `contextUsage` lags exactly one turn behind in T3 Code, so it is
            // only a fallback for drivers that never write per-turn usage.
            extract_context_from_turns(&latest_pt_turns)
                .or_else(|| extract_context_from_provider_thread(pt))
                .or_else(|| extract_context_from_turns(turns))
                .or_else(|| extract_context_from_provider_threads(provider_threads))
        } else {
            extract_context_from_turns(turns)
        };

        let context = self.apply_auto_compact(&provider, raw_context);
        let cumulative = extract_cumulative_from_turns(turns);
        let model = extract_model_from_turns(turns).or(meta.fallback_model);
        let status = if meta.role == AgentRole::Parent {
            latest_pt.map_or(meta.status, |pt| pt.status.clone())
        } else {
            meta.status
        };
        let source = if cumulative.is_some() || context.is_some() {
            UsageSource::SqliteTurns
        } else {
            UsageSource::Unavailable
        };

        AgentMetrics {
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
            started_at: meta.started_at,
            completed_at: meta.completed_at,
            updated_at: meta.updated_at,
        }
    }

    fn read_subagent(
        &mut self,
        reader: &T3SqliteReader,
        sub: &SubagentRow,
        parent_provider: &str,
        parent_raw_max: Option<u64>,
    ) -> AgentMetrics {
        let title = extract_subagent_title(sub);
        let sub_model = extract_subagent_model(sub);

        if let Some(child_thread_id) = &sub.child_thread_id {
            let mut from_sqlite = self.read_agent_from_sqlite(
                reader,
                AgentMeta {
                    id: child_thread_id.clone(),
                    role: AgentRole::Subagent,
                    title: title.clone(),
                    provider: sub.provider.clone(),
                    status: sub.status.clone(),
                    origin: sub.origin.clone(),
                    started_at: sub.started_at.clone(),
                    completed_at: sub.completed_at.clone(),
                    updated_at: sub.updated_at.clone(),
                    fallback_model: sub_model.clone(),
                },
            );
            if from_sqlite.source != UsageSource::Unavailable {
                from_sqlite.id.clone_from(&sub.subagent_id);
                return from_sqlite;
            }
        }

        let native_id = extract_native_task_id(sub);

        if sub.provider == "claudeAgent"
            && let Some(nid) = native_id
            && let Some(transcript_path) = self.transcript_index.find_by_agent_id(nid)
        {
            let same_provider_max = (parent_provider == "claudeAgent")
                .then_some(parent_raw_max)
                .flatten();
            if let Some(parsed) = read_claude_transcript_file(&transcript_path, same_provider_max)
                && (parsed.cumulative.is_some() || parsed.context.is_some())
            {
                return AgentMetrics {
                    id: sub.subagent_id.clone(),
                    role: AgentRole::Subagent,
                    title,
                    provider: sub.provider.clone(),
                    model: parsed.model.or(sub_model),
                    status: sub.status.clone(),
                    origin: sub.origin.clone(),
                    context: self.apply_auto_compact(&sub.provider, parsed.context),
                    cumulative: parsed.cumulative,
                    source: UsageSource::ClaudeTranscript,
                    started_at: sub.started_at.clone(),
                    completed_at: sub.completed_at.clone(),
                    updated_at: sub.updated_at.clone(),
                };
            }
        }

        if sub.provider == "antigravity"
            && let Some(nid) = native_id
            && let Some(transcript_path) = self.antigravity_index.find_transcript(nid)
        {
            let same_provider_max = (parent_provider == "antigravity")
                .then_some(parent_raw_max)
                .flatten();
            if let Some(parsed) =
                read_antigravity_transcript_file(&transcript_path, same_provider_max)
                && (parsed.cumulative.is_some() || parsed.context.is_some())
            {
                return AgentMetrics {
                    id: sub.subagent_id.clone(),
                    role: AgentRole::Subagent,
                    title,
                    provider: sub.provider.clone(),
                    model: parsed.model.or(sub_model),
                    status: sub.status.clone(),
                    origin: sub.origin.clone(),
                    context: self.apply_auto_compact(&sub.provider, parsed.context),
                    cumulative: parsed.cumulative,
                    source: UsageSource::AntigravityTranscript,
                    started_at: sub.started_at.clone(),
                    completed_at: sub.completed_at.clone(),
                    updated_at: sub.updated_at.clone(),
                };
            }
        }

        AgentMetrics {
            id: sub.subagent_id.clone(),
            role: AgentRole::Subagent,
            title,
            provider: sub.provider.clone(),
            model: sub_model,
            status: sub.status.clone(),
            origin: sub.origin.clone(),
            context: None,
            cumulative: None,
            source: UsageSource::Unavailable,
            started_at: sub.started_at.clone(),
            completed_at: sub.completed_at.clone(),
            updated_at: sub.updated_at.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use rusqlite::{Connection, params};
    use serde_json::json;

    use super::*;

    fn create_v2_schema(db: &Connection) {
        db.execute_batch(
            "CREATE TABLE orchestration_v2_projection_threads (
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
             );",
        )
        .expect("create schema");
    }

    #[test]
    #[allow(clippy::too_many_lines)]
    fn combines_sqlite_turns_for_parent_and_codex_with_jsonl_for_claude_native_subagents() {
        let dir = tempfile::tempdir().expect("tempdir");
        let sqlite_path = dir.path().join("statev2.sqlite");
        let claude_projects_dir = dir.path().join("claude-projects");
        let subagent_dir = claude_projects_dir
            .join("proj-a")
            .join("sess-1")
            .join("subagents");
        fs::create_dir_all(&subagent_dir).expect("mkdir");

        fs::write(
            subagent_dir.join("agent-native123.jsonl"),
            format!(
                "{}\n",
                json!({
                    "agentId": "native123",
                    "message": {
                        "id": "msg_sub_1",
                        "model": "claude-sonnet-4-6",
                        "usage": {
                            "input_tokens": 100,
                            "cache_creation_input_tokens": 20_000,
                            "cache_read_input_tokens": 5_000,
                            "output_tokens": 900
                        }
                    }
                })
            ),
        )
        .expect("write claude subagent");

        let db = Connection::open(&sqlite_path).expect("open db");
        create_v2_schema(&db);

        db.execute(
            "INSERT INTO orchestration_v2_projection_threads VALUES (?1, ?2, ?3, ?4, NULL)",
            params![
                "thread-main",
                "Feature build",
                "claudeAgent",
                "2026-12-02T20:00:00.000Z"
            ],
        )
        .expect("insert thread");

        db.execute(
            "INSERT INTO orchestration_v2_projection_provider_threads VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                "pt-main",
                "thread-main",
                "claudeAgent",
                "running",
                "2026-12-02T20:00:00.000Z",
                json!({ "contextUsage": { "usedTokens": 120_000, "maxTokens": 1_000_000 } })
                    .to_string(),
            ],
        )
        .expect("insert pt");

        db.execute(
            "INSERT INTO orchestration_v2_projection_provider_turns VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                "turn-1",
                "thread-main",
                "pt-main",
                1,
                "completed",
                "2026-12-02T19:59:00.000Z",
                "2026-12-02T20:00:00.000Z",
                json!({
                    "turnTokenUsage": {
                        "inputTokens": 100_000,
                        "cachedInputTokens": 90_000,
                        "cacheCreationTokens": 5_000,
                        "outputTokens": 2_000,
                        "reasoningTokens": 100,
                        "models": ["claude-opus-4-6"],
                        "usageStatus": "complete"
                    }
                })
                .to_string(),
            ],
        )
        .expect("insert turn");

        db.execute(
            "INSERT INTO orchestration_v2_projection_subagents VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                "sub-claude-native",
                "thread-main",
                "thread:subagent:1",
                "claudeAgent",
                "provider_native",
                "running",
                "2026-12-02T19:59:30.000Z",
                Option::<String>::None,
                "2026-12-02T20:00:00.000Z",
                json!({
                    "title": "Frontend audit",
                    "model": "claude-sonnet-4-6",
                    "nativeTaskRef": { "driver": "claudeAgent", "nativeId": "native123" }
                })
                .to_string(),
            ],
        )
        .expect("insert claude sub");

        db.execute(
            "INSERT INTO orchestration_v2_projection_subagents VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                "sub-codex",
                "thread-main",
                "thread:subagent:2",
                "codex",
                "app_owned",
                "completed",
                "2026-12-02T19:59:10.000Z",
                "2026-12-02T19:59:50.000Z",
                "2026-12-02T19:59:50.000Z",
                json!({ "title": "Backend tests", "model": "gpt-6.2-sol" }).to_string(),
            ],
        )
        .expect("insert codex sub");

        db.execute(
            "INSERT INTO orchestration_v2_projection_provider_threads VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                "pt-codex-child",
                "thread:subagent:2",
                "codex",
                "idle",
                "2026-12-02T19:59:50.000Z",
                json!({ "contextUsage": { "usedTokens": 40_000, "maxTokens": 258_400 } })
                    .to_string(),
            ],
        )
        .expect("insert codex pt");

        db.execute(
            "INSERT INTO orchestration_v2_projection_provider_turns VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                "turn-codex-1",
                "thread:subagent:2",
                "pt-codex-child",
                1,
                "completed",
                "2026-12-02T19:59:10.000Z",
                "2026-12-02T19:59:50.000Z",
                json!({
                    "turnTokenUsage": {
                        "inputTokens": 80_000,
                        "cachedInputTokens": 70_000,
                        "cacheCreationTokens": 0,
                        "outputTokens": 1_500,
                        "reasoningTokens": 50,
                        "models": ["gpt-6.2-sol"],
                        "usageStatus": "complete"
                    }
                })
                .to_string(),
            ],
        )
        .expect("insert codex turn");
        drop(db);

        let mut monitor = TelemetryMonitor::new(TelemetryOptions {
            sqlite_path: Some(sqlite_path),
            claude_projects_dir: Some(claude_projects_dir),
            claude_settings_path: Some(dir.path().join("missing-settings.json")),
            codex_config_path: Some(dir.path().join("missing-codex.toml")),
            antigravity_brain_dirs: Some(Vec::new()),
            env: Some(HashMap::new()),
        });

        let snapshot = monitor
            .get_thread_snapshot("thread-main")
            .expect("snapshot");
        assert_eq!(snapshot.active_agent_count, 2);
        assert_eq!(snapshot.total_agent_count, 3);

        assert_eq!(snapshot.parent.source, UsageSource::SqliteTurns);
        assert_eq!(
            snapshot.parent.context.as_ref().expect("ctx").used_tokens,
            120_000
        );
        assert_eq!(
            snapshot.parent.cumulative.expect("cum").total_tokens,
            102_000
        );

        let claude_sub = snapshot
            .subagents
            .iter()
            .find(|s| s.id == "sub-claude-native")
            .expect("claude sub");
        assert_eq!(claude_sub.source, UsageSource::ClaudeTranscript);
        assert_eq!(
            claude_sub.context.as_ref().expect("ctx").used_tokens,
            25_100
        );
        assert_eq!(
            claude_sub.context.as_ref().expect("ctx").max_tokens,
            Some(1_000_000)
        );
        assert_eq!(claude_sub.cumulative.expect("cum").total_tokens, 26_000);

        let codex_sub = snapshot
            .subagents
            .iter()
            .find(|s| s.id == "sub-codex")
            .expect("codex sub");
        assert_eq!(codex_sub.source, UsageSource::SqliteTurns);
        assert_eq!(codex_sub.context.as_ref().expect("ctx").used_tokens, 40_000);
        assert_eq!(codex_sub.cumulative.expect("cum").total_tokens, 81_500);

        assert_eq!(
            snapshot.totals.expect("totals").total_tokens,
            102_000 + 26_000 + 81_500
        );

        // Verify JSON contract serializes with exact camelCase keys expected by the legacy UI.
        let serialized = serde_json::to_value(&snapshot).expect("json");
        assert_eq!(serialized["threadId"], "thread-main");
        assert_eq!(serialized["activeAgentCount"], 2);
        assert_eq!(serialized["totalAgentCount"], 3);
        assert_eq!(serialized["parent"]["source"], "sqlite_turns");
        assert_eq!(serialized["parent"]["context"]["usedTokens"], 120_000);
        assert_eq!(serialized["totals"]["totalTokens"], 209_500);
    }

    #[test]
    #[allow(clippy::too_many_lines)]
    fn handles_clear_reset_antigravity_transcript_subagents_and_opencode_turn_context() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db_path = dir.path().join("statev2.sqlite");
        let brain_dir = dir.path().join("brain");
        let parent_conv = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
        let child_conv = "11111111-2222-3333-4444-555555555555";

        for id in [parent_conv, child_conv] {
            fs::create_dir_all(brain_dir.join(id).join(".system_generated").join("logs"))
                .expect("mkdir brain");
        }

        fs::write(
            brain_dir
                .join(parent_conv)
                .join(".system_generated")
                .join("logs")
                .join("transcript_full.jsonl"),
            format!(
                "{}\n",
                json!({
                    "step_index": 3,
                    "type": "INVOKE_SUBAGENT",
                    "role": "Transcript Worker",
                    "status": "DONE",
                    "child_conversation_id": child_conv,
                    "created_at": "2026-12-03T00:02:00Z"
                })
            ),
        )
        .expect("write parent");

        fs::write(
            brain_dir
                .join(child_conv)
                .join(".system_generated")
                .join("logs")
                .join("transcript_full.jsonl"),
            format!(
                "{}\n",
                json!({
                    "step_index": 1,
                    "type": "PLANNER_RESPONSE",
                    "model": "gemini-4-neon",
                    "input_tokens": 4_000,
                    "cache_read_tokens": 16_000,
                    "output_tokens": 600,
                    "created_at": "2026-12-03T00:02:05Z"
                })
            ),
        )
        .expect("write child");

        let db = Connection::open(&db_path).expect("open db");
        create_v2_schema(&db);

        // Thread 1: Antigravity parent + OpenCode child with null provider_thread contextUsage
        db.execute(
            "INSERT INTO orchestration_v2_projection_threads VALUES (?1, ?2, ?3, ?4, NULL)",
            params![
                "th-agy",
                "Antigravity + OpenCode",
                "antigravity",
                "2026-12-03T00:05:00Z"
            ],
        )
        .expect("insert thread");
        db.execute(
            "INSERT INTO orchestration_v2_projection_provider_threads VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                "pt-agy",
                "th-agy",
                "antigravity",
                "idle",
                "2026-12-03T00:05:00Z",
                json!({
                    "nativeThreadRef": { "driver": "antigravity", "nativeId": parent_conv },
                    "contextUsage": { "usedTokens": 100_000, "maxTokens": 1_000_000 }
                })
                .to_string(),
            ],
        )
        .expect("insert pt-agy");
        db.execute(
            "INSERT INTO orchestration_v2_projection_subagents VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                "sub-opencode",
                "th-agy",
                "thread:subagent:oc-1",
                "opencode",
                "app_owned",
                "completed",
                "2026-12-03T00:03:00Z",
                "2026-12-03T00:04:00Z",
                "2026-12-03T00:04:00Z",
                json!({ "title": "OpenCode helper" }).to_string(),
            ],
        )
        .expect("insert oc sub");
        db.execute(
            "INSERT INTO orchestration_v2_projection_provider_threads VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                "pt-oc",
                "thread:subagent:oc-1",
                "opencode",
                "idle",
                "2026-12-03T00:04:00Z",
                json!({ "contextUsage": null }).to_string(),
            ],
        )
        .expect("insert pt-oc");
        db.execute(
            "INSERT INTO orchestration_v2_projection_provider_turns VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                "turn-oc-1",
                "thread:subagent:oc-1",
                "pt-oc",
                1,
                "completed",
                "2026-12-03T00:03:00Z",
                "2026-12-03T00:04:00Z",
                json!({
                    "tokenUsage": { "usedTokens": 74_365, "maxTokens": 200_000, "inputTokens": 74_365, "outputTokens": 1_200 }
                })
                .to_string(),
            ],
        )
        .expect("insert oc turn");

        // Thread 2: Cleared Claude thread should reset live context to 0
        db.execute(
            "INSERT INTO orchestration_v2_projection_threads VALUES (?1, ?2, ?3, ?4, NULL)",
            params![
                "th-clear",
                "Cleared Claude thread",
                "claudeAgent",
                "2026-12-03T00:10:00Z"
            ],
        )
        .expect("insert th-clear");
        db.execute(
            "INSERT INTO orchestration_v2_projection_provider_threads VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                "pt-cl",
                "th-clear",
                "claudeAgent",
                "idle",
                "2026-12-03T00:09:00Z",
                json!({ "contextUsage": { "usedTokens": 166_000, "maxTokens": 1_000_000 } })
                    .to_string(),
            ],
        )
        .expect("insert pt-cl");
        db.execute(
            "INSERT INTO orchestration_v2_projection_provider_turns VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                "turn-cl-1",
                "th-clear",
                "pt-cl",
                1,
                "completed",
                "2026-12-03T00:08:00Z",
                "2026-12-03T00:08:30Z",
                json!({
                    "turnTokenUsage": { "inputTokens": 166_000, "cachedInputTokens": 150_000, "cacheCreationTokens": 0, "outputTokens": 500 }
                })
                .to_string(),
            ],
        )
        .expect("insert turn-cl-1");
        db.execute(
            "INSERT INTO orchestration_v2_projection_messages VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                "msg-clear",
                "th-clear",
                "user",
                "2026-12-03T00:10:00Z",
                "2026-12-03T00:10:00Z",
                "/clear",
                json!({ "text": "/clear" }).to_string(),
            ],
        )
        .expect("insert clear msg");
        drop(db);

        let mut monitor = TelemetryMonitor::new(TelemetryOptions {
            sqlite_path: Some(db_path),
            antigravity_brain_dirs: Some(vec![brain_dir]),
            claude_projects_dir: Some(dir.path().join("empty-claude")),
            claude_settings_path: Some(dir.path().join("missing-settings.json")),
            codex_config_path: Some(dir.path().join("missing-codex.toml")),
            env: Some(HashMap::new()),
        });

        let agy_snap = monitor.get_thread_snapshot("th-agy").expect("agy snap");
        assert_eq!(agy_snap.subagents.len(), 2);

        let oc_sub = agy_snap
            .subagents
            .iter()
            .find(|s| s.provider == "opencode")
            .expect("oc sub");
        assert_eq!(oc_sub.context.as_ref().expect("ctx").used_tokens, 74_365);
        assert_eq!(
            oc_sub.context.as_ref().expect("ctx").max_tokens,
            Some(200_000)
        );

        let agy_sub = agy_snap
            .subagents
            .iter()
            .find(|s| s.source == UsageSource::AntigravityTranscript)
            .expect("agy sub");
        assert_eq!(agy_sub.title, "Transcript Worker");
        assert_eq!(agy_sub.cumulative.expect("cum").total_tokens, 20_600);

        let clear_snap = monitor.get_thread_snapshot("th-clear").expect("clear snap");
        assert_eq!(
            clear_snap.parent.context.as_ref().expect("ctx").used_tokens,
            0
        );
        assert_eq!(
            clear_snap.parent.context.as_ref().expect("ctx").ratio,
            Some(0.0)
        );
    }

    #[test]
    #[allow(clippy::too_many_lines)]
    fn enriches_antigravity_call_subagents_in_place_by_child_prompt_without_duplicates() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db_path = dir.path().join("statev2.sqlite");
        let brain_dir = dir.path().join("brain");
        let parent_conv = "6ddf9bc6-2711-4df4-b63c-cabd35bb0b9e";
        let child_a = "f6555f94-d99d-435d-b7e6-a60a4562d173";
        let child_b = "77777777-8888-9999-aaaa-bbbbbbbbbbbb";
        let unrelated_uuid = "99999999-1111-2222-3333-444444444444";

        for id in [parent_conv, child_a, child_b] {
            fs::create_dir_all(brain_dir.join(id).join(".system_generated").join("logs"))
                .expect("mkdir");
        }

        let parent_transcript = [
            json!({
                "step_index": 88,
                "source": "MODEL",
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "created_at": "2026-12-03T04:37:37Z",
                "model": "gemini-4-neon-high",
                "input_tokens": 2970,
                "cache_read_tokens": 138_247,
                "output_tokens": 2543,
                "tool_calls": [
                    {
                        "name": "invoke_subagent",
                        "args": {
                            "Role": "HUD GIF Renderer",
                            "Prompt": format!("Render the HUD bar using ref {unrelated_uuid}"),
                            "TypeName": "self"
                        }
                    },
                    {
                        "name": "invoke_subagent",
                        "args": {
                            "Role": "Docs Checker",
                            "Prompt": "Verify README links and screenshots",
                            "TypeName": "research"
                        }
                    }
                ]
            })
            .to_string(),
            // Out-of-order creation records to verify prompt disambiguation.
            json!({
                "step_index": 90,
                "source": "MODEL",
                "type": "GENERIC",
                "status": "DONE",
                "created_at": "2026-12-03T04:38:04Z",
                "content": format!("Created the following subagent:\n{{\n  \"conversationId\": \"{child_b}\"\n}}")
            })
            .to_string(),
            json!({
                "step_index": 91,
                "source": "MODEL",
                "type": "GENERIC",
                "status": "DONE",
                "created_at": "2026-12-03T04:38:05Z",
                "content": format!("Created the following subagent:\n{{\n  \"conversationId\": \"{child_a}\"\n}}")
            })
            .to_string(),
        ]
        .join("\n");

        fs::write(
            brain_dir
                .join(parent_conv)
                .join(".system_generated")
                .join("logs")
                .join("transcript_full.jsonl"),
            format!("{parent_transcript}\n"),
        )
        .expect("write parent");

        fs::write(
            brain_dir
                .join(child_a)
                .join(".system_generated")
                .join("logs")
                .join("transcript_full.jsonl"),
            [
                json!({
                    "step_index": 0,
                    "source": "SYSTEM",
                    "type": "SYSTEM_MESSAGE",
                    "status": "DONE",
                    "created_at": "2026-12-03T04:38:05Z",
                    "content": format!("<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-03T04:38:05Z sender={parent_conv} priority=MESSAGE_PRIORITY_HIGH content=Render the HUD bar using ref {unrelated_uuid}\n</SYSTEM_MESSAGE>")
                })
                .to_string(),
                json!({
                    "step_index": 1,
                    "source": "MODEL",
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "created_at": "2026-12-03T04:38:10Z",
                    "model": "gemini-4-neon-high",
                    "input_tokens": 2_538,
                    "cache_read_tokens": 155_074,
                    "output_tokens": 98
                })
                .to_string(),
            ]
            .join("\n"),
        )
        .expect("write child A");

        fs::write(
            brain_dir
                .join(child_b)
                .join(".system_generated")
                .join("logs")
                .join("transcript_full.jsonl"),
            [
                json!({
                    "step_index": 0,
                    "source": "SYSTEM",
                    "type": "SYSTEM_MESSAGE",
                    "status": "DONE",
                    "created_at": "2026-12-03T04:38:04Z",
                    "content": format!("<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-03T04:38:04Z sender={parent_conv} priority=MESSAGE_PRIORITY_HIGH content=Verify README links and screenshots\n</SYSTEM_MESSAGE>")
                })
                .to_string(),
                json!({
                    "step_index": 1,
                    "source": "MODEL",
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "created_at": "2026-12-03T04:38:09Z",
                    "model": "gemini-4-neon-flash",
                    "input_tokens": 1_000,
                    "cache_read_tokens": 10_000,
                    "output_tokens": 200
                })
                .to_string(),
            ]
            .join("\n"),
        )
        .expect("write child B");

        let db = Connection::open(&db_path).expect("open db");
        create_v2_schema(&db);

        db.execute(
            "INSERT INTO orchestration_v2_projection_threads VALUES (?1, ?2, ?3, ?4, NULL)",
            params![
                "th-real-agy",
                "Release Handoff",
                "antigravity",
                "2026-12-03T04:50:53Z"
            ],
        )
        .expect("insert thread");
        db.execute(
            "INSERT INTO orchestration_v2_projection_provider_threads VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                "pt-real-agy",
                "th-real-agy",
                "antigravity",
                "idle",
                "2026-12-03T04:50:53Z",
                json!({
                    "nativeThreadRef": { "driver": "antigravity", "nativeId": parent_conv },
                    "contextUsage": { "usedTokens": 160_186, "maxTokens": 1_048_576 }
                })
                .to_string(),
            ],
        )
        .expect("insert pt");
        db.execute(
            "INSERT INTO orchestration_v2_projection_subagents VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                "node:provider:antigravity:native-item:call_165933414480050609",
                "th-real-agy",
                "thread:subagent:1f2ce5ceda1cd7bc",
                "antigravity",
                "provider_native",
                "running",
                "2026-12-03T04:38:04.851Z",
                Option::<String>::None,
                "2026-12-03T04:38:10.000Z",
                json!({
                    "title": "HUD GIF Renderer",
                    "model": null,
                    "prompt": format!("Render the HUD bar using ref {unrelated_uuid}"),
                    "nativeTaskRef": { "driver": "antigravity", "nativeId": "call_165933414480050609" }
                })
                .to_string(),
            ],
        )
        .expect("insert sub 1");
        db.execute(
            "INSERT INTO orchestration_v2_projection_subagents VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                "node:provider:antigravity:native-item:call_999999999999999999",
                "th-real-agy",
                "thread:subagent:2a3b4c5d",
                "antigravity",
                "provider_native",
                "running",
                "2026-12-03T04:38:04.900Z",
                Option::<String>::None,
                "2026-12-03T04:38:10.000Z",
                json!({
                    "title": "Docs Checker",
                    "model": null,
                    "prompt": "Verify README links and screenshots",
                    "nativeTaskRef": { "driver": "antigravity", "nativeId": "call_999999999999999999" }
                })
                .to_string(),
            ],
        )
        .expect("insert sub 2");
        drop(db);

        let mut monitor = TelemetryMonitor::new(TelemetryOptions {
            sqlite_path: Some(db_path),
            antigravity_brain_dirs: Some(vec![brain_dir]),
            claude_projects_dir: Some(dir.path().join("empty-claude")),
            claude_settings_path: Some(dir.path().join("missing-settings.json")),
            codex_config_path: Some(dir.path().join("missing-codex.toml")),
            env: Some(HashMap::new()),
        });

        let snap = monitor.get_thread_snapshot("th-real-agy").expect("snap");
        assert_eq!(snap.subagents.len(), 2);

        let gif_sub = snap
            .subagents
            .iter()
            .find(|s| s.title == "HUD GIF Renderer")
            .expect("gif sub");
        assert_eq!(gif_sub.source, UsageSource::AntigravityTranscript);
        assert_eq!(gif_sub.model.as_deref(), Some("gemini-4-neon-high"));
        assert_eq!(gif_sub.status, "running");
        assert_eq!(gif_sub.context.as_ref().expect("ctx").used_tokens, 157_612);
        assert_eq!(
            gif_sub.context.as_ref().expect("ctx").max_tokens,
            Some(1_048_576)
        );
        assert_eq!(gif_sub.cumulative.expect("cum").total_tokens, 157_710);

        let docs_sub = snap
            .subagents
            .iter()
            .find(|s| s.title == "Docs Checker")
            .expect("docs sub");
        assert_eq!(docs_sub.source, UsageSource::AntigravityTranscript);
        assert_eq!(docs_sub.model.as_deref(), Some("gemini-4-neon-flash"));
        assert_eq!(docs_sub.context.as_ref().expect("ctx").used_tokens, 11_000);
        assert_eq!(docs_sub.cumulative.expect("cum").total_tokens, 11_200);

        // Also test top-level resolve_composer end-to-end.
        let resolved = monitor
            .resolve_composer(
                &ComposerMatchQuery::new("Release Handoff")
                    .with_window_title(Some("ContextHUD / Release Handoff")),
                20,
            )
            .expect("resolved");
        assert_eq!(resolved.thread_id, "th-real-agy");
    }

    #[test]
    fn prefers_live_turn_usage_over_lagging_provider_thread_context() {
        // Mirrors real T3 Code data: provider-thread `contextUsage` still holds turn 1's
        // value while turn 2 is running and already reports a larger live `tokenUsage`.
        let dir = tempfile::tempdir().expect("tempdir");
        let sqlite_path = dir.path().join("statev2.sqlite");
        let db = Connection::open(&sqlite_path).expect("open db");
        create_v2_schema(&db);

        db.execute(
            "INSERT INTO orchestration_v2_projection_threads VALUES (?1, ?2, ?3, ?4, NULL)",
            params![
                "th-live",
                "Live turn",
                "claudeAgent",
                "2026-12-12T17:18:00.000Z"
            ],
        )
        .expect("insert thread");
        db.execute(
            "INSERT INTO orchestration_v2_projection_provider_threads VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                "pt-live",
                "th-live",
                "claudeAgent",
                "active",
                "2026-12-12T17:18:00.000Z",
                json!({ "contextUsage": { "usedTokens": 64_251, "maxTokens": 1_000_000 } })
                    .to_string(),
            ],
        )
        .expect("insert pt");
        let turns = [
            (1, "completed", Some("2026-12-12T17:03:54.517Z"), 64_251),
            (2, "running", None, 145_589),
        ];
        for (ordinal, status, completed_at, used) in turns {
            db.execute(
                "INSERT INTO orchestration_v2_projection_provider_turns VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    format!("turn-{ordinal}"),
                    "th-live",
                    "pt-live",
                    ordinal,
                    status,
                    "2026-12-12T17:02:29.762Z",
                    completed_at,
                    json!({ "tokenUsage": { "usedTokens": used, "maxTokens": 1_000_000 } })
                        .to_string(),
                ],
            )
            .expect("insert turn");
        }
        drop(db);

        let mut monitor = TelemetryMonitor::new(TelemetryOptions {
            sqlite_path: Some(sqlite_path),
            claude_projects_dir: Some(dir.path().join("claude")),
            claude_settings_path: Some(dir.path().join("settings.json")),
            codex_config_path: Some(dir.path().join("config.toml")),
            antigravity_brain_dirs: Some(Vec::new()),
            env: Some(HashMap::new()),
        });

        let snapshot = monitor.get_thread_snapshot("th-live").expect("snapshot");
        let ctx = snapshot.parent.context.expect("ctx");
        assert_eq!(ctx.used_tokens, 145_589);
        assert_eq!(ctx.max_tokens, Some(1_000_000));
    }

    #[test]
    fn returns_unavailable_snapshot_when_sqlite_does_not_exist() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut monitor = TelemetryMonitor::new(TelemetryOptions {
            sqlite_path: Some(dir.path().join("does-not-exist.sqlite")),
            claude_projects_dir: Some(dir.path().join("claude")),
            claude_settings_path: Some(dir.path().join("settings.json")),
            codex_config_path: Some(dir.path().join("config.toml")),
            antigravity_brain_dirs: Some(Vec::new()),
            env: Some(HashMap::new()),
        });

        let snap = monitor.snapshot(20);
        assert!(!snap.sqlite_available);
        assert_eq!(snap.threads.len(), 0);
        assert!(monitor.get_thread_snapshot("any").is_none());
        assert_eq!(monitor.list_recent_threads(10).len(), 0);
        assert_eq!(
            monitor.resolve_composers(&[ComposerMatchQuery::new("Missing")], 20),
            vec![None]
        );
    }

    #[test]
    fn resolves_split_pane_composers_in_one_pass() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db_path = dir.path().join("statev2.sqlite");
        let db = Connection::open(&db_path).expect("open db");
        create_v2_schema(&db);

        db.execute(
            "INSERT INTO orchestration_v2_projection_threads VALUES (?1, ?2, ?3, ?4, NULL)",
            params![
                "th-left",
                "Lead Coordinator",
                "claudeAgent",
                "2026-12-09T10:00:00Z"
            ],
        )
        .expect("insert left");
        db.execute(
            "INSERT INTO orchestration_v2_projection_threads VALUES (?1, ?2, ?3, ?4, NULL)",
            params!["th-right", "Builder 2C", "codex", "2026-12-09T10:05:00Z"],
        )
        .expect("insert right");
        drop(db);

        let mut monitor = TelemetryMonitor::new(TelemetryOptions {
            sqlite_path: Some(db_path),
            claude_projects_dir: Some(dir.path().join("claude")),
            claude_settings_path: Some(dir.path().join("settings.json")),
            codex_config_path: Some(dir.path().join("config.toml")),
            antigravity_brain_dirs: Some(Vec::new()),
            env: Some(HashMap::new()),
        });

        let resolved = monitor.resolve_composers(
            &[
                ComposerMatchQuery::new("Lead Coordinator")
                    .with_window_title(Some("ContextHUD / Lead Coordinator")),
                ComposerMatchQuery::new("Builder 2C")
                    .with_window_title(Some("ContextHUD / Lead Coordinator")),
                ComposerMatchQuery::new("Nonexistent Pane"),
            ],
            50,
        );
        assert_eq!(resolved.len(), 3);
        assert_eq!(resolved[0].as_ref().expect("left").thread_id, "th-left");
        assert_eq!(resolved[1].as_ref().expect("right").thread_id, "th-right");
        assert!(resolved[2].is_none());
    }
}
