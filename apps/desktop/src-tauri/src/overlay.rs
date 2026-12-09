use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use contexthud_telemetry::{ComposerMatchQuery, match_thread};
use contexthud_tracker::{
    TrackingSnapshot, configure_overlay_window, geometry::overlay_rect_above, hide_overlay_window,
    set_overlay_focusable, sync_overlay_window,
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::contract::{
    EVENT_PANE_UPDATE, EVENT_SNAPSHOT_UPDATE, PanePayload, SnapshotUpdateEvent, ThreadSnapshot,
};
use crate::telemetry::{TelemetryWake, TrackedPaneKey};
use crate::tray;

const DEFAULT_LOGICAL_BAR_HEIGHT: f64 = 40.0;
const MIN_LOGICAL_HEIGHT: f64 = 34.0;
const MAX_LOGICAL_HEIGHT: f64 = 640.0;
const LOGICAL_BAR_GAP: f64 = 6.0;
const MAX_OVERLAY_PANES: usize = 6;
const MAX_CACHED_THREADS: usize = 64;

#[derive(Debug, Clone)]
struct OverlaySlot {
    label: String,
    hwnd: u64,
    visible: bool,
    logical_height: f64,
}

/// Shared overlay window pool, telemetry cache, and latest pane state managed by Tauri.
#[derive(Default)]
pub struct OverlayState {
    slots: Mutex<Vec<OverlaySlot>>,
    payloads: Mutex<HashMap<usize, PanePayload>>,
    telemetry: Mutex<HashMap<usize, ThreadSnapshot>>,
    cached_threads: Mutex<HashMap<String, ThreadSnapshot>>,
    last_tracking: Mutex<TrackingSnapshot>,
    paused: AtomicBool,
    attached: AtomicBool,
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

/// Pre-creates hidden `overlay-0` on startup so `WebView2` is warm and the app stays alive
/// even when T3 Code is closed or minimized.
pub fn prewarm(app: &AppHandle) -> tauri::Result<()> {
    let state = app.state::<OverlayState>();
    let mut slots = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if slots.is_empty() {
        let slot = spawn_overlay_slot(app, 0)?;
        slots.push(slot);
    }
    Ok(())
}

/// Pauses or resumes overlay display, hiding all panes immediately when paused.
pub fn set_paused(app: &AppHandle, paused: bool) {
    let state = app.state::<OverlayState>();
    state.paused.store(paused, Ordering::Relaxed);
    app.state::<Arc<TelemetryWake>>().set_paused(paused);
    if paused {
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

/// Updates an overlay pane's logical height so drawers/popovers grow cleanly upward above the
/// composer card and shrink back to the compact bar height when closed.
pub fn set_expanded_height(app: &AppHandle, pane_label: &str, logical_height: f64) {
    if !logical_height.is_finite() {
        return;
    }
    let clamped = logical_height.clamp(MIN_LOGICAL_HEIGHT, MAX_LOGICAL_HEIGHT);
    let state = app.state::<OverlayState>();
    let snapshot = state
        .last_tracking
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();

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

    let all_overlay_hwnds: Vec<u64> = slots.iter().map(|slot| slot.hwnd).collect();
    let slot = &mut slots[idx];
    if slot.hwnd != 0 {
        let rect = overlay_rect_above(
            composer.card_rect,
            window.rect,
            composer.dpi_scale,
            slot.logical_height,
            LOGICAL_BAR_GAP,
        );
        sync_overlay_window(slot.hwnd, window.window_id, rect, &all_overlay_hwnds);
        slot.visible = true;
    }
}

/// Temporarily enables or disables keyboard activation on a pane (used only while editing
/// the custom token cap input inside the inline Settings popover).
pub fn set_pane_focusable(app: &AppHandle, pane_label: &str, focusable: bool) {
    let state = app.state::<OverlayState>();
    let slots = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(idx) = find_slot_index(&slots, pane_label) else {
        return;
    };
    if slots[idx].hwnd != 0 {
        set_overlay_focusable(slots[idx].hwnd, focusable);
    }
}

/// Reconciles pooled overlay windows against the latest [`TrackingSnapshot`].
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
    if prev_attached != is_attached {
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

    let mut slots = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);

    let Some(window) = (!paused)
        .then_some(snapshot.window.as_ref())
        .flatten()
        .filter(|w| w.visible)
    else {
        hide_slots(app, &mut slots);
        return;
    };

    let pane_count = snapshot.composers.len().min(MAX_OVERLAY_PANES);
    if pane_count == 0 {
        hide_slots(app, &mut slots);
        return;
    }

    ensure_overlay_slots(app, &mut slots, pane_count);

    let all_overlay_hwnds: Vec<u64> = slots.iter().map(|slot| slot.hwnd).collect();
    let active_count = pane_count.min(slots.len());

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

        let query =
            ComposerMatchQuery::new(&composer.thread_title).with_window_title(Some(&window.title));
        let matched_snapshot =
            resolve_cached_pane_snapshot(telemetry.get(&idx), &cached_list, &query);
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

        if app.get_webview_window(&slot.label).is_some() {
            let _ = app.emit_to(&slot.label, EVENT_PANE_UPDATE, &payload);
        }

        if slot.hwnd != 0 {
            sync_overlay_window(slot.hwnd, window.window_id, bar_rect, &all_overlay_hwnds);
            slot.visible = true;
        }
    }

    telemetry.retain(|&idx, _| idx < active_count);
    payloads.retain(|&idx, _| idx < active_count);

    for slot in slots.iter_mut().skip(active_count) {
        if slot.visible {
            hide_slot(app, slot);
        }
    }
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

/// Applies freshly polled telemetry snapshots matched to visible composer panes, broadcasting
/// `EVENT_SNAPSHOT_UPDATE` only to panes whose live telemetry actually changed.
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
            // Skip stale poll results if the pane has already switched to a different thread.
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
            events_to_emit.push((
                label,
                SnapshotUpdateEvent {
                    pane_index: Some(*pane_index),
                    thread_id,
                    snapshot: next_snap.clone(),
                },
            ));
        }
    }

    for (label, event) in events_to_emit {
        if app.get_webview_window(&label).is_some() {
            let _ = app.emit_to(&label, EVENT_SNAPSHOT_UPDATE, &event);
        }
    }
}

/// Detaches any cross-process owner and hides every overlay window on exit or pause.
pub fn hide_all(app: &AppHandle) {
    let state = app.state::<OverlayState>();
    let mut slots = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    hide_slots(app, &mut slots);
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
    })
}

fn extract_hwnd(webview: &WebviewWindow) -> u64 {
    #[cfg(windows)]
    {
        webview.hwnd().map_or(0, |hwnd| hwnd.0 as usize as u64)
    }
    #[cfg(not(windows))]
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

        // Switching to a known cached thread immediately resolves the new thread.
        let switched = resolve_cached_pane_snapshot(
            Some(&thread_a),
            &cached,
            &ComposerMatchQuery::new("Phase 2C").with_window_title(Some("ContextHUD / Phase 2C")),
        );
        assert_eq!(
            switched.as_ref().map(|t| t.thread_id.as_str()),
            Some("th-b")
        );

        // Switching to an uncached thread clears stale Thread A data instead of keeping it.
        let uncached = resolve_cached_pane_snapshot(
            Some(&thread_a),
            &cached,
            &ComposerMatchQuery::new("Brand New Thread")
                .with_window_title(Some("ContextHUD / Brand New Thread")),
        );
        assert!(uncached.is_none());
    }
}
