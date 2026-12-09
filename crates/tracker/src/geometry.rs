use crate::model::{ScreenRect, TrackedComposer, TrackingSnapshot};

const MIN_DPI_SCALE: f64 = 0.5;
const MAX_DPI_SCALE: f64 = 6.0;

/// Converts a logical pixel dimension to physical screen pixels at `dpi_scale`.
#[must_use]
#[allow(clippy::cast_possible_truncation)]
pub fn logical_to_physical(logical: f64, dpi_scale: f64) -> i32 {
    let scale = dpi_scale.clamp(MIN_DPI_SCALE, MAX_DPI_SCALE);
    (logical * scale).round().max(1.0) as i32
}

/// Computes the physical screen rect for an overlay window anchored directly above `card_rect`.
///
/// The bottom edge stays anchored at `card_rect.y - gap`, so increasing `logical_height`
/// (e.g. when a popover opens) grows the window strictly upward without covering the composer.
#[must_use]
pub fn overlay_rect_above(
    card_rect: ScreenRect,
    window_rect: ScreenRect,
    dpi_scale: f64,
    logical_height: f64,
    logical_gap: f64,
) -> ScreenRect {
    let desired_height = logical_to_physical(logical_height, dpi_scale);
    let gap = if logical_gap <= 0.0 {
        0
    } else {
        logical_to_physical(logical_gap, dpi_scale)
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
        logical_to_physical, overlay_rect_above, snapshots_equivalent, sort_and_index_composers,
        translate_composers,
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
}
