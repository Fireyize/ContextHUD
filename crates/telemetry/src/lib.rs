//! Passive, read-only telemetry engine for `ContextHUD`.
//!
//! Reads T3 Code's `statev2.sqlite` strictly read-only (`SQLITE_OPEN_READ_ONLY`, WAL-safe)
//! alongside local Claude and Antigravity JSONL transcripts, resolves auto-compact limits
//! and Smart Cache lifetimes, matches tracked composer titles to live threads, and persists
//! `ContextHUD`'s own settings inside `ContextHUD`'s user config directory.

pub mod antigravity;
pub mod auto_compact;
pub mod claude;
pub mod contract;
pub mod matcher;
pub mod math;
pub mod monitor;
pub mod paths;
pub mod settings;
pub mod smart_cache;
pub mod sqlite;

pub use antigravity::{
    AntigravityChildRef, AntigravityTranscriptIndex, AntigravityTranscriptMetrics,
    extract_antigravity_child_refs, parse_antigravity_transcript_content,
    read_antigravity_transcript_file,
};
pub use auto_compact::{
    AutoCompactDetection, AutoCompactLookupOptions, apply_auto_compact_to_context,
    detect_auto_compact_limit, parse_codex_auto_compact_limit,
};
pub use claude::{
    ClaudeCacheTtl, ClaudeTranscriptIndex, ClaudeTranscriptMetrics,
    extract_claude_cache_ttl_from_usage, parse_claude_transcript_content,
    read_claude_session_cache_ttl, read_claude_transcript_file,
};
pub use contract::{
    AgentMetrics, AgentRole, AutoCompactSource, BarSize, CacheTtlSource, ContextOccupancy,
    CumulativeUsage, HudSettings, OverlayCorner, OverlaySettings, SettingsPatch, SmartCacheInfo,
    SmartCacheStyle, SubagentTelemetry, TelemetrySnapshot, ThreadSnapshot, ThreadTelemetry,
    UsageSource,
};
pub use matcher::{
    ComposerMatchQuery, MatchConfidence, ThreadMatch, match_composers, match_thread,
    match_thread_row, match_thread_snapshot, parse_window_title,
};
pub use math::{
    ParsedPromptUsage, add_cumulative, build_context_occupancy, format_ratio, format_tokens,
    from_claude_message_usage, from_t3_token_usage_fallback, from_t3_turn_token_usage,
    parse_timestamp_ms, sum_cumulative,
};
pub use monitor::{TelemetryMonitor, TelemetryOptions};
pub use paths::{
    EnvLookup, ProcessEnv, resolve_antigravity_brain_dirs, resolve_antigravity_brain_dirs_with,
    resolve_claude_config_dir, resolve_claude_config_dir_with, resolve_claude_projects_dir,
    resolve_claude_projects_dir_with, resolve_claude_settings_path,
    resolve_claude_settings_path_with, resolve_codex_config_path, resolve_codex_config_path_with,
    resolve_contexthud_config_dir, resolve_contexthud_config_dir_with, resolve_settings_path,
    resolve_settings_path_with, resolve_t3_sqlite_path, resolve_t3_sqlite_path_with,
    resolve_t3_userdata_dir, resolve_t3_userdata_dir_with,
};
pub use settings::{SettingsStore, normalize_settings, normalize_settings_from_value};
pub use smart_cache::{
    ObservedCacheEstimate, TurnCacheSample, build_smart_cache_info, extract_turn_cache_sample,
    learn_observed_cache_ttl,
};
pub use sqlite::{
    ProviderThreadRow, ProviderTurnRow, SqliteError, SubagentRow, T3SqliteReader, ThreadRow,
};
