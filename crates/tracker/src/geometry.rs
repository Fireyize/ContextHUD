use crate::model::{ScreenRect, TrackedComposer, TrackingSnapshot};

const MIN_DPI_SCALE: f64 = 0.5;
const MAX_DPI_SCALE: f64 = 6.0;
const TRAY_POINTER_OFFSET_LOGICAL: f64 = 4.0;

/// Converts a logical pixel dimension to physical screen pixels at `dpi_scale`.
#[must_use]
#[allow(clippy::cast_possible_truncation)]
pub fn logical_to_physical(logical: f64, dpi_scale: f64) -> i32 {
    let scale = dpi_scale.clamp(MIN_DPI_SCALE, MAX_DPI_SCALE);
    (logical * scale).round().max(1.0) as i32
}

/// Converts a logical pixel dimension to physical pixels, rounding up so fractional
/// DPI scales (125%, 150%, 175%) never clip a 1px border or overlap an adjacent edge.
#[must_use]
#[allow(clippy::cast_possible_truncation)]
pub fn logical_to_physical_ceil(logical: f64, dpi_scale: f64) -> i32 {
    let scale = dpi_scale.clamp(MIN_DPI_SCALE, MAX_DPI_SCALE);
    (logical * scale).ceil().max(1.0) as i32
}

/// Horizontal alignment rule for a separate popover window positioned above a HUD bar.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum PopoverAlign {
    /// Center horizontally around `ratio * bar_rect.width` (clamped inside bounds).
    Cursor(f64),
    /// Right-align with `bar_rect.right()`.
    End,
}

/// Computes the physical screen rect for an overlay window anchored directly above `card_rect`.
///
/// The bottom edge stays anchored at `card_rect.y - gap`, using ceiling rounding so the
/// bar's bottom border is never clipped at fractional DPI scales and never overlaps the card.
#[must_use]
pub fn overlay_rect_above(
    card_rect: ScreenRect,
    window_rect: ScreenRect,
    dpi_scale: f64,
    logical_height: f64,
    logical_gap: f64,
) -> ScreenRect {
    let desired_height = logical_to_physical_ceil(logical_height, dpi_scale);
    let gap = if logical_gap <= 0.0 {
        0
    } else {
        logical_to_physical_ceil(logical_gap, dpi_scale)
    };
    let bottom = card_rect.y.saturating_sub(gap);
    let raw_y = bottom.saturating_sub(desired_height);
    let (x, width, y, height) = if window_rect.is_valid() {
        let clamped_x = card_rect.x.max(window_rect.x);
        let clamped_right = card_rect.right().min(window_rect.right());
        let clamped_w = clamped_right.saturating_sub(clamped_x).max(1);
        let clamped_y = raw_y.max(window_rect.y);
        let clamped_h = bottom.saturating_sub(clamped_y).max(1);
        (clamped_x, clamped_w, clamped_y, clamped_h)
    } else {
        (card_rect.x, card_rect.width.max(1), raw_y, desired_height)
    };
    ScreenRect::new(x, y, width, height)
}

/// Computes the physical screen rect for the standalone popover window positioned cleanly
/// above `bar_rect`, without moving or resizing the bar window itself.
#[must_use]
#[allow(clippy::cast_possible_truncation)]
pub fn popover_rect_above(
    bar_rect: ScreenRect,
    window_rect: ScreenRect,
    dpi_scale: f64,
    logical_width: f64,
    logical_height: f64,
    logical_gap: f64,
    align: PopoverAlign,
) -> ScreenRect {
    let desired_w = logical_to_physical_ceil(logical_width, dpi_scale);
    let desired_h = logical_to_physical_ceil(logical_height, dpi_scale);
    let gap = if logical_gap <= 0.0 {
        0
    } else {
        logical_to_physical_ceil(logical_gap, dpi_scale)
    };
    let inset = logical_to_physical_ceil(2.0, dpi_scale);

    let (bound_left, bound_right, bound_top) = if window_rect.is_valid() {
        (
            window_rect.x.saturating_add(inset),
            window_rect.right().saturating_sub(inset),
            window_rect.y.saturating_add(inset),
        )
    } else {
        (
            bar_rect.x,
            bar_rect.right(),
            bar_rect.y.saturating_sub(desired_h).saturating_sub(gap),
        )
    };

    let avail_w = bound_right.saturating_sub(bound_left).max(1);
    let width = desired_w.min(avail_w).max(1);

    // Keep popover horizontally within the bar when the bar is wide enough; otherwise
    // allow it to spill slightly within the T3 window bounds for narrow split panes.
    let bar_left = bar_rect.x.saturating_add(inset).max(bound_left);
    let bar_right = bar_rect.right().saturating_sub(inset).min(bound_right);
    let (clamp_left, clamp_right) = if bar_right.saturating_sub(bar_left) >= width {
        (bar_left, bar_right)
    } else {
        (bound_left, bound_right)
    };

    let raw_x = match align {
        PopoverAlign::End => bar_right.saturating_sub(width),
        PopoverAlign::Cursor(ratio) => {
            let clamped_ratio = if ratio.is_finite() {
                ratio.clamp(0.0, 1.0)
            } else {
                0.5
            };
            let anchor_offset = (f64::from(bar_rect.width.max(1)) * clamped_ratio).round() as i32;
            bar_rect
                .x
                .saturating_add(anchor_offset)
                .saturating_sub(width / 2)
        }
    };
    let max_x = clamp_right.saturating_sub(width).max(clamp_left);
    let x = raw_x.clamp(clamp_left, max_x);

    let bottom = bar_rect.y.saturating_sub(gap);
    let raw_y = bottom.saturating_sub(desired_h);
    let y = raw_y.max(bound_top);
    let height = bottom.saturating_sub(y).max(1);

    ScreenRect::new(x, y, width, height)
}

/// Computes the physical screen rect for the custom dark tray popup menu anchored beside
/// `(anchor_x, anchor_y)` and clamped cleanly inside the monitor's usable `work_area`.
///
/// Prefers opening to the right of the cursor when room exists (otherwise flips cleanly to
/// the left) and above the cursor in the lower half / near a bottom taskbar (or below in the
/// upper half / near a top taskbar), avoiding spawning directly under the cursor point.
#[must_use]
pub fn tray_popup_rect(
    anchor_x: i32,
    anchor_y: i32,
    work_area: ScreenRect,
    dpi_scale: f64,
    logical_width: f64,
    logical_height: f64,
    logical_margin: f64,
) -> ScreenRect {
    let desired_w = logical_to_physical_ceil(logical_width, dpi_scale);
    let desired_h = logical_to_physical_ceil(logical_height, dpi_scale);
    let margin = if logical_margin <= 0.0 {
        0
    } else {
        logical_to_physical_ceil(logical_margin, dpi_scale)
    };
    let offset = logical_to_physical_ceil(TRAY_POINTER_OFFSET_LOGICAL, dpi_scale);

    if !work_area.is_valid() {
        return ScreenRect::new(
            anchor_x.saturating_add(offset),
            anchor_y.saturating_sub(desired_h).saturating_sub(offset),
            desired_w,
            desired_h,
        );
    }

    let min_x = work_area.x.saturating_add(margin);
    let max_right = work_area.right().saturating_sub(margin);
    let width = desired_w.min(max_right.saturating_sub(min_x).max(1));
    let max_x = max_right.saturating_sub(width).max(min_x);

    let right_x = anchor_x.saturating_add(offset).max(min_x);
    let left_x = anchor_x
        .saturating_sub(width)
        .saturating_sub(offset)
        .min(max_x);
    let x = if right_x.saturating_add(width) <= max_right {
        right_x
    } else if left_x >= min_x {
        left_x
    } else if max_right.saturating_sub(anchor_x) >= anchor_x.saturating_sub(min_x) {
        max_x
    } else {
        min_x
    };

    let min_y = work_area.y.saturating_add(margin);
    let max_bottom = work_area.bottom().saturating_sub(margin);
    let height = desired_h.min(max_bottom.saturating_sub(min_y).max(1));
    let max_y = max_bottom.saturating_sub(height).max(min_y);

    // Upper half / top taskbar opens below the cursor; lower half / bottom taskbar or
    // overflow tray opens above the cursor, flipping if the preferred side cannot fit.
    let center_y = work_area.y.saturating_add(work_area.height / 2);
    let above_y = anchor_y
        .saturating_sub(height)
        .saturating_sub(offset)
        .min(max_y);
    let below_y = anchor_y.saturating_add(offset).max(min_y);
    let y = if anchor_y < center_y {
        if below_y.saturating_add(height) <= max_bottom {
            below_y
        } else if above_y >= min_y {
            above_y
        } else {
            below_y.clamp(min_y, max_y)
        }
    } else if above_y >= min_y {
        above_y
    } else if below_y.saturating_add(height) <= max_bottom {
        below_y
    } else {
        above_y.clamp(min_y, max_y)
    };

    ScreenRect::new(x, y, width, height)
}

/// Sorts split-pane composers deterministically left-to-right (then top-to-bottom)
/// and assigns sequential `pane_index` values.
pub fn sort_and_index_composers(composers: &mut [TrackedComposer]) {
    composers.sort_by(|a, b| {
        a.card_rect
            .x
            .cmp(&b.card_rect.x)
            .then_with(|| a.card_rect.y.cmp(&b.card_rect.y))
            .then_with(|| a.thread_title.cmp(&b.thread_title))
    });
    for (idx, composer) in composers.iter_mut().enumerate() {
        composer.pane_index = idx;
    }
}

/// Shifts all cached composer bounds by `(dx, dy)` for zero-lag window drag updates.
pub fn translate_composers(composers: &mut [TrackedComposer], dx: i32, dy: i32) {
    for composer in composers {
        composer.card_rect = composer.card_rect.translate(dx, dy);
        composer.input_rect = composer.input_rect.translate(dx, dy);
    }
}

/// Compares two snapshots for meaningful UI/geometry changes (ignoring sub-0.005 DPI noise).
#[must_use]
pub fn snapshots_equivalent(a: &TrackingSnapshot, b: &TrackingSnapshot) -> bool {
    if a.window != b.window || a.composers.len() != b.composers.len() {
        return false;
    }
    a.composers
        .iter()
        .zip(&b.composers)
        .all(|(left, right)| composers_equivalent(left, right))
}

fn composers_equivalent(a: &TrackedComposer, b: &TrackedComposer) -> bool {
    a.pane_index == b.pane_index
        && a.window_id == b.window_id
        && a.thread_title == b.thread_title
        && a.raw_name == b.raw_name
        && a.card_rect == b.card_rect
        && a.input_rect == b.input_rect
        && (a.dpi_scale - b.dpi_scale).abs() < 0.005
}

#[cfg(test)]
mod tests {
    use super::{
        PopoverAlign, logical_to_physical, logical_to_physical_ceil, overlay_rect_above,
        popover_rect_above, snapshots_equivalent, sort_and_index_composers, translate_composers,
        tray_popup_rect,
    };
    use crate::model::{ScreenRect, TrackedComposer, TrackedWindow, TrackingSnapshot};

    fn make_composer(title: &str, x: i32, y: i32, w: i32, h: i32) -> TrackedComposer {
        let rect = ScreenRect::new(x, y, w, h);
        TrackedComposer {
            pane_index: 99,
            window_id: 42,
            thread_title: title.to_string(),
            raw_name: format!("Message {title}"),
            card_rect: rect,
            input_rect: rect,
            dpi_scale: 1.0,
        }
    }

    #[test]
    fn converts_logical_pixels_across_dpi_scales() {
        assert_eq!(logical_to_physical(28.0, 1.0), 28);
        assert_eq!(logical_to_physical(28.0, 1.25), 35);
        assert_eq!(logical_to_physical(28.0, 1.5), 42);
        assert_eq!(logical_to_physical(28.0, 2.0), 56);
    }

    #[test]
    fn places_overlay_directly_above_card_with_dpi_gap() {
        let window = ScreenRect::new(100, 50, 1600, 1000);
        let card = ScreenRect::new(400, 820, 720, 110);
        let bar = overlay_rect_above(card, window, 1.25, 28.0, 4.0);
        // 28 * 1.25 = 35, 4 * 1.25 = 5 -> y = 820 - 35 - 5 = 780
        assert_eq!(bar, ScreenRect::new(400, 780, 720, 35));
    }

    #[test]
    fn clamps_overlay_inside_top_of_window() {
        let window = ScreenRect::new(100, 50, 1600, 1000);
        let card = ScreenRect::new(400, 60, 720, 110);
        let bar = overlay_rect_above(card, window, 1.0, 28.0, 4.0);
        assert_eq!(bar.y, 50);
        assert_eq!(bar.bottom(), 56);
    }

    #[test]
    fn grows_expanded_overlay_strictly_upward_and_clamps_horizontally() {
        let window = ScreenRect::new(100, 50, 1000, 900);
        let card = ScreenRect::new(400, 700, 720, 110);
        let compact = overlay_rect_above(card, window, 1.5, 38.0, 6.0);
        let expanded = overlay_rect_above(card, window, 1.5, 420.0, 6.0);
        assert_eq!(compact.bottom(), expanded.bottom());
        assert!(expanded.y < compact.y);
        assert_eq!(expanded.right(), window.right());
    }

    #[test]
    fn sorts_split_panes_left_to_right_and_assigns_indices() {
        let mut panes = vec![
            make_composer("Right Subagent", 1020, 800, 600, 96),
            make_composer("Left Lead", 320, 800, 620, 96),
        ];
        sort_and_index_composers(&mut panes);
        assert_eq!(panes[0].thread_title, "Left Lead");
        assert_eq!(panes[0].pane_index, 0);
        assert_eq!(panes[1].thread_title, "Right Subagent");
        assert_eq!(panes[1].pane_index, 1);
    }

    #[test]
    fn translates_composers_by_window_drag_delta() {
        let mut panes = vec![make_composer("Lead", 300, 700, 600, 100)];
        translate_composers(&mut panes, 45, -20);
        assert_eq!(panes[0].card_rect, ScreenRect::new(345, 680, 600, 100));
        assert_eq!(panes[0].input_rect, ScreenRect::new(345, 680, 600, 100));
    }

    #[test]
    fn diffs_snapshots_accurately() {
        let window = TrackedWindow {
            window_id: 42,
            title: "ContextHUD / Lead".into(),
            rect: ScreenRect::new(0, 0, 1280, 800),
            visible: true,
            foreground: true,
        };
        let a = TrackingSnapshot {
            window: Some(window.clone()),
            composers: vec![make_composer("Lead", 300, 700, 600, 100)],
        };
        let mut b = a.clone();
        assert!(snapshots_equivalent(&a, &b));

        b.composers[0].card_rect.height = 124;
        assert!(!snapshots_equivalent(&a, &b));

        b.composers[0].card_rect.height = 100;
        b.window = Some(TrackedWindow {
            foreground: false,
            ..window
        });
        assert!(!snapshots_equivalent(&a, &b));
    }

    #[test]
    fn ceiling_dpi_conversion_prevents_bottom_edge_clipping() {
        for (logical, scale, expected) in [
            (38.0, 1.0, 38),
            (38.0, 1.25, 48),
            (37.0, 1.25, 47),
            (38.0, 1.5, 57),
            (39.0, 1.5, 59),
            (38.0, 1.75, 67),
            (38.0, 2.0, 76),
        ] {
            let physical = logical_to_physical_ceil(logical, scale);
            assert_eq!(physical, expected);
            assert!(f64::from(physical) / scale >= logical - 1e-9);
        }
    }

    #[test]
    fn places_separate_popover_cleanly_above_bar_without_moving_bar() {
        let window = ScreenRect::new(100, 50, 1400, 950);
        let card = ScreenRect::new(350, 820, 720, 110);
        let bar = overlay_rect_above(card, window, 1.25, 40.0, 6.0);

        let settings_pop =
            popover_rect_above(bar, window, 1.25, 348.0, 420.0, 8.0, PopoverAlign::End);
        assert_eq!(settings_pop.bottom(), bar.y - 10);
        assert_eq!(settings_pop.right(), bar.right() - 3);
        assert_eq!(settings_pop.width, 435);

        let cursor_pop = popover_rect_above(
            bar,
            window,
            1.25,
            348.0,
            300.0,
            8.0,
            PopoverAlign::Cursor(0.5),
        );
        assert_eq!(cursor_pop.bottom(), bar.y - 10);
        assert!(cursor_pop.x >= bar.x);
        assert!(cursor_pop.right() <= bar.right());
    }

    #[test]
    fn keeps_split_pane_popover_inside_window_when_bar_is_narrow() {
        let window = ScreenRect::new(0, 0, 1200, 900);
        let narrow_bar = ScreenRect::new(20, 760, 260, 40);
        let pop = popover_rect_above(
            narrow_bar,
            window,
            1.0,
            348.0,
            320.0,
            8.0,
            PopoverAlign::Cursor(0.2),
        );
        assert_eq!(pop.width, 348);
        assert!(pop.x >= window.x);
        assert!(pop.right() <= window.right());
        assert_eq!(pop.bottom(), narrow_bar.y - 8);
    }

    #[test]
    fn anchors_tray_popup_left_and_up_beside_bottom_right_tray_cursor() {
        let work = ScreenRect::new(0, 0, 1920, 1032);
        // Click near bottom-right taskbar tray icon at 125% DPI (offset = 5px, margin = 10px).
        let pop = tray_popup_rect(1870, 1055, work, 1.25, 252.0, 240.0, 8.0);
        assert_eq!(pop.right(), 1870 - 5);
        assert_eq!(pop.bottom(), work.bottom() - 10);
        assert!(pop.x >= work.x + 10);
        assert!(pop.y >= work.y + 10);
        assert!(!pop.contains_point(1870, 1055));
    }

    #[test]
    fn anchors_tray_popup_right_and_up_beside_overflow_tray_cursor() {
        let work = ScreenRect::new(0, 0, 1920, 1032);
        // Click in bottom-middle / overflow flyout where room exists to the right of cursor.
        let pop = tray_popup_rect(1380, 980, work, 1.25, 252.0, 240.0, 8.0);
        assert_eq!(pop.x, 1380 + 5);
        assert_eq!(pop.bottom(), 980 - 5);
        assert!(pop.right() <= work.right() - 10);
        assert!(!pop.contains_point(1380, 980));
    }

    #[test]
    fn anchors_tray_popup_below_and_beside_top_edge_cursor() {
        // Top-right taskbar cursor flips left and sits cleanly below the top taskbar.
        let top_work = ScreenRect::new(0, 48, 1920, 1032);
        let top_right = tray_popup_rect(1800, 24, top_work, 1.0, 252.0, 240.0, 8.0);
        assert_eq!(top_right.right(), 1800 - 4);
        assert_eq!(top_right.y, top_work.y + 8);
        assert!(!top_right.contains_point(1800, 24));

        // Top-left cursor inside the monitor opens right and directly below the cursor.
        let work = ScreenRect::new(0, 0, 1920, 1032);
        let top_left = tray_popup_rect(400, 20, work, 1.0, 252.0, 240.0, 8.0);
        assert_eq!(top_left.x, 400 + 4);
        assert_eq!(top_left.y, 20 + 4);
        assert!(!top_left.contains_point(400, 20));
    }
}
