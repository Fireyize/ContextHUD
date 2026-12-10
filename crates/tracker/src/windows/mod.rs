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
    SingleInstanceGuard, acquire_single_instance, configure_overlay_window,
    configure_tray_popup_window, cursor_screen_pos, foreground_window_id, hide_overlay_window,
    monitor_work_area_and_dpi, read_pointer_and_escape_state, set_overlay_focusable,
    show_tray_popup_window, sync_overlay_window, wake_tracker_thread,
};

const MIN_UIA_REFRESH_INTERVAL: Duration = Duration::from_millis(60);
const WAKE_RETRY_INTERVAL: Duration = Duration::from_millis(2_000);
const FOREGROUND_POLL_MS: u32 = 350;
const BACKGROUND_POLL_MS: u32 = 800;
const HIDDEN_POLL_MS: u32 = 600;
const ABSENT_POLL_MS: u32 = 1_200;

/// Windows UIA3 + `SetWinEventHook` implementation of [`Tracker`].
pub struct WindowsTracker {
    tracked_hwnd: Option<u64>,
    tracked_pid: Option<u32>,
    woken_hwnd: Option<u64>,
    last_wake: Option<Instant>,
    last_uia_refresh: Option<Instant>,
    last_window_rect: Option<ScreenRect>,
    last_snapshot: TrackingSnapshot,
}

impl Default for WindowsTracker {
    fn default() -> Self {
        Self::new()
    }
}

impl WindowsTracker {
    #[must_use]
    pub fn new() -> Self {
        Self {
            tracked_hwnd: None,
            tracked_pid: None,
            woken_hwnd: None,
            last_wake: None,
            last_uia_refresh: None,
            last_window_rect: None,
            last_snapshot: TrackingSnapshot::hidden(),
        }
    }

    fn resolve_window(&mut self, rescan: bool) -> Option<ffi::RawWindow> {
        if !rescan
            && let Some(hwnd) = self.tracked_hwnd
            && let Some(raw) = ffi::read_window_state(hwnd)
        {
            return Some(raw);
        }
        let found = ffi::find_t3_window();
        self.tracked_hwnd = found.as_ref().map(|w| w.hwnd);
        self.tracked_pid = found.as_ref().map(|w| w.pid);
        if found.is_none() {
            self.woken_hwnd = None;
            self.last_window_rect = None;
        }
        found
    }

    fn maybe_wake(&mut self, hwnd: u64, had_composers: bool) {
        let now = Instant::now();
        let needs_initial_wake = self.woken_hwnd != Some(hwnd);
        let needs_retry_wake = !had_composers
            && self
                .last_wake
                .is_none_or(|prev| now.duration_since(prev) >= WAKE_RETRY_INTERVAL);
        if needs_initial_wake || needs_retry_wake {
            ffi::wake_chromium_accessibility(hwnd);
            self.woken_hwnd = Some(hwnd);
            self.last_wake = Some(now);
        }
    }

    fn query_full(&mut self, uia: Option<&ffi::UiaClient>, rescan: bool) -> TrackingSnapshot {
        let Some(raw_win) = self.resolve_window(rescan) else {
            return TrackingSnapshot::hidden();
        };

        let window = TrackedWindow {
            window_id: raw_win.hwnd,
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

        let had_composers = !self.last_snapshot.composers.is_empty();
        self.maybe_wake(window.window_id, had_composers);

        let mut composers: Vec<TrackedComposer> = uia
            .map_or_default(|client| {
                client.query_composers(window.window_id, window.rect, &window.title)
            })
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
        self.last_uia_refresh = Some(Instant::now());
        self.last_window_rect = Some(window.rect);

        TrackingSnapshot {
            window: Some(window),
            composers,
        }
    }

    fn fast_window_step(&mut self, uia: Option<&ffi::UiaClient>, events: u32) -> TrackingSnapshot {
        let rescan = (events & ffi::EVENT_FLAG_ZORDER) != 0;
        let Some(raw_win) = self.resolve_window(rescan) else {
            return TrackingSnapshot::hidden();
        };
        if !raw_win.visible {
            self.last_window_rect = None;
            return TrackingSnapshot {
                window: Some(TrackedWindow {
                    window_id: raw_win.hwnd,
                    title: raw_win.title,
                    rect: raw_win.rect,
                    visible: false,
                    foreground: raw_win.foreground,
                }),
                composers: Vec::new(),
            };
        }

        // Fast drag path: translate cached composers immediately when only window position changed.
        let pure_move = self.last_window_rect.is_some_and(|prev| {
            prev.width == raw_win.rect.width
                && prev.height == raw_win.rect.height
                && (prev.x != raw_win.rect.x || prev.y != raw_win.rect.y)
        });
        let uia_requested = (events & ffi::EVENT_FLAG_UIA) != 0;
        let uia_due = self
            .last_uia_refresh
            .is_none_or(|t| t.elapsed() >= MIN_UIA_REFRESH_INTERVAL);

        if pure_move && !self.last_snapshot.composers.is_empty() && !(uia_requested && uia_due) {
            let prev_rect = self.last_window_rect.unwrap_or(raw_win.rect);
            let dx = raw_win.rect.x.saturating_sub(prev_rect.x);
            let dy = raw_win.rect.y.saturating_sub(prev_rect.y);
            let mut composers = self.last_snapshot.composers.clone();
            translate_composers(&mut composers, dx, dy);
            for composer in &mut composers {
                let cx = composer
                    .card_rect
                    .x
                    .saturating_add(composer.card_rect.width / 2);
                let cy = composer
                    .card_rect
                    .y
                    .saturating_add(composer.card_rect.height / 2);
                composer.dpi_scale = ffi::monitor_dpi_scale_for_point(cx, cy, raw_win.hwnd);
            }
            self.last_window_rect = Some(raw_win.rect);
            return TrackingSnapshot {
                window: Some(TrackedWindow {
                    window_id: raw_win.hwnd,
                    title: raw_win.title,
                    rect: raw_win.rect,
                    visible: true,
                    foreground: raw_win.foreground,
                }),
                composers,
            };
        }

        // Re-query UIA when due (or immediately after startup/unminimize), keeping steady-state
        // main-menu typing throttled to MIN_UIA_REFRESH_INTERVAL.
        if uia_due || self.last_window_rect.is_none() {
            return self.query_full(uia, false);
        }

        TrackingSnapshot {
            window: Some(TrackedWindow {
                window_id: raw_win.hwnd,
                title: raw_win.title,
                rect: raw_win.rect,
                visible: true,
                foreground: raw_win.foreground,
            }),
            composers: self.last_snapshot.composers.clone(),
        }
    }

    fn next_poll_timeout_ms(&self) -> u32 {
        match &self.last_snapshot.window {
            None => ABSENT_POLL_MS,
            Some(window) if !window.visible => HIDDEN_POLL_MS,
            Some(window) if window.foreground => FOREGROUND_POLL_MS,
            Some(_) => BACKGROUND_POLL_MS,
        }
    }
}

impl Tracker for WindowsTracker {
    fn snapshot(&mut self) -> TrackingSnapshot {
        let _com = ffi::ComGuard::init_mta();
        let uia = ffi::UiaClient::new();
        let next = self.query_full(uia.as_ref(), true);
        self.last_snapshot = next.clone();
        next
    }

    fn run(
        &mut self,
        stop: Arc<AtomicBool>,
        mut on_update: Box<dyn FnMut(TrackingSnapshot) + Send>,
    ) {
        let _com = ffi::ComGuard::init_mta();
        let uia = ffi::UiaClient::new();
        let mut watcher = ffi::WinEventWatcher::new();

        let initial = self.query_full(uia.as_ref(), true);
        watcher.sync_target_pid(self.tracked_pid);
        self.last_snapshot = initial.clone();
        on_update(initial);

        while !stop.load(Ordering::Relaxed) {
            let timeout = self.next_poll_timeout_ms();
            let events = watcher.wait_and_drain(timeout);
            if stop.load(Ordering::Relaxed) {
                break;
            }

            let next = if events == 0 {
                // Periodic heartbeat catches CSS/layout transitions or T3 launch/exit.
                self.query_full(uia.as_ref(), true)
            } else {
                self.fast_window_step(uia.as_ref(), events)
            };

            watcher.sync_target_pid(self.tracked_pid);

            let force_zorder_resync = (events & ffi::EVENT_FLAG_ZORDER) != 0 && next.is_visible();
            if force_zorder_resync || !snapshots_equivalent(&self.last_snapshot, &next) {
                self.last_snapshot = next.clone();
                on_update(next);
            }
        }
    }
}
