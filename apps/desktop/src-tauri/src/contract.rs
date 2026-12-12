use serde::{Deserialize, Serialize};

pub use contexthud_telemetry::{
    HudSettings, OverlayCorner, OverlaySettings, SettingsPatch as HudSettingsPatch, ThreadSnapshot,
};

pub const EVENT_PANE_UPDATE: &str = "contexthud:pane-update";
pub const EVENT_SNAPSHOT_UPDATE: &str = "contexthud:snapshot-update";
pub const EVENT_SETTINGS_UPDATE: &str = "contexthud:settings-update";
pub const EVENT_UPDATE_STATUS: &str = "contexthud:update-status";
pub const EVENT_POPOVER_STATE: &str = "contexthud:popover-state";
pub const EVENT_SUB_DOCK_STATE: &str = "contexthud:sub-dock-state";
pub const EVENT_TRAY_STATE: &str = "contexthud:tray-state";

pub const CONTEXTHUD_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Event payload pushed when telemetry for a thread updates independently of window geometry.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotUpdateEvent {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pane_index: Option<usize>,
    pub thread_id: String,
    pub snapshot: Option<ThreadSnapshot>,
}

/// Live pane geometry + telemetry payload delivered to each overlay pane's `WebView`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PanePayload {
    pub pane_index: usize,
    pub pane_count: usize,
    pub pane_label: String,
    pub thread_title: String,
    pub card_width: i32,
    pub card_height: i32,
    pub card_x: i32,
    pub card_y: i32,
    pub window_y: i32,
    pub dpi_scale: f64,
    pub foreground: bool,
    pub corner_max_width: Option<f64>,
    pub side_dock_active: bool,
    pub snapshot: Option<ThreadSnapshot>,
}

/// Floating right-margin subagent side dock state broadcast to the `sub-dock` window.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubDockStatePayload {
    pub visible: bool,
    pub pane_index: usize,
    pub max_height: f64,
    pub foreground: bool,
    pub snapshot: Option<ThreadSnapshot>,
}

impl SubDockStatePayload {
    #[must_use]
    pub const fn hidden() -> Self {
        Self {
            visible: false,
            pane_index: 0,
            max_height: 360.0,
            foreground: false,
            snapshot: None,
        }
    }
}

/// Popover state broadcast to the standalone `popover` window and bar windows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PopoverStatePayload {
    pub open_id: u64,
    pub mode: String,
    pub pane_index: usize,
    pub trigger: Option<String>,
    pub align: String,
    pub click_ratio: f64,
    pub max_height: f64,
    pub origin_css: String,
    pub show_subagents_inline: bool,
    pub pane: Option<PanePayload>,
}

impl PopoverStatePayload {
    #[must_use]
    pub fn closed(open_id: u64) -> Self {
        Self {
            open_id,
            mode: "none".to_string(),
            pane_index: 0,
            trigger: None,
            align: "end".to_string(),
            click_ratio: 1.0,
            max_height: 460.0,
            origin_css: "bottom right".to_string(),
            show_subagents_inline: true,
            pane: None,
        }
    }
}

/// Live tray popup menu state shared between Rust and the custom `tray-menu` window.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_excessive_bools)]
pub struct TrayMenuState {
    pub attached: bool,
    pub paused: bool,
    pub autostart_enabled: bool,
    pub accessibility_trusted: bool,
    pub version: String,
    pub update_status: UpdateStatus,
}

/// Update status shared between the system tray and inline Settings popover
/// (matches `UpdateStatus` in `apps/desktop/src/contract.ts`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub phase: String,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub release_url: Option<String>,
    pub notes: Option<String>,
    pub checked_at: Option<u64>,
    pub error: Option<String>,
    pub min_shim_version: Option<u32>,
    pub progress: Option<u8>,
}

impl UpdateStatus {
    #[must_use]
    pub fn idle() -> Self {
        Self {
            phase: "idle".to_string(),
            current_version: CONTEXTHUD_VERSION.to_string(),
            latest_version: None,
            release_url: None,
            notes: None,
            checked_at: None,
            error: None,
            min_shim_version: None,
            progress: None,
        }
    }

    #[must_use]
    pub fn has_pending_update(&self) -> bool {
        self.phase == "available" || self.phase == "staged" || self.is_installing()
    }

    #[must_use]
    pub fn is_installing(&self) -> bool {
        matches!(
            self.phase.as_str(),
            "downloading" | "installing" | "restarting"
        )
    }
}

#[cfg(test)]
mod tests {
    use contexthud_telemetry::normalize_settings;

    use super::{HudSettings, HudSettingsPatch};

    #[test]
    fn patch_distinguishes_omitted_and_null_custom_cap() {
        let base = HudSettings {
            custom_auto_compact_tokens: Some(200_000),
            ..HudSettings::default()
        };

        let omitted: HudSettingsPatch =
            serde_json::from_str(r#"{"showCompactButton":true}"#).expect("valid patch");
        let after_omitted = normalize_settings(&omitted, &base);
        assert!(after_omitted.show_compact_button);
        assert_eq!(after_omitted.custom_auto_compact_tokens, Some(200_000));

        let cleared: HudSettingsPatch =
            serde_json::from_str(r#"{"customAutoCompactTokens":null}"#).expect("valid null patch");
        let after_cleared = normalize_settings(&cleared, &after_omitted);
        assert_eq!(after_cleared.custom_auto_compact_tokens, None);
    }
}
