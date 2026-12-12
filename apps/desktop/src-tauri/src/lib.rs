//! Standalone `ContextHUD` v0.3 desktop overlay shell.

pub mod contract;
mod overlay;
mod settings;
mod telemetry;
mod tray;
mod updater;
mod welcome;

use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::thread;

use contexthud_tracker::{acquire_single_instance, wake_tracker_thread};
use contract::{
    HudSettings, HudSettingsPatch, PanePayload, PopoverStatePayload, SubDockStatePayload,
    TrayMenuState, UpdateStatus,
};
use overlay::OverlayState;
use settings::SettingsStore;
use tauri::{AppHandle, Manager, RunEvent, State};
use tauri_plugin_autostart::MacosLauncher;
use telemetry::TelemetryWake;
use tray::TrayState;
use updater::UpdateStore;

const ALLOWED_EXTERNAL_PREFIX: &str = "https://github.com/Fireyize/ContextHUD";
const SINGLE_INSTANCE_MUTEX_NAME: &str = "Local\\ContextHUD.Desktop.SingleInstance";

struct ShutdownCoordinator {
    tracker_stop: Arc<AtomicBool>,
    telemetry_wake: Arc<TelemetryWake>,
    shutting_down: AtomicBool,
}

impl ShutdownCoordinator {
    fn begin(&self, app: &AppHandle) {
        if self.shutting_down.swap(true, Ordering::AcqRel) {
            return;
        }
        self.tracker_stop.store(true, Ordering::Release);
        wake_tracker_thread();
        self.telemetry_wake.stop();
        welcome::close(app);
        tray::teardown(app);
        overlay::shutdown(app);
    }
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn get_pane_state(state: State<'_, OverlayState>, pane_index: usize) -> Option<PanePayload> {
    state.pane_payload(pane_index)
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn set_bar_height(app: AppHandle, pane_label: String, logical_height: f64) {
    let app_inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        overlay::set_bar_height(&app_inner, &pane_label, logical_height);
    });
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn set_bar_size(app: AppHandle, pane_label: String, logical_width: f64, logical_height: f64) {
    let app_inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        overlay::set_bar_size(&app_inner, &pane_label, logical_width, logical_height);
    });
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn get_sub_dock_state(app: AppHandle) -> SubDockStatePayload {
    overlay::get_sub_dock_state(&app)
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn set_sub_dock_height(app: AppHandle, logical_height: f64) {
    let app_inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        overlay::set_sub_dock_height(&app_inner, logical_height);
    });
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn release_popover_pin(app: AppHandle) {
    let app_inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        overlay::release_popover_pin(&app_inner);
    });
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn open_or_toggle_popover(
    app: AppHandle,
    pane_index: usize,
    mode: String,
    trigger: Option<String>,
    align: String,
    click_ratio: f64,
) {
    let app_inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        overlay::open_or_toggle_popover(
            &app_inner,
            pane_index,
            &mode,
            trigger,
            &align,
            click_ratio,
        );
    });
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn commit_popover_layout(app: AppHandle, open_id: u64, logical_width: f64, logical_height: f64) {
    let app_inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        overlay::commit_popover_layout(&app_inner, open_id, logical_width, logical_height);
    });
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn close_popover(app: AppHandle) {
    let app_inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        overlay::close_popover(&app_inner);
    });
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn set_popover_focusable(app: AppHandle, focusable: bool) {
    let app_inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        overlay::set_popover_focusable(&app_inner, focusable);
    });
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn get_popover_state(app: AppHandle) -> PopoverStatePayload {
    overlay::get_popover_state(&app)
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
    let next = store.update(&app, &patch);
    let app_inner = app.clone();
    let next_for_ui = next.clone();
    let _ = app.run_on_main_thread(move || {
        overlay::apply_settings(&app_inner, &next_for_ui);
    });
    next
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
fn install_update(app: AppHandle) -> UpdateStatus {
    updater::install_update(&app)
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn get_tray_state(app: AppHandle) -> TrayMenuState {
    tray::current_state(&app)
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn toggle_autostart(app: AppHandle) -> TrayMenuState {
    tray::toggle_autostart(&app)
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn toggle_pause(app: AppHandle) -> TrayMenuState {
    let next_paused = !app.state::<OverlayState>().is_paused();
    let app_inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        overlay::set_paused(&app_inner, next_paused);
        tray::refresh(&app_inner);
    });
    let mut state = tray::current_state(&app);
    state.paused = next_paused;
    state
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn hide_tray_menu(app: AppHandle) {
    let app_inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        tray::hide_popup(&app_inner, false);
    });
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn set_tray_menu_size(app: AppHandle, logical_width: f64, logical_height: f64) {
    let app_inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        tray::set_popup_size(&app_inner, logical_width, logical_height);
    });
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn show_welcome_card(app: AppHandle, logical_width: f64, logical_height: f64) {
    let app_inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        welcome::show(&app_inner, logical_width, logical_height);
    });
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn close_welcome_card(app: AppHandle) {
    let app_inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        welcome::close(&app_inner);
    });
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn quit_app(app: AppHandle) {
    let app_inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        begin_shutdown(&app_inner);
        app_inner.exit(0);
    });
}

/// Stops background loops and removes the tray and overlay windows before the process exits.
pub(crate) fn begin_shutdown(app: &AppHandle) {
    app.state::<ShutdownCoordinator>().begin(app);
}

#[tauri::command]
fn open_accessibility_settings() -> Result<(), String> {
    contexthud_tracker::open_accessibility_settings()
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
    // Prevent a second instance from colliding on WebView2 user-data locks or tray state.
    let Some(_single_instance_guard) = acquire_single_instance(SINGLE_INSTANCE_MUTEX_NAME) else {
        return;
    };

    let show_welcome = welcome::has_just_installed_flag(
        std::env::args_os().map(|arg| arg.to_string_lossy().into_owned()),
    );

    let stop = Arc::new(AtomicBool::new(false));
    let stop_for_tracker = Arc::clone(&stop);
    let stop_for_updater = Arc::clone(&stop);
    let telemetry_wake = Arc::new(TelemetryWake::new());
    let wake_for_setup = Arc::clone(&telemetry_wake);
    let shutdown = ShutdownCoordinator {
        tracker_stop: Arc::clone(&stop),
        telemetry_wake: Arc::clone(&telemetry_wake),
        shutting_down: AtomicBool::new(false),
    };

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(OverlayState::default())
        .manage(SettingsStore::open_default())
        .manage(TrayState::default())
        .manage(UpdateStore::default())
        .manage(telemetry_wake)
        .manage(shutdown)
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let handle = app.handle().clone();
            overlay::prewarm(&handle)?;
            tray::setup(&handle)?;
            if show_welcome {
                welcome::spawn(&handle)?;
            }
            telemetry::spawn_loop(handle.clone(), wake_for_setup)?;
            updater::spawn_startup_check(handle.clone(), Arc::clone(&stop_for_updater));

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
            set_bar_height,
            set_bar_size,
            get_sub_dock_state,
            set_sub_dock_height,
            open_or_toggle_popover,
            commit_popover_layout,
            close_popover,
            release_popover_pin,
            set_popover_focusable,
            get_popover_state,
            get_settings,
            set_settings,
            set_overlay_paused,
            get_update_status,
            check_for_updates,
            install_update,
            get_tray_state,
            toggle_autostart,
            toggle_pause,
            hide_tray_menu,
            set_tray_menu_size,
            show_welcome_card,
            close_welcome_card,
            quit_app,
            open_accessibility_settings,
            copy_to_clipboard,
            open_external_url,
        ])
        .build(tauri::generate_context!())
        .expect("ContextHUD failed to build");

    app.run(move |app_handle, event| match event {
        // The updater closes every window before it launches the Windows installer. Without
        // this, the last window closing ends the process first and the installer never runs.
        RunEvent::ExitRequested {
            code: None, api, ..
        } if updater::is_handing_off_to_installer(app_handle) => api.prevent_exit(),
        RunEvent::Exit => begin_shutdown(app_handle),
        _ => {}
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
