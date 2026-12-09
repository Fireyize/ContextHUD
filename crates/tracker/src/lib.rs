//! Cross-platform T3 Code window and composer tracking for `ContextHUD`.

pub mod geometry;
mod macos_helpers;
pub mod model;
pub mod parse;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(all(not(windows), not(target_os = "macos")))]
mod stub;
#[cfg(windows)]
mod windows;

use std::sync::{Arc, atomic::AtomicBool};

pub use model::{
    PointerAndEscapeState, ScreenRect, TrackedComposer, TrackedWindow, TrackingSnapshot,
};

#[cfg(target_os = "macos")]
pub use macos::SingleInstanceGuard;
#[cfg(all(not(windows), not(target_os = "macos")))]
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
    #[cfg(target_os = "macos")]
    {
        Box::new(macos::MacosTracker::new())
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        Box::new(stub::StubTracker::new())
    }
}

/// Returns `true` if OS accessibility tracking is permitted (always `true` on Windows/Linux;
/// reflects `AXIsProcessTrusted()` on macOS).
#[must_use]
pub fn accessibility_trusted() -> bool {
    #[cfg(target_os = "macos")]
    {
        macos::accessibility_trusted()
    }
    #[cfg(windows)]
    {
        true
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        stub::accessibility_trusted()
    }
}

/// Opens the platform's Accessibility permission settings pane (macOS System Settings ->
/// Privacy & Security -> Accessibility; no-op on Windows/Linux).
///
/// # Errors
/// Returns an error if launching the system settings app fails on macOS.
pub fn open_accessibility_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        macos::open_accessibility_settings()
    }
    #[cfg(windows)]
    {
        Ok(())
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        stub::open_accessibility_settings()
    }
}

/// Applies non-activating, clickable, borderless overlay window styles.
pub fn configure_overlay_window(overlay_hwnd: u64) {
    #[cfg(windows)]
    windows::configure_overlay_window(overlay_hwnd);
    #[cfg(target_os = "macos")]
    macos::configure_overlay_window(overlay_hwnd);
    #[cfg(all(not(windows), not(target_os = "macos")))]
    stub::configure_overlay_window(overlay_hwnd);
}

/// Temporarily toggles whether an overlay window accepts keyboard activation.
pub fn set_overlay_focusable(overlay_hwnd: u64, focusable: bool) {
    #[cfg(windows)]
    windows::set_overlay_focusable(overlay_hwnd, focusable);
    #[cfg(target_os = "macos")]
    macos::set_overlay_focusable(overlay_hwnd, focusable);
    #[cfg(all(not(windows), not(target_os = "macos")))]
    stub::set_overlay_focusable(overlay_hwnd, focusable);
}

/// Acquires the platform single-instance lock (`None` if another live instance owns it).
#[must_use]
pub fn acquire_single_instance(name: &str) -> Option<SingleInstanceGuard> {
    #[cfg(windows)]
    {
        windows::acquire_single_instance(name)
    }
    #[cfg(target_os = "macos")]
    {
        macos::acquire_single_instance(name)
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        stub::acquire_single_instance(name)
    }
}

/// Immediately wakes a sleeping tracker loop during shutdown.
pub fn wake_tracker_thread() {
    #[cfg(windows)]
    windows::wake_tracker_thread();
    #[cfg(target_os = "macos")]
    macos::wake_tracker_thread();
    #[cfg(all(not(windows), not(target_os = "macos")))]
    stub::wake_tracker_thread();
}

/// Returns the native OS handle of the currently focused foreground window.
#[must_use]
pub fn foreground_window_id() -> u64 {
    #[cfg(windows)]
    {
        windows::foreground_window_id()
    }
    #[cfg(target_os = "macos")]
    {
        macos::foreground_window_id()
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        stub::foreground_window_id()
    }
}

/// Returns the current screen cursor coordinates if available.
#[must_use]
pub fn cursor_screen_pos() -> Option<(i32, i32)> {
    #[cfg(windows)]
    {
        windows::cursor_screen_pos()
    }
    #[cfg(target_os = "macos")]
    {
        macos::cursor_screen_pos()
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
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
    #[cfg(target_os = "macos")]
    {
        macos::monitor_work_area_and_dpi(x, y)
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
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
    #[cfg(target_os = "macos")]
    {
        macos::read_pointer_and_escape_state()
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        stub::read_pointer_and_escape_state()
    }
}

/// Configures a custom tray popup window as non-activating, skip-taskbar, and borderless.
pub fn configure_tray_popup_window(popup_hwnd: u64) {
    #[cfg(windows)]
    windows::configure_tray_popup_window(popup_hwnd);
    #[cfg(target_os = "macos")]
    macos::configure_tray_popup_window(popup_hwnd);
    #[cfg(all(not(windows), not(target_os = "macos")))]
    stub::configure_tray_popup_window(popup_hwnd);
}

/// Positions and shows the custom tray popup window without stealing focus.
pub fn show_tray_popup_window(popup_hwnd: u64, rect: ScreenRect) {
    #[cfg(windows)]
    windows::show_tray_popup_window(popup_hwnd, rect);
    #[cfg(target_os = "macos")]
    macos::show_tray_popup_window(popup_hwnd, rect);
    #[cfg(all(not(windows), not(target_os = "macos")))]
    stub::show_tray_popup_window(popup_hwnd, rect);
}

/// Places an overlay window at `rect` and z-orders it relative to `target_hwnd` without
/// stealing keyboard focus.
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
    #[cfg(target_os = "macos")]
    macos::sync_overlay_window(
        overlay_hwnd,
        target_hwnd,
        rect,
        all_overlay_hwnds,
        promote_topmost,
        raise_above_siblings,
    );
    #[cfg(all(not(windows), not(target_os = "macos")))]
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
    #[cfg(target_os = "macos")]
    macos::hide_overlay_window(overlay_hwnd);
    #[cfg(all(not(windows), not(target_os = "macos")))]
    stub::hide_overlay_window(overlay_hwnd);
}
