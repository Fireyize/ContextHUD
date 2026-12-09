//! Standalone `ContextHUD` v0.3 desktop overlay shell.

mod overlay;

use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::thread;

use overlay::{OverlayState, PanePayload};
use tauri::{
    AppHandle, RunEvent, State,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
};

const TRAY_QUIT_ID: &str = "quit";

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn get_pane_state(state: State<'_, OverlayState>, pane_index: usize) -> Option<PanePayload> {
    state.pane_payload(pane_index)
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let quit = MenuItem::with_id(app, TRAY_QUIT_ID, "Quit ContextHUD", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&quit])?;
    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("ContextHUD v0.3 PoC")
        .on_menu_event(|app_handle, event| {
            if event.id() == TRAY_QUIT_ID {
                app_handle.exit(0);
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    let _tray = builder.build(app)?;
    Ok(())
}

/// Starts the `ContextHUD` standalone overlay app.
///
/// # Panics
/// Panics if Tauri fails to initialize the desktop runtime.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let stop = Arc::new(AtomicBool::new(false));
    let stop_for_tracker = Arc::clone(&stop);

    let app = tauri::Builder::default()
        .manage(OverlayState::default())
        .setup(move |app| {
            let handle = app.handle().clone();
            overlay::prewarm(&handle)?;
            setup_tray(&handle)?;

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
        .invoke_handler(tauri::generate_handler![get_pane_state])
        .build(tauri::generate_context!())
        .expect("ContextHUD failed to build");

    app.run(move |app_handle, event| {
        if let RunEvent::Exit = event {
            stop.store(true, Ordering::Relaxed);
            overlay::hide_all(app_handle);
        }
    });
}
