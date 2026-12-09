use serde::{Deserialize, Deserializer, Serialize};

/// Role of an agent within a thread snapshot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentRole {
    Parent,
    Subagent,
}

/// Origin of telemetry figures for an agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UsageSource {
    SqliteTurns,
    RemoteStream,
    ClaudeTranscript,
    AntigravityTranscript,
    Unavailable,
}

/// Source that determined an effective auto-compact limit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AutoCompactSource {
    ClaudeSettings,
    ClaudeEnv,
    CodexConfig,
    UserOverride,
    Catalog,
}

/// Current context window fill. May drop after compaction or `/clear`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextOccupancy {
    pub used_tokens: u64,
    /// Effective context limit driving `ratio` (auto-compact limit when active, else catalog max).
    pub max_tokens: Option<u64>,
    /// Full model catalog window when an auto-compact limit narrows `max_tokens`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_max_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_compact_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_compact_source: Option<AutoCompactSource>,
    pub ratio: Option<f64>,
}

/// Source of a prompt cache TTL estimate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum CacheTtlSource {
    #[serde(rename = "exact_claude_1h")]
    ExactClaude1h,
    #[serde(rename = "exact_claude_5m")]
    ExactClaude5m,
    #[serde(rename = "observed")]
    Observed,
    #[serde(rename = "none")]
    None,
}

/// Smart Cache hit rate and TTL telemetry for the active lead thread.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartCacheInfo {
    pub hit_ratio: Option<f64>,
    pub last_turn_at: Option<String>,
    pub ttl_seconds: Option<u64>,
    pub ttl_source: CacheTtlSource,
    pub sample_count: u64,
}

/// Cumulative token consumption across execution. Never resets on compaction.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CumulativeUsage {
    pub total_tokens: u64,
    pub input_tokens: u64,
    pub uncached_input_tokens: u64,
    pub cached_input_tokens: u64,
    pub cache_creation_tokens: u64,
    pub output_tokens: u64,
    pub reasoning_tokens: u64,
    pub request_count: u64,
}

/// Telemetry for a lead agent or subagent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentMetrics {
    pub id: String,
    pub role: AgentRole,
    pub title: String,
    pub provider: String,
    pub model: Option<String>,
    pub status: String,
    pub origin: Option<String>,
    pub context: Option<ContextOccupancy>,
    pub cumulative: Option<CumulativeUsage>,
    pub source: UsageSource,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub updated_at: Option<String>,
}

/// Alias for subagent telemetry entries in a thread snapshot.
pub type SubagentTelemetry = AgentMetrics;

/// Live telemetry snapshot for a single T3 Code thread (JSON-compatible with legacy `ThreadSnapshot`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSnapshot {
    pub thread_id: String,
    pub title: String,
    /// Optional workspace/project name from SQLite (used to disambiguate duplicate titles).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_name: Option<String>,
    pub provider: String,
    pub updated_at: Option<String>,
    pub parent: AgentMetrics,
    pub subagents: Vec<AgentMetrics>,
    pub totals: Option<CumulativeUsage>,
    pub active_agent_count: usize,
    pub total_agent_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smart_cache: Option<SmartCacheInfo>,
}

/// Alias matching the standalone desktop/CLI terminology.
pub type ThreadTelemetry = ThreadSnapshot;

/// Top-level polled snapshot across recent T3 Code threads.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetrySnapshot {
    pub threads: Vec<ThreadSnapshot>,
    pub captured_at_ms: i64,
    pub sqlite_available: bool,
}

impl TelemetrySnapshot {
    #[must_use]
    pub const fn unavailable(captured_at_ms: i64) -> Self {
        Self {
            threads: Vec::new(),
            captured_at_ms,
            sqlite_available: false,
        }
    }
}

/// Overlay anchor position (preserved for compatibility with `OverlaySettings`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum OverlayCorner {
    #[default]
    ComposerTop,
    ComposerBar,
    BottomRight,
    BottomLeft,
    TopRight,
    TopLeft,
}

impl OverlayCorner {
    #[must_use]
    pub fn from_str_opt(value: &str) -> Option<Self> {
        match value {
            "composer-top" => Some(Self::ComposerTop),
            "composer-bar" => Some(Self::ComposerBar),
            "bottom-right" => Some(Self::BottomRight),
            "bottom-left" => Some(Self::BottomLeft),
            "top-right" => Some(Self::TopRight),
            "top-left" => Some(Self::TopLeft),
            _ => None,
        }
    }
}

/// Visual size preset for the HUD bar.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BarSize {
    Sm,
    Md,
    #[default]
    Lg,
}

impl BarSize {
    #[must_use]
    pub fn from_str_opt(value: &str) -> Option<Self> {
        match value {
            "sm" => Some(Self::Sm),
            "md" => Some(Self::Md),
            "lg" => Some(Self::Lg),
            _ => None,
        }
    }
}

/// Visual presentation style for Smart Cache.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SmartCacheStyle {
    #[default]
    Pill,
    Bar,
}

impl SmartCacheStyle {
    #[must_use]
    pub fn from_str_opt(value: &str) -> Option<Self> {
        match value {
            "pill" => Some(Self::Pill),
            "bar" => Some(Self::Bar),
            _ => None,
        }
    }
}

/// User-configurable HUD overlay settings (exact field parity with `src/shared/contract.ts`).
#[allow(clippy::struct_excessive_bools)]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlaySettings {
    pub enabled: bool,
    pub hidden: bool,
    pub expanded: bool,
    pub corner: OverlayCorner,
    pub bar_size: BarSize,
    pub show_token_count: bool,
    pub show_percent: bool,
    pub show_provider_icon: bool,
    pub show_bar_breakdown: bool,
    pub rounded_bar_end: bool,
    pub rounded_bar_end_color_coded: bool,
    pub show_smart_cache: bool,
    pub smart_cache_style: SmartCacheStyle,
    pub show_compact_button: bool,
    pub show_subagent_side_dock: bool,
    pub warn_threshold: f64,
    pub critical_threshold: f64,
    pub show_cache_breakdown: bool,
    pub use_auto_compact_window: bool,
    pub custom_auto_compact_tokens: Option<u64>,
}

/// Alias matching standalone desktop/CLI naming.
pub type HudSettings = OverlaySettings;

impl Default for OverlaySettings {
    fn default() -> Self {
        Self {
            enabled: true,
            hidden: false,
            expanded: false,
            corner: OverlayCorner::ComposerTop,
            bar_size: BarSize::Lg,
            show_token_count: true,
            show_percent: true,
            show_provider_icon: true,
            show_bar_breakdown: false,
            rounded_bar_end: true,
            rounded_bar_end_color_coded: false,
            show_smart_cache: true,
            smart_cache_style: SmartCacheStyle::Pill,
            show_compact_button: false,
            show_subagent_side_dock: true,
            warn_threshold: 0.7,
            critical_threshold: 0.85,
            show_cache_breakdown: true,
            use_auto_compact_window: true,
            custom_auto_compact_tokens: None,
        }
    }
}

/// Partial update patch for `OverlaySettings`.
#[allow(clippy::struct_excessive_bools)]
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SettingsPatch {
    pub enabled: Option<bool>,
    pub hidden: Option<bool>,
    pub expanded: Option<bool>,
    pub corner: Option<OverlayCorner>,
    pub bar_size: Option<BarSize>,
    pub show_token_count: Option<bool>,
    pub show_percent: Option<bool>,
    pub show_provider_icon: Option<bool>,
    pub show_bar_breakdown: Option<bool>,
    pub rounded_bar_end: Option<bool>,
    pub rounded_bar_end_color_coded: Option<bool>,
    pub show_smart_cache: Option<bool>,
    pub smart_cache_style: Option<SmartCacheStyle>,
    pub show_compact_button: Option<bool>,
    pub show_subagent_side_dock: Option<bool>,
    pub warn_threshold: Option<f64>,
    pub critical_threshold: Option<f64>,
    pub show_cache_breakdown: Option<bool>,
    pub use_auto_compact_window: Option<bool>,
    /// Outer `Option` distinguishes omitted vs explicitly provided (`Some(None)` clears to `null`).
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub custom_auto_compact_tokens: Option<Option<u64>>,
}

#[allow(clippy::option_option)]
fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn serializes_default_overlay_settings_with_exact_legacy_contract_keys() {
        let defaults = OverlaySettings::default();
        let val = serde_json::to_value(&defaults).expect("serialize defaults");
        assert_eq!(
            val,
            json!({
                "enabled": true,
                "hidden": false,
                "expanded": false,
                "corner": "composer-top",
                "barSize": "lg",
                "showTokenCount": true,
                "showPercent": true,
                "showProviderIcon": true,
                "showBarBreakdown": false,
                "roundedBarEnd": true,
                "roundedBarEndColorCoded": false,
                "showSmartCache": true,
                "smartCacheStyle": "pill",
                "showCompactButton": false,
                "showSubagentSideDock": true,
                "warnThreshold": 0.7,
                "criticalThreshold": 0.85,
                "showCacheBreakdown": true,
                "useAutoCompactWindow": true,
                "customAutoCompactTokens": null
            })
        );
        let roundtrip: OverlaySettings = serde_json::from_value(val).expect("deserialize");
        assert_eq!(roundtrip, defaults);
    }

    #[test]
    fn serializes_enum_variants_matching_typescript_unions() {
        assert_eq!(
            serde_json::to_value(CacheTtlSource::ExactClaude1h).expect("json"),
            json!("exact_claude_1h")
        );
        assert_eq!(
            serde_json::to_value(CacheTtlSource::ExactClaude5m).expect("json"),
            json!("exact_claude_5m")
        );
        assert_eq!(
            serde_json::to_value(UsageSource::AntigravityTranscript).expect("json"),
            json!("antigravity_transcript")
        );
        assert_eq!(
            serde_json::to_value(AutoCompactSource::UserOverride).expect("json"),
            json!("user_override")
        );
        assert_eq!(
            serde_json::to_value(OverlayCorner::ComposerBar).expect("json"),
            json!("composer-bar")
        );
    }

    #[test]
    fn settings_patch_distinguishes_omitted_null_and_value_custom_cap() {
        let omitted: SettingsPatch =
            serde_json::from_str(r#"{"showCompactButton":true}"#).expect("omitted");
        assert_eq!(omitted.show_compact_button, Some(true));
        assert_eq!(omitted.custom_auto_compact_tokens, None);

        let cleared: SettingsPatch =
            serde_json::from_str(r#"{"customAutoCompactTokens":null}"#).expect("null");
        assert_eq!(cleared.custom_auto_compact_tokens, Some(None));

        let explicit: SettingsPatch =
            serde_json::from_str(r#"{"customAutoCompactTokens":200000}"#).expect("explicit");
        assert_eq!(explicit.custom_auto_compact_tokens, Some(Some(200_000)));
    }
}
