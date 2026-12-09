//! Cross-platform T3 Code window and composer tracking for `ContextHUD`.

pub mod geometry;
pub mod model;
pub mod parse;

#[cfg(not(windows))]
mod stub;
#[cfg(windows)]
mod windows;

use std::sync::{Arc, atomic::AtomicBool};

pub use model::{ScreenRect, TrackedComposer, TrackedWindow, TrackingSnapshot};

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

/// Places an overlay window at `rect` (physical screen pixels) and z-orders it directly
/// above `target_hwnd` without stealing keyboard focus.
pub fn sync_overlay_window(
    overlay_hwnd: u64,
    target_hwnd: u64,
    rect: ScreenRect,
    all_overlay_hwnds: &[u64],
) {
    #[cfg(windows)]
    windows::sync_overlay_window(overlay_hwnd, target_hwnd, rect, all_overlay_hwnds);
    #[cfg(not(windows))]
    stub::sync_overlay_window(overlay_hwnd, target_hwnd, rect, all_overlay_hwnds);
}

/// Detaches any target window ownership and hides the overlay window.
pub fn hide_overlay_window(overlay_hwnd: u64) {
    #[cfg(windows)]
    windows::hide_overlay_window(overlay_hwnd);
    #[cfg(not(windows))]
    stub::hide_overlay_window(overlay_hwnd);
}
