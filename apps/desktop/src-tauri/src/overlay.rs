use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use contexthud_telemetry::{ComposerMatchQuery, match_thread};
use contexthud_tracker::{
    ScreenRect, TrackingSnapshot, accessibility_trusted, configure_overlay_window,
    foreground_window_id,
    geometry::{PopoverAlign, overlay_rect_above, popover_rect_above},
    hide_overlay_window, read_pointer_and_escape_state, set_overlay_focusable, sync_overlay_window,
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::contract::{
    EVENT_PANE_UPDATE, EVENT_POPOVER_STATE, EVENT_SNAPSHOT_UPDATE, PanePayload,
    PopoverStatePayload, SnapshotUpdateEvent, ThreadSnapshot,
};
use crate::telemetry::{TelemetryWake, TrackedPaneKey};
use crate::tray;

pub const POPOVER_LABEL: &str = "popover";

const DEFAULT_LOGICAL_BAR_HEIGHT: f64 = 40.0;
const MIN_LOGICAL_BAR_HEIGHT: f64 = 36.0;
const MAX_LOGICAL_BAR_HEIGHT: f64 = 96.0;
const LOGICAL_BAR_GAP: f64 = 6.0;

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

/// Shared overlay window pool, standalone popover window, telemetry cache, and latest pane state.
#[derive(Default)]
pub struct OverlayState {
    slots: Mutex<Vec<OverlaySlot>>,
    popover: Mutex<PopoverSlot>,
    payloads: Mutex<HashMap<usize, PanePayload>>,
    telemetry: Mutex<HashMap<usize, ThreadSnapshot>>,
    cached_threads: Mutex<HashMap<String, ThreadSnapshot>>,
    last_tracking: Mutex<TrackingSnapshot>,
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

/// Pre-creates hidden `overlay-0` and `popover` windows on startup so `WebView2` is warm
/// and the app stays alive even when T3 Code is closed or minimized.
pub fn prewarm(app: &AppHandle) -> tauri::Result<()> {
    let state = app.state::<OverlayState>();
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

    Ok(())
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
    if !logical_height.is_finite() {
        return;
    }
    let clamped = logical_height.clamp(MIN_LOGICAL_BAR_HEIGHT, MAX_LOGICAL_BAR_HEIGHT);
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

    let mut slots = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(idx) = find_slot_index(&slots, pane_label) else {
        return;
    };
    if (slots[idx].logical_height - clamped).abs() < 0.5 {
        return;
    }
    slots[idx].logical_height = clamped;

    if state.is_paused() {
        return;
    }

    let Some(window) = snapshot.window.as_ref().filter(|w| w.visible) else {
        return;
    };
    let Some(composer) = snapshot.composers.get(idx) else {
        return;
    };

    let all_hud_hwnds = collect_hud_hwnds(&slots, popover_hwnd);
    let promote_topmost = is_hud_foreground(window.foreground, popover_hwnd);
    let slot = &mut slots[idx];
    if slot.hwnd != 0 {
        let rect = overlay_rect_above(
            composer.card_rect,
            window.rect,
            composer.dpi_scale,
            slot.logical_height,
            LOGICAL_BAR_GAP,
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

    // Keep an open popover anchored cleanly above the updated bar edge.
    resync_open_popover(app, &snapshot);
}

/// Returns the current [`PopoverStatePayload`] so the `popover` window can hydrate on load.
#[must_use]
pub fn get_popover_state(app: &AppHandle) -> PopoverStatePayload {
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
    let pane = state.pane_payload(active_clone.pane_index);
    build_popover_payload(&active_clone, &snapshot, bar_rect, pane)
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
    let sanitized_align = if align == "cursor" { "cursor" } else { "end" };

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
    let pane = state.pane_payload(pane_index);
    let payload = build_popover_payload(&active, &snapshot, bar_rect, pane);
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

/// Reconciles pooled compact bar windows and any open standalone popover against [`TrackingSnapshot`].
/// Must be called on Tauri's main UI thread.
pub fn apply_snapshot(app: &AppHandle, snapshot: &TrackingSnapshot) {
    let state = app.state::<OverlayState>();
    {
        let mut last = state
            .last_tracking
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *last = snapshot.clone();
    }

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

    let Some(window) = (!paused)
        .then_some(snapshot.window.as_ref())
        .flatten()
        .filter(|w| w.visible)
    else {
        state.last_t3_foreground.store(false, Ordering::Relaxed);
        close_popover(app);
        let mut slots = state
            .slots
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        hide_slots(app, &mut slots);
        return;
    };

    let pane_count = snapshot.composers.len().min(MAX_OVERLAY_PANES);
    if pane_count == 0 {
        state.last_t3_foreground.store(false, Ordering::Relaxed);
        close_popover(app);
        let mut slots = state
            .slots
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        hide_slots(app, &mut slots);
        return;
    }

    let promote_topmost = is_hud_foreground(window.foreground, popover_hwnd);
    let prev_fg = state
        .last_t3_foreground
        .swap(promote_topmost, Ordering::Relaxed);
    if prev_fg && !promote_topmost {
        close_popover(app);
    }

    let (active_count, pane_events) = sync_visible_bars(
        app,
        &state,
        snapshot,
        window,
        pane_count,
        popover_hwnd,
        promote_topmost,
        &cached_list,
    );

    for (label, payload) in &pane_events {
        if app.get_webview_window(label).is_some() {
            let _ = app.emit_to(label, EVENT_PANE_UPDATE, payload);
        }
    }

    sync_popover_after_snapshot(app, &state, snapshot, active_count, &pane_events);
}

#[allow(clippy::too_many_arguments)]
fn sync_visible_bars(
    app: &AppHandle,
    state: &OverlayState,
    snapshot: &TrackingSnapshot,
    window: &contexthud_tracker::TrackedWindow,
    pane_count: usize,
    popover_hwnd: u64,
    promote_topmost: bool,
    cached_list: &[ThreadSnapshot],
) -> (usize, Vec<(String, PanePayload)>) {
    let mut slots = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    ensure_overlay_slots(app, &mut slots, pane_count);

    let all_hud_hwnds = collect_hud_hwnds(&slots, popover_hwnd);
    let active_count = pane_count.min(slots.len());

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
            let bar_rect = overlay_rect_above(
                composer.card_rect,
                window.rect,
                composer.dpi_scale,
                slot.logical_height,
                LOGICAL_BAR_GAP,
            );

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

            let payload = build_pane_payload(
                idx,
                active_count,
                &slot.label,
                composer,
                window,
                matched_snapshot,
            );
            payloads.insert(idx, payload.clone());
            pane_events.push((slot.label.clone(), payload));

            if slot.hwnd != 0 {
                sync_overlay_window(
                    slot.hwnd,
                    window.window_id,
                    bar_rect,
                    &all_hud_hwnds,
                    promote_topmost,
                    false,
                );
                slot.visible = true;
                slot.last_rect = bar_rect;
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

    (active_count, pane_events)
}

fn sync_popover_after_snapshot(
    app: &AppHandle,
    state: &OverlayState,
    snapshot: &TrackingSnapshot,
    active_count: usize,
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
        if pop_pane_idx >= active_count {
            close_popover(app);
        } else {
            if let Some((_, payload)) = pane_events.get(pop_pane_idx)
                && app.get_webview_window(POPOVER_LABEL).is_some()
            {
                let _ = app.emit_to(POPOVER_LABEL, EVENT_PANE_UPDATE, payload);
            }
            resync_open_popover(app, snapshot);
        }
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

    {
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
}

/// Hides every overlay bar and closes any open popover on pause or exit.
pub fn hide_all(app: &AppHandle) {
    close_popover(app);
    let state = app.state::<OverlayState>();
    let mut slots = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    hide_slots(app, &mut slots);
}

/// Hides and closes all overlay and popover windows cleanly before process exit.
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
}

fn resync_open_popover(app: &AppHandle, snapshot: &TrackingSnapshot) {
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
        (collect_hud_hwnds(&slots, popover_hwnd), slot.last_rect)
    };
    if !bar_rect.is_valid() {
        return;
    }

    let align = if active.align == "cursor" {
        PopoverAlign::Cursor(active.click_ratio)
    } else {
        PopoverAlign::End
    };
    let pop_rect = popover_rect_above(
        bar_rect,
        window.rect,
        composer.dpi_scale,
        active.logical_width,
        active.logical_height,
        LOGICAL_POPOVER_GAP,
        align,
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

                    if !in_popover && !in_any_bar {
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
    bar_rect: ScreenRect,
    pane: Option<PanePayload>,
) -> PopoverStatePayload {
    let scale = snapshot
        .composers
        .get(active.pane_index)
        .map_or(1.0, |c| c.dpi_scale.max(0.5));
    let window_y = snapshot.window.as_ref().map_or(0, |w| w.rect.y);
    let available_above = if bar_rect.is_valid() {
        (f64::from(bar_rect.y.saturating_sub(window_y)) / scale).floor() - 18.0
    } else {
        460.0
    };
    let max_height = available_above.clamp(180.0, 460.0);

    let origin_css = if active.align == "end" {
        "bottom right".to_string()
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
    };

    PopoverStatePayload {
        open_id: active.open_id,
        mode: active.mode.clone(),
        pane_index: active.pane_index,
        trigger: active.trigger.clone(),
        align: active.align.clone(),
        click_ratio: active.click_ratio,
        max_height,
        origin_css,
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

fn collect_hud_hwnds(slots: &[OverlaySlot], popover_hwnd: u64) -> Vec<u64> {
    let mut hwnds: Vec<u64> = slots
        .iter()
        .map(|slot| slot.hwnd)
        .filter(|&h| h != 0)
        .collect();
    if popover_hwnd != 0 {
        hwnds.push(popover_hwnd);
    }
    hwnds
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

fn build_pane_payload(
    pane_index: usize,
    pane_count: usize,
    pane_label: &str,
    composer: &contexthud_tracker::TrackedComposer,
    window: &contexthud_tracker::TrackedWindow,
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
        logical_height: DEFAULT_LOGICAL_BAR_HEIGHT,
        last_rect: ScreenRect::default(),
    })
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
