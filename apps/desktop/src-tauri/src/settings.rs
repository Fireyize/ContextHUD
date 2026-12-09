use std::sync::Mutex;

use contexthud_telemetry::SettingsStore as TelemetrySettingsStore;
use tauri::{AppHandle, Emitter};

use crate::contract::{EVENT_SETTINGS_UPDATE, HudSettings, HudSettingsPatch};

/// Tauri-managed wrapper over `contexthud_telemetry::SettingsStore` that persists settings
/// inside `ContextHUD`'s own user config directory and broadcasts live updates to every pane.
pub struct SettingsStore {
    inner: Mutex<TelemetrySettingsStore>,
}

impl SettingsStore {
    #[must_use]
    pub fn open_default() -> Self {
        Self {
            inner: Mutex::new(TelemetrySettingsStore::open_default()),
        }
    }

    #[must_use]
    pub fn get(&self) -> HudSettings {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get()
    }

    pub fn update(&self, app: &AppHandle, patch: &HudSettingsPatch) -> HudSettings {
        let next = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .update(patch);
        let _ = app.emit(EVENT_SETTINGS_UPDATE, &next);
        next
    }
}
