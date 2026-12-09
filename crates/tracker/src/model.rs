use serde::{Deserialize, Serialize};

/// A rectangle in physical screen pixel coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ScreenRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl ScreenRect {
    #[must_use]
    pub const fn new(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    #[must_use]
    pub const fn from_ltrb(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            x: left,
            y: top,
            width: right.saturating_sub(left),
            height: bottom.saturating_sub(top),
        }
    }

    #[must_use]
    pub const fn is_valid(self) -> bool {
        self.width > 0 && self.height > 0
    }

    #[must_use]
    pub const fn right(self) -> i32 {
        self.x.saturating_add(self.width)
    }

    #[must_use]
    pub const fn bottom(self) -> i32 {
        self.y.saturating_add(self.height)
    }

    #[must_use]
    pub const fn intersects(self, other: Self) -> bool {
        self.is_valid()
            && other.is_valid()
            && self.x < other.right()
            && self.right() > other.x
            && self.y < other.bottom()
            && self.bottom() > other.y
    }

    #[must_use]
    pub const fn translate(self, dx: i32, dy: i32) -> Self {
        Self {
            x: self.x.saturating_add(dx),
            y: self.y.saturating_add(dy),
            width: self.width,
            height: self.height,
        }
    }

    #[must_use]
    pub const fn contains_point(self, px: i32, py: i32) -> bool {
        self.is_valid() && px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

/// Instantaneous mouse-button / Escape key state read while a non-activating popover is open.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PointerAndEscapeState {
    pub any_mouse_down: bool,
    pub escape_down: bool,
    pub cursor: Option<(i32, i32)>,
}

/// A visible T3 Code composer pane detected through OS accessibility.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrackedComposer {
    /// Deterministic left-to-right pane index (0-based).
    pub pane_index: usize,
    /// Native OS window handle of the owning T3 Code window.
    pub window_id: u64,
    /// Thread title parsed from the composer accessibility name (`Message <Title>`).
    pub thread_title: String,
    /// Raw accessibility name reported by the composer element.
    pub raw_name: String,
    /// Physical screen bounds of the composer card container (`P1`).
    pub card_rect: ScreenRect,
    /// Physical screen bounds of the `composer-tiptap` edit control itself.
    pub input_rect: ScreenRect,
    /// Per-monitor DPI scale factor (1.0 = 96 DPI, 1.25 = 120 DPI, etc.).
    pub dpi_scale: f64,
}

/// Top-level tracked state of the target T3 Code window.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrackedWindow {
    pub window_id: u64,
    pub title: String,
    pub rect: ScreenRect,
    pub visible: bool,
    pub foreground: bool,
}

/// A complete tracking snapshot emitted when window or composer state changes.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TrackingSnapshot {
    pub window: Option<TrackedWindow>,
    pub composers: Vec<TrackedComposer>,
}

impl TrackingSnapshot {
    #[must_use]
    pub const fn hidden() -> Self {
        Self {
            window: None,
            composers: Vec::new(),
        }
    }

    #[must_use]
    pub fn is_visible(&self) -> bool {
        self.window.as_ref().is_some_and(|w| w.visible)
    }
}
