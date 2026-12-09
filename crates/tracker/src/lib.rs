//! Cross-platform T3 Code window and composer tracking for `ContextHUD`.

pub mod geometry;
pub mod model;
pub mod parse;

#[cfg(not(windows))]
mod stub;
#[cfg(windows)]
mod windows;

use std::sync::{Arc, atomic::AtomicBool};

pub use model::{
    PointerAndEscapeState, ScreenRect, TrackedComposer, TrackedWindow, TrackingSnapshot,
};

#[cfg(not(windows))]
pub use stub::SingleInstanceGuard;
#[cfg(windows)]
pub use windows::SingleInstanceGuard;

/// OS-agnostic interface for tracking T3 Code's visible composer panes.
pub trait Tracker: Send {
    /// Captures a one-shot snapshot of T3 Code and its visible composers.
    fn snapshot(&mut self) -> TrackingSnapshot;

    /// Runs continuous event-driven tracking until `stop` is set, invoking `on_update`
    /// whenever window visibility, z-order, or composer geometry changes.
    fn run(&mut self, stop: Arc<AtomicBool>, on_update: Box<dyn FnMut(TrackingSnapshot) + Send>);
}

/// Constructs the platform's default passive accessibility tracker.
#[must_use]
pub fn default_tracker() -> Box<dyn Tracker> {
    #[cfg(windows)]
    {
        Box::new(windows::WindowsTracker::new())
    }
    #[cfg(not(windows))]
    {
        Box::new(stub::StubTracker::new())
    }
}

/// Applies non-activating, clickable, borderless overlay window styles.
pub fn configure_overlay_window(overlay_hwnd: u64) {
    #[cfg(windows)]
    windows::configure_overlay_window(overlay_hwnd);
    #[cfg(not(windows))]
    stub::configure_overlay_window(overlay_hwnd);
}

/// Temporarily toggles whether an overlay window accepts keyboard activation.
pub fn set_overlay_focusable(overlay_hwnd: u64, focusable: bool) {
    #[cfg(windows)]
    windows::set_overlay_focusable(overlay_hwnd, focusable);
    #[cfg(not(windows))]
    stub::set_overlay_focusable(overlay_hwnd, focusable);
}

/// Acquires the platform single-instance lock (`None` if another live instance owns it).
#[must_use]
pub fn acquire_single_instance(name: &str) -> Option<SingleInstanceGuard> {
    #[cfg(windows)]
    {
        windows::acquire_single_instance(name)
    }
    #[cfg(not(windows))]
    {
        stub::acquire_single_instance(name)
    }
}

/// Immediately wakes a sleeping tracker loop during shutdown.
pub fn wake_tracker_thread() {
    #[cfg(windows)]
    windows::wake_tracker_thread();
    #[cfg(not(windows))]
    stub::wake_tracker_thread();
}

/// Returns the native OS handle of the currently focused foreground window.
#[must_use]
pub fn foreground_window_id() -> u64 {
    #[cfg(windows)]
    {
        windows::foreground_window_id()
    }
    #[cfg(not(windows))]
    {
        stub::foreground_window_id()
    }
}

/// Returns the current physical screen cursor coordinates if available.
#[must_use]
pub fn cursor_screen_pos() -> Option<(i32, i32)> {
    #[cfg(windows)]
    {
        windows::cursor_screen_pos()
    }
    #[cfg(not(windows))]
    {
        stub::cursor_screen_pos()
    }
}

/// Returns the usable monitor work area and effective DPI scale for `(x, y)`.
#[must_use]
pub fn monitor_work_area_and_dpi(x: i32, y: i32) -> (ScreenRect, f64) {
    #[cfg(windows)]
    {
        windows::monitor_work_area_and_dpi(x, y)
    }
    #[cfg(not(windows))]
    {
        stub::monitor_work_area_and_dpi(x, y)
    }
}

/// Reads instantaneous mouse/Escape press state and cursor position while a popover is open.
#[must_use]
pub fn read_pointer_and_escape_state() -> PointerAndEscapeState {
    #[cfg(windows)]
    {
        windows::read_pointer_and_escape_state()
    }
    #[cfg(not(windows))]
    {
        stub::read_pointer_and_escape_state()
    }
}

/// Configures a custom tray popup window as non-activating, skip-taskbar, and borderless.
pub fn configure_tray_popup_window(popup_hwnd: u64) {
    #[cfg(windows)]
    windows::configure_tray_popup_window(popup_hwnd);
    #[cfg(not(windows))]
    stub::configure_tray_popup_window(popup_hwnd);
}

/// Positions and shows the custom tray popup window above the taskbar without stealing focus.
pub fn show_tray_popup_window(popup_hwnd: u64, rect: ScreenRect) {
    #[cfg(windows)]
    windows::show_tray_popup_window(popup_hwnd, rect);
    #[cfg(not(windows))]
    stub::show_tray_popup_window(popup_hwnd, rect);
}

/// Places an overlay window at `rect` (physical screen pixels) and z-orders it relative to
/// `target_hwnd` without stealing keyboard focus or using cross-process `GWLP_HWNDPARENT`.
pub fn sync_overlay_window(
    overlay_hwnd: u64,
    target_hwnd: u64,
    rect: ScreenRect,
    all_overlay_hwnds: &[u64],
    promote_topmost: bool,
    raise_above_siblings: bool,
) {
    #[cfg(windows)]
    windows::sync_overlay_window(
        overlay_hwnd,
        target_hwnd,
        rect,
        all_overlay_hwnds,
        promote_topmost,
        raise_above_siblings,
    );
    #[cfg(not(windows))]
    stub::sync_overlay_window(
        overlay_hwnd,
        target_hwnd,
        rect,
        all_overlay_hwnds,
        promote_topmost,
        raise_above_siblings,
    );
}

/// Drops topmost status and hides the overlay window.
pub fn hide_overlay_window(overlay_hwnd: u64) {
    #[cfg(windows)]
    windows::hide_overlay_window(overlay_hwnd);
    #[cfg(not(windows))]
    stub::hide_overlay_window(overlay_hwnd);
}
