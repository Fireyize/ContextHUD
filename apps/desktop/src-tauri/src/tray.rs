use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use contexthud_tracker::{
    ScreenRect, accessibility_trusted, configure_tray_popup_window, cursor_screen_pos,
    geometry::tray_popup_rect, hide_overlay_window, monitor_work_area_and_dpi,
    read_pointer_and_escape_state, show_tray_popup_window,
};
use tauri::{
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry,
    image::Image,
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_autostart::ManagerExt;

use crate::contract::{CONTEXTHUD_VERSION, EVENT_TRAY_STATE, TrayMenuState, UpdateStatus};
use crate::overlay::{self, OverlayState};
use crate::updater::UpdateStore;
use crate::welcome::WELCOME_LABEL;

const TRAY_ID: &str = "contexthud-tray";
pub const TRAY_MENU_LABEL: &str = "tray-menu";

const DEFAULT_POPUP_WIDTH: f64 = 256.0;
const DEFAULT_POPUP_HEIGHT: f64 = 248.0;
const MIN_POPUP_WIDTH: f64 = 220.0;
const MAX_POPUP_WIDTH: f64 = 320.0;
const MIN_POPUP_HEIGHT: f64 = 160.0;
const MAX_POPUP_HEIGHT: f64 = 420.0;
const POPUP_MARGIN_LOGICAL: f64 = 8.0;
const POPUP_DISMISS_POLL_INTERVAL: Duration = Duration::from_millis(25);
const DISMISS_TOGGLE_DEBOUNCE: Duration = Duration::from_millis(250);

const TRAY_ICON_BYTES: &[u8] = include_bytes!("../icons/tray.png");
const TRAY_PAUSED_ICON_BYTES: &[u8] = include_bytes!("../icons/tray-paused.png");
const TRAY_UPDATE_ICON_BYTES: &[u8] = include_bytes!("../icons/tray-update.png");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TrayIconVariant {
    Normal,
    Paused,
    Update,
}

impl TrayIconVariant {
    const fn select(paused: bool, has_update: bool) -> Self {
        if paused {
            Self::Paused
        } else if has_update {
            Self::Update
        } else {
            Self::Normal
        }
    }

    const fn bytes(self) -> &'static [u8] {
        match self {
            Self::Normal => TRAY_ICON_BYTES,
            Self::Paused => TRAY_PAUSED_ICON_BYTES,
            Self::Update => TRAY_UPDATE_ICON_BYTES,
        }
    }
}

struct TrayHandles {
    tray: TrayIcon<Wry>,
    icon_variant: TrayIconVariant,
    popup_hwnd: u64,
    popup_visible: bool,
    popup_rect: ScreenRect,
    popup_width: f64,
    popup_height: f64,
    last_anchor: Option<(i32, i32)>,
    last_dismiss_hide: Option<Instant>,
    dismiss_stop: Option<Arc<AtomicBool>>,
}

/// Managed tray state holding the `TrayIcon` handle and custom dark popup window metadata.
#[derive(Default)]
pub struct TrayState {
    handles: Mutex<Option<TrayHandles>>,
}

/// Initializes the system tray icon and prewarms the custom dark tray popup window
/// without opening any first-run modal.
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let popup_hwnd = spawn_tray_popup_window(app)?;

    let normal_icon = Image::from_bytes(TRAY_ICON_BYTES)?;
    let tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(normal_icon)
        .tooltip("ContextHUD")
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray_icon, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left | MouseButton::Right,
                button_state: MouseButtonState::Up,
                position,
                ..
            } = event
            {
                let app_handle = tray_icon.app_handle().clone();
                let app_inner = app_handle.clone();
                #[allow(clippy::cast_possible_truncation)]
                let click_pos = (position.x.round() as i32, position.y.round() as i32);
                let _ = app_handle.run_on_main_thread(move || {
                    toggle_popup(&app_inner, click_pos);
                });
            }
        })
        .build(app)?;

    let tray_state = app.state::<TrayState>();
    let mut guard = tray_state
        .handles
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    *guard = Some(TrayHandles {
        tray,
        icon_variant: TrayIconVariant::Normal,
        popup_hwnd,
        popup_visible: false,
        popup_rect: ScreenRect::default(),
        popup_width: DEFAULT_POPUP_WIDTH,
        popup_height: DEFAULT_POPUP_HEIGHT,
        last_anchor: None,
        last_dismiss_hide: None,
        dismiss_stop: None,
    });
    drop(guard);

    refresh(app);
    Ok(())
}

/// Builds the current [`TrayMenuState`] snapshot for the custom tray popup UI.
#[must_use]
pub fn current_state(app: &AppHandle) -> TrayMenuState {
    let overlay_state = app.state::<OverlayState>();
    let update_status = app.state::<UpdateStore>().get();
    let autostart_enabled = app.autolaunch().is_enabled().unwrap_or(false);
    TrayMenuState {
        attached: overlay_state.is_attached(),
        paused: overlay_state.is_paused(),
        autostart_enabled,
        accessibility_trusted: accessibility_trusted(),
        version: CONTEXTHUD_VERSION.to_string(),
        update_status,
    }
}

/// Synchronizes tray icon variant (normal / grey paused / update badge), tooltip,
/// and live state broadcast to the custom tray popup window.
pub fn refresh(app: &AppHandle) {
    let state = current_state(app);
    let desired_variant =
        TrayIconVariant::select(state.paused, state.update_status.has_pending_update());
    let tooltip_text = format_tooltip(
        state.attached,
        state.paused,
        state.accessibility_trusted,
        &state.update_status,
    );

    let tray_state = app.state::<TrayState>();
    let mut guard = tray_state
        .handles
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(handles) = guard.as_mut() {
        let _ = handles.tray.set_tooltip(Some(tooltip_text));
        if handles.icon_variant != desired_variant
            && let Ok(icon) = Image::from_bytes(desired_variant.bytes())
        {
            let _ = handles.tray.set_icon(Some(icon));
            handles.icon_variant = desired_variant;
        }
    }
    drop(guard);

    if app.get_webview_window(TRAY_MENU_LABEL).is_some() {
        let _ = app.emit_to(TRAY_MENU_LABEL, EVENT_TRAY_STATE, &state);
    }
    if app.get_webview_window(WELCOME_LABEL).is_some() {
        let _ = app.emit_to(WELCOME_LABEL, EVENT_TRAY_STATE, &state);
    }
}

/// Toggles launch-at-startup in place without closing the tray popup window.
pub fn toggle_autostart(app: &AppHandle) -> TrayMenuState {
    let launcher = app.autolaunch();
    let currently_enabled = launcher.is_enabled().unwrap_or(false);
    let _ = if currently_enabled {
        launcher.disable()
    } else {
        launcher.enable()
    };
    refresh(app);
    current_state(app)
}

/// Updates the measured logical dimensions of the custom tray popup and re-clamps it if visible.
pub fn set_popup_size(app: &AppHandle, logical_width: f64, logical_height: f64) {
    if !logical_width.is_finite() || !logical_height.is_finite() {
        return;
    }
    let width = logical_width.clamp(MIN_POPUP_WIDTH, MAX_POPUP_WIDTH);
    let height = logical_height.clamp(MIN_POPUP_HEIGHT, MAX_POPUP_HEIGHT);

    let tray_state = app.state::<TrayState>();
    let mut guard = tray_state
        .handles
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(handles) = guard.as_mut() else {
        return;
    };
    let changed =
        (handles.popup_width - width).abs() >= 0.5 || (handles.popup_height - height).abs() >= 0.5;
    handles.popup_width = width;
    handles.popup_height = height;

    let reposition = if changed && handles.popup_visible {
        let anchor = handles
            .last_anchor
            .or_else(cursor_screen_pos)
            .unwrap_or((0, 0));
        let (work_area, dpi) = monitor_work_area_and_dpi(anchor.0, anchor.1);
        let rect = tray_popup_rect(
            anchor.0,
            anchor.1,
            work_area,
            dpi,
            handles.popup_width,
            handles.popup_height,
            POPUP_MARGIN_LOGICAL,
        );
        handles.popup_rect = rect;
        Some((handles.popup_hwnd, rect))
    } else {
        None
    };
    drop(guard);

    if let Some((hwnd, rect)) = reposition
        && hwnd != 0
    {
        show_tray_popup_window(hwnd, rect);
    }
}

/// Hides the custom tray popup window and stops its outside-click/Escape dismiss watcher.
pub fn hide_popup(app: &AppHandle, record_debounce: bool) {
    let tray_state = app.state::<TrayState>();
    let mut guard = tray_state
        .handles
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(handles) = guard.as_mut() else {
        return;
    };
    let stop = handles.dismiss_stop.take();
    if !handles.popup_visible {
        drop(guard);
        if let Some(flag) = stop {
            flag.store(true, Ordering::Release);
        }
        return;
    }
    handles.popup_visible = false;
    handles.popup_rect = ScreenRect::default();
    if record_debounce {
        handles.last_dismiss_hide = Some(Instant::now());
    }
    let hwnd = handles.popup_hwnd;
    drop(guard);

    if let Some(flag) = stop {
        flag.store(true, Ordering::Release);
    }
    if hwnd != 0 {
        hide_overlay_window(hwnd);
    } else if let Some(webview) = app.get_webview_window(TRAY_MENU_LABEL) {
        let _ = webview.hide();
    }
}

/// Explicitly hides and destroys the tray popup window and drops the `TrayIcon` handle
/// so Windows removes the notification icon immediately with no ghost icon on quit/restart.
pub fn teardown(app: &AppHandle) {
    let tray_state = app.state::<TrayState>();
    let taken = tray_state
        .handles
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .take();
    if let Some(handles) = taken {
        if let Some(flag) = handles.dismiss_stop {
            flag.store(true, Ordering::Release);
        }
        if handles.popup_hwnd != 0 {
            hide_overlay_window(handles.popup_hwnd);
        }
        drop(handles.tray);
    }
    if let Some(webview) = app.get_webview_window(TRAY_MENU_LABEL) {
        let _ = webview.hide();
        let _ = webview.close();
    }
}

fn toggle_popup(app: &AppHandle, click_pos: (i32, i32)) {
    // Close any open HUD popover so only one popup surface is active at a time.
    overlay::close_popover(app);

    let state = current_state(app);
    let tray_state = app.state::<TrayState>();
    let mut guard = tray_state
        .handles
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(handles) = guard.as_mut() else {
        return;
    };

    if handles.popup_visible {
        drop(guard);
        hide_popup(app, false);
        return;
    }

    // Ignore the tray click-up if clicking the tray icon just closed the popup on mouse-down.
    if handles
        .last_dismiss_hide
        .is_some_and(|t| t.elapsed() < DISMISS_TOGGLE_DEBOUNCE)
    {
        handles.last_dismiss_hide = None;
        return;
    }

    let anchor = cursor_screen_pos().unwrap_or(click_pos);
    let (work_area, dpi) = monitor_work_area_and_dpi(anchor.0, anchor.1);
    let rect = tray_popup_rect(
        anchor.0,
        anchor.1,
        work_area,
        dpi,
        handles.popup_width,
        handles.popup_height,
        POPUP_MARGIN_LOGICAL,
    );
    handles.last_anchor = Some(anchor);
    handles.popup_visible = true;
    handles.popup_rect = rect;
    let hwnd = handles.popup_hwnd;
    drop(guard);

    if app.get_webview_window(TRAY_MENU_LABEL).is_some() {
        let _ = app.emit_to(TRAY_MENU_LABEL, EVENT_TRAY_STATE, &state);
    }
    if app.get_webview_window(WELCOME_LABEL).is_some() {
        let _ = app.emit_to(WELCOME_LABEL, EVENT_TRAY_STATE, &state);
    }

    if hwnd != 0 {
        show_tray_popup_window(hwnd, rect);
    } else if let Some(webview) = app.get_webview_window(TRAY_MENU_LABEL) {
        let _ = webview.show();
    }

    start_popup_dismiss_watcher(app);
}

fn start_popup_dismiss_watcher(app: &AppHandle) {
    let stop = Arc::new(AtomicBool::new(false));
    {
        let tray_state = app.state::<TrayState>();
        let mut guard = tray_state
            .handles
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let Some(handles) = guard.as_mut() else {
            return;
        };
        if !handles.popup_visible {
            return;
        }
        if let Some(prev) = handles.dismiss_stop.replace(Arc::clone(&stop)) {
            prev.store(true, Ordering::Release);
        }
    }

    let app_handle = app.clone();
    let _ = thread::Builder::new()
        .name("contexthud-tray-dismiss".into())
        .spawn(move || {
            let initial = read_pointer_and_escape_state();
            let mut was_mouse_down = initial.any_mouse_down;
            let mut was_escape_down = initial.escape_down;

            while !stop.load(Ordering::Acquire) {
                thread::sleep(POPUP_DISMISS_POLL_INTERVAL);
                if stop.load(Ordering::Acquire) {
                    break;
                }

                let current = read_pointer_and_escape_state();
                let escape_pressed = !was_escape_down && current.escape_down;
                let mouse_pressed = !was_mouse_down && current.any_mouse_down;
                was_mouse_down = current.any_mouse_down;
                was_escape_down = current.escape_down;

                if escape_pressed {
                    let app_inner = app_handle.clone();
                    let _ = app_handle.run_on_main_thread(move || {
                        hide_popup(&app_inner, false);
                    });
                    break;
                }

                if mouse_pressed && let Some((cx, cy)) = current.cursor {
                    let (visible, rect) = {
                        let tray_state = app_handle.state::<TrayState>();
                        let guard = tray_state
                            .handles
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        guard.as_ref().map_or((false, ScreenRect::default()), |h| {
                            (h.popup_visible, h.popup_rect)
                        })
                    };
                    if !visible {
                        break;
                    }
                    if !rect.contains_point(cx, cy) {
                        let app_inner = app_handle.clone();
                        let _ = app_handle.run_on_main_thread(move || {
                            hide_popup(&app_inner, true);
                        });
                        break;
                    }
                }
            }
        });
}

fn spawn_tray_popup_window(app: &AppHandle) -> tauri::Result<u64> {
    let url = WebviewUrl::App("index.html?view=tray-menu".into());
    let webview = WebviewWindowBuilder::new(app, TRAY_MENU_LABEL, url)
        .title("ContextHUD Tray Menu")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .focusable(false)
        .accept_first_mouse(true)
        .resizable(false)
        .always_on_top(true)
        .visible(false)
        .inner_size(DEFAULT_POPUP_WIDTH, DEFAULT_POPUP_HEIGHT)
        .build()?;

    let hwnd = extract_hwnd(&webview);
    if hwnd != 0 {
        configure_tray_popup_window(hwnd);
    }

    Ok(hwnd)
}

fn extract_hwnd(webview: &WebviewWindow) -> u64 {
    #[cfg(windows)]
    {
        webview.hwnd().map_or(0, |hwnd| hwnd.0 as usize as u64)
    }
    #[cfg(target_os = "macos")]
    {
        webview.ns_window().map_or(0, |ptr| ptr as usize as u64)
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let _ = webview;
        0
    }
}

fn format_tooltip(
    attached: bool,
    paused: bool,
    accessibility_trusted: bool,
    update: &UpdateStatus,
) -> &'static str {
    if update.phase == "checking" {
        "ContextHUD - Checking for updates…"
    } else if update.is_installing() {
        "ContextHUD - Updating…"
    } else if paused {
        "ContextHUD - Paused"
    } else if !accessibility_trusted {
        "ContextHUD - Accessibility Needed"
    } else if update.has_pending_update() {
        "ContextHUD - Update Available"
    } else if attached {
        "ContextHUD - Attached"
    } else {
        "ContextHUD - Sleeping"
    }
}

#[cfg(test)]
mod tests {
    use super::{TrayIconVariant, format_tooltip};
    use crate::contract::UpdateStatus;

    #[test]
    fn selects_grey_paused_icon_when_paused_and_restores_normal_or_update() {
        assert_eq!(
            TrayIconVariant::select(false, false),
            TrayIconVariant::Normal
        );
        assert_eq!(
            TrayIconVariant::select(true, false),
            TrayIconVariant::Paused
        );
        assert_eq!(TrayIconVariant::select(true, true), TrayIconVariant::Paused);
        assert_eq!(
            TrayIconVariant::select(false, true),
            TrayIconVariant::Update
        );
    }

    #[test]
    fn formats_clean_tray_tooltips_including_checking_state() {
        let idle = UpdateStatus::idle();
        let checking = UpdateStatus {
            phase: "checking".to_string(),
            ..UpdateStatus::idle()
        };
        let available = UpdateStatus {
            phase: "available".to_string(),
            latest_version: Some("0.3.1".to_string()),
            ..UpdateStatus::idle()
        };
        assert_eq!(
            format_tooltip(true, false, true, &idle),
            "ContextHUD - Attached"
        );
        assert_eq!(
            format_tooltip(false, false, true, &idle),
            "ContextHUD - Sleeping"
        );
        assert_eq!(
            format_tooltip(true, true, true, &idle),
            "ContextHUD - Paused"
        );
        assert_eq!(
            format_tooltip(false, false, false, &idle),
            "ContextHUD - Accessibility Needed"
        );
        assert_eq!(
            format_tooltip(true, false, true, &checking),
            "ContextHUD - Checking for updates…"
        );
        assert_eq!(
            format_tooltip(true, false, true, &available),
            "ContextHUD - Update Available"
        );
        assert_eq!(
            format_tooltip(true, true, true, &available),
            "ContextHUD - Paused"
        );
    }
}
