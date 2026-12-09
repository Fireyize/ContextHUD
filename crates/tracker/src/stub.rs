use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::thread;
use std::time::Duration;

use crate::{
    Tracker,
    model::{PointerAndEscapeState, ScreenRect, TrackingSnapshot},
};

/// Placeholder single-instance guard on non-Windows targets.
pub struct SingleInstanceGuard;

#[allow(clippy::unnecessary_wraps)]
pub fn acquire_single_instance(_name: &str) -> Option<SingleInstanceGuard> {
    Some(SingleInstanceGuard)
}

pub fn wake_tracker_thread() {}

pub fn foreground_window_id() -> u64 {
    0
}

pub fn cursor_screen_pos() -> Option<(i32, i32)> {
    None
}

pub fn monitor_work_area_and_dpi(_x: i32, _y: i32) -> (ScreenRect, f64) {
    (ScreenRect::default(), 1.0)
}

pub fn read_pointer_and_escape_state() -> PointerAndEscapeState {
    PointerAndEscapeState::default()
}

pub fn configure_tray_popup_window(_popup_hwnd: u64) {}

pub fn show_tray_popup_window(_popup_hwnd: u64, _rect: ScreenRect) {}

/// Placeholder tracker for non-Windows targets until macOS/Linux backends land in Phase 4.
#[derive(Debug, Default)]
pub struct StubTracker;

impl StubTracker {
    #[must_use]
    pub const fn new() -> Self {
        Self
    }
}

impl Tracker for StubTracker {
    fn snapshot(&mut self) -> TrackingSnapshot {
        TrackingSnapshot::hidden()
    }

    fn run(
        &mut self,
        stop: Arc<AtomicBool>,
        mut on_update: Box<dyn FnMut(TrackingSnapshot) + Send>,
    ) {
        on_update(TrackingSnapshot::hidden());
        while !stop.load(Ordering::Relaxed) {
            thread::sleep(Duration::from_millis(500));
        }
    }
}

pub fn configure_overlay_window(_overlay_hwnd: u64) {}

pub fn set_overlay_focusable(_overlay_hwnd: u64, _focusable: bool) {}

pub fn sync_overlay_window(
    _overlay_hwnd: u64,
    _target_hwnd: u64,
    _rect: ScreenRect,
    _all_overlay_hwnds: &[u64],
    _promote_topmost: bool,
    _raise_above_siblings: bool,
) {
}

pub fn hide_overlay_window(_overlay_hwnd: u64) {}

pub const fn accessibility_trusted() -> bool {
    true
}

#[allow(clippy::unnecessary_wraps)]
pub fn open_accessibility_settings() -> Result<(), String> {
    Ok(())
}
