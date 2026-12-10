use crate::model::{ScreenRect, TrackedComposer, TrackingSnapshot};

const MIN_DPI_SCALE: f64 = 0.5;
const MAX_DPI_SCALE: f64 = 6.0;
const TRAY_POINTER_OFFSET_LOGICAL: f64 = 4.0;

pub const CORNER_EDGE_LOGICAL: f64 = 14.0;
pub const CORNER_TOP_INSET_LOGICAL: f64 = 44.0;
pub const CORNER_COMPOSER_GAP_LOGICAL: f64 = 8.0;

pub const SUB_DOCK_MIN_RIGHT_GUTTER_LOGICAL: f64 = 224.0;
pub const SUB_DOCK_COMPOSER_GAP_LOGICAL: f64 = 14.0;
pub const SUB_DOCK_EDGE_INSET_LOGICAL: f64 = 14.0;
pub const SUB_DOCK_TOP_INSET_LOGICAL: f64 = 56.0;
pub const SUB_DOCK_MIN_WIDTH_LOGICAL: f64 = 196.0;
pub const SUB_DOCK_MAX_WIDTH_LOGICAL: f64 = 252.0;
pub const SUB_DOCK_MIN_MAX_HEIGHT_LOGICAL: f64 = 180.0;
pub const SUB_DOCK_MAX_HEIGHT_LOGICAL: f64 = 360.0;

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

/// Horizontal alignment rule for a separate popover window positioned above or below a HUD bar/pill.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum PopoverAlign {
    /// Left-align with `bar_rect.x`.
    Start,
    /// Center horizontally around `ratio * bar_rect.width` (clamped inside bounds).
    Cursor(f64),
    /// Right-align with `bar_rect.right()`.
    End,
}

/// One of the four floating corner pill positions inside T3 Code's window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CornerPosition {
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

impl CornerPosition {
    #[must_use]
    pub const fn is_top(self) -> bool {
        matches!(self, Self::TopLeft | Self::TopRight)
    }

    #[must_use]
    pub const fn is_bottom(self) -> bool {
        matches!(self, Self::BottomLeft | Self::BottomRight)
    }

    #[must_use]
    pub const fn is_left(self) -> bool {
        matches!(self, Self::TopLeft | Self::BottomLeft)
    }

    #[must_use]
    pub const fn is_right(self) -> bool {
        matches!(self, Self::TopRight | Self::BottomRight)
    }
}

/// Computed placement for a corner pill overlay window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CornerPillPlacement {
    pub rect: ScreenRect,
    /// True when a bottom-corner pill was lifted above a colliding composer card.
    pub lifted: bool,
}

/// Computed placement and sizing limits for the floating right-margin subagent side dock.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SubDockGeometry {
    pub rect: ScreenRect,
    pub logical_width: f64,
    pub max_logical_height: f64,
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
        PopoverAlign::Start => bar_left,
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

/// Computes the physical screen rect for the standalone popover window positioned cleanly
/// below `bar_rect` (used for `top-left` and `top-right` corner pills).
#[must_use]
#[allow(clippy::cast_possible_truncation)]
pub fn popover_rect_below(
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

    let (bound_left, bound_right, bound_bottom) = if window_rect.is_valid() {
        (
            window_rect.x.saturating_add(inset),
            window_rect.right().saturating_sub(inset),
            window_rect.bottom().saturating_sub(inset),
        )
    } else {
        (
            bar_rect.x,
            bar_rect.right(),
            bar_rect
                .bottom()
                .saturating_add(gap)
                .saturating_add(desired_h),
        )
    };

    let avail_w = bound_right.saturating_sub(bound_left).max(1);
    let width = desired_w.min(avail_w).max(1);

    let bar_left = bar_rect.x.saturating_add(inset).max(bound_left);
    let bar_right = bar_rect.right().saturating_sub(inset).min(bound_right);
    let (clamp_left, clamp_right) = if bar_right.saturating_sub(bar_left) >= width {
        (bar_left, bar_right)
    } else {
        (bound_left, bound_right)
    };

    let raw_x = match align {
        PopoverAlign::Start => bar_left,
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

    let y = bar_rect.bottom().saturating_add(gap);
    let height = desired_h.min(bound_bottom.saturating_sub(y).max(1)).max(1);

    ScreenRect::new(x, y, width, height)
}

/// Computes the maximum logical width a corner pill can occupy at its resting corner
/// without colliding with any bottom-band composer card or overflowing `window_rect`.
#[must_use]
pub fn corner_pill_available_width_logical(
    corner: CornerPosition,
    window_rect: ScreenRect,
    composer_rects: &[ScreenRect],
    dpi_scale: f64,
    logical_height: f64,
) -> Option<f64> {
    if !window_rect.is_valid() {
        return None;
    }
    let scale = dpi_scale.clamp(MIN_DPI_SCALE, MAX_DPI_SCALE);
    let edge = logical_to_physical_ceil(CORNER_EDGE_LOGICAL, scale);
    let min_x = window_rect.x.saturating_add(edge);
    let max_right = window_rect.right().saturating_sub(edge);
    let inner_w_px = max_right.saturating_sub(min_x).max(1);
    let mut max_w_px = inner_w_px;

    if corner.is_bottom() {
        let pill_h = logical_to_physical_ceil(logical_height, scale);
        let gap = logical_to_physical_ceil(CORNER_COMPOSER_GAP_LOGICAL, scale);
        let rest_bottom = window_rect.bottom().saturating_sub(edge);
        let rest_top = rest_bottom.saturating_sub(pill_h);

        for c in composer_rects.iter().copied().filter(|r| r.is_valid()) {
            let overlaps_y =
                rest_top < c.bottom().saturating_add(gap) && rest_bottom > c.y.saturating_sub(gap);
            if !overlaps_y {
                continue;
            }
            if corner.is_right() {
                if c.x.saturating_sub(gap) < max_right {
                    let gutter = max_right
                        .saturating_sub(c.right().saturating_add(gap))
                        .max(0);
                    max_w_px = max_w_px.min(gutter);
                }
            } else if c.right().saturating_add(gap) > min_x {
                let gutter = c.x.saturating_sub(gap).saturating_sub(min_x).max(0);
                max_w_px = max_w_px.min(gutter);
            }
        }
    }

    Some(f64::from(max_w_px) / scale)
}

/// Computes the physical screen rect for a floating corner pill inside `window_rect`.
///
/// Top corners stay inset by 44px logical from the top edge so they never cover T3 Code's
/// title bar or window controls. Bottom corners sit 14px inset from the bottom edge and
/// automatically lift above any colliding composer card if the squeezed pill still overlaps.
#[must_use]
pub fn corner_pill_rect(
    corner: CornerPosition,
    window_rect: ScreenRect,
    composer_rects: &[ScreenRect],
    dpi_scale: f64,
    logical_width: f64,
    logical_height: f64,
) -> CornerPillPlacement {
    let scale = dpi_scale.clamp(MIN_DPI_SCALE, MAX_DPI_SCALE);
    let edge = logical_to_physical_ceil(CORNER_EDGE_LOGICAL, scale);
    let top_inset = logical_to_physical_ceil(CORNER_TOP_INSET_LOGICAL, scale);
    let gap = logical_to_physical_ceil(CORNER_COMPOSER_GAP_LOGICAL, scale);
    let desired_w = logical_to_physical_ceil(logical_width, scale);
    let desired_h = logical_to_physical_ceil(logical_height, scale);

    if !window_rect.is_valid() {
        return CornerPillPlacement {
            rect: ScreenRect::new(0, 0, desired_w, desired_h),
            lifted: false,
        };
    }

    let min_x = window_rect.x.saturating_add(edge);
    let max_right = window_rect.right().saturating_sub(edge);
    let width = desired_w.min(max_right.saturating_sub(min_x).max(1)).max(1);
    let x = if corner.is_left() {
        min_x
    } else {
        max_right.saturating_sub(width).max(min_x)
    };

    let min_y = window_rect.y.saturating_add(top_inset);
    let max_bottom = window_rect.bottom().saturating_sub(edge);
    let height = desired_h
        .min(max_bottom.saturating_sub(min_y).max(1))
        .max(1);

    if corner.is_top() {
        return CornerPillPlacement {
            rect: ScreenRect::new(x, min_y, width, height),
            lifted: false,
        };
    }

    let rest_y = max_bottom.saturating_sub(height).max(min_y);
    let rest_rect = ScreenRect::new(x, rest_y, width, height);

    let colliding_top = composer_rects
        .iter()
        .copied()
        .filter(|c| c.is_valid())
        .filter(|c| {
            let overlaps_x = rest_rect.x < c.right().saturating_add(gap)
                && rest_rect.right() > c.x.saturating_sub(gap);
            let overlaps_y = rest_rect.y < c.bottom().saturating_add(gap)
                && rest_rect.bottom() > c.y.saturating_sub(gap);
            overlaps_x && overlaps_y
        })
        .map(|c| c.y)
        .min();

    if let Some(composer_top) = colliding_top {
        let lifted_bottom = composer_top.saturating_sub(gap);
        let lifted_y = lifted_bottom.saturating_sub(height).max(min_y);
        let lifted_h = height
            .min(lifted_bottom.saturating_sub(lifted_y).max(1))
            .max(1);
        CornerPillPlacement {
            rect: ScreenRect::new(x, lifted_y, width, lifted_h),
            lifted: true,
        }
    } else {
        CornerPillPlacement {
            rect: rest_rect,
            lifted: false,
        }
    }
}

/// Computes the physical screen rect and sizing limits for the floating subagent side dock
/// in the right chat margin beside `card_rect`.
///
/// Returns `None` when the right gutter between `card_rect.right()` and `pane_bounds.right()`
/// is narrower than 224 logical px (matching v0.2.9).
#[must_use]
pub fn subagent_side_dock_rect(
    card_rect: ScreenRect,
    pane_bounds: ScreenRect,
    dpi_scale: f64,
    logical_height: f64,
) -> Option<SubDockGeometry> {
    if !card_rect.is_valid() || !pane_bounds.is_valid() {
        return None;
    }

    let scale = dpi_scale.clamp(MIN_DPI_SCALE, MAX_DPI_SCALE);
    let right_gutter_px = pane_bounds.right().saturating_sub(card_rect.right()).max(0);
    let right_gutter_logical = f64::from(right_gutter_px) / scale;
    if right_gutter_logical < SUB_DOCK_MIN_RIGHT_GUTTER_LOGICAL {
        return None;
    }

    let logical_width = (right_gutter_logical
        - (SUB_DOCK_COMPOSER_GAP_LOGICAL + SUB_DOCK_EDGE_INSET_LOGICAL))
        .clamp(SUB_DOCK_MIN_WIDTH_LOGICAL, SUB_DOCK_MAX_WIDTH_LOGICAL);
    let width = logical_to_physical_ceil(logical_width, scale);
    let gap_x = logical_to_physical_ceil(SUB_DOCK_COMPOSER_GAP_LOGICAL, scale);
    let edge_inset = logical_to_physical_ceil(SUB_DOCK_EDGE_INSET_LOGICAL, scale);
    let top_inset = logical_to_physical_ceil(SUB_DOCK_TOP_INSET_LOGICAL, scale);

    let max_right = pane_bounds.right().saturating_sub(edge_inset);
    let x = card_rect
        .right()
        .saturating_add(gap_x)
        .min(max_right.saturating_sub(width).max(pane_bounds.x));

    let bottom = card_rect
        .bottom()
        .min(pane_bounds.bottom().saturating_sub(edge_inset));
    let min_top = pane_bounds.y.saturating_add(top_inset);
    let avail_h_logical = (f64::from(bottom.saturating_sub(min_top).max(1)) / scale).floor();
    let max_logical_height =
        avail_h_logical.clamp(SUB_DOCK_MIN_MAX_HEIGHT_LOGICAL, SUB_DOCK_MAX_HEIGHT_LOGICAL);

    let desired_h_logical = if logical_height.is_finite() {
        logical_height.clamp(36.0, max_logical_height)
    } else {
        SUB_DOCK_MIN_MAX_HEIGHT_LOGICAL
    };
    let height = logical_to_physical_ceil(desired_h_logical, scale)
        .min(bottom.saturating_sub(pane_bounds.y).max(1))
        .max(1);
    let y = bottom.saturating_sub(height).max(pane_bounds.y);

    Some(SubDockGeometry {
        rect: ScreenRect::new(x, y, width, height),
        logical_width,
        max_logical_height,
    })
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
        CornerPosition, PopoverAlign, corner_pill_available_width_logical, corner_pill_rect,
        logical_to_physical, logical_to_physical_ceil, overlay_rect_above, popover_rect_above,
        popover_rect_below, snapshots_equivalent, sort_and_index_composers,
        subagent_side_dock_rect, translate_composers, tray_popup_rect,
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

    #[test]
    fn places_all_four_corner_pills_with_top_titlebar_inset_and_edge_margins() {
        let window = ScreenRect::new(100, 50, 1400, 900);
        // Composer centered cleanly away from all four corners.
        let composer = ScreenRect::new(450, 780, 620, 100);

        let top_left = corner_pill_rect(
            CornerPosition::TopLeft,
            window,
            &[composer],
            1.0,
            260.0,
            34.0,
        );
        assert!(!top_left.lifted);
        assert_eq!(top_left.rect, ScreenRect::new(114, 94, 260, 34));

        let top_right = corner_pill_rect(
            CornerPosition::TopRight,
            window,
            &[composer],
            1.0,
            260.0,
            34.0,
        );
        assert!(!top_right.lifted);
        assert_eq!(
            top_right.rect,
            ScreenRect::new(1500 - 14 - 260, 94, 260, 34)
        );

        let bottom_left = corner_pill_rect(
            CornerPosition::BottomLeft,
            window,
            &[composer],
            1.0,
            260.0,
            34.0,
        );
        assert!(!bottom_left.lifted);
        assert_eq!(
            bottom_left.rect,
            ScreenRect::new(114, 950 - 14 - 34, 260, 34)
        );

        let bottom_right = corner_pill_rect(
            CornerPosition::BottomRight,
            window,
            &[composer],
            1.0,
            260.0,
            34.0,
        );
        assert!(!bottom_right.lifted);
        assert_eq!(
            bottom_right.rect,
            ScreenRect::new(1500 - 14 - 260, 950 - 14 - 34, 260, 34)
        );
    }

    #[test]
    fn lifts_bottom_corner_pill_above_colliding_composer_and_reports_squeeze_budget() {
        let window = ScreenRect::new(0, 0, 960, 800);
        // Composer leaves 160px to the right edge (minus 14px inset and 8px gap = 138px budget).
        let composer = ScreenRect::new(120, 680, 680, 100);

        let budget = corner_pill_available_width_logical(
            CornerPosition::BottomRight,
            window,
            &[composer],
            1.0,
            34.0,
        );
        assert_eq!(budget, Some(138.0));

        // Pill narrower than budget stays in the resting bottom-right corner.
        let fits = corner_pill_rect(
            CornerPosition::BottomRight,
            window,
            &[composer],
            1.0,
            130.0,
            34.0,
        );
        assert!(!fits.lifted);
        assert_eq!(fits.rect.bottom(), 800 - 14);

        // Pill wider than budget lifts cleanly 8px above the composer top.
        let collides = corner_pill_rect(
            CornerPosition::BottomRight,
            window,
            &[composer],
            1.0,
            200.0,
            34.0,
        );
        assert!(collides.lifted);
        assert_eq!(collides.rect.bottom(), composer.y - 8);
        assert_eq!(collides.rect.right(), window.right() - 14);

        // Bottom-left collision lifts cleanly above the same composer.
        let collides_left = corner_pill_rect(
            CornerPosition::BottomLeft,
            window,
            &[composer],
            1.0,
            180.0,
            34.0,
        );
        assert!(collides_left.lifted);
        assert_eq!(collides_left.rect.bottom(), composer.y - 8);
        assert_eq!(collides_left.rect.x, window.x + 14);
    }

    #[test]
    fn positions_popovers_below_top_corners_and_above_bottom_corners_clamped_in_window() {
        let window = ScreenRect::new(100, 50, 1200, 850);

        let top_left_pill =
            corner_pill_rect(CornerPosition::TopLeft, window, &[], 1.0, 220.0, 34.0).rect;
        let top_left_pop = popover_rect_below(
            top_left_pill,
            window,
            1.0,
            348.0,
            360.0,
            8.0,
            PopoverAlign::Start,
        );
        assert_eq!(top_left_pop.y, top_left_pill.bottom() + 8);
        assert_eq!(top_left_pop.x, top_left_pill.x + 2);
        assert!(top_left_pop.right() <= window.right() - 2);
        assert!(top_left_pop.bottom() <= window.bottom() - 2);

        let top_right_pill =
            corner_pill_rect(CornerPosition::TopRight, window, &[], 1.0, 220.0, 34.0).rect;
        let top_right_pop = popover_rect_below(
            top_right_pill,
            window,
            1.0,
            348.0,
            360.0,
            8.0,
            PopoverAlign::End,
        );
        assert_eq!(top_right_pop.y, top_right_pill.bottom() + 8);
        assert_eq!(top_right_pop.right(), top_right_pill.right() - 2);
        assert!(top_right_pop.x >= window.x + 2);

        let bottom_left_pill =
            corner_pill_rect(CornerPosition::BottomLeft, window, &[], 1.0, 220.0, 34.0).rect;
        let bottom_left_pop = popover_rect_above(
            bottom_left_pill,
            window,
            1.0,
            348.0,
            360.0,
            8.0,
            PopoverAlign::Start,
        );
        assert_eq!(bottom_left_pop.bottom(), bottom_left_pill.y - 8);
        assert_eq!(bottom_left_pop.x, bottom_left_pill.x + 2);
        assert!(bottom_left_pop.y >= window.y + 2);

        let bottom_right_pill =
            corner_pill_rect(CornerPosition::BottomRight, window, &[], 1.0, 220.0, 34.0).rect;
        let bottom_right_pop = popover_rect_above(
            bottom_right_pill,
            window,
            1.0,
            348.0,
            360.0,
            8.0,
            PopoverAlign::End,
        );
        assert_eq!(bottom_right_pop.bottom(), bottom_right_pill.y - 8);
        assert_eq!(bottom_right_pop.right(), bottom_right_pill.right() - 2);

        // Short window clamps top-corner popover height cleanly inside bottom bound.
        let short_window = ScreenRect::new(0, 0, 800, 300);
        let top_pill =
            corner_pill_rect(CornerPosition::TopLeft, short_window, &[], 1.0, 200.0, 34.0).rect;
        let clamped_below = popover_rect_below(
            top_pill,
            short_window,
            1.0,
            348.0,
            420.0,
            8.0,
            PopoverAlign::Start,
        );
        assert_eq!(clamped_below.y, top_pill.bottom() + 8);
        assert_eq!(clamped_below.bottom(), short_window.bottom() - 2);
    }

    #[test]
    fn places_subagent_side_dock_only_when_right_gutter_meets_224_logical_threshold() {
        let window = ScreenRect::new(0, 0, 1400, 900);
        // Right gutter = 1400 - 1100 = 300px logical (>= 224) -> dock width clamped to 252.
        let wide_card = ScreenRect::new(380, 760, 720, 120);
        let dock = subagent_side_dock_rect(wide_card, window, 1.0, 220.0)
            .expect("dock should show when right gutter is 300px");
        assert!((dock.logical_width - 252.0).abs() < 1e-6);
        assert!((dock.max_logical_height - 360.0).abs() < 1e-6);
        assert_eq!(dock.rect.x, wide_card.right() + 14);
        assert_eq!(dock.rect.bottom(), wide_card.bottom());
        assert_eq!(dock.rect.width, 252);
        assert_eq!(dock.rect.height, 220);

        // Narrower gutter = 224px exact -> dock width = 224 - 28 = 196.
        let exact_card = ScreenRect::new(456, 760, 720, 120);
        let exact_dock = subagent_side_dock_rect(exact_card, window, 1.0, 180.0)
            .expect("dock should show at exact 224px threshold");
        assert!((exact_dock.logical_width - 196.0).abs() < 1e-6);
        assert_eq!(exact_dock.rect.right(), window.right() - 14);

        // Right gutter = 223px (< 224) -> hidden.
        let narrow_card = ScreenRect::new(457, 760, 720, 120);
        assert!(subagent_side_dock_rect(narrow_card, window, 1.0, 180.0).is_none());

        // High DPI (1.5x): physical gutter 330px = 220 logical px (< 224) -> hidden.
        let hidpi_window = ScreenRect::new(0, 0, 2100, 1350);
        let hidpi_narrow_card = ScreenRect::new(690, 1140, 1080, 180);
        assert!(subagent_side_dock_rect(hidpi_narrow_card, hidpi_window, 1.5, 200.0).is_none());

        // High DPI (1.5x): physical gutter 360px = 240 logical px (>= 224) -> visible.
        let hidpi_wide_card = ScreenRect::new(660, 1140, 1080, 180);
        let hidpi_dock = subagent_side_dock_rect(hidpi_wide_card, hidpi_window, 1.5, 200.0)
            .expect("dock should show at 240 logical px gutter on 1.5x DPI");
        assert!((hidpi_dock.logical_width - 212.0).abs() < 1e-6);
        assert_eq!(hidpi_dock.rect.x, hidpi_wide_card.right() + 21);
    }
}
