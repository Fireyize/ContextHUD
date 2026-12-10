use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use contexthud_telemetry::{ComposerMatchQuery, match_thread};
use contexthud_tracker::{
    ScreenRect, TrackingSnapshot, accessibility_trusted, configure_overlay_window,
    foreground_window_id,
    geometry::{
        CornerPosition, PopoverAlign, corner_pill_available_width_logical, corner_pill_rect,
        overlay_rect_above, popover_rect_above, popover_rect_below, subagent_side_dock_rect,
    },
    hide_overlay_window, read_pointer_and_escape_state, set_overlay_focusable, sync_overlay_window,
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::contract::{
    EVENT_PANE_UPDATE, EVENT_POPOVER_STATE, EVENT_SNAPSHOT_UPDATE, EVENT_SUB_DOCK_STATE,
    HudSettings, OverlayCorner, PanePayload, PopoverStatePayload, SnapshotUpdateEvent,
    SubDockStatePayload, ThreadSnapshot,
};
use crate::settings::SettingsStore;
use crate::telemetry::{TelemetryWake, TrackedPaneKey};
use crate::tray;

pub const POPOVER_LABEL: &str = "popover";
pub const SUB_DOCK_LABEL: &str = "sub-dock";

const DEFAULT_LOGICAL_BAR_HEIGHT: f64 = 40.0;
const MIN_LOGICAL_BAR_HEIGHT: f64 = 30.0;
const MAX_LOGICAL_BAR_HEIGHT: f64 = 96.0;
const LOGICAL_BAR_GAP: f64 = 6.0;

const DEFAULT_CORNER_PILL_WIDTH: f64 = 240.0;
const MIN_CORNER_PILL_WIDTH: f64 = 80.0;
const MAX_CORNER_PILL_WIDTH: f64 = 640.0;

const DEFAULT_SUB_DOCK_WIDTH: f64 = 224.0;
const DEFAULT_SUB_DOCK_HEIGHT: f64 = 44.0;
const MIN_SUB_DOCK_HEIGHT: f64 = 36.0;
const MAX_SUB_DOCK_HEIGHT: f64 = 360.0;

const DEFAULT_POPOVER_WIDTH: f64 = 348.0;
const MIN_POPOVER_WIDTH: f64 = 240.0;
const MAX_POPOVER_WIDTH: f64 = 420.0;
const MIN_POPOVER_HEIGHT: f64 = 96.0;
const MAX_POPOVER_HEIGHT: f64 = 520.0;
const LOGICAL_POPOVER_GAP: f64 = 8.0;

const MAX_OVERLAY_PANES: usize = 6;
const MAX_CACHED_THREADS: usize = 64;
const POPOVER_DISMISS_POLL_INTERVAL: Duration = Duration::from_millis(25);

#[derive(Debug, Clone)]
struct OverlaySlot {
    label: String,
    hwnd: u64,
    visible: bool,
    logical_width: f64,
    logical_height: f64,
    last_rect: ScreenRect,
}

#[derive(Debug, Clone)]
struct ActivePopover {
    open_id: u64,
    pane_index: usize,
    mode: String,
    trigger: Option<String>,
    align: String,
    click_ratio: f64,
    logical_width: f64,
    logical_height: f64,
    ready_to_show: bool,
    pinned_rect: Option<ScreenRect>,
}

#[derive(Default)]
struct PopoverSlot {
    hwnd: u64,
    visible: bool,
    active: Option<ActivePopover>,
    last_rect: ScreenRect,
    next_open_id: u64,
    dismiss_stop: Option<Arc<AtomicBool>>,
}

struct SubDockSlot {
    hwnd: u64,
    visible: bool,
    pane_index: Option<usize>,
    logical_height: f64,
    max_logical_height: f64,
    last_rect: ScreenRect,
    last_payload: SubDockStatePayload,
}

impl Default for SubDockSlot {
    fn default() -> Self {
        Self {
            hwnd: 0,
            visible: false,
            pane_index: None,
            logical_height: DEFAULT_SUB_DOCK_HEIGHT,
            max_logical_height: MAX_SUB_DOCK_HEIGHT,
            last_rect: ScreenRect::default(),
            last_payload: SubDockStatePayload::hidden(),
        }
    }
}

/// Shared overlay window pool, standalone popover/sub-dock windows, telemetry cache, and latest pane state.
#[derive(Default)]
pub struct OverlayState {
    slots: Mutex<Vec<OverlaySlot>>,
    popover: Mutex<PopoverSlot>,
    sub_dock: Mutex<SubDockSlot>,
    payloads: Mutex<HashMap<usize, PanePayload>>,
    telemetry: Mutex<HashMap<usize, ThreadSnapshot>>,
    cached_threads: Mutex<HashMap<String, ThreadSnapshot>>,
    last_tracking: Mutex<TrackingSnapshot>,
    last_corner: Mutex<OverlayCorner>,
    paused: AtomicBool,
    attached: AtomicBool,
    last_t3_foreground: AtomicBool,
    last_ax_trusted: AtomicBool,
}

impl OverlayState {
    #[must_use]
    pub fn pane_payload(&self, pane_index: usize) -> Option<PanePayload> {
        self.payloads
            .lock()
            .ok()
            .and_then(|map| map.get(&pane_index).cloned())
    }

    #[must_use]
    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::Relaxed)
    }

    #[must_use]
    pub fn is_attached(&self) -> bool {
        self.attached.load(Ordering::Relaxed)
    }
}

/// Pre-creates hidden `overlay-0`, `popover`, and `sub-dock` windows on startup so `WebView2`
/// is warm and the app stays alive even when T3 Code is closed or minimized.
pub fn prewarm(app: &AppHandle) -> tauri::Result<()> {
    let state = app.state::<OverlayState>();
    let initial_corner = app.state::<SettingsStore>().get().corner;
    *state
        .last_corner
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = initial_corner;

    let needs_slot = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .is_empty();
    if needs_slot {
        let slot = spawn_overlay_slot(app, 0)?;
        state
            .slots
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(slot);
    }

    let needs_popover = state
        .popover
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .hwnd
        == 0
        && app.get_webview_window(POPOVER_LABEL).is_none();
    if needs_popover {
        let hwnd = spawn_popover_window(app)?;
        state
            .popover
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .hwnd = hwnd;
    }

    let needs_sub_dock = state
        .sub_dock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .hwnd
        == 0
        && app.get_webview_window(SUB_DOCK_LABEL).is_none();
    if needs_sub_dock {
        let hwnd = spawn_sub_dock_window(app)?;
        state
            .sub_dock
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .hwnd = hwnd;
    }

    Ok(())
}

/// Immediately applies updated layout settings (corner position, side dock visibility) to all
/// active overlay windows without restarting.
pub fn apply_settings(app: &AppHandle, next: &HudSettings) {
    let state = app.state::<OverlayState>();
    let corner_changed = {
        let mut prev = state
            .last_corner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let changed = *prev != next.corner;
        *prev = next.corner;
        changed
    };

    if corner_changed {
        let mut popover = state
            .popover
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let last_rect = popover.last_rect;
        if popover.visible
            && last_rect.is_valid()
            && let Some(active) = popover.active.as_mut()
            && active.mode == "settings"
            && active.pinned_rect.is_none()
        {
            active.pinned_rect = Some(last_rect);
        }
    }

    let latest = state
        .last_tracking
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    apply_snapshot(app, &latest);

    // Refresh popover metadata (inline subagent visibility, maxHeight, originCss) if open.
    let active_clone = state
        .popover
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .active
        .clone();
    if let Some(active) = active_clone
        && active.pinned_rect.is_none()
    {
        let bar_rect = state
            .slots
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(active.pane_index)
            .map_or_default(|slot| slot.last_rect);
        let side_dock_active = is_side_dock_active_for_pane(&state, active.pane_index);
        let pane = state.pane_payload(active.pane_index);
        let payload =
            build_popover_payload(&active, &latest, next, bar_rect, side_dock_active, pane);
        broadcast_popover_state(app, &payload);
    }
}

/// Releases the temporary settings-panel pin after a position preview so the popover smoothly
/// re-anchors to the newly selected bar or corner pill.
pub fn release_popover_pin(app: &AppHandle) {
    let state = app.state::<OverlayState>();
    let unpinned = {
        let mut popover = state
            .popover
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(active) = popover.active.as_mut()
            && active.pinned_rect.take().is_some()
        {
            Some(active.clone())
        } else {
            None
        }
    };

    let Some(active) = unpinned else {
        return;
    };

    let latest = state
        .last_tracking
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    let settings = app.state::<SettingsStore>().get();
    let bar_rect = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .get(active.pane_index)
        .map_or_default(|slot| slot.last_rect);
    let side_dock_active = is_side_dock_active_for_pane(&state, active.pane_index);
    let pane = state.pane_payload(active.pane_index);
    let payload = build_popover_payload(
        &active,
        &latest,
        &settings,
        bar_rect,
        side_dock_active,
        pane,
    );
    broadcast_popover_state(app, &payload);
    resync_open_popover(app, &latest);
}

/// Pauses or resumes overlay display, hiding all bars and any open popover when paused.
pub fn set_paused(app: &AppHandle, paused: bool) {
    let state = app.state::<OverlayState>();
    state.paused.store(paused, Ordering::Relaxed);
    app.state::<Arc<TelemetryWake>>().set_paused(paused);
    if paused {
        close_popover(app);
        hide_all(app);
    } else {
        let latest = state
            .last_tracking
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        apply_snapshot(app, &latest);
    }
}

/// Updates a bar pane's compact logical height (e.g. toggling 1-row vs 2-row Smart Cache bar).
/// Never used for popovers, which live in their own separate `popover` window.
pub fn set_bar_height(app: &AppHandle, pane_label: &str, logical_height: f64) {
    set_bar_size_inner(app, pane_label, None, logical_height);
}

/// Updates an overlay slot's measured logical width and height (used by corner pill mode so the
/// transparent overlay window tightly hugs the pill and never steals clicks from T3 Code).
pub fn set_bar_size(app: &AppHandle, pane_label: &str, logical_width: f64, logical_height: f64) {
    set_bar_size_inner(app, pane_label, Some(logical_width), logical_height);
}

fn compute_slot_rect(
    corner_pos: Option<CornerPosition>,
    window_rect: ScreenRect,
    composer: &contexthud_tracker::TrackedComposer,
    composer_rects: &[ScreenRect],
    logical_width: f64,
    logical_height: f64,
) -> ScreenRect {
    if let Some(pos) = corner_pos {
        corner_pill_rect(
            pos,
            window_rect,
            composer_rects,
            composer.dpi_scale,
            logical_width,
            logical_height,
        )
        .rect
    } else {
        overlay_rect_above(
            composer.card_rect,
            window_rect,
            composer.dpi_scale,
            logical_height,
            LOGICAL_BAR_GAP,
        )
    }
}

fn set_bar_size_inner(
    app: &AppHandle,
    pane_label: &str,
    logical_width: Option<f64>,
    logical_height: f64,
) {
    if !logical_height.is_finite() {
        return;
    }
    let clamped_h = logical_height.clamp(MIN_LOGICAL_BAR_HEIGHT, MAX_LOGICAL_BAR_HEIGHT);
    let clamped_w = logical_width
        .filter(|w| w.is_finite())
        .map(|w| w.clamp(MIN_CORNER_PILL_WIDTH, MAX_CORNER_PILL_WIDTH));

    let settings = app.state::<SettingsStore>().get();
    let corner_pos = corner_position_from(settings.corner);
    let state = app.state::<OverlayState>();
    let snapshot = state
        .last_tracking
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();

    let popover_hwnd = state
        .popover
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .hwnd;
    let sub_dock_hwnd = state
        .sub_dock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .hwnd;

    let mut slots = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(idx) = find_slot_index(&slots, pane_label) else {
        return;
    };
    let height_changed = (slots[idx].logical_height - clamped_h).abs() >= 0.5;
    let width_changed = clamped_w.is_some_and(|w| (slots[idx].logical_width - w).abs() >= 0.5);
    if !height_changed && !width_changed {
        return;
    }
    slots[idx].logical_height = clamped_h;
    if let Some(w) = clamped_w {
        slots[idx].logical_width = w;
    }

    if state.is_paused() {
        return;
    }

    let Some(window) = snapshot.window.as_ref().filter(|w| w.visible) else {
        return;
    };
    let active_count = snapshot
        .composers
        .len()
        .min(MAX_OVERLAY_PANES)
        .min(slots.len());
    let Some(composer) = snapshot.composers.get(idx) else {
        return;
    };
    if corner_pos.is_some() && idx != select_corner_pane_index(&snapshot, active_count) {
        return;
    }

    let all_hud_hwnds = collect_hud_hwnds(&slots, popover_hwnd, sub_dock_hwnd);
    let promote_topmost = is_hud_foreground(window.foreground, popover_hwnd);
    let composer_rects: Vec<ScreenRect> = snapshot
        .composers
        .iter()
        .take(active_count)
        .map(|c| c.card_rect)
        .collect();
    let slot = &mut slots[idx];
    if slot.hwnd != 0 {
        let rect = compute_slot_rect(
            corner_pos,
            window.rect,
            composer,
            &composer_rects,
            slot.logical_width,
            slot.logical_height,
        );
        sync_overlay_window(
            slot.hwnd,
            window.window_id,
            rect,
            &all_hud_hwnds,
            promote_topmost,
            false,
        );
        slot.visible = true;
        slot.last_rect = rect;
    }
    drop(slots);

    resync_open_popover(app, &snapshot);
}

/// Returns the current [`SubDockStatePayload`] so the `sub-dock` window can hydrate on load.
#[must_use]
pub fn get_sub_dock_state(app: &AppHandle) -> SubDockStatePayload {
    app.state::<OverlayState>()
        .sub_dock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .last_payload
        .clone()
}

/// Updates the floating subagent side dock's measured logical height so the transparent window
/// tightly hugs the dock card as sections expand or collapse.
pub fn set_sub_dock_height(app: &AppHandle, logical_height: f64) {
    if !logical_height.is_finite() {
        return;
    }
    let clamped = logical_height.clamp(MIN_SUB_DOCK_HEIGHT, MAX_SUB_DOCK_HEIGHT);
    let state = app.state::<OverlayState>();
    let changed = {
        let mut dock = state
            .sub_dock
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if (dock.logical_height - clamped).abs() < 0.5 {
            false
        } else {
            dock.logical_height = clamped;
            dock.visible
        }
    };
    if !changed || state.is_paused() {
        return;
    }

    let settings = app.state::<SettingsStore>().get();
    let snapshot = state
        .last_tracking
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    let popover_hwnd = state
        .popover
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .hwnd;
    let promote_topmost = snapshot
        .window
        .as_ref()
        .is_some_and(|w| is_hud_foreground(w.foreground, popover_hwnd));
    let _ = sync_sub_dock(app, &state, &snapshot, &settings, promote_topmost);
}

/// Returns the current [`PopoverStatePayload`] so the `popover` window can hydrate on load.
#[must_use]
pub fn get_popover_state(app: &AppHandle) -> PopoverStatePayload {
    let settings = app.state::<SettingsStore>().get();
    let state = app.state::<OverlayState>();
    let snapshot = state
        .last_tracking
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    let popover = state
        .popover
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(active) = popover.active.as_ref() else {
        return PopoverStatePayload::closed(popover.next_open_id);
    };
    let active_clone = active.clone();
    drop(popover);

    let bar_rect = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .get(active_clone.pane_index)
        .map_or_default(|slot| slot.last_rect);
    let side_dock_active = is_side_dock_active_for_pane(&state, active_clone.pane_index);
    let pane = state.pane_payload(active_clone.pane_index);
    build_popover_payload(
        &active_clone,
        &snapshot,
        &settings,
        bar_rect,
        side_dock_active,
        pane,
    )
}

/// Opens, switches, or toggles closed the standalone `popover` window for `pane_index`.
pub fn open_or_toggle_popover(
    app: &AppHandle,
    pane_index: usize,
    mode: &str,
    trigger: Option<String>,
    align: &str,
    click_ratio: f64,
) {
    if mode != "details" && mode != "settings" {
        close_popover(app);
        return;
    }
    let settings = app.state::<SettingsStore>().get();
    let state = app.state::<OverlayState>();
    if state.is_paused() {
        close_popover(app);
        return;
    }

    let snapshot = state
        .last_tracking
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    let Some(window) = snapshot.window.as_ref().filter(|w| w.visible) else {
        close_popover(app);
        return;
    };
    if pane_index >= snapshot.composers.len() {
        close_popover(app);
        return;
    }

    // Close the tray popup if it happens to be open.
    tray::hide_popup(app, false);

    let sanitized_ratio = if click_ratio.is_finite() {
        click_ratio.clamp(0.0, 1.0)
    } else {
        0.5
    };
    let sanitized_align = match align {
        "start" => "start",
        "cursor" => "cursor",
        _ => "end",
    };

    let (should_close, next_active, prev_hwnd_to_hide, prev_stop) = {
        let mut popover = state
            .popover
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let same_toggle = popover
            .active
            .as_ref()
            .is_some_and(|cur| cur.pane_index == pane_index && cur.mode == mode);
        if same_toggle {
            (true, None, 0, None)
        } else {
            let prev_stop = popover.dismiss_stop.take();
            popover.next_open_id = popover.next_open_id.wrapping_add(1);
            let open_id = popover.next_open_id;
            let active = ActivePopover {
                open_id,
                pane_index,
                mode: mode.to_string(),
                trigger,
                align: sanitized_align.to_string(),
                click_ratio: sanitized_ratio,
                logical_width: DEFAULT_POPOVER_WIDTH,
                logical_height: 280.0,
                ready_to_show: false,
                pinned_rect: None,
            };
            let hide_hwnd = if popover.visible { popover.hwnd } else { 0 };
            popover.visible = false;
            popover.last_rect = ScreenRect::default();
            popover.active = Some(active.clone());
            (false, Some(active), hide_hwnd, prev_stop)
        }
    };

    if should_close {
        close_popover(app);
        return;
    }

    if let Some(stop) = prev_stop {
        stop.store(true, Ordering::Release);
    }
    if prev_hwnd_to_hide != 0 {
        set_overlay_focusable(prev_hwnd_to_hide, false);
        hide_overlay_window(prev_hwnd_to_hide);
    }

    let Some(active) = next_active else {
        return;
    };

    let bar_rect = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .get(pane_index)
        .map_or_default(|slot| slot.last_rect);
    let side_dock_active = is_side_dock_active_for_pane(&state, pane_index);
    let pane = state.pane_payload(pane_index);
    let payload = build_popover_payload(
        &active,
        &snapshot,
        &settings,
        bar_rect,
        side_dock_active,
        pane,
    );
    broadcast_popover_state(app, &payload);
    start_popover_dismiss_watcher(app, window.window_id);
}

/// Applies the measured content dimensions from the `popover` `WebView` and positions/shows
/// the standalone popover window atomically right above the active pane's bar.
pub fn commit_popover_layout(
    app: &AppHandle,
    open_id: u64,
    logical_width: f64,
    logical_height: f64,
) {
    if !logical_width.is_finite() || !logical_height.is_finite() {
        return;
    }
    let width = logical_width.clamp(MIN_POPOVER_WIDTH, MAX_POPOVER_WIDTH);
    let height = logical_height.clamp(MIN_POPOVER_HEIGHT, MAX_POPOVER_HEIGHT);

    let state = app.state::<OverlayState>();
    if state.is_paused() {
        return;
    }

    let snapshot = state
        .last_tracking
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();

    let updated = {
        let mut popover = state
            .popover
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(active) = popover.active.as_mut()
            && active.open_id == open_id
        {
            active.logical_width = width;
            active.logical_height = height;
            active.ready_to_show = true;
            true
        } else {
            false
        }
    };

    if updated {
        resync_open_popover(app, &snapshot);
    }
}

/// Temporarily enables or disables keyboard activation on the standalone `popover` window
/// (used only while editing the custom token cap input inside the Settings popover).
pub fn set_popover_focusable(app: &AppHandle, focusable: bool) {
    #[cfg(target_os = "macos")]
    if let Some(webview) = app.get_webview_window(POPOVER_LABEL) {
        let _ = webview.set_focusable(focusable);
    }
    let state = app.state::<OverlayState>();
    let hwnd = state
        .popover
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .hwnd;
    if hwnd != 0 {
        set_overlay_focusable(hwnd, focusable);
    }
}

/// Hides the standalone `popover` window, stops its outside-click watcher, and notifies all bars.
pub fn close_popover(app: &AppHandle) {
    let state = app.state::<OverlayState>();
    let (hwnd, stop, closed_open_id, had_active) = {
        let mut popover = state
            .popover
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let had = popover.active.is_some() || popover.visible;
        popover.active = None;
        popover.visible = false;
        popover.last_rect = ScreenRect::default();
        let stop = popover.dismiss_stop.take();
        (popover.hwnd, stop, popover.next_open_id, had)
    };

    if let Some(flag) = stop {
        flag.store(true, Ordering::Release);
    }
    if hwnd != 0 {
        set_overlay_focusable(hwnd, false);
        hide_overlay_window(hwnd);
    } else if let Some(webview) = app.get_webview_window(POPOVER_LABEL) {
        let _ = webview.hide();
    }

    if had_active {
        let closed = PopoverStatePayload::closed(closed_open_id);
        broadcast_popover_state(app, &closed);
    }
}

fn hide_detached_overlays(app: &AppHandle, state: &OverlayState) {
    state.last_t3_foreground.store(false, Ordering::Relaxed);
    close_popover(app);
    hide_sub_dock(app);
    let mut slots = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    hide_slots(app, &mut slots);
}

/// Reconciles pooled bar/pill windows, floating subagent side dock, and any open popover against
/// [`TrackingSnapshot`]. Must be called on Tauri's main UI thread.
pub fn apply_snapshot(app: &AppHandle, snapshot: &TrackingSnapshot) {
    let settings = app.state::<SettingsStore>().get();
    let state = app.state::<OverlayState>();
    *state
        .last_tracking
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = snapshot.clone();

    let is_attached =
        snapshot.window.as_ref().is_some_and(|w| w.visible) && !snapshot.composers.is_empty();
    let prev_attached = state.attached.swap(is_attached, Ordering::Relaxed);
    let ax_trusted = accessibility_trusted();
    let prev_ax_trusted = state.last_ax_trusted.swap(ax_trusted, Ordering::Relaxed);
    if prev_attached != is_attached || prev_ax_trusted != ax_trusted {
        tray::refresh(app);
    }

    let paused = state.is_paused();
    notify_telemetry_wake(app, snapshot, is_attached, paused);

    let Some(window) = (!paused)
        .then_some(snapshot.window.as_ref())
        .flatten()
        .filter(|w| w.visible)
    else {
        hide_detached_overlays(app, &state);
        return;
    };

    let pane_count = snapshot.composers.len().min(MAX_OVERLAY_PANES);
    if pane_count == 0 {
        hide_detached_overlays(app, &state);
        return;
    }

    let cached_list: Vec<ThreadSnapshot> = state
        .cached_threads
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .values()
        .cloned()
        .collect();
    let popover_hwnd = state
        .popover
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .hwnd;
    let sub_dock_hwnd = state
        .sub_dock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .hwnd;

    let promote_topmost = is_hud_foreground(window.foreground, popover_hwnd);
    if state
        .last_t3_foreground
        .swap(promote_topmost, Ordering::Relaxed)
        && !promote_topmost
    {
        close_popover(app);
    }

    let corner_pos = corner_position_from(settings.corner);
    let (active_count, visible_corner_pane, mut pane_events) = sync_visible_bars(
        app,
        &state,
        snapshot,
        window,
        corner_pos,
        pane_count,
        popover_hwnd,
        sub_dock_hwnd,
        promote_topmost,
        &cached_list,
    );

    let active_dock_pane = sync_sub_dock(app, &state, snapshot, &settings, promote_topmost);
    apply_side_dock_flag_and_emit(app, &state, active_dock_pane, &mut pane_events);
    sync_popover_after_snapshot(
        app,
        &state,
        snapshot,
        active_count,
        visible_corner_pane,
        &pane_events,
    );
}

fn apply_side_dock_flag_and_emit(
    app: &AppHandle,
    state: &OverlayState,
    active_dock_pane: Option<usize>,
    pane_events: &mut [(String, PanePayload)],
) {
    {
        let mut payloads = state
            .payloads
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for (_, payload) in pane_events.iter_mut() {
            let dock_on = active_dock_pane == Some(payload.pane_index);
            payload.side_dock_active = dock_on;
            if let Some(stored) = payloads.get_mut(&payload.pane_index) {
                stored.side_dock_active = dock_on;
            }
        }
    }
    for (label, payload) in pane_events.iter() {
        if app.get_webview_window(label).is_some() {
            let _ = app.emit_to(label, EVENT_PANE_UPDATE, payload);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn sync_visible_bars(
    app: &AppHandle,
    state: &OverlayState,
    snapshot: &TrackingSnapshot,
    window: &contexthud_tracker::TrackedWindow,
    corner_pos: Option<CornerPosition>,
    pane_count: usize,
    popover_hwnd: u64,
    sub_dock_hwnd: u64,
    promote_topmost: bool,
    cached_list: &[ThreadSnapshot],
) -> (usize, Option<usize>, Vec<(String, PanePayload)>) {
    let mut slots = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    ensure_overlay_slots(app, &mut slots, pane_count);

    let all_hud_hwnds = collect_hud_hwnds(&slots, popover_hwnd, sub_dock_hwnd);
    let active_count = pane_count.min(slots.len());
    let visible_corner_pane = corner_pos.map(|_| select_corner_pane_index(snapshot, active_count));
    let composer_rects: Vec<ScreenRect> = snapshot
        .composers
        .iter()
        .take(active_count)
        .map(|c| c.card_rect)
        .collect();

    let mut pane_events: Vec<(String, PanePayload)> = Vec::with_capacity(active_count);
    {
        let mut telemetry = state
            .telemetry
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut payloads = state
            .payloads
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);

        for (idx, composer) in snapshot.composers.iter().take(active_count).enumerate() {
            let slot = &mut slots[idx];
            let query = ComposerMatchQuery::new(&composer.thread_title)
                .with_window_title(Some(&window.title));
            let matched_snapshot =
                resolve_cached_pane_snapshot(telemetry.get(&idx), cached_list, &query);
            match matched_snapshot.clone() {
                Some(snap) => {
                    telemetry.insert(idx, snap);
                }
                None => {
                    telemetry.remove(&idx);
                }
            }

            let corner_max_width = corner_pos.and_then(|pos| {
                corner_pill_available_width_logical(
                    pos,
                    window.rect,
                    &composer_rects,
                    composer.dpi_scale,
                    slot.logical_height,
                )
            });

            let payload = build_pane_payload(
                idx,
                active_count,
                &slot.label,
                composer,
                window,
                corner_max_width,
                false,
                matched_snapshot,
            );
            payloads.insert(idx, payload.clone());

            let should_show_slot = visible_corner_pane.is_none_or(|target_idx| target_idx == idx);
            if should_show_slot {
                pane_events.push((slot.label.clone(), payload));
                let target_rect = compute_slot_rect(
                    corner_pos,
                    window.rect,
                    composer,
                    &composer_rects,
                    slot.logical_width,
                    slot.logical_height,
                );
                if slot.hwnd != 0 {
                    sync_overlay_window(
                        slot.hwnd,
                        window.window_id,
                        target_rect,
                        &all_hud_hwnds,
                        promote_topmost,
                        false,
                    );
                    slot.visible = true;
                    slot.last_rect = target_rect;
                }
            } else if slot.visible {
                hide_slot(app, slot);
            }
        }

        telemetry.retain(|&idx, _| idx < active_count);
        payloads.retain(|&idx, _| idx < active_count);
    }

    for slot in slots.iter_mut().skip(active_count) {
        if slot.visible {
            hide_slot(app, slot);
        }
    }

    (active_count, visible_corner_pane, pane_events)
}

fn sync_sub_dock(
    app: &AppHandle,
    state: &OverlayState,
    snapshot: &TrackingSnapshot,
    settings: &HudSettings,
    promote_topmost: bool,
) -> Option<usize> {
    if state.is_paused()
        || !settings.show_subagent_side_dock
        || corner_position_from(settings.corner).is_some()
    {
        hide_sub_dock(app);
        return None;
    }

    let Some(window) = snapshot.window.as_ref().filter(|w| w.visible) else {
        hide_sub_dock(app);
        return None;
    };

    let active_count = snapshot.composers.len().min(MAX_OVERLAY_PANES);
    let current_height = state
        .sub_dock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .logical_height;

    let candidate = {
        let telemetry = state
            .telemetry
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        snapshot
            .composers
            .iter()
            .take(active_count)
            .enumerate()
            .find_map(|(idx, composer)| {
                let snap = telemetry.get(&idx)?;
                if snap.subagents.is_empty() {
                    return None;
                }
                let pane_bounds =
                    pane_bounds_for_composer(window.rect, &snapshot.composers[..active_count], idx);
                let geom = subagent_side_dock_rect(
                    composer.card_rect,
                    pane_bounds,
                    composer.dpi_scale,
                    current_height,
                )?;
                Some((idx, geom, snap.clone()))
            })
    };

    let Some((pane_index, geom, snap)) = candidate else {
        hide_sub_dock(app);
        return None;
    };

    let next_payload = SubDockStatePayload {
        visible: true,
        pane_index,
        max_height: geom.max_logical_height,
        foreground: window.foreground,
        snapshot: Some(snap),
    };

    let popover_hwnd = state
        .popover
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .hwnd;
    let sub_dock_hwnd = state
        .sub_dock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .hwnd;
    let all_hud_hwnds = {
        let slots = state
            .slots
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        collect_hud_hwnds(&slots, popover_hwnd, sub_dock_hwnd)
    };

    if sub_dock_hwnd != 0 {
        sync_overlay_window(
            sub_dock_hwnd,
            window.window_id,
            geom.rect,
            &all_hud_hwnds,
            promote_topmost,
            false,
        );
    }

    let payload_changed = {
        let mut dock = state
            .sub_dock
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        dock.visible = true;
        dock.pane_index = Some(pane_index);
        dock.max_logical_height = geom.max_logical_height;
        dock.last_rect = geom.rect;
        let changed = dock.last_payload != next_payload;
        if changed {
            dock.last_payload = next_payload.clone();
        }
        changed
    };

    if payload_changed && app.get_webview_window(SUB_DOCK_LABEL).is_some() {
        let _ = app.emit_to(SUB_DOCK_LABEL, EVENT_SUB_DOCK_STATE, &next_payload);
    }

    Some(pane_index)
}

fn hide_sub_dock(app: &AppHandle) {
    let state = app.state::<OverlayState>();
    let (hwnd, should_emit) = {
        let mut dock = state
            .sub_dock
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let was_visible = dock.visible || dock.last_payload.visible;
        dock.visible = false;
        dock.pane_index = None;
        dock.last_rect = ScreenRect::default();
        if dock.last_payload.visible {
            dock.last_payload = SubDockStatePayload::hidden();
        }
        (dock.hwnd, was_visible)
    };

    if hwnd != 0 {
        set_overlay_focusable(hwnd, false);
        hide_overlay_window(hwnd);
    } else if let Some(webview) = app.get_webview_window(SUB_DOCK_LABEL) {
        let _ = webview.hide();
    }

    if should_emit && app.get_webview_window(SUB_DOCK_LABEL).is_some() {
        let _ = app.emit_to(
            SUB_DOCK_LABEL,
            EVENT_SUB_DOCK_STATE,
            SubDockStatePayload::hidden(),
        );
    }
}

fn sync_popover_after_snapshot(
    app: &AppHandle,
    state: &OverlayState,
    snapshot: &TrackingSnapshot,
    active_count: usize,
    visible_corner_pane: Option<usize>,
    pane_events: &[(String, PanePayload)],
) {
    let active_popover_pane = state
        .popover
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .active
        .as_ref()
        .map(|a| a.pane_index);
    if let Some(pop_pane_idx) = active_popover_pane {
        let hidden_by_corner = visible_corner_pane.is_some_and(|idx| idx != pop_pane_idx);
        if pop_pane_idx >= active_count || hidden_by_corner {
            close_popover(app);
        } else {
            if let Some((_, payload)) = pane_events
                .iter()
                .find(|(_, p)| p.pane_index == pop_pane_idx)
                && app.get_webview_window(POPOVER_LABEL).is_some()
            {
                let _ = app.emit_to(POPOVER_LABEL, EVENT_PANE_UPDATE, payload);
            }
            resync_open_popover(app, snapshot);
        }
    }
}

fn update_cached_threads(
    state: &OverlayState,
    updates: &[(usize, String, Option<ThreadSnapshot>)],
) {
    let mut cached = state
        .cached_threads
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    for (_, _, maybe_snap) in updates {
        if let Some(snap) = maybe_snap {
            cached.insert(snap.thread_id.clone(), snap.clone());
        }
    }
    if cached.len() > MAX_CACHED_THREADS {
        let active_ids: Vec<String> = updates
            .iter()
            .filter_map(|(_, _, snap)| snap.as_ref().map(|s| s.thread_id.clone()))
            .collect();
        let mut entries: Vec<(String, Option<String>)> = cached
            .iter()
            .map(|(id, snap)| (id.clone(), snap.updated_at.clone()))
            .collect();
        entries.sort_by(|a, b| b.1.cmp(&a.1));
        let keep: Vec<String> = entries
            .into_iter()
            .map(|(id, _)| id)
            .take(MAX_CACHED_THREADS)
            .collect();
        cached.retain(|id, _| active_ids.contains(id) || keep.contains(id));
    }
}

/// Applies freshly polled telemetry snapshots matched to visible composer panes, broadcasting
/// `EVENT_SNAPSHOT_UPDATE` to changed bar panes and to the standalone `popover` if open on that pane.
pub fn apply_telemetry(app: &AppHandle, updates: &[(usize, String, Option<ThreadSnapshot>)]) {
    let state = app.state::<OverlayState>();
    if state.is_paused() || !state.is_attached() {
        return;
    }

    let active_titles: Vec<String> = state
        .last_tracking
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .composers
        .iter()
        .take(MAX_OVERLAY_PANES)
        .map(|c| c.thread_title.clone())
        .collect();

    update_cached_threads(&state, updates);

    let active_popover_pane = state
        .popover
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .active
        .as_ref()
        .map(|a| a.pane_index);

    let mut events_to_emit: Vec<(String, SnapshotUpdateEvent)> = Vec::new();
    {
        let mut telemetry = state
            .telemetry
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut payloads = state
            .payloads
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);

        for (pane_index, queried_title, next_snap) in updates {
            if active_titles.get(*pane_index) != Some(queried_title) {
                continue;
            }

            let telemetry_changed = telemetry.get(pane_index) != next_snap.as_ref();
            let payload_changed = payloads
                .get(pane_index)
                .is_some_and(|payload| payload.snapshot != *next_snap);

            if !telemetry_changed && !payload_changed {
                continue;
            }

            match next_snap.clone() {
                Some(snap) => {
                    telemetry.insert(*pane_index, snap);
                }
                None => {
                    telemetry.remove(pane_index);
                }
            }

            if let Some(payload) = payloads.get_mut(pane_index) {
                payload.snapshot.clone_from(next_snap);
            }

            let label = format!("overlay-{pane_index}");
            let thread_id = next_snap
                .as_ref()
                .map_or_else(String::new, |s| s.thread_id.clone());
            let event = SnapshotUpdateEvent {
                pane_index: Some(*pane_index),
                thread_id,
                snapshot: next_snap.clone(),
            };
            events_to_emit.push((label, event.clone()));
            if active_popover_pane == Some(*pane_index) {
                events_to_emit.push((POPOVER_LABEL.to_string(), event));
            }
        }
    }

    for (label, event) in events_to_emit {
        if app.get_webview_window(&label).is_some() {
            let _ = app.emit_to(&label, EVENT_SNAPSHOT_UPDATE, &event);
        }
    }

    sync_sub_dock_after_telemetry(app, &state);
}

fn sync_sub_dock_after_telemetry(app: &AppHandle, state: &OverlayState) {
    let settings = app.state::<SettingsStore>().get();
    let latest_tracking = state
        .last_tracking
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    let popover_hwnd = state
        .popover
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .hwnd;
    let promote_topmost = latest_tracking
        .window
        .as_ref()
        .is_some_and(|w| is_hud_foreground(w.foreground, popover_hwnd));
    let active_dock_pane = sync_sub_dock(app, state, &latest_tracking, &settings, promote_topmost);

    let mut flipped_panes: Vec<(String, PanePayload)> = Vec::new();
    {
        let mut payloads = state
            .payloads
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for (&idx, payload) in payloads.iter_mut() {
            let next_dock = active_dock_pane == Some(idx);
            if payload.side_dock_active != next_dock {
                payload.side_dock_active = next_dock;
                flipped_panes.push((payload.pane_label.clone(), payload.clone()));
            }
        }
    }
    for (label, payload) in flipped_panes {
        if app.get_webview_window(&label).is_some() {
            let _ = app.emit_to(&label, EVENT_PANE_UPDATE, &payload);
        }
    }
}

/// Hides every overlay bar, the floating subagent side dock, and any open popover on pause or exit.
pub fn hide_all(app: &AppHandle) {
    close_popover(app);
    hide_sub_dock(app);
    let state = app.state::<OverlayState>();
    let mut slots = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    hide_slots(app, &mut slots);
}

/// Hides and closes all overlay, popover, and side-dock windows cleanly before process exit.
pub fn shutdown(app: &AppHandle) {
    hide_all(app);
    let state = app.state::<OverlayState>();
    let labels: Vec<String> = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .iter()
        .map(|slot| slot.label.clone())
        .collect();
    for label in labels {
        if let Some(webview) = app.get_webview_window(&label) {
            let _ = webview.hide();
            let _ = webview.close();
        }
    }
    if let Some(webview) = app.get_webview_window(POPOVER_LABEL) {
        let _ = webview.hide();
        let _ = webview.close();
    }
    if let Some(webview) = app.get_webview_window(SUB_DOCK_LABEL) {
        let _ = webview.hide();
        let _ = webview.close();
    }
}

fn compute_popover_rect(
    active: &ActivePopover,
    settings: &HudSettings,
    bar_rect: ScreenRect,
    window_rect: ScreenRect,
    dpi_scale: f64,
) -> ScreenRect {
    if let Some(pinned) = active.pinned_rect {
        return pinned;
    }
    if let Some(corner_pos) = corner_position_from(settings.corner) {
        let align = if corner_pos.is_left() {
            PopoverAlign::Start
        } else {
            PopoverAlign::End
        };
        return if corner_pos.is_top() {
            popover_rect_below(
                bar_rect,
                window_rect,
                dpi_scale,
                active.logical_width,
                active.logical_height,
                LOGICAL_POPOVER_GAP,
                align,
            )
        } else {
            popover_rect_above(
                bar_rect,
                window_rect,
                dpi_scale,
                active.logical_width,
                active.logical_height,
                LOGICAL_POPOVER_GAP,
                align,
            )
        };
    }

    let align = match active.align.as_str() {
        "start" => PopoverAlign::Start,
        "cursor" => PopoverAlign::Cursor(active.click_ratio),
        _ => PopoverAlign::End,
    };
    popover_rect_above(
        bar_rect,
        window_rect,
        dpi_scale,
        active.logical_width,
        active.logical_height,
        LOGICAL_POPOVER_GAP,
        align,
    )
}

fn resync_open_popover(app: &AppHandle, snapshot: &TrackingSnapshot) {
    let settings = app.state::<SettingsStore>().get();
    let state = app.state::<OverlayState>();
    if state.is_paused() {
        return;
    }
    let Some(window) = snapshot.window.as_ref().filter(|w| w.visible) else {
        return;
    };

    let (popover_hwnd, active) = {
        let popover = state
            .popover
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let Some(active) = popover.active.as_ref().filter(|a| a.ready_to_show) else {
            return;
        };
        (popover.hwnd, active.clone())
    };
    if popover_hwnd == 0 {
        return;
    }
    let sub_dock_hwnd = state
        .sub_dock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .hwnd;

    let Some(composer) = snapshot.composers.get(active.pane_index) else {
        close_popover(app);
        return;
    };

    let (all_hud_hwnds, bar_rect) = {
        let slots = state
            .slots
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let Some(slot) = slots.get(active.pane_index) else {
            return;
        };
        (
            collect_hud_hwnds(&slots, popover_hwnd, sub_dock_hwnd),
            slot.last_rect,
        )
    };
    if !bar_rect.is_valid() {
        return;
    }

    let pop_rect = compute_popover_rect(
        &active,
        &settings,
        bar_rect,
        window.rect,
        composer.dpi_scale,
    );
    let promote_topmost = is_hud_foreground(window.foreground, popover_hwnd);
    sync_overlay_window(
        popover_hwnd,
        window.window_id,
        pop_rect,
        &all_hud_hwnds,
        promote_topmost,
        true,
    );

    let mut popover = state
        .popover
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if popover
        .active
        .as_ref()
        .is_some_and(|cur| cur.open_id == active.open_id)
    {
        popover.visible = true;
        popover.last_rect = pop_rect;
    }
}

fn start_popover_dismiss_watcher(app: &AppHandle, target_hwnd: u64) {
    let stop = Arc::new(AtomicBool::new(false));
    {
        let state = app.state::<OverlayState>();
        let mut popover = state
            .popover
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(prev) = popover.dismiss_stop.replace(Arc::clone(&stop)) {
            prev.store(true, Ordering::Release);
        }
    }

    let app_handle = app.clone();
    let _ = thread::Builder::new()
        .name("contexthud-popover-dismiss".into())
        .spawn(move || {
            let initial = read_pointer_and_escape_state();
            let mut was_mouse_down = initial.any_mouse_down;
            let mut was_escape_down = initial.escape_down;

            while !stop.load(Ordering::Acquire) {
                thread::sleep(POPOVER_DISMISS_POLL_INTERVAL);
                if stop.load(Ordering::Acquire) {
                    break;
                }

                let current = read_pointer_and_escape_state();
                let escape_pressed = !was_escape_down && current.escape_down;
                let mouse_pressed = !was_mouse_down && current.any_mouse_down;
                was_mouse_down = current.any_mouse_down;
                was_escape_down = current.escape_down;

                if escape_pressed {
                    let popover_hwnd = app_handle
                        .state::<OverlayState>()
                        .popover
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .hwnd;
                    let fg = foreground_window_id();
                    if fg == target_hwnd || (popover_hwnd != 0 && fg == popover_hwnd) {
                        let app_inner = app_handle.clone();
                        let _ = app_handle.run_on_main_thread(move || {
                            close_popover(&app_inner);
                        });
                        break;
                    }
                }

                if mouse_pressed && let Some((cx, cy)) = current.cursor {
                    let state = app_handle.state::<OverlayState>();
                    let (pop_visible, pop_rect) = {
                        let popover = state
                            .popover
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        (popover.visible, popover.last_rect)
                    };
                    if !pop_visible {
                        continue;
                    }
                    let in_popover = pop_rect.contains_point(cx, cy);
                    let in_any_bar = state
                        .slots
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .iter()
                        .any(|slot| slot.visible && slot.last_rect.contains_point(cx, cy));
                    let in_sub_dock = {
                        let dock = state
                            .sub_dock
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        dock.visible && dock.last_rect.contains_point(cx, cy)
                    };

                    if !in_popover && !in_any_bar && !in_sub_dock {
                        let app_inner = app_handle.clone();
                        let _ = app_handle.run_on_main_thread(move || {
                            close_popover(&app_inner);
                        });
                        break;
                    }
                }
            }
        });
}

fn build_popover_payload(
    active: &ActivePopover,
    snapshot: &TrackingSnapshot,
    settings: &HudSettings,
    bar_rect: ScreenRect,
    side_dock_active: bool,
    pane: Option<PanePayload>,
) -> PopoverStatePayload {
    let scale = snapshot
        .composers
        .get(active.pane_index)
        .map_or(1.0, |c| c.dpi_scale.max(0.5));
    let corner_pos = corner_position_from(settings.corner);
    let window_rect = snapshot.window.as_ref().map_or_default(|w| w.rect);

    let available_vertical = if bar_rect.is_valid() {
        if corner_pos.is_some_and(CornerPosition::is_top) {
            (f64::from(window_rect.bottom().saturating_sub(bar_rect.bottom())) / scale).floor()
                - 18.0
        } else {
            (f64::from(bar_rect.y.saturating_sub(window_rect.y)) / scale).floor() - 18.0
        }
    } else {
        460.0
    };
    let max_height = available_vertical.clamp(180.0, 460.0);

    let origin_css = match corner_pos {
        Some(CornerPosition::TopLeft) => "top left".to_string(),
        Some(CornerPosition::TopRight) => "top right".to_string(),
        Some(CornerPosition::BottomLeft) => "bottom left".to_string(),
        Some(CornerPosition::BottomRight) => "bottom right".to_string(),
        None => {
            if active.align == "end" {
                "bottom right".to_string()
            } else if active.align == "start" {
                "bottom left".to_string()
            } else {
                let bar_w_logical = if bar_rect.is_valid() {
                    (f64::from(bar_rect.width) / scale).max(1.0)
                } else {
                    600.0
                };
                let rel_x = active.click_ratio.clamp(0.0, 1.0) * bar_w_logical;
                let pop_w = DEFAULT_POPOVER_WIDTH.min(bar_w_logical.max(200.0));
                let pop_left = (rel_x - pop_w / 2.0).clamp(0.0, (bar_w_logical - pop_w).max(0.0));
                #[allow(clippy::cast_possible_truncation)]
                let origin_x = (rel_x - pop_left).round().clamp(18.0, pop_w - 18.0) as i32;
                format!("{origin_x}px bottom")
            }
        }
    };

    let show_subagents_inline = !side_dock_active || active.trigger.as_deref() == Some("sub");

    PopoverStatePayload {
        open_id: active.open_id,
        mode: active.mode.clone(),
        pane_index: active.pane_index,
        trigger: active.trigger.clone(),
        align: active.align.clone(),
        click_ratio: active.click_ratio,
        max_height,
        origin_css,
        show_subagents_inline,
        pane,
    }
}

fn broadcast_popover_state(app: &AppHandle, payload: &PopoverStatePayload) {
    if app.get_webview_window(POPOVER_LABEL).is_some() {
        let _ = app.emit_to(POPOVER_LABEL, EVENT_POPOVER_STATE, payload);
    }
    let state = app.state::<OverlayState>();
    let labels: Vec<String> = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .iter()
        .map(|slot| slot.label.clone())
        .collect();
    for label in labels {
        if app.get_webview_window(&label).is_some() {
            let _ = app.emit_to(&label, EVENT_POPOVER_STATE, payload);
        }
    }
}

fn is_hud_foreground(t3_foreground: bool, popover_hwnd: u64) -> bool {
    if t3_foreground {
        return true;
    }
    popover_hwnd != 0 && foreground_window_id() == popover_hwnd
}

fn collect_hud_hwnds(slots: &[OverlaySlot], popover_hwnd: u64, sub_dock_hwnd: u64) -> Vec<u64> {
    let mut hwnds: Vec<u64> = slots
        .iter()
        .map(|slot| slot.hwnd)
        .filter(|&h| h != 0)
        .collect();
    if popover_hwnd != 0 {
        hwnds.push(popover_hwnd);
    }
    if sub_dock_hwnd != 0 {
        hwnds.push(sub_dock_hwnd);
    }
    hwnds
}

const fn corner_position_from(corner: OverlayCorner) -> Option<CornerPosition> {
    match corner {
        OverlayCorner::ComposerTop | OverlayCorner::ComposerBar => None,
        OverlayCorner::TopLeft => Some(CornerPosition::TopLeft),
        OverlayCorner::TopRight => Some(CornerPosition::TopRight),
        OverlayCorner::BottomLeft => Some(CornerPosition::BottomLeft),
        OverlayCorner::BottomRight => Some(CornerPosition::BottomRight),
    }
}

/// In split-view corner-pill mode, pick the single pane whose thread title matches T3 Code's
/// window title (falling back to primary pane 0) so corner pills never overlap each other.
fn select_corner_pane_index(snapshot: &TrackingSnapshot, active_count: usize) -> usize {
    if active_count <= 1 {
        return 0;
    }
    let Some(window) = snapshot.window.as_ref() else {
        return 0;
    };
    let win_title = window.title.trim().to_ascii_lowercase();
    if win_title.is_empty() {
        return 0;
    }
    snapshot
        .composers
        .iter()
        .take(active_count)
        .enumerate()
        .find_map(|(idx, c)| {
            let thread = c.thread_title.trim().to_ascii_lowercase();
            if thread.is_empty() {
                return None;
            }
            if win_title == thread
                || win_title.ends_with(&format!(" / {thread}"))
                || win_title.ends_with(&format!(" - {thread}"))
                || win_title.contains(&thread)
            {
                Some(idx)
            } else {
                None
            }
        })
        .unwrap_or(0)
}

/// Bounds a pane's right gutter so the floating side dock never overlaps a sibling split pane.
fn pane_bounds_for_composer(
    window_rect: ScreenRect,
    composers: &[contexthud_tracker::TrackedComposer],
    pane_index: usize,
) -> ScreenRect {
    let Some(current) = composers.get(pane_index) else {
        return window_rect;
    };
    let next_right_limit = composers
        .iter()
        .enumerate()
        .filter(|&(i, _)| i != pane_index)
        .map(|(_, other)| other.card_rect.x)
        .filter(|&other_x| other_x > current.card_rect.right())
        .min();
    match next_right_limit {
        Some(limit_x) if limit_x < window_rect.right() => {
            ScreenRect::from_ltrb(window_rect.x, window_rect.y, limit_x, window_rect.bottom())
        }
        _ => window_rect,
    }
}

fn is_side_dock_active_for_pane(state: &OverlayState, pane_index: usize) -> bool {
    let dock = state
        .sub_dock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    dock.visible && dock.pane_index == Some(pane_index)
}

fn notify_telemetry_wake(
    app: &AppHandle,
    snapshot: &TrackingSnapshot,
    is_attached: bool,
    paused: bool,
) {
    let window_title = snapshot
        .window
        .as_ref()
        .filter(|w| w.visible)
        .map(|w| w.title.as_str());
    let pane_keys: Vec<TrackedPaneKey> = if is_attached {
        snapshot
            .composers
            .iter()
            .take(MAX_OVERLAY_PANES)
            .enumerate()
            .map(|(pane_index, composer)| TrackedPaneKey {
                pane_index,
                thread_title: composer.thread_title.clone(),
            })
            .collect()
    } else {
        Vec::new()
    };
    app.state::<Arc<TelemetryWake>>()
        .sync_tracking(is_attached, paused, window_title, &pane_keys);
}

fn ensure_overlay_slots(app: &AppHandle, slots: &mut Vec<OverlaySlot>, pane_count: usize) {
    while slots.len() < pane_count {
        let next_idx = slots.len();
        match spawn_overlay_slot(app, next_idx) {
            Ok(slot) => slots.push(slot),
            Err(error) => {
                eprintln!("[ContextHUD] failed to create overlay-{next_idx}: {error}");
                break;
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn build_pane_payload(
    pane_index: usize,
    pane_count: usize,
    pane_label: &str,
    composer: &contexthud_tracker::TrackedComposer,
    window: &contexthud_tracker::TrackedWindow,
    corner_max_width: Option<f64>,
    side_dock_active: bool,
    snapshot: Option<ThreadSnapshot>,
) -> PanePayload {
    PanePayload {
        pane_index,
        pane_count,
        pane_label: pane_label.to_string(),
        thread_title: composer.thread_title.clone(),
        card_width: composer.card_rect.width,
        card_height: composer.card_rect.height,
        card_x: composer.card_rect.x,
        card_y: composer.card_rect.y,
        window_y: window.rect.y,
        dpi_scale: composer.dpi_scale,
        foreground: window.foreground,
        corner_max_width,
        side_dock_active,
        snapshot,
    }
}

fn resolve_cached_pane_snapshot(
    current: Option<&ThreadSnapshot>,
    cached: &[ThreadSnapshot],
    query: &ComposerMatchQuery<'_>,
) -> Option<ThreadSnapshot> {
    if let Some(existing) = current
        && match_thread(std::slice::from_ref(existing), query).is_some()
    {
        return Some(existing.clone());
    }
    match_thread(cached, query).map(|matched| matched.thread.clone())
}

fn find_slot_index(slots: &[OverlaySlot], pane_label: &str) -> Option<usize> {
    if let Some(pos) = slots.iter().position(|slot| slot.label == pane_label) {
        return Some(pos);
    }
    pane_label
        .strip_prefix("overlay-")
        .unwrap_or(pane_label)
        .parse::<usize>()
        .ok()
        .filter(|&idx| idx < slots.len())
}

fn hide_slots(app: &AppHandle, slots: &mut [OverlaySlot]) {
    for slot in slots {
        if slot.visible {
            hide_slot(app, slot);
        }
    }
}

fn hide_slot(app: &AppHandle, slot: &mut OverlaySlot) {
    if slot.hwnd != 0 {
        set_overlay_focusable(slot.hwnd, false);
        hide_overlay_window(slot.hwnd);
    } else if let Some(webview) = app.get_webview_window(&slot.label) {
        let _ = webview.hide();
    }
    slot.visible = false;
    slot.last_rect = ScreenRect::default();
}

fn spawn_overlay_slot(app: &AppHandle, pane_index: usize) -> tauri::Result<OverlaySlot> {
    let label = format!("overlay-{pane_index}");
    let url = WebviewUrl::App(format!("index.html?pane={pane_index}").into());
    let webview = WebviewWindowBuilder::new(app, &label, url)
        .title(format!("ContextHUD Overlay {pane_index}"))
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .focusable(false)
        .accept_first_mouse(true)
        .resizable(false)
        .always_on_top(false)
        .visible(false)
        .inner_size(600.0, DEFAULT_LOGICAL_BAR_HEIGHT)
        .build()?;

    let hwnd = extract_hwnd(&webview);
    if hwnd != 0 {
        configure_overlay_window(hwnd);
    }

    Ok(OverlaySlot {
        label,
        hwnd,
        visible: false,
        logical_width: DEFAULT_CORNER_PILL_WIDTH,
        logical_height: DEFAULT_LOGICAL_BAR_HEIGHT,
        last_rect: ScreenRect::default(),
    })
}

fn spawn_sub_dock_window(app: &AppHandle) -> tauri::Result<u64> {
    let url = WebviewUrl::App("index.html?view=sub-dock".into());
    let webview = WebviewWindowBuilder::new(app, SUB_DOCK_LABEL, url)
        .title("ContextHUD Subagents")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .focusable(false)
        .accept_first_mouse(true)
        .resizable(false)
        .always_on_top(false)
        .visible(false)
        .inner_size(DEFAULT_SUB_DOCK_WIDTH, DEFAULT_SUB_DOCK_HEIGHT)
        .build()?;

    let hwnd = extract_hwnd(&webview);
    if hwnd != 0 {
        configure_overlay_window(hwnd);
    }

    Ok(hwnd)
}

fn spawn_popover_window(app: &AppHandle) -> tauri::Result<u64> {
    let url = WebviewUrl::App("index.html?view=popover".into());
    let webview = WebviewWindowBuilder::new(app, POPOVER_LABEL, url)
        .title("ContextHUD Popover")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .focusable(false)
        .accept_first_mouse(true)
        .resizable(false)
        .always_on_top(false)
        .visible(false)
        .inner_size(DEFAULT_POPOVER_WIDTH, 320.0)
        .build()?;

    let hwnd = extract_hwnd(&webview);
    if hwnd != 0 {
        configure_overlay_window(hwnd);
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

#[cfg(test)]
mod tests {
    use contexthud_telemetry::{AgentMetrics, AgentRole, ComposerMatchQuery, UsageSource};

    use super::resolve_cached_pane_snapshot;
    use crate::contract::ThreadSnapshot;

    fn sample_thread(id: &str, title: &str, project: Option<&str>) -> ThreadSnapshot {
        ThreadSnapshot {
            thread_id: id.to_string(),
            title: title.to_string(),
            project_name: project.map(str::to_string),
            provider: "claudeAgent".to_string(),
            updated_at: Some("2026-12-09T12:00:00Z".to_string()),
            parent: AgentMetrics {
                id: id.to_string(),
                role: AgentRole::Parent,
                title: title.to_string(),
                provider: "claudeAgent".to_string(),
                model: Some("claude-sonnet-4-6".to_string()),
                status: "idle".to_string(),
                origin: None,
                context: None,
                cumulative: None,
                source: UsageSource::SqliteTurns,
                started_at: None,
                completed_at: None,
                updated_at: Some("2026-12-09T12:00:00Z".to_string()),
            },
            subagents: Vec::new(),
            totals: None,
            active_agent_count: 0,
            total_agent_count: 1,
            smart_cache: None,
        }
    }

    #[test]
    fn clears_stale_pane_snapshot_on_thread_switch_and_reuses_cached_match() {
        let thread_a = sample_thread("th-a", "Phase 2A", Some("ContextHUD"));
        let thread_b = sample_thread("th-b", "Phase 2C", Some("ContextHUD"));
        let cached = vec![thread_a.clone(), thread_b.clone()];

        let switched = resolve_cached_pane_snapshot(
            Some(&thread_a),
            &cached,
            &ComposerMatchQuery::new("Phase 2C").with_window_title(Some("ContextHUD / Phase 2C")),
        );
        assert_eq!(
            switched.as_ref().map(|t| t.thread_id.as_str()),
            Some("th-b")
        );

        let uncached = resolve_cached_pane_snapshot(
            Some(&thread_a),
            &cached,
            &ComposerMatchQuery::new("Brand New Thread")
                .with_window_title(Some("ContextHUD / Brand New Thread")),
        );
        assert!(uncached.is_none());
    }
}
