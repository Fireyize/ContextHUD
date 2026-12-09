use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::contract::{AutoCompactSource, ContextOccupancy};
use crate::math::{safe_ratio, value_to_optional_positive_u64};
use crate::paths::{EnvLookup, ProcessEnv};

const CLAUDE_STANDARD_WINDOW: u64 = 200_000;

/// Result of inspecting local Claude or Codex configuration for an effective auto-compact cap.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AutoCompactDetection {
    pub auto_compact_tokens: Option<u64>,
    pub source: AutoCompactSource,
}

/// Optional path and environment overrides for auto-compact detection.
#[derive(Debug, Clone, Default)]
pub struct AutoCompactLookupOptions {
    pub claude_settings_path: Option<PathBuf>,
    pub codex_config_path: Option<PathBuf>,
    pub env: Option<HashMap<String, String>>,
}

fn parse_positive_u64_str(raw: &str) -> Option<u64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || !trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    trimmed.parse::<u64>().ok().filter(|&v| v > 0)
}

fn value_to_positive_u64(value: Option<&Value>) -> Option<u64> {
    match value? {
        Value::Number(_) => value_to_optional_positive_u64(value),
        Value::String(s) => parse_positive_u64_str(s),
        _ => None,
    }
}

fn read_json_object(path: &Path) -> Option<Map<String, Value>> {
    let text = fs::read_to_string(path).ok()?;
    let parsed: Value = serde_json::from_str(&text).ok()?;
    match parsed {
        Value::Object(map) => Some(map),
        _ => None,
    }
}

/// Parses `model_auto_compact_token_limit = <digits>` from a Codex `config.toml` string.
#[must_use]
pub fn parse_codex_auto_compact_limit(toml_content: &str) -> Option<u64> {
    for raw_line in toml_content.lines() {
        let stripped = raw_line
            .split_once('#')
            .map_or(raw_line, |(before, _)| before)
            .trim();
        if stripped.is_empty() {
            continue;
        }
        let Some((key, value)) = stripped.split_once('=') else {
            continue;
        };
        if key.trim() == "model_auto_compact_token_limit"
            && let Some(parsed) = parse_positive_u64_str(value)
        {
            return Some(parsed);
        }
    }
    None
}

fn detect_claude_auto_compact(
    raw_max_tokens: Option<u64>,
    options: &AutoCompactLookupOptions,
) -> AutoCompactDetection {
    let process_env = ProcessEnv;
    let env: &dyn EnvLookup = match &options.env {
        Some(custom) => custom,
        None => &process_env,
    };

    let settings = options
        .claude_settings_path
        .as_deref()
        .and_then(read_json_object);
    let settings_env = settings
        .as_ref()
        .and_then(|s| s.get("env"))
        .and_then(Value::as_object);

    let disable_1m = env.get_var("CLAUDE_CODE_DISABLE_1M_CONTEXT").as_deref() == Some("1")
        || settings_env
            .and_then(|m| m.get("CLAUDE_CODE_DISABLE_1M_CONTEXT"))
            .and_then(Value::as_str)
            == Some("1");

    let mut effective_cap = raw_max_tokens;
    let mut source = AutoCompactSource::Catalog;

    if disable_1m && effective_cap.is_none_or(|cap| cap > CLAUDE_STANDARD_WINDOW) {
        effective_cap = Some(CLAUDE_STANDARD_WINDOW);
        source = AutoCompactSource::ClaudeEnv;
    }

    let configured_window = settings
        .as_ref()
        .and_then(|s| value_to_positive_u64(s.get("autoCompactWindow")));
    if let Some(window) = configured_window
        && effective_cap.is_none_or(|cap| window < cap)
    {
        effective_cap = Some(window);
        source = AutoCompactSource::ClaudeSettings;
    }

    let pct = env
        .get_var("CLAUDE_AUTOCOMPACT_PCT_OVERRIDE")
        .and_then(|s| parse_positive_u64_str(&s))
        .or_else(|| {
            settings_env
                .and_then(|m| value_to_positive_u64(m.get("CLAUDE_AUTOCOMPACT_PCT_OVERRIDE")))
        });

    if let (Some(pct), Some(cap)) = (pct, effective_cap)
        && pct > 0
        && pct < 100
    {
        let scaled = cap.saturating_mul(pct) / 100;
        if scaled > 0 && scaled < cap {
            effective_cap = Some(scaled);
            source = AutoCompactSource::ClaudeEnv;
        }
    }

    if source == AutoCompactSource::Catalog {
        AutoCompactDetection {
            auto_compact_tokens: None,
            source: AutoCompactSource::Catalog,
        }
    } else {
        AutoCompactDetection {
            auto_compact_tokens: effective_cap,
            source,
        }
    }
}

fn detect_codex_auto_compact(
    raw_max_tokens: Option<u64>,
    options: &AutoCompactLookupOptions,
) -> AutoCompactDetection {
    let Some(path) = options.codex_config_path.as_deref() else {
        return AutoCompactDetection {
            auto_compact_tokens: None,
            source: AutoCompactSource::Catalog,
        };
    };

    if let Ok(content) = fs::read_to_string(path)
        && let Some(limit) = parse_codex_auto_compact_limit(&content)
        && raw_max_tokens.is_none_or(|raw| limit < raw)
    {
        return AutoCompactDetection {
            auto_compact_tokens: Some(limit),
            source: AutoCompactSource::CodexConfig,
        };
    }

    AutoCompactDetection {
        auto_compact_tokens: None,
        source: AutoCompactSource::Catalog,
    }
}

/// Detects an effective auto-compact token limit for the given provider from local config/env.
#[must_use]
pub fn detect_auto_compact_limit(
    provider: &str,
    raw_max_tokens: Option<u64>,
    options: &AutoCompactLookupOptions,
) -> AutoCompactDetection {
    match provider.to_ascii_lowercase().as_str() {
        "claudeagent" | "claude" => detect_claude_auto_compact(raw_max_tokens, options),
        "codex" => detect_codex_auto_compact(raw_max_tokens, options),
        _ => AutoCompactDetection {
            auto_compact_tokens: None,
            source: AutoCompactSource::Catalog,
        },
    }
}

/// Applies a detected auto-compact limit to an existing `ContextOccupancy`, narrowing `max_tokens`
/// while preserving `raw_max_tokens`.
#[must_use]
pub fn apply_auto_compact_to_context(
    context: Option<ContextOccupancy>,
    detection: AutoCompactDetection,
) -> Option<ContextOccupancy> {
    let ctx = context?;
    let raw_max = ctx.raw_max_tokens.or(ctx.max_tokens);
    let Some(limit) = detection.auto_compact_tokens else {
        return Some(ctx);
    };

    if raw_max.is_some_and(|raw| limit >= raw) {
        return Some(ctx);
    }

    Some(ContextOccupancy {
        used_tokens: ctx.used_tokens,
        max_tokens: Some(limit),
        raw_max_tokens: raw_max,
        auto_compact_tokens: Some(limit),
        auto_compact_source: Some(detection.source),
        ratio: Some(safe_ratio(ctx.used_tokens, limit)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::build_context_occupancy;

    #[test]
    fn detects_claude_settings_disable_1m_pct_override_and_codex_toml() {
        let dir = tempfile::tempdir().expect("tempdir");
        let claude_settings = dir.path().join("settings.json");
        fs::write(&claude_settings, r#"{"autoCompactWindow": 400000}"#).expect("write settings");

        let claude_detected = detect_auto_compact_limit(
            "claudeAgent",
            Some(1_000_000),
            &AutoCompactLookupOptions {
                claude_settings_path: Some(claude_settings),
                codex_config_path: None,
                env: Some(HashMap::new()),
            },
        );
        assert_eq!(
            claude_detected,
            AutoCompactDetection {
                auto_compact_tokens: Some(400_000),
                source: AutoCompactSource::ClaudeSettings,
            }
        );

        let occ = apply_auto_compact_to_context(
            build_context_occupancy(Some(200_000), Some(1_000_000)),
            claude_detected,
        )
        .expect("context");
        assert_eq!(occ.max_tokens, Some(400_000));
        assert_eq!(occ.raw_max_tokens, Some(1_000_000));
        assert_eq!(occ.ratio, Some(0.5));

        let mut env_disable = HashMap::new();
        env_disable.insert(
            "CLAUDE_CODE_DISABLE_1M_CONTEXT".to_string(),
            "1".to_string(),
        );
        let disabled_1m = detect_auto_compact_limit(
            "claudeAgent",
            Some(1_000_000),
            &AutoCompactLookupOptions {
                claude_settings_path: None,
                codex_config_path: None,
                env: Some(env_disable),
            },
        );
        assert_eq!(
            disabled_1m,
            AutoCompactDetection {
                auto_compact_tokens: Some(200_000),
                source: AutoCompactSource::ClaudeEnv,
            }
        );

        let mut env_pct = HashMap::new();
        env_pct.insert(
            "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE".to_string(),
            "80".to_string(),
        );
        let pct_detected = detect_auto_compact_limit(
            "claude",
            Some(200_000),
            &AutoCompactLookupOptions {
                claude_settings_path: None,
                codex_config_path: None,
                env: Some(env_pct),
            },
        );
        assert_eq!(
            pct_detected,
            AutoCompactDetection {
                auto_compact_tokens: Some(160_000),
                source: AutoCompactSource::ClaudeEnv,
            }
        );

        assert_eq!(
            parse_codex_auto_compact_limit(
                "# comment\nmodel_auto_compact_token_limit = 180000 # cap\n"
            ),
            Some(180_000)
        );
        let codex_config = dir.path().join("config.toml");
        fs::write(&codex_config, "model_auto_compact_token_limit = 180000\n").expect("write toml");
        assert_eq!(
            detect_auto_compact_limit(
                "codex",
                Some(258_400),
                &AutoCompactLookupOptions {
                    claude_settings_path: None,
                    codex_config_path: Some(codex_config),
                    env: Some(HashMap::new()),
                }
            ),
            AutoCompactDetection {
                auto_compact_tokens: Some(180_000),
                source: AutoCompactSource::CodexConfig,
            }
        );
    }
}
