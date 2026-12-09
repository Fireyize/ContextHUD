use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::thread;
use std::time::Duration;

use crate::{Tracker, model::ScreenRect, model::TrackingSnapshot};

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
) {
}

pub fn hide_overlay_window(_overlay_hwnd: u64) {}
