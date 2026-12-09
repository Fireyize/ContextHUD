use std::collections::HashMap;
use std::sync::Mutex;

use contexthud_tracker::{
    TrackingSnapshot, configure_overlay_window, geometry::overlay_rect_above, hide_overlay_window,
    sync_overlay_window,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const OVERLAY_EVENT: &str = "contexthud:pane-update";

const LOGICAL_BAR_HEIGHT: f64 = 28.0;
const LOGICAL_BAR_GAP: f64 = 4.0;
const MAX_OVERLAY_PANES: usize = 6;

/// Live state delivered to each overlay pane's `WebView`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PanePayload {
    pub pane_index: usize,
    pub pane_count: usize,
    pub thread_title: String,
    pub card_width: i32,
    pub card_height: i32,
    pub card_x: i32,
    pub card_y: i32,
    pub dpi_scale: f64,
    pub foreground: bool,
}

#[derive(Debug, Clone)]
struct OverlaySlot {
    label: String,
    hwnd: u64,
    visible: bool,
}

/// Shared overlay window pool and latest pane payloads managed by Tauri.
#[derive(Default)]
pub struct OverlayState {
    slots: Mutex<Vec<OverlaySlot>>,
    payloads: Mutex<HashMap<usize, PanePayload>>,
}

impl OverlayState {
    #[must_use]
    pub fn pane_payload(&self, pane_index: usize) -> Option<PanePayload> {
        self.payloads
            .lock()
            .ok()
            .and_then(|map| map.get(&pane_index).cloned())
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

/// Reconciles pooled overlay windows against the latest [`TrackingSnapshot`].
/// Must be called on Tauri's main UI thread.
pub fn apply_snapshot(app: &AppHandle, snapshot: &TrackingSnapshot) {
    let state = app.state::<OverlayState>();
    let mut slots = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);

    let Some(window) = snapshot.window.as_ref().filter(|w| w.visible) else {
        hide_slots(app, &mut slots);
        return;
    };

    let pane_count = snapshot.composers.len().min(MAX_OVERLAY_PANES);
    if pane_count == 0 {
        hide_slots(app, &mut slots);
        return;
    }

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

    let all_overlay_hwnds: Vec<u64> = slots.iter().map(|slot| slot.hwnd).collect();
    let active_count = pane_count.min(slots.len());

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
            LOGICAL_BAR_HEIGHT,
            LOGICAL_BAR_GAP,
        );

        let payload = PanePayload {
            pane_index: idx,
            pane_count: active_count,
            thread_title: composer.thread_title.clone(),
            card_width: composer.card_rect.width,
            card_height: composer.card_rect.height,
            card_x: composer.card_rect.x,
            card_y: composer.card_rect.y,
            dpi_scale: composer.dpi_scale,
            foreground: window.foreground,
        };
        payloads.insert(idx, payload.clone());

        if app.get_webview_window(&slot.label).is_some() {
            let _ = app.emit_to(&slot.label, OVERLAY_EVENT, &payload);
        }

        if slot.hwnd != 0 {
            sync_overlay_window(slot.hwnd, window.window_id, bar_rect, &all_overlay_hwnds);
            slot.visible = true;
        }
    }

    for slot in slots.iter_mut().skip(active_count) {
        if slot.visible {
            hide_slot(app, slot);
        }
    }
}

/// Detaches any cross-process owner and hides every overlay window on exit.
pub fn hide_all(app: &AppHandle) {
    let state = app.state::<OverlayState>();
    let mut slots = state
        .slots
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    hide_slots(app, &mut slots);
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
        .inner_size(600.0, LOGICAL_BAR_HEIGHT)
        .build()?;

    let _ = webview.set_ignore_cursor_events(true);
    let hwnd = extract_hwnd(&webview);
    if hwnd != 0 {
        configure_overlay_window(hwnd);
    }

    Ok(OverlaySlot {
        label,
        hwnd,
        visible: false,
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
