use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::contract::{BarSize, OverlayCorner, OverlaySettings, SettingsPatch, SmartCacheStyle};
use crate::paths::resolve_settings_path;

const MIN_CUSTOM_AUTO_COMPACT_TOKENS: u64 = 10_000;
const MAX_CUSTOM_AUTO_COMPACT_TOKENS: u64 = 10_000_000;

fn clamp_ratio(value: Option<f64>, fallback: f64) -> f64 {
    match value {
        Some(v) if v.is_finite() => (v.clamp(0.1, 0.99) * 100.0).round() / 100.0,
        _ => fallback,
    }
}

fn compute_critical_threshold(warn: f64, raw_crit: f64) -> f64 {
    let min_crit = ((warn + 0.05).min(0.99) * 100.0).round() / 100.0;
    raw_crit.max(min_crit)
}

fn normalize_custom_tokens_opt(value: Option<u64>, fallback: Option<u64>) -> Option<u64> {
    match value {
        None => None,
        Some(v) if v >= MIN_CUSTOM_AUTO_COMPACT_TOKENS => {
            Some(v.min(MAX_CUSTOM_AUTO_COMPACT_TOKENS))
        }
        Some(_) => fallback,
    }
}

fn normalize_custom_tokens_value(value: &Value, fallback: Option<u64>) -> Option<u64> {
    if value.is_null() {
        return None;
    }
    if let Some(f) = value.as_f64()
        && f.is_finite()
        && f >= 10_000.0
    {
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let truncated = f.trunc() as u64;
        return Some(truncated.min(MAX_CUSTOM_AUTO_COMPACT_TOKENS));
    }
    fallback
}

fn bool_field(raw: &Map<String, Value>, key: &str, fallback: bool) -> bool {
    raw.get(key).and_then(Value::as_bool).unwrap_or(fallback)
}

/// Applies a typed `SettingsPatch` onto `base`, enforcing valid threshold bounds and token caps.
#[must_use]
pub fn normalize_settings(patch: &SettingsPatch, base: &OverlaySettings) -> OverlaySettings {
    let warn_threshold = clamp_ratio(patch.warn_threshold, base.warn_threshold);
    let raw_crit = clamp_ratio(patch.critical_threshold, base.critical_threshold);
    let critical_threshold = compute_critical_threshold(warn_threshold, raw_crit);

    let custom_auto_compact_tokens = match patch.custom_auto_compact_tokens {
        Some(explicit) => normalize_custom_tokens_opt(explicit, base.custom_auto_compact_tokens),
        None => base.custom_auto_compact_tokens,
    };

    OverlaySettings {
        enabled: patch.enabled.unwrap_or(base.enabled),
        hidden: patch.hidden.unwrap_or(base.hidden),
        expanded: patch.expanded.unwrap_or(base.expanded),
        corner: patch.corner.unwrap_or(base.corner),
        bar_size: patch.bar_size.unwrap_or(base.bar_size),
        show_token_count: patch.show_token_count.unwrap_or(base.show_token_count),
        show_percent: patch.show_percent.unwrap_or(base.show_percent),
        show_provider_icon: patch.show_provider_icon.unwrap_or(base.show_provider_icon),
        show_bar_breakdown: patch.show_bar_breakdown.unwrap_or(base.show_bar_breakdown),
        rounded_bar_end: patch.rounded_bar_end.unwrap_or(base.rounded_bar_end),
        rounded_bar_end_color_coded: patch
            .rounded_bar_end_color_coded
            .unwrap_or(base.rounded_bar_end_color_coded),
        show_smart_cache: patch.show_smart_cache.unwrap_or(base.show_smart_cache),
        smart_cache_style: patch.smart_cache_style.unwrap_or(base.smart_cache_style),
        show_compact_button: patch
            .show_compact_button
            .unwrap_or(base.show_compact_button),
        show_subagent_side_dock: patch
            .show_subagent_side_dock
            .unwrap_or(base.show_subagent_side_dock),
        warn_threshold,
        critical_threshold,
        show_cache_breakdown: patch
            .show_cache_breakdown
            .unwrap_or(base.show_cache_breakdown),
        use_auto_compact_window: patch
            .use_auto_compact_window
            .unwrap_or(base.use_auto_compact_window),
        custom_auto_compact_tokens,
    }
}

/// Applies an arbitrary JSON value onto `base`, falling back per-field on missing or invalid types.
///
/// Mirrors `normalizeSettings` in `src/runtime/settingsStore.ts` so hand-edited or legacy
/// `settings.json` files never break deserialization.
#[must_use]
pub fn normalize_settings_from_value(raw: &Value, base: &OverlaySettings) -> OverlaySettings {
    let Some(obj) = raw.as_object() else {
        return base.clone();
    };

    let warn_threshold = clamp_ratio(
        obj.get("warnThreshold").and_then(Value::as_f64),
        base.warn_threshold,
    );
    let raw_crit = clamp_ratio(
        obj.get("criticalThreshold").and_then(Value::as_f64),
        base.critical_threshold,
    );
    let critical_threshold = compute_critical_threshold(warn_threshold, raw_crit);

    let corner = obj
        .get("corner")
        .and_then(Value::as_str)
        .and_then(OverlayCorner::from_str_opt)
        .unwrap_or(base.corner);
    let bar_size = obj
        .get("barSize")
        .and_then(Value::as_str)
        .and_then(BarSize::from_str_opt)
        .unwrap_or(base.bar_size);
    let smart_cache_style = obj
        .get("smartCacheStyle")
        .and_then(Value::as_str)
        .and_then(SmartCacheStyle::from_str_opt)
        .unwrap_or(base.smart_cache_style);

    let custom_auto_compact_tokens = match obj.get("customAutoCompactTokens") {
        Some(v) => normalize_custom_tokens_value(v, base.custom_auto_compact_tokens),
        None => base.custom_auto_compact_tokens,
    };

    OverlaySettings {
        enabled: bool_field(obj, "enabled", base.enabled),
        hidden: bool_field(obj, "hidden", base.hidden),
        expanded: bool_field(obj, "expanded", base.expanded),
        corner,
        bar_size,
        show_token_count: bool_field(obj, "showTokenCount", base.show_token_count),
        show_percent: bool_field(obj, "showPercent", base.show_percent),
        show_provider_icon: bool_field(obj, "showProviderIcon", base.show_provider_icon),
        show_bar_breakdown: bool_field(obj, "showBarBreakdown", base.show_bar_breakdown),
        rounded_bar_end: bool_field(obj, "roundedBarEnd", base.rounded_bar_end),
        rounded_bar_end_color_coded: bool_field(
            obj,
            "roundedBarEndColorCoded",
            base.rounded_bar_end_color_coded,
        ),
        show_smart_cache: bool_field(obj, "showSmartCache", base.show_smart_cache),
        smart_cache_style,
        show_compact_button: bool_field(obj, "showCompactButton", base.show_compact_button),
        show_subagent_side_dock: bool_field(
            obj,
            "showSubagentSideDock",
            base.show_subagent_side_dock,
        ),
        warn_threshold,
        critical_threshold,
        show_cache_breakdown: bool_field(obj, "showCacheBreakdown", base.show_cache_breakdown),
        use_auto_compact_window: bool_field(
            obj,
            "useAutoCompactWindow",
            base.use_auto_compact_window,
        ),
        custom_auto_compact_tokens,
    }
}

/// Reads and writes `ContextHUD`'s own `settings.json` inside `ContextHUD`'s user config folder.
/// Never reads or modifies any T3 Code files.
#[derive(Debug, Clone)]
pub struct SettingsStore {
    file_path: PathBuf,
    current: OverlaySettings,
}

impl SettingsStore {
    /// Opens `ContextHUD`'s default user settings file (`resolve_settings_path()`).
    #[must_use]
    pub fn open_default() -> Self {
        Self::open(resolve_settings_path())
    }

    /// Opens a settings store backed by a specific JSON path.
    #[must_use]
    pub fn open(file_path: impl Into<PathBuf>) -> Self {
        let file_path = file_path.into();
        let current = load_from_disk(&file_path);
        Self { file_path, current }
    }

    #[must_use]
    pub fn path(&self) -> &Path {
        &self.file_path
    }

    #[must_use]
    pub fn get(&self) -> OverlaySettings {
        self.current.clone()
    }

    /// Reloads settings from disk, falling back to defaults if missing or malformed.
    pub fn reload(&mut self) -> OverlaySettings {
        self.current = load_from_disk(&self.file_path);
        self.current.clone()
    }

    /// Applies a typed `SettingsPatch`, persists best-effort to disk, and returns the updated settings.
    pub fn update(&mut self, patch: &SettingsPatch) -> OverlaySettings {
        self.current = normalize_settings(patch, &self.current);
        let _ = self.try_save();
        self.current.clone()
    }

    /// Applies an untyped JSON patch (e.g. from IPC), persists best-effort, and returns the updated settings.
    pub fn update_from_value(&mut self, patch: &Value) -> OverlaySettings {
        self.current = normalize_settings_from_value(patch, &self.current);
        let _ = self.try_save();
        self.current.clone()
    }

    /// Writes the current settings to disk as pretty-printed JSON with a trailing newline.
    ///
    /// # Errors
    /// Returns an `io::Error` if creating the config directory or writing the file fails.
    pub fn try_save(&self) -> io::Result<()> {
        if let Some(parent) = self.file_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut json = serde_json::to_string_pretty(&self.current)
            .map_err(|e| io::Error::other(e.to_string()))?;
        json.push('\n');
        fs::write(&self.file_path, json)
    }
}

fn load_from_disk(file_path: &Path) -> OverlaySettings {
    let Ok(text) = fs::read_to_string(file_path) else {
        return OverlaySettings::default();
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&text) else {
        return OverlaySettings::default();
    };
    if parsed.is_object() {
        normalize_settings_from_value(&parsed, &OverlaySettings::default())
    } else {
        OverlaySettings::default()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn clamps_thresholds_persists_cleanly_and_sanitizes_invalid_json_fields() {
        let dir = tempfile::tempdir().expect("tempdir");
        let settings_path = dir.path().join("settings.json");

        let mut store = SettingsStore::open(&settings_path);
        let updated = store.update(&SettingsPatch {
            corner: Some(OverlayCorner::TopLeft),
            warn_threshold: Some(0.9),
            critical_threshold: Some(0.5),
            ..SettingsPatch::default()
        });
        assert_eq!(updated.corner, OverlayCorner::TopLeft);
        assert!((updated.warn_threshold - 0.9).abs() < 1e-9);
        assert!((updated.critical_threshold - 0.95).abs() < 1e-9);

        let reloaded = SettingsStore::open(&settings_path);
        assert_eq!(reloaded.get(), updated);

        let defaults = OverlaySettings::default();
        assert_eq!(
            normalize_settings_from_value(&json!({ "corner": "invalid" }), &defaults).corner,
            OverlayCorner::ComposerTop
        );
        assert_eq!(
            normalize_settings_from_value(&json!({ "corner": "composer-bar" }), &defaults).corner,
            OverlayCorner::ComposerBar
        );

        let customized = normalize_settings_from_value(
            &json!({
                "barSize": "md",
                "showBarBreakdown": true,
                "smartCacheStyle": "bar",
                "showSubagentSideDock": false
            }),
            &defaults,
        );
        assert_eq!(customized.bar_size, BarSize::Md);
        assert!(customized.show_bar_breakdown);
        assert_eq!(customized.smart_cache_style, SmartCacheStyle::Bar);
        assert!(!customized.show_subagent_side_dock);

        let invalid_enums = normalize_settings_from_value(
            &json!({ "barSize": "huge", "smartCacheStyle": "weird" }),
            &defaults,
        );
        assert_eq!(invalid_enums.bar_size, BarSize::Lg);
        assert!(!invalid_enums.show_bar_breakdown);
        assert_eq!(invalid_enums.smart_cache_style, SmartCacheStyle::Pill);
        assert!(invalid_enums.show_subagent_side_dock);

        let bad_bool = normalize_settings_from_value(&json!({ "showPercent": "no" }), &defaults);
        assert!(bad_bool.show_percent);
        assert!(bad_bool.show_provider_icon);
        assert!(bad_bool.rounded_bar_end);
        assert!(!bad_bool.rounded_bar_end_color_coded);

        let explicit_bools = normalize_settings_from_value(
            &json!({
                "showPercent": false,
                "showProviderIcon": false,
                "roundedBarEnd": false,
                "roundedBarEndColorCoded": true
            }),
            &defaults,
        );
        assert!(!explicit_bools.show_percent);
        assert!(!explicit_bools.show_provider_icon);
        assert!(!explicit_bools.rounded_bar_end);
        assert!(explicit_bools.rounded_bar_end_color_coded);

        assert_eq!(
            normalize_settings_from_value(
                &json!({ "customAutoCompactTokens": 400_000 }),
                &defaults
            )
            .custom_auto_compact_tokens,
            Some(400_000)
        );
        assert_eq!(
            normalize_settings_from_value(&json!({ "customAutoCompactTokens": 100 }), &defaults)
                .custom_auto_compact_tokens,
            None
        );

        // Clearing customAutoCompactTokens back to null works cleanly.
        let with_custom = normalize_settings_from_value(
            &json!({ "customAutoCompactTokens": 400_000 }),
            &defaults,
        );
        assert_eq!(
            normalize_settings_from_value(
                &json!({ "customAutoCompactTokens": null }),
                &with_custom
            )
            .custom_auto_compact_tokens,
            None
        );
    }
}
