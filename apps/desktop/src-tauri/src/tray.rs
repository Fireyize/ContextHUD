use std::sync::Mutex;

use tauri::{
    AppHandle, Manager, Wry,
    image::Image,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{TrayIcon, TrayIconBuilder},
};
use tauri_plugin_autostart::ManagerExt;

use crate::contract::{CONTEXTHUD_VERSION, UpdateStatus};
use crate::overlay::{self, OverlayState};
use crate::updater::{self, UpdateStore};

const TRAY_ID: &str = "contexthud-tray";
const MENU_STATUS_ID: &str = "status";
const MENU_PAUSE_ID: &str = "toggle-pause";
const MENU_AUTOSTART_ID: &str = "toggle-autostart";
const MENU_UPDATE_ID: &str = "check-updates";
const MENU_QUIT_ID: &str = "quit";

const TRAY_ICON_BYTES: &[u8] = include_bytes!("../icons/tray.png");
const TRAY_UPDATE_ICON_BYTES: &[u8] = include_bytes!("../icons/tray-update.png");

struct TrayHandles {
    tray: TrayIcon<Wry>,
    status_item: MenuItem<Wry>,
    pause_item: MenuItem<Wry>,
    autostart_item: CheckMenuItem<Wry>,
    update_item: MenuItem<Wry>,
    showing_update_badge: bool,
}

/// Managed tray state allowing dynamic updates to icon, tooltip, and menu labels.
#[derive(Default)]
pub struct TrayState {
    handles: Mutex<Option<TrayHandles>>,
}

/// Initializes the system tray icon and menu without opening any first-run modal.
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let autostart_enabled = app.autolaunch().is_enabled().unwrap_or(false);

    let status_item = MenuItem::with_id(
        app,
        MENU_STATUS_ID,
        "ContextHUD · Sleeping",
        false,
        None::<&str>,
    )?;
    let sep_top = PredefinedMenuItem::separator(app)?;
    let pause_item = MenuItem::with_id(app, MENU_PAUSE_ID, "Pause Overlay", true, None::<&str>)?;
    let autostart_item = CheckMenuItem::with_id(
        app,
        MENU_AUTOSTART_ID,
        "Launch at Startup",
        true,
        autostart_enabled,
        None::<&str>,
    )?;
    let update_item =
        MenuItem::with_id(app, MENU_UPDATE_ID, "Check for Updates", true, None::<&str>)?;
    let sep_bottom = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT_ID, "Quit ContextHUD", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &status_item,
            &sep_top,
            &pause_item,
            &autostart_item,
            &update_item,
            &sep_bottom,
            &quit_item,
        ],
    )?;

    let normal_icon = Image::from_bytes(TRAY_ICON_BYTES)?;
    let tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(normal_icon)
        .menu(&menu)
        .tooltip("ContextHUD")
        .on_menu_event(|app_handle, event| {
            handle_menu_event(app_handle, event.id().as_ref());
        })
        .build(app)?;

    let tray_state = app.state::<TrayState>();
    let mut guard = tray_state
        .handles
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    *guard = Some(TrayHandles {
        tray,
        status_item,
        pause_item,
        autostart_item,
        update_item,
        showing_update_badge: false,
    });
    drop(guard);

    refresh(app);
    Ok(())
}

/// Synchronizes tray icon, tooltip, and menu labels with current overlay & updater state.
pub fn refresh(app: &AppHandle) {
    let overlay_state = app.state::<OverlayState>();
    let update_status = app.state::<UpdateStore>().get();
    let attached = overlay_state.is_attached();
    let paused = overlay_state.is_paused();
    let has_update = update_status.has_pending_update();

    let status_text = format_status_label(attached, paused, &update_status);
    let tooltip_text = format_tooltip(attached, paused, has_update);
    let pause_text = if paused {
        "Resume Overlay"
    } else {
        "Pause Overlay"
    };
    let update_text = format_update_menu_label(&update_status);

    let tray_state = app.state::<TrayState>();
    let mut guard = tray_state
        .handles
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(handles) = guard.as_mut() else {
        return;
    };

    let _ = handles.status_item.set_text(status_text);
    let _ = handles.pause_item.set_text(pause_text);
    let _ = handles.update_item.set_text(update_text);
    let _ = handles.tray.set_tooltip(Some(tooltip_text));

    if handles.showing_update_badge != has_update {
        let bytes = if has_update {
            TRAY_UPDATE_ICON_BYTES
        } else {
            TRAY_ICON_BYTES
        };
        if let Ok(icon) = Image::from_bytes(bytes) {
            let _ = handles.tray.set_icon(Some(icon));
            handles.showing_update_badge = has_update;
        }
    }
}

fn handle_menu_event(app: &AppHandle, id: &str) {
    match id {
        MENU_PAUSE_ID => {
            let next_paused = !app.state::<OverlayState>().is_paused();
            overlay::set_paused(app, next_paused);
            refresh(app);
        }
        MENU_AUTOSTART_ID => {
            let launcher = app.autolaunch();
            let currently_enabled = launcher.is_enabled().unwrap_or(false);
            let result = if currently_enabled {
                launcher.disable()
            } else {
                launcher.enable()
            };
            let next_checked = if result.is_ok() {
                !currently_enabled
            } else {
                launcher.is_enabled().unwrap_or(currently_enabled)
            };
            if let Ok(guard) = app.state::<TrayState>().handles.lock()
                && let Some(handles) = guard.as_ref()
            {
                let _ = handles.autostart_item.set_checked(next_checked);
            }
        }
        MENU_UPDATE_ID => {
            let _ = updater::check_for_updates(app);
        }
        MENU_QUIT_ID => {
            app.exit(0);
        }
        _ => {}
    }
}

fn format_status_label(attached: bool, paused: bool, update: &UpdateStatus) -> String {
    if update.has_pending_update()
        && let Some(ver) = update.latest_version.as_deref()
    {
        return format!("ContextHUD · Update v{ver} ready");
    }
    if paused {
        "ContextHUD · Paused".to_string()
    } else if attached {
        "ContextHUD · Attached to T3 Code".to_string()
    } else {
        "ContextHUD · Sleeping".to_string()
    }
}

fn format_tooltip(attached: bool, paused: bool, has_update: bool) -> &'static str {
    if has_update {
        "ContextHUD — Update Available"
    } else if paused {
        "ContextHUD — Paused"
    } else if attached {
        "ContextHUD — Attached"
    } else {
        "ContextHUD — Sleeping"
    }
}

fn format_update_menu_label(update: &UpdateStatus) -> String {
    match update.phase.as_str() {
        "checking" => "Checking for Updates…".to_string(),
        "up_to_date" => format!("Check for Updates (Up to date · v{CONTEXTHUD_VERSION})"),
        "available" | "staged" => update.latest_version.as_deref().map_or_else(
            || "Update Available".to_string(),
            |v| format!("Update Available (v{v})"),
        ),
        _ => "Check for Updates".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::{format_status_label, format_tooltip, format_update_menu_label};
    use crate::contract::UpdateStatus;

    #[test]
    fn formats_clean_tray_labels_without_poc_text() {
        let idle = UpdateStatus::idle();
        assert_eq!(format_tooltip(true, false, false), "ContextHUD — Attached");
        assert_eq!(format_tooltip(false, false, false), "ContextHUD — Sleeping");
        assert_eq!(format_tooltip(true, true, false), "ContextHUD — Paused");
        assert_eq!(
            format_tooltip(true, false, true),
            "ContextHUD — Update Available"
        );
        assert_eq!(
            format_status_label(true, false, &idle),
            "ContextHUD · Attached to T3 Code"
        );
        assert!(!format_update_menu_label(&idle).contains("PoC"));
    }
}
