use std::collections::HashMap;

use serde_json::Value;

use crate::claude::ClaudeCacheTtl;
use crate::contract::{CacheTtlSource, SmartCacheInfo};
use crate::math::{from_t3_token_usage_fallback, from_t3_turn_token_usage, parse_timestamp_ms};
use crate::sqlite::ProviderTurnRow;

const MIN_CACHE_CONTEXT_TOKENS: u64 = 2_000;
const MIN_GAP_SECONDS: f64 = 15.0;
const MAX_GAP_SECONDS: f64 = 6.0 * 3600.0;

/// Empirical cache lifetime estimate learned from real consecutive turn gaps.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ObservedCacheEstimate {
    pub ttl_seconds: Option<u64>,
    pub sample_count: u64,
}

/// Single turn cache observation extracted from a provider turn row.
#[derive(Debug, Clone, PartialEq)]
pub struct TurnCacheSample {
    pub provider_thread_id: String,
    pub input_tokens: u64,
    pub cached_input_tokens: u64,
    pub hit_ratio: f64,
    pub started_at_ms: Option<i64>,
    pub completed_at_ms: Option<i64>,
    pub last_turn_at: Option<String>,
}

/// Extracts a cache sample from a provider turn's `turnTokenUsage` or fallback `tokenUsage`.
#[must_use]
#[allow(clippy::cast_precision_loss)]
pub fn extract_turn_cache_sample(turn: &ProviderTurnRow) -> Option<TurnCacheSample> {
    let usage = turn
        .payload
        .get("turnTokenUsage")
        .and_then(Value::as_object)
        .and_then(from_t3_turn_token_usage)
        .or_else(|| {
            turn.payload
                .get("tokenUsage")
                .and_then(Value::as_object)
                .and_then(from_t3_token_usage_fallback)
        })?;

    if usage.input_tokens == 0 {
        return None;
    }

    let hit_ratio =
        ((usage.cached_input_tokens as f64) / (usage.input_tokens as f64)).clamp(0.0, 1.0);
    let last_turn_at = turn
        .completed_at
        .clone()
        .or_else(|| turn.started_at.clone());

    Some(TurnCacheSample {
        provider_thread_id: turn.provider_thread_id.clone(),
        input_tokens: usage.input_tokens,
        cached_input_tokens: usage.cached_input_tokens,
        hit_ratio,
        started_at_ms: parse_timestamp_ms(turn.started_at.as_deref()),
        completed_at_ms: parse_timestamp_ms(turn.completed_at.as_deref()),
        last_turn_at,
    })
}

/// Infers an empirical cache window for a provider from real consecutive turn gaps
/// where cache either held (`hit_ratio >= 0.4`) or rebuilt (`hit_ratio < 0.15`).
#[must_use]
#[allow(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss
)]
pub fn learn_observed_cache_ttl(turns: &[ProviderTurnRow]) -> ObservedCacheEstimate {
    let mut by_provider_thread: HashMap<String, Vec<TurnCacheSample>> = HashMap::new();
    for turn in turns {
        if let Some(sample) = extract_turn_cache_sample(turn) {
            by_provider_thread
                .entry(sample.provider_thread_id.clone())
                .or_default()
                .push(sample);
        }
    }

    let mut held_gaps: Vec<f64> = Vec::new();
    let mut missed_gaps: Vec<f64> = Vec::new();

    for samples in by_provider_thread.values() {
        for pair in samples.windows(2) {
            let prev = &pair[0];
            let next = &pair[1];
            if prev.input_tokens < MIN_CACHE_CONTEXT_TOKENS
                || next.input_tokens < MIN_CACHE_CONTEXT_TOKENS
            {
                continue;
            }

            let Some(prev_end) = prev.completed_at_ms.or(prev.started_at_ms) else {
                continue;
            };
            let Some(next_start) = next.started_at_ms.or(next.completed_at_ms) else {
                continue;
            };

            let gap_seconds = (next_start - prev_end) as f64 / 1000.0;
            if !(MIN_GAP_SECONDS..=MAX_GAP_SECONDS).contains(&gap_seconds) {
                continue;
            }

            if next.hit_ratio >= 0.4 {
                held_gaps.push(gap_seconds);
            } else if next.hit_ratio < 0.15
                && (next.cached_input_tokens as f64) < (prev.input_tokens as f64) * 0.15
            {
                missed_gaps.push(gap_seconds);
            }
        }
    }

    let sample_count = (held_gaps.len() + missed_gaps.len()) as u64;
    let Some(max_held) = held_gaps.iter().copied().reduce(f64::max) else {
        return ObservedCacheEstimate {
            ttl_seconds: None,
            sample_count,
        };
    };

    let min_higher_miss = missed_gaps
        .iter()
        .copied()
        .filter(|&g| g > max_held)
        .reduce(f64::min);

    if let Some(min_miss) = min_higher_miss {
        let midpoint = ((f64::midpoint(max_held, min_miss) / 30.0).round() * 30.0).max(60.0);
        return ObservedCacheEstimate {
            ttl_seconds: Some(midpoint as u64),
            sample_count,
        };
    }

    if held_gaps.len() >= 2 {
        let conservative = ((max_held / 30.0).round() * 30.0).max(60.0);
        return ObservedCacheEstimate {
            ttl_seconds: Some(conservative as u64),
            sample_count,
        };
    }

    ObservedCacheEstimate {
        ttl_seconds: None,
        sample_count,
    }
}

/// Builds `SmartCacheInfo` for the lead thread using exact Claude TTL or observed non-Claude TTL.
#[must_use]
pub fn build_smart_cache_info(
    provider: &str,
    turns: &[ProviderTurnRow],
    claude_ttl: Option<ClaudeCacheTtl>,
    observed: Option<ObservedCacheEstimate>,
) -> Option<SmartCacheInfo> {
    let latest = turns.iter().rev().find_map(extract_turn_cache_sample)?;

    let mut ttl_seconds: Option<u64> = None;
    let mut ttl_source = CacheTtlSource::None;
    let mut sample_count = observed.map_or(0, |o| o.sample_count);

    let lower = provider.to_ascii_lowercase();
    let is_claude = lower == "claudeagent" || lower == "claude";

    if is_claude && claude_ttl == Some(ClaudeCacheTtl::OneHour) {
        ttl_seconds = Some(3600);
        ttl_source = CacheTtlSource::ExactClaude1h;
    } else if is_claude && claude_ttl == Some(ClaudeCacheTtl::FiveMinutes) {
        ttl_seconds = Some(300);
        ttl_source = CacheTtlSource::ExactClaude5m;
    } else if let Some(obs) = observed
        && let Some(secs) = obs.ttl_seconds
    {
        ttl_seconds = Some(secs);
        ttl_source = CacheTtlSource::Observed;
        sample_count = obs.sample_count;
    }

    Some(SmartCacheInfo {
        hit_ratio: Some(latest.hit_ratio),
        last_turn_at: latest.last_turn_at,
        ttl_seconds,
        ttl_source,
        sample_count,
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn mk_turn(
        ordinal: i64,
        started_at: &str,
        completed_at: &str,
        input_tokens: u64,
        cached_input_tokens: u64,
    ) -> ProviderTurnRow {
        let payload = json!({
            "turnTokenUsage": {
                "inputTokens": input_tokens,
                "cachedInputTokens": cached_input_tokens,
                "cacheCreationTokens": 0,
                "outputTokens": 200
            }
        });
        ProviderTurnRow {
            provider_turn_id: format!("t-{ordinal}"),
            thread_id: "th-1".to_string(),
            provider_thread_id: "pt-1".to_string(),
            ordinal,
            status: "completed".to_string(),
            started_at: Some(started_at.to_string()),
            completed_at: Some(completed_at.to_string()),
            payload: payload.as_object().expect("object").clone(),
        }
    }

    #[test]
    fn learns_observed_cache_ttl_from_consecutive_turn_gaps() {
        let turns = vec![
            mk_turn(1, "2026-12-03T00:00:00Z", "2026-12-03T00:00:10Z", 50_000, 0),
            // 4m gap -> cache held (90%)
            mk_turn(
                2,
                "2026-12-03T00:04:10Z",
                "2026-12-03T00:04:20Z",
                55_000,
                49_500,
            ),
            // 12m gap -> cache expired (0%)
            mk_turn(3, "2026-12-03T00:16:20Z", "2026-12-03T00:16:30Z", 60_000, 0),
        ];

        let observed = learn_observed_cache_ttl(&turns);
        assert_eq!(observed.sample_count, 2);
        assert_eq!(observed.ttl_seconds, Some(480)); // midpoint of 240s held and 720s miss

        let info = build_smart_cache_info("codex", &turns[..2], None, Some(observed))
            .expect("smart cache info");
        assert_eq!(info.ttl_source, CacheTtlSource::Observed);
        assert_eq!(info.ttl_seconds, Some(480));
        assert!((info.hit_ratio.expect("ratio") - 0.9).abs() < 1e-6);
    }

    #[test]
    fn prefers_exact_claude_ttl_when_available() {
        let turns = vec![mk_turn(
            1,
            "2026-12-03T00:00:00Z",
            "2026-12-03T00:00:10Z",
            50_000,
            40_000,
        )];
        let info =
            build_smart_cache_info("claudeAgent", &turns, Some(ClaudeCacheTtl::OneHour), None)
                .expect("info");
        assert_eq!(info.ttl_seconds, Some(3600));
        assert_eq!(info.ttl_source, CacheTtlSource::ExactClaude1h);
    }
}
