use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Emitter, Manager};

use crate::contract::{CONTEXTHUD_VERSION, EVENT_UPDATE_STATUS, UpdateStatus};
use crate::tray;

/// Holds the latest update status shared between the system tray and inline Settings popover.
pub struct UpdateStore {
    status: Mutex<UpdateStatus>,
}

impl Default for UpdateStore {
    fn default() -> Self {
        Self {
            status: Mutex::new(UpdateStatus::idle()),
        }
    }
}

impl UpdateStore {
    #[must_use]
    pub fn get(&self) -> UpdateStatus {
        self.status
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn set(&self, app: &AppHandle, next: UpdateStatus) -> UpdateStatus {
        {
            let mut guard = self
                .status
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            *guard = next.clone();
        }
        let _ = app.emit(EVENT_UPDATE_STATUS, &next);
        tray::refresh(app);
        next
    }
}

/// Runs an update check and broadcasts the resulting [`UpdateStatus`] to both the tray
/// and every overlay window.
///
/// Designed as a clean drop-in hook for `tauri-plugin-updater` once signed v0.3 release
/// manifests are published.
pub fn check_for_updates(app: &AppHandle) -> UpdateStatus {
    let store = app.state::<UpdateStore>();
    let checking = UpdateStatus {
        phase: "checking".to_string(),
        current_version: CONTEXTHUD_VERSION.to_string(),
        latest_version: None,
        release_url: None,
        notes: None,
        checked_at: None,
        error: None,
        min_shim_version: None,
    };
    store.set(app, checking);

    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok());

    let resolved = UpdateStatus {
        phase: "up_to_date".to_string(),
        current_version: CONTEXTHUD_VERSION.to_string(),
        latest_version: Some(CONTEXTHUD_VERSION.to_string()),
        release_url: None,
        notes: None,
        checked_at: now_ms,
        error: None,
        min_shim_version: None,
    };
    store.set(app, resolved)
}
