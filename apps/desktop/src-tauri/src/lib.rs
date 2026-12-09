//! Standalone `ContextHUD` v0.3 desktop overlay shell.

pub mod contract;
mod overlay;
mod settings;
mod telemetry;
mod tray;
mod updater;

use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::thread;

use contract::{HudSettings, HudSettingsPatch, PanePayload, UpdateStatus};
use overlay::OverlayState;
use settings::SettingsStore;
use tauri::{AppHandle, RunEvent, State};
use tauri_plugin_autostart::MacosLauncher;
use telemetry::TelemetryWake;
use tray::TrayState;
use updater::UpdateStore;

const ALLOWED_EXTERNAL_PREFIX: &str = "https://github.com/Fireyize/ContextHUD";

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn get_pane_state(state: State<'_, OverlayState>, pane_index: usize) -> Option<PanePayload> {
    state.pane_payload(pane_index)
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn set_overlay_expanded_height(app: AppHandle, pane_label: String, logical_height: f64) {
    let app_inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        overlay::set_expanded_height(&app_inner, &pane_label, logical_height);
    });
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn set_overlay_focusable(app: AppHandle, pane_label: String, focusable: bool) {
    let app_inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        overlay::set_pane_focusable(&app_inner, &pane_label, focusable);
    });
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn get_settings(store: State<'_, SettingsStore>) -> HudSettings {
    store.get()
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn set_settings(
    app: AppHandle,
    store: State<'_, SettingsStore>,
    patch: HudSettingsPatch,
) -> HudSettings {
    store.update(&app, &patch)
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn set_overlay_paused(app: AppHandle, paused: bool) -> bool {
    let app_inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        overlay::set_paused(&app_inner, paused);
        tray::refresh(&app_inner);
    });
    paused
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn get_update_status(store: State<'_, UpdateStore>) -> UpdateStatus {
    store.get()
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn check_for_updates(app: AppHandle) -> UpdateStatus {
    updater::check_for_updates(&app)
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn copy_to_clipboard(text: String) -> Result<(), String> {
    write_system_clipboard(&text)
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn open_external_url(url: String) -> Result<(), String> {
    if !is_allowed_external_url(&url) {
        return Err("External URL is not allowed".to_string());
    }
    launch_external_url(&url)
}

fn is_allowed_external_url(url: &str) -> bool {
    url == ALLOWED_EXTERNAL_PREFIX
        || url
            .strip_prefix(ALLOWED_EXTERNAL_PREFIX)
            .is_some_and(|rest| rest.starts_with('/'))
}

fn write_system_clipboard(text: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut child = Command::new("clip")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|err| format!("Failed to invoke clip: {err}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(text.as_bytes())
                .map_err(|err| format!("Failed to write clipboard text: {err}"))?;
        }
        let status = child
            .wait()
            .map_err(|err| format!("Clipboard helper failed: {err}"))?;
        if status.success() {
            Ok(())
        } else {
            Err("Clipboard helper exited with an error".to_string())
        }
    }
    #[cfg(target_os = "macos")]
    {
        let mut child = Command::new("pbcopy")
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|err| format!("Failed to invoke pbcopy: {err}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(text.as_bytes())
                .map_err(|err| format!("Failed to write clipboard text: {err}"))?;
        }
        let status = child
            .wait()
            .map_err(|err| format!("pbcopy failed: {err}"))?;
        if status.success() {
            Ok(())
        } else {
            Err("pbcopy exited with an error".to_string())
        }
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let _ = text;
        Err("Clipboard helper is not configured for this platform".to_string())
    }
}

fn launch_external_url(url: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", url])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map(|_| ())
            .map_err(|err| format!("Failed to open browser: {err}"))
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|err| format!("Failed to open browser: {err}"))
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|err| format!("Failed to open browser: {err}"))
    }
}

/// Starts the `ContextHUD` standalone overlay app.
///
/// # Panics
/// Panics if Tauri fails to initialize the desktop runtime.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let stop = Arc::new(AtomicBool::new(false));
    let stop_for_tracker = Arc::clone(&stop);
    let telemetry_wake = Arc::new(TelemetryWake::new());
    let wake_for_setup = Arc::clone(&telemetry_wake);
    let wake_for_exit = Arc::clone(&telemetry_wake);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .manage(OverlayState::default())
        .manage(SettingsStore::open_default())
        .manage(TrayState::default())
        .manage(UpdateStore::default())
        .manage(telemetry_wake)
        .setup(move |app| {
            let handle = app.handle().clone();
            overlay::prewarm(&handle)?;
            tray::setup(&handle)?;
            telemetry::spawn_loop(handle.clone(), wake_for_setup)?;

            let tracker_handle = handle.clone();
            let stop_flag = Arc::clone(&stop_for_tracker);
            thread::Builder::new()
                .name("contexthud-tracker".into())
                .spawn(move || {
                    let mut tracker = contexthud_tracker::default_tracker();
                    tracker.run(
                        stop_flag,
                        Box::new(move |snapshot| {
                            let ui_handle = tracker_handle.clone();
                            let ui_handle_inner = tracker_handle.clone();
                            let _ = ui_handle.run_on_main_thread(move || {
                                overlay::apply_snapshot(&ui_handle_inner, &snapshot);
                            });
                        }),
                    );
                })?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_pane_state,
            set_overlay_expanded_height,
            set_overlay_focusable,
            get_settings,
            set_settings,
            set_overlay_paused,
            get_update_status,
            check_for_updates,
            copy_to_clipboard,
            open_external_url,
        ])
        .build(tauri::generate_context!())
        .expect("ContextHUD failed to build");

    app.run(move |app_handle, event| {
        if let RunEvent::Exit = event {
            stop.store(true, Ordering::Relaxed);
            wake_for_exit.stop();
            overlay::hide_all(app_handle);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::is_allowed_external_url;

    #[test]
    fn allows_only_contexthud_github_urls() {
        assert!(is_allowed_external_url(
            "https://github.com/Fireyize/ContextHUD"
        ));
        assert!(is_allowed_external_url(
            "https://github.com/Fireyize/ContextHUD/releases/latest"
        ));
        assert!(!is_allowed_external_url(
            "https://github.com/Fireyize/ContextHUD.evil.example"
        ));
        assert!(!is_allowed_external_url("javascript:alert(1)"));
    }
}
