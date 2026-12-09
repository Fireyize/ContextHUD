use chrono::DateTime;
use serde_json::{Map, Value};

use crate::contract::{ContextOccupancy, CumulativeUsage};

/// Normalized token usage and prompt occupancy extracted from a single API message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ParsedPromptUsage {
    pub cumulative: CumulativeUsage,
    pub prompt_tokens: u64,
}

#[must_use]
pub(crate) fn value_to_non_neg_u64(value: Option<&Value>) -> u64 {
    match value {
        Some(Value::Number(n)) => {
            if let Some(u) = n.as_u64() {
                u
            } else if let Some(i) = n.as_i64() {
                u64::try_from(i).unwrap_or(0)
            } else if let Some(f) = n.as_f64() {
                if f.is_finite() && f >= 0.0 {
                    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                    {
                        f.trunc() as u64
                    }
                } else {
                    0
                }
            } else {
                0
            }
        }
        _ => 0,
    }
}

#[must_use]
pub(crate) fn value_to_optional_non_neg_u64(value: Option<&Value>) -> Option<u64> {
    let Value::Number(n) = value? else {
        return None;
    };
    if let Some(u) = n.as_u64() {
        Some(u)
    } else if let Some(i) = n.as_i64() {
        u64::try_from(i).ok()
    } else if let Some(f) = n.as_f64() {
        if f.is_finite() && f >= 0.0 {
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            {
                Some(f.trunc() as u64)
            }
        } else {
            None
        }
    } else {
        None
    }
}

#[must_use]
pub(crate) fn value_to_optional_positive_u64(value: Option<&Value>) -> Option<u64> {
    value_to_optional_non_neg_u64(value).filter(|&v| v > 0)
}

#[must_use]
#[allow(clippy::cast_precision_loss)]
pub(crate) fn safe_ratio(used: u64, max: u64) -> f64 {
    if max == 0 {
        return 0.0;
    }
    ((used as f64) / (max as f64)).min(1.0)
}

/// Parses an RFC 3339 / ISO-8601 timestamp string into Unix epoch milliseconds.
#[must_use]
pub fn parse_timestamp_ms(iso: Option<&str>) -> Option<i64> {
    let trimmed = iso?.trim();
    if trimmed.is_empty() {
        return None;
    }
    DateTime::parse_from_rfc3339(trimmed)
        .ok()
        .map(|dt| dt.timestamp_millis())
}

/// Builds a `ContextOccupancy` from token counts. Zero `max_tokens` is normalized to `None`.
#[must_use]
pub fn build_context_occupancy(
    used_tokens: Option<u64>,
    max_tokens: Option<u64>,
) -> Option<ContextOccupancy> {
    let used = used_tokens?;
    let max = max_tokens.filter(|&m| m > 0);
    Some(ContextOccupancy {
        used_tokens: used,
        max_tokens: max,
        raw_max_tokens: None,
        auto_compact_tokens: None,
        auto_compact_source: None,
        ratio: max.map(|m| safe_ratio(used, m)),
    })
}

/// Adds two `CumulativeUsage` records using saturating arithmetic.
#[must_use]
pub const fn add_cumulative(a: CumulativeUsage, b: CumulativeUsage) -> CumulativeUsage {
    CumulativeUsage {
        total_tokens: a.total_tokens.saturating_add(b.total_tokens),
        input_tokens: a.input_tokens.saturating_add(b.input_tokens),
        uncached_input_tokens: a
            .uncached_input_tokens
            .saturating_add(b.uncached_input_tokens),
        cached_input_tokens: a.cached_input_tokens.saturating_add(b.cached_input_tokens),
        cache_creation_tokens: a
            .cache_creation_tokens
            .saturating_add(b.cache_creation_tokens),
        output_tokens: a.output_tokens.saturating_add(b.output_tokens),
        reasoning_tokens: a.reasoning_tokens.saturating_add(b.reasoning_tokens),
        request_count: a.request_count.saturating_add(b.request_count),
    }
}

/// Sums cumulative usage items, returning `None` when none exist so unavailable data is never shown as zero.
#[must_use]
pub fn sum_cumulative<I>(items: I) -> Option<CumulativeUsage>
where
    I: IntoIterator<Item = Option<CumulativeUsage>>,
{
    let mut acc: Option<CumulativeUsage> = None;
    for item in items.into_iter().flatten() {
        acc = Some(match acc {
            Some(prev) => add_cumulative(prev, item),
            None => item,
        });
    }
    acc
}

/// Normalizes T3 Code's `turnTokenUsage` payload.
///
/// In T3 Code v0.1.13+, `inputTokens` already includes `cachedInputTokens` and `cacheCreationTokens`.
#[must_use]
pub fn from_t3_turn_token_usage(raw: &Map<String, Value>) -> Option<CumulativeUsage> {
    let input_tokens = value_to_non_neg_u64(raw.get("inputTokens"));
    let cached_input_tokens = value_to_non_neg_u64(raw.get("cachedInputTokens"));
    let cache_creation_tokens = value_to_non_neg_u64(raw.get("cacheCreationTokens"));
    let output_tokens = value_to_non_neg_u64(raw.get("outputTokens"));
    let reasoning_tokens = value_to_non_neg_u64(
        raw.get("reasoningTokens")
            .or_else(|| raw.get("reasoningOutputTokens")),
    );

    let cache_sum = cached_input_tokens.saturating_add(cache_creation_tokens);
    let total_input = input_tokens.max(cache_sum);
    let uncached_input_tokens = total_input.saturating_sub(cache_sum);
    let total_tokens = total_input.saturating_add(output_tokens);

    if total_tokens == 0 && raw.get("usageStatus").and_then(Value::as_str) == Some("partial") {
        return None;
    }

    Some(CumulativeUsage {
        total_tokens,
        input_tokens: total_input,
        uncached_input_tokens,
        cached_input_tokens,
        cache_creation_tokens,
        output_tokens,
        reasoning_tokens,
        request_count: 1,
    })
}

/// Fallback when a T3 provider turn only records `tokenUsage` (without `turnTokenUsage`).
#[must_use]
pub fn from_t3_token_usage_fallback(raw: &Map<String, Value>) -> Option<CumulativeUsage> {
    let input_tokens = value_to_non_neg_u64(raw.get("inputTokens"));
    let cached_input_tokens = value_to_non_neg_u64(raw.get("cachedInputTokens"));
    let output_tokens = value_to_non_neg_u64(raw.get("outputTokens"));
    let reasoning_tokens = value_to_non_neg_u64(
        raw.get("reasoningOutputTokens")
            .or_else(|| raw.get("reasoningTokens")),
    );

    let total_input = input_tokens.max(cached_input_tokens);
    let uncached_input_tokens = total_input.saturating_sub(cached_input_tokens);
    let total_tokens = total_input.saturating_add(output_tokens);

    if total_tokens == 0 {
        return None;
    }

    Some(CumulativeUsage {
        total_tokens,
        input_tokens: total_input,
        uncached_input_tokens,
        cached_input_tokens,
        cache_creation_tokens: 0,
        output_tokens,
        reasoning_tokens,
        request_count: 1,
    })
}

/// Normalizes raw Claude Code JSONL `message.usage`.
///
/// Unlike T3's `turnTokenUsage`, Anthropic's `input_tokens` is uncached input only.
#[must_use]
pub fn from_claude_message_usage(raw: &Map<String, Value>) -> Option<ParsedPromptUsage> {
    let uncached_input_tokens = value_to_non_neg_u64(raw.get("input_tokens"));
    let cache_creation_tokens = value_to_non_neg_u64(raw.get("cache_creation_input_tokens"));
    let cached_input_tokens = value_to_non_neg_u64(raw.get("cache_read_input_tokens"));
    let output_tokens = value_to_non_neg_u64(raw.get("output_tokens"));

    let reasoning_tokens = raw
        .get("output_tokens_details")
        .and_then(Value::as_object)
        .map_or(0, |details| {
            value_to_non_neg_u64(details.get("thinking_tokens"))
        });

    let input_tokens = uncached_input_tokens
        .saturating_add(cache_creation_tokens)
        .saturating_add(cached_input_tokens);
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

/// Formats a token count cleanly (`1.25M`, `50k`, `1.5k`, `900`, or `—`).
#[must_use]
#[allow(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss
)]
pub fn format_tokens(count: Option<u64>) -> String {
    let Some(count) = count else {
        return "—".to_string();
    };
    if count >= 1_000_000 {
        format!("{:.2}M", count as f64 / 1_000_000.0)
    } else if count >= 10_000 {
        format!("{}k", (count as f64 / 1_000.0).round() as u64)
    } else if count >= 1_000 {
        format!("{:.1}k", count as f64 / 1_000.0)
    } else {
        count.to_string()
    }
}

/// Formats a ratio in `[0, 1]` as a whole percentage (`75%`) or `—`.
#[must_use]
#[allow(clippy::cast_possible_truncation)]
pub fn format_ratio(ratio: Option<f64>) -> String {
    match ratio {
        Some(r) if r.is_finite() => format!("{}%", (r * 100.0).round() as i64),
        _ => "—".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn normalizes_t3_turn_token_usage_without_double_counting_cached_tokens() {
        let raw = json!({
            "inputTokens": 591_167,
            "cachedInputTokens": 584_875,
            "cacheCreationTokens": 6_284,
            "outputTokens": 4_745,
            "reasoningTokens": 707,
            "usageStatus": "complete"
        });
        let usage = from_t3_turn_token_usage(raw.as_object().expect("object"));
        assert_eq!(
            usage,
            Some(CumulativeUsage {
                total_tokens: 595_912,
                input_tokens: 591_167,
                uncached_input_tokens: 8,
                cached_input_tokens: 584_875,
                cache_creation_tokens: 6_284,
                output_tokens: 4_745,
                reasoning_tokens: 707,
                request_count: 1,
            })
        );
    }

    #[test]
    fn treats_empty_partial_t3_turns_as_unavailable_rather_than_zero() {
        let raw = json!({
            "inputTokens": 0,
            "cachedInputTokens": 0,
            "cacheCreationTokens": 0,
            "outputTokens": 0,
            "usageStatus": "partial"
        });
        assert_eq!(
            from_t3_turn_token_usage(raw.as_object().expect("object")),
            None
        );
    }

    #[test]
    fn normalizes_raw_claude_jsonl_usage_where_input_tokens_is_uncached_only() {
        let raw = json!({
            "input_tokens": 2,
            "cache_creation_input_tokens": 24_969,
            "cache_read_input_tokens": 10_000,
            "output_tokens": 587,
            "output_tokens_details": { "thinking_tokens": 40 }
        });
        let parsed = from_claude_message_usage(raw.as_object().expect("object"));
        assert_eq!(
            parsed,
            Some(ParsedPromptUsage {
                prompt_tokens: 34_971,
                cumulative: CumulativeUsage {
                    total_tokens: 35_558,
                    input_tokens: 34_971,
                    uncached_input_tokens: 2,
                    cached_input_tokens: 10_000,
                    cache_creation_tokens: 24_969,
                    output_tokens: 587,
                    reasoning_tokens: 40,
                    request_count: 1,
                },
            })
        );
    }

    #[test]
    fn reports_unavailable_totals_and_unknown_context_windows_as_none() {
        assert_eq!(sum_cumulative([None, None]), None);
        assert_eq!(
            build_context_occupancy(Some(50_000), None),
            Some(ContextOccupancy {
                used_tokens: 50_000,
                max_tokens: None,
                raw_max_tokens: None,
                auto_compact_tokens: None,
                auto_compact_source: None,
                ratio: None,
            })
        );
        assert_eq!(format_tokens(None), "—");
        assert_eq!(format_ratio(None), "—");
        assert_eq!(format_tokens(Some(1_250_000)), "1.25M");
        assert_eq!(format_tokens(Some(50_400)), "50k");
        assert_eq!(format_tokens(Some(1_500)), "1.5k");
        assert_eq!(format_tokens(Some(420)), "420");
        assert_eq!(format_ratio(Some(0.754)), "75%");
    }
}
