mod ffi;

use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::time::{Duration, Instant};

use crate::Tracker;
use crate::geometry::{snapshots_equivalent, sort_and_index_composers, translate_composers};
use crate::model::{ScreenRect, TrackedComposer, TrackedWindow, TrackingSnapshot};
use crate::parse::parse_thread_title;

pub use ffi::{
    SingleInstanceGuard, accessibility_trusted, acquire_single_instance, configure_overlay_window,
    configure_tray_popup_window, cursor_screen_pos, foreground_window_id, hide_overlay_window,
    monitor_work_area_and_dpi, open_accessibility_settings, read_pointer_and_escape_state,
    set_overlay_focusable, show_tray_popup_window, sync_overlay_window, wake_tracker_thread,
};

const AX_REFRESH_INTERVAL: Duration = Duration::from_millis(200);
const RESCAN_INTERVAL: Duration = Duration::from_millis(1_000);
const WAKE_RETRY_INTERVAL: Duration = Duration::from_millis(2_000);
const FOREGROUND_DRAG_POLL: Duration = Duration::from_millis(33);
const FOREGROUND_IDLE_POLL: Duration = Duration::from_millis(350);
const BACKGROUND_POLL: Duration = Duration::from_millis(450);
const ABSENT_POLL: Duration = Duration::from_millis(1_200);

/// macOS `AXUIElement` + `CoreGraphics` implementation of [`Tracker`].
pub struct MacosTracker {
    tracked_window_id: Option<u64>,
    woken_pid: Option<u32>,
    last_wake: Option<Instant>,
    last_ax_refresh: Option<Instant>,
    last_rescan: Option<Instant>,
    last_window_rect: Option<ScreenRect>,
    last_snapshot: TrackingSnapshot,
}

impl Default for MacosTracker {
    fn default() -> Self {
        Self::new()
    }
}

impl MacosTracker {
    #[must_use]
    pub fn new() -> Self {
        Self {
            tracked_window_id: None,
            woken_pid: None,
            last_wake: None,
            last_ax_refresh: None,
            last_rescan: None,
            last_window_rect: None,
            last_snapshot: TrackingSnapshot::hidden(),
        }
    }

    fn resolve_window(&mut self, rescan: bool, ax_trusted: bool) -> Option<ffi::RawWindow> {
        if !rescan
            && let Some(win_id) = self.tracked_window_id
            && let Some(raw) = ffi::read_window_state(win_id, ax_trusted)
        {
            return Some(raw);
        }
        let found = ffi::find_t3_window(ax_trusted);
        self.last_rescan = Some(Instant::now());
        self.tracked_window_id = found.as_ref().map(|w| w.window_id);
        if found.is_none() {
            self.woken_pid = None;
            self.last_window_rect = None;
        }
        found
    }

    fn maybe_wake(&mut self, pid: u32, had_composers: bool) -> bool {
        let now = Instant::now();
        let needs_initial_wake = self.woken_pid != Some(pid);
        let needs_retry_wake = !had_composers
            && self
                .last_wake
                .is_none_or(|prev| now.duration_since(prev) >= WAKE_RETRY_INTERVAL);
        if needs_initial_wake || needs_retry_wake {
            ffi::wake_chromium_accessibility(pid);
            self.woken_pid = Some(pid);
            self.last_wake = Some(now);
            return true;
        }
        false
    }

    fn query_full(&mut self, rescan: bool) -> TrackingSnapshot {
        let mut ax_trusted = ffi::accessibility_trusted();
        let Some(raw_win) = self.resolve_window(rescan, ax_trusted) else {
            return TrackingSnapshot::hidden();
        };

        let mut window = TrackedWindow {
            window_id: raw_win.window_id,
            title: raw_win.title,
            rect: raw_win.rect,
            visible: raw_win.visible,
            foreground: raw_win.foreground,
        };
        if !window.visible {
            self.last_window_rect = None;
            return TrackingSnapshot {
                window: Some(window),
                composers: Vec::new(),
            };
        }

        if !ax_trusted {
            ax_trusted = ffi::check_or_prompt_accessibility_once();
        }
        if !ax_trusted {
            self.last_window_rect = Some(window.rect);
            return TrackingSnapshot {
                window: Some(window),
                composers: Vec::new(),
            };
        }

        let had_composers = !self.last_snapshot.composers.is_empty();
        let woke_now = self.maybe_wake(raw_win.pid, had_composers);

        let (ax_title, raw_composers) = ffi::query_composers(
            raw_win.pid,
            window.rect,
            &window.title,
            woke_now || !had_composers,
        );
        if let Some(title) = ax_title {
            window.title = title;
        }

        let mut composers: Vec<TrackedComposer> = raw_composers
            .into_iter()
            .map(|raw| TrackedComposer {
                pane_index: 0,
                window_id: window.window_id,
                thread_title: parse_thread_title(&raw.raw_name),
                raw_name: raw.raw_name,
                card_rect: raw.card_rect,
                input_rect: raw.input_rect,
                dpi_scale: raw.dpi_scale,
            })
            .collect();

        sort_and_index_composers(&mut composers);
        self.last_ax_refresh = Some(Instant::now());
        self.last_window_rect = Some(window.rect);

        TrackingSnapshot {
            window: Some(window),
            composers,
        }
    }

    fn step(&mut self) -> TrackingSnapshot {
        let rescan_due = self
            .last_rescan
            .is_none_or(|prev| prev.elapsed() >= RESCAN_INTERVAL);
        let ax_due = self
            .last_ax_refresh
            .is_none_or(|prev| prev.elapsed() >= AX_REFRESH_INTERVAL);

        if self.tracked_window_id.is_none() || self.last_snapshot.composers.is_empty() {
            return self.query_full(true);
        }

        let ax_trusted = ffi::accessibility_trusted();
        let Some(raw_win) = self.resolve_window(rescan_due, ax_trusted) else {
            return TrackingSnapshot::hidden();
        };
        if !raw_win.visible || !ax_trusted {
            return self.query_full(false);
        }

        let pure_move = self.last_window_rect.is_some_and(|prev| {
            prev.width == raw_win.rect.width
                && prev.height == raw_win.rect.height
                && (prev.x != raw_win.rect.x || prev.y != raw_win.rect.y)
        });
        let resized = self.last_window_rect.is_some_and(|prev| {
            prev.width != raw_win.rect.width || prev.height != raw_win.rect.height
        });

        if pure_move && !ax_due {
            let prev_rect = self.last_window_rect.unwrap_or(raw_win.rect);
            let dx = raw_win.rect.x.saturating_sub(prev_rect.x);
            let dy = raw_win.rect.y.saturating_sub(prev_rect.y);
            let mut composers = self.last_snapshot.composers.clone();
            translate_composers(&mut composers, dx, dy);
            self.last_window_rect = Some(raw_win.rect);
            let title = if raw_win.title.is_empty() {
                self.last_snapshot
                    .window
                    .as_ref()
                    .map_or_else(String::new, |w| w.title.clone())
            } else {
                raw_win.title
            };
            return TrackingSnapshot {
                window: Some(TrackedWindow {
                    window_id: raw_win.window_id,
                    title,
                    rect: raw_win.rect,
                    visible: true,
                    foreground: raw_win.foreground,
                }),
                composers,
            };
        }

        if resized || ax_due {
            return self.query_full(false);
        }

        let title = if raw_win.title.is_empty() {
            self.last_snapshot
                .window
                .as_ref()
                .map_or_else(String::new, |w| w.title.clone())
        } else {
            raw_win.title
        };
        TrackingSnapshot {
            window: Some(TrackedWindow {
                window_id: raw_win.window_id,
                title,
                rect: raw_win.rect,
                visible: true,
                foreground: raw_win.foreground,
            }),
            composers: self.last_snapshot.composers.clone(),
        }
    }

    fn next_poll_interval(&self) -> Duration {
        match &self.last_snapshot.window {
            None => ABSENT_POLL,
            Some(window) if !window.visible => ABSENT_POLL,
            Some(window) if window.foreground => {
                if self.last_snapshot.composers.is_empty() {
                    FOREGROUND_IDLE_POLL
                } else {
                    FOREGROUND_DRAG_POLL
                }
            }
            Some(_) => BACKGROUND_POLL,
        }
    }
}

impl Tracker for MacosTracker {
    fn snapshot(&mut self) -> TrackingSnapshot {
        let next = self.query_full(true);
        self.last_snapshot = next.clone();
        next
    }

    fn run(
        &mut self,
        stop: Arc<AtomicBool>,
        mut on_update: Box<dyn FnMut(TrackingSnapshot) + Send>,
    ) {
        let initial = self.query_full(true);
        self.last_snapshot = initial.clone();
        on_update(initial);

        while !stop.load(Ordering::Relaxed) {
            ffi::wait_or_wake(self.next_poll_interval());
            if stop.load(Ordering::Relaxed) {
                break;
            }

            let next = self.step();
            let fg_changed = self.last_snapshot.window.as_ref().map(|w| w.foreground)
                != next.window.as_ref().map(|w| w.foreground);
            if fg_changed || !snapshots_equivalent(&self.last_snapshot, &next) {
                self.last_snapshot = next.clone();
                on_update(next);
            }
        }
    }
}
