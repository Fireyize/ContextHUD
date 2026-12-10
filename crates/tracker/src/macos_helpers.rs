//! Cross-platform macOS coordinate conversion, process matching, and AX element helpers.
//!
//! Kept OS-independent so every conversion and heuristic is verified by `cargo test` on
//! Windows, Linux, and macOS alike.

#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::cmp::Ordering;

use crate::model::ScreenRect;
use crate::parse::{
    is_centered_draft_composer, is_composer_class, is_draft_hero_overlay_class_tokens,
    is_t3_process, parse_window_thread_title,
};

const MESSAGE_PREFIX: &str = "Message";

/// Converts a Quartz / Accessibility top-left rectangle (`f64` logical points) into a
/// [`ScreenRect`]. Returns an empty rect if any component is non-finite.
#[must_use]
#[allow(clippy::cast_possible_truncation)]
pub(crate) fn cg_rect_to_screen_rect(x: f64, y: f64, width: f64, height: f64) -> ScreenRect {
    if !x.is_finite() || !y.is_finite() || !width.is_finite() || !height.is_finite() {
        return ScreenRect::default();
    }
    ScreenRect::new(
        x.round() as i32,
        y.round() as i32,
        width.round().max(0.0) as i32,
        height.round().max(0.0) as i32,
    )
}

/// Converts a Cocoa bottom-left `NSRect` (relative to the primary display's bottom-left origin)
/// into top-left global display points (`ScreenRect`), handling both primary and multi-monitor
/// arrangements (above, below, left, or right of the primary display).
#[must_use]
#[allow(clippy::cast_possible_truncation)]
pub(crate) fn cocoa_rect_to_top_left(
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    primary_height: f64,
) -> ScreenRect {
    if !x.is_finite()
        || !y.is_finite()
        || !width.is_finite()
        || !height.is_finite()
        || !primary_height.is_finite()
        || primary_height <= 0.0
    {
        return ScreenRect::default();
    }
    let clamped_w = width.max(0.0);
    let clamped_h = height.max(0.0);
    let top_y = primary_height - (y + clamped_h);
    ScreenRect::new(
        x.round() as i32,
        top_y.round() as i32,
        clamped_w.round() as i32,
        clamped_h.round() as i32,
    )
}

/// Converts a top-left global display point [`ScreenRect`] into a Cocoa bottom-left `NSRect`
/// tuple `(x, y, width, height)` suitable for `-[NSWindow setFrame:display:]`.
#[must_use]
pub(crate) fn top_left_rect_to_cocoa(
    rect: ScreenRect,
    primary_height: f64,
) -> (f64, f64, f64, f64) {
    let x = f64::from(rect.x);
    let width = f64::from(rect.width.max(1));
    let height = f64::from(rect.height.max(1));
    let cocoa_y = if primary_height.is_finite() && primary_height > 0.0 {
        primary_height - (f64::from(rect.y) + height)
    } else {
        0.0
    };
    (x, cocoa_y, width, height)
}

/// Sanitizes a single-instance mutex/lock identifier into a safe filename stem.
#[must_use]
pub(crate) fn sanitize_lock_name(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() || ch == '.' || ch == '-' || ch == '_' {
            out.push(ch);
        } else {
            out.push('_');
        }
    }
    if out.is_empty() {
        "contexthud".to_string()
    } else {
        out
    }
}

/// Matches a macOS process / application belonging to T3 Code while excluding `ContextHUD`
/// itself and Electron helper sub-processes.
#[must_use]
pub(crate) fn is_t3_macos_process(
    bundle_id: Option<&str>,
    owner_name: &str,
    localized_name: Option<&str>,
    window_title: &str,
) -> bool {
    let owner_lower = owner_name.trim().to_ascii_lowercase();
    let localized_lower = localized_name.map_or_default(|s| s.trim().to_ascii_lowercase());
    let bundle_lower = bundle_id.map_or_default(|s| s.trim().to_ascii_lowercase());

    if owner_lower.contains("contexthud")
        || localized_lower.contains("contexthud")
        || bundle_lower.contains("contexthud")
    {
        return false;
    }

    // Electron helper processes never own the primary T3 Code main window.
    if owner_lower.contains("helper") || localized_lower.contains("helper") {
        return false;
    }

    if !bundle_lower.is_empty()
        && (bundle_lower.contains("t3-code")
            || bundle_lower.contains("t3code")
            || bundle_lower.contains("t3.code"))
    {
        return true;
    }

    if is_t3_process(owner_name, window_title) {
        return true;
    }
    if let Some(loc) = localized_name
        && is_t3_process(loc, window_title)
    {
        return true;
    }

    // Fallback: Electron dev builds on macOS when kCGWindowName is unavailable until AXTitle
    // is checked, or when localized name carries "T3 Code".
    let title_lower = window_title.to_ascii_lowercase();
    (owner_lower == "electron" || localized_lower == "electron") && title_lower.contains("t3 code")
}

/// Returns `true` if a macOS Electron process should be inspected via `AXTitle` when
/// `kCGWindowName` was redacted (Screen Recording permission not granted).
#[must_use]
pub(crate) fn is_electron_candidate(owner_name: &str, localized_name: Option<&str>) -> bool {
    let owner = owner_name.trim().to_ascii_lowercase();
    let loc = localized_name.map_or_default(|s| s.trim().to_ascii_lowercase());
    owner == "electron" || loc == "electron"
}

/// Returns `true` if an `AXRole` is a pure leaf role that can never contain a composer element.
#[must_use]
pub(crate) fn is_skippable_ax_leaf_role(role: &str) -> bool {
    matches!(
        role,
        "AXStaticText"
            | "AXImage"
            | "AXMenuBar"
            | "AXMenu"
            | "AXMenuItem"
            | "AXScrollBar"
            | "AXButton"
            | "AXCheckBox"
            | "AXRadioButton"
            | "AXLink"
            | "AXHeading"
            | "AXValueIndicator"
            | "AXProgressIndicator"
            | "AXBusyIndicator"
            | "AXRuler"
            | "AXSlider"
    )
}

/// Returns `true` if an `AXRole` marks the top boundary of a web pane's DOM ancestry.
#[must_use]
pub(crate) fn is_ax_ancestor_stop_role(role: &str) -> bool {
    matches!(role, "AXWebArea" | "AXWindow" | "AXApplication")
}

/// Returns `true` when an ancestor's `AXDOMClassList` matches T3 Code's centered
/// draft-hero / main-menu composer overlay.
#[must_use]
pub(crate) fn is_macos_draft_hero_ancestor(dom_classes: &[String]) -> bool {
    is_draft_hero_overlay_class_tokens(
        dom_classes
            .iter()
            .flat_map(|cls| cls.split_ascii_whitespace()),
    )
}

/// Returns `true` when a macOS AX composer element belongs to T3 Code's main menu /
/// new-thread welcome screen and should not receive a HUD bar.
#[must_use]
pub(crate) fn should_exclude_macos_composer(
    has_draft_hero_ancestor: bool,
    raw_name: &str,
    window_title: &str,
    card_rect: ScreenRect,
    window_rect: ScreenRect,
) -> bool {
    has_draft_hero_ancestor
        || is_centered_draft_composer(raw_name, window_title, card_rect, window_rect)
}

/// Returns `true` when an `AXUIElement` matches T3 Code's Tiptap composer input.
#[must_use]
pub(crate) fn is_macos_composer_element(
    role: &str,
    dom_classes: &[String],
    title: &str,
    description: &str,
    placeholder: &str,
) -> bool {
    if dom_classes.iter().any(|cls| is_composer_class(cls)) {
        return true;
    }
    if role == "AXTextArea" || role == "AXTextField" {
        return [description, title, placeholder]
            .into_iter()
            .any(has_message_prefix);
    }
    false
}

/// Selects the best raw accessibility label for a composer element (`Message <Thread Title>`).
#[must_use]
pub(crate) fn extract_composer_raw_name(
    title: &str,
    description: &str,
    placeholder: &str,
    window_title: &str,
) -> String {
    for candidate in [description, title, placeholder] {
        let trimmed = candidate.trim();
        if has_message_prefix(trimmed) {
            return trimmed.to_string();
        }
    }
    for candidate in [description, title, placeholder] {
        let trimmed = candidate.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    parse_window_thread_title(window_title)
        .map_or_default(|thread| format!("{MESSAGE_PREFIX} {thread}"))
}

/// Picks the composer card container [`ScreenRect`] from immediate ancestor rects `[P1, P2, P3]`.
///
/// Mirrors Windows UIA `P1` selection while handling macOS Chromium's occasional thin wrapper
/// `AXGroup` that shares the exact bounds of `composer-tiptap` before the enclosing card box.
#[must_use]
pub(crate) fn select_composer_card_rect(
    input_rect: ScreenRect,
    ancestor_rects: &[ScreenRect],
    window_rect: ScreenRect,
) -> ScreenRect {
    let max_card_height = if window_rect.is_valid() {
        (window_rect.height.saturating_mul(2)) / 3
    } else {
        i32::MAX
    };

    let mut first_valid: Option<ScreenRect> = None;
    for &rect in ancestor_rects {
        let valid = rect.width >= 80
            && rect.height >= 20
            && rect.width >= input_rect.width
            && rect.height >= input_rect.height
            && rect.height <= max_card_height
            && (!window_rect.is_valid() || rect.intersects(window_rect));
        if !valid {
            continue;
        }
        if first_valid.is_none() {
            first_valid = Some(rect);
        }
        let wraps_toolbar_or_padding = rect.height >= input_rect.height.saturating_add(14)
            || rect.width >= input_rect.width.saturating_add(8);
        if wraps_toolbar_or_padding {
            return rect;
        }
    }

    first_valid.unwrap_or(input_rect)
}

/// Scores how well an `AXWindow` matches a target `CGWindow` rect + title.
/// Lower score is better; `None` means the candidate cannot be the same window.
#[must_use]
pub(crate) fn ax_window_match_distance(
    ax_rect: ScreenRect,
    target_rect: ScreenRect,
    ax_title: &str,
    target_title: &str,
) -> Option<i64> {
    if !ax_rect.is_valid() || !target_rect.is_valid() {
        return None;
    }
    let dx = i64::from(ax_rect.x).abs_diff(i64::from(target_rect.x));
    let dy = i64::from(ax_rect.y).abs_diff(i64::from(target_rect.y));
    let dw = i64::from(ax_rect.width).abs_diff(i64::from(target_rect.width));
    let dh = i64::from(ax_rect.height).abs_diff(i64::from(target_rect.height));
    let geo_delta = dx + dy + dw + dh;
    if geo_delta > 64 {
        return None;
    }
    let title_bonus: i64 =
        if !target_title.is_empty() && !ax_title.is_empty() && ax_title == target_title {
            0
        } else {
            16
        };
    i64::try_from(geo_delta).ok().map(|d| d + title_bonus)
}

/// Ranking metadata for choosing the primary T3 Code window candidate.
#[derive(Debug, Clone, Copy)]
pub(crate) struct WindowCandidateRank {
    pub(crate) foreground: bool,
    pub(crate) visible: bool,
    pub(crate) rect: ScreenRect,
}

/// Orders candidate T3 Code windows (prefer foreground, then visible, then largest area).
#[must_use]
pub(crate) fn compare_window_candidates(
    a: WindowCandidateRank,
    b: WindowCandidateRank,
) -> Ordering {
    b.foreground
        .cmp(&a.foreground)
        .then_with(|| b.visible.cmp(&a.visible))
        .then_with(|| {
            let area_a = i64::from(a.rect.width.max(0)) * i64::from(a.rect.height.max(0));
            let area_b = i64::from(b.rect.width.max(0)) * i64::from(b.rect.height.max(0));
            area_b.cmp(&area_a)
        })
}

fn has_message_prefix(raw: &str) -> bool {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix(MESSAGE_PREFIX) {
        return rest.is_empty() || rest.starts_with(char::is_whitespace);
    }
    false
}

#[cfg(test)]
mod tests {
    use super::{
        WindowCandidateRank, ax_window_match_distance, cg_rect_to_screen_rect,
        cocoa_rect_to_top_left, compare_window_candidates, extract_composer_raw_name,
        is_ax_ancestor_stop_role, is_electron_candidate, is_macos_composer_element,
        is_macos_draft_hero_ancestor, is_skippable_ax_leaf_role, is_t3_macos_process,
        sanitize_lock_name, select_composer_card_rect, should_exclude_macos_composer,
        top_left_rect_to_cocoa,
    };
    use crate::model::ScreenRect;
    use std::cmp::Ordering;

    #[test]
    fn converts_cocoa_and_top_left_rects_on_primary_retina_display() {
        // MacBook Pro 14" Retina logical point dimensions: 1512 x 982.
        let primary_h = 982.0;

        // Visible work area with 37pt menu bar at top and 68pt Dock at bottom:
        // Cocoa visibleFrame = (0, 68, 1512, 877) -> Quartz top-left = (0, 37, 1512, 877).
        let work = cocoa_rect_to_top_left(0.0, 68.0, 1512.0, 877.0, primary_h);
        assert_eq!(work, ScreenRect::new(0, 37, 1512, 877));

        // Round-trip back to Cocoa frame for NSWindow::setFrame:display:
        let (cx, cy, cw, ch) = top_left_rect_to_cocoa(work, primary_h);
        assert!((cx - 0.0).abs() < 1e-6);
        assert!((cy - 68.0).abs() < 1e-6);
        assert!((cw - 1512.0).abs() < 1e-6);
        assert!((ch - 877.0).abs() < 1e-6);
    }

    #[test]
    fn converts_multi_monitor_coordinates_above_below_and_right_of_primary() {
        let primary_h = 982.0;

        // External 1920x1080 display positioned directly ABOVE primary:
        // Quartz y spans [-1080, 0]; Cocoa y spans [982, 2062].
        // A 40pt tall bar at y = -120 in Quartz has Cocoa bottom at 982 - (-120 + 40) = 1062.
        let bar_above = ScreenRect::new(200, -120, 720, 40);
        let (cx, cy, cw, ch) = top_left_rect_to_cocoa(bar_above, primary_h);
        assert_eq!((cx, cy, cw, ch), (200.0, 1062.0, 720.0, 40.0));
        assert_eq!(cocoa_rect_to_top_left(cx, cy, cw, ch, primary_h), bar_above);

        // External display positioned BELOW primary (Quartz y = 982..2062, Cocoa y = -1080..0).
        let bar_below = ScreenRect::new(100, 1020, 600, 40);
        let (bx, by, bw, bh) = top_left_rect_to_cocoa(bar_below, primary_h);
        assert_eq!((bx, by, bw, bh), (100.0, -78.0, 600.0, 40.0));
        assert_eq!(cocoa_rect_to_top_left(bx, by, bw, bh, primary_h), bar_below);

        // External display positioned to the RIGHT, top-aligned with primary (Quartz y = 0..1080).
        let bar_right = ScreenRect::new(1700, 820, 680, 40);
        let (rx, ry, rw, rh) = top_left_rect_to_cocoa(bar_right, primary_h);
        assert_eq!((rx, ry, rw, rh), (1700.0, 122.0, 680.0, 40.0));
        assert_eq!(cocoa_rect_to_top_left(rx, ry, rw, rh, primary_h), bar_right);
    }

    #[test]
    fn guards_non_finite_rects() {
        assert_eq!(
            cg_rect_to_screen_rect(10.4, 20.6, 500.2, 300.8),
            ScreenRect::new(10, 21, 500, 301)
        );
        assert_eq!(
            cg_rect_to_screen_rect(f64::INFINITY, 0.0, 100.0, 100.0),
            ScreenRect::default()
        );
        assert_eq!(
            cocoa_rect_to_top_left(0.0, 0.0, 100.0, 100.0, f64::NAN),
            ScreenRect::default()
        );
    }

    #[test]
    fn matches_macos_t3_processes_and_excludes_helpers_and_self() {
        assert!(is_t3_macos_process(
            Some("com.t3tools.t3code"),
            "T3 Code",
            Some("T3 Code"),
            ""
        ));
        assert!(is_t3_macos_process(
            Some("dev.t3-code.desktop"),
            "t3-code",
            None,
            ""
        ));
        assert!(is_t3_macos_process(
            None,
            "T3 Code (Alpha)",
            Some("T3 Code (Alpha)"),
            ""
        ));
        assert!(is_t3_macos_process(
            Some("com.github.Electron"),
            "Electron",
            Some("Electron"),
            "T3 Code - dev"
        ));
        assert!(!is_t3_macos_process(
            Some("com.t3tools.t3code.helper"),
            "T3 Code Helper (Renderer)",
            Some("T3 Code Helper (Renderer)"),
            ""
        ));
        assert!(!is_t3_macos_process(
            Some("io.github.contexthud.desktop"),
            "ContextHUD",
            Some("ContextHUD"),
            "T3 Code"
        ));
        assert!(!is_t3_macos_process(
            Some("com.microsoft.VSCode"),
            "Electron",
            Some("Code"),
            "VS Code"
        ));
        assert!(is_electron_candidate("Electron", Some("Electron")));
        assert!(!is_electron_candidate("Safari", Some("Safari")));
    }

    #[test]
    fn identifies_macos_ax_composers_and_extracts_thread_names() {
        let tiptap_classes = vec![
            "ProseMirror".to_string(),
            "composer-tiptap".to_string(),
            "tiptap".to_string(),
        ];
        assert!(is_macos_composer_element(
            "AXTextArea",
            &tiptap_classes,
            "",
            "Message Phase 4 macOS",
            ""
        ));
        assert!(is_macos_composer_element(
            "AXGroup",
            &tiptap_classes,
            "",
            "",
            ""
        ));
        assert!(is_macos_composer_element(
            "AXTextArea",
            &[],
            "",
            "Message Split Pane Thread",
            ""
        ));
        assert!(is_macos_composer_element(
            "AXTextField",
            &[],
            "",
            "",
            "Message Quick Fix"
        ));
        assert!(!is_macos_composer_element(
            "AXTextField",
            &[],
            "Search threads",
            "Filter",
            "Search..."
        ));
        assert!(!is_macos_composer_element(
            "AXGroup",
            &[],
            "Message Phase 4",
            "",
            ""
        ));

        assert_eq!(
            extract_composer_raw_name("", "Message Lead Thread", "Ask anything", "Repo / Fallback"),
            "Message Lead Thread"
        );
        assert_eq!(
            extract_composer_raw_name("", "", "Message Placeholder Thread", "Repo / Fallback"),
            "Message Placeholder Thread"
        );
        assert_eq!(
            extract_composer_raw_name("", "", "", "ContextHUD / Window Fallback"),
            "Message Window Fallback"
        );
    }

    #[test]
    fn selects_composer_card_container_past_thin_chromium_wrappers() {
        let window = ScreenRect::new(0, 37, 1512, 877);
        let input = ScreenRect::new(360, 760, 740, 44);
        let thin_wrapper = ScreenRect::new(360, 760, 740, 44);
        let card = ScreenRect::new(348, 748, 764, 112);
        let full_chat_pane = ScreenRect::new(280, 37, 1232, 877);

        // Skips identical thin wrapper and selects the enclosing composer card, never the full pane.
        let picked =
            select_composer_card_rect(input, &[thin_wrapper, card, full_chat_pane], window);
        assert_eq!(picked, card);

        // If only full pane exists above input, falls back to input rect rather than spanning whole window.
        let fallback = select_composer_card_rect(input, &[full_chat_pane], window);
        assert_eq!(fallback, input);
    }

    #[test]
    fn sanitizes_lock_names_and_ranks_window_candidates() {
        assert_eq!(
            sanitize_lock_name("Local\\ContextHUD.Desktop.SingleInstance"),
            "Local_ContextHUD.Desktop.SingleInstance"
        );
        assert_eq!(sanitize_lock_name(""), "contexthud");

        let big = ScreenRect::new(0, 0, 1400, 900);
        let small = ScreenRect::new(0, 0, 800, 600);
        assert_eq!(
            compare_window_candidates(
                WindowCandidateRank {
                    foreground: true,
                    visible: true,
                    rect: small,
                },
                WindowCandidateRank {
                    foreground: false,
                    visible: true,
                    rect: big,
                },
            ),
            Ordering::Less
        );
        assert_eq!(
            compare_window_candidates(
                WindowCandidateRank {
                    foreground: false,
                    visible: true,
                    rect: big,
                },
                WindowCandidateRank {
                    foreground: false,
                    visible: true,
                    rect: small,
                },
            ),
            Ordering::Less
        );

        assert!(is_skippable_ax_leaf_role("AXStaticText"));
        assert!(!is_skippable_ax_leaf_role("AXWebArea"));
        assert!(!is_skippable_ax_leaf_role("AXTextArea"));

        assert_eq!(
            ax_window_match_distance(big, ScreenRect::new(1, 0, 1400, 900), "A", "A"),
            Some(1)
        );
        assert_eq!(
            ax_window_match_distance(big, ScreenRect::new(400, 400, 500, 500), "A", "A"),
            None
        );
    }

    #[test]
    fn excludes_macos_draft_hero_welcome_composers_and_keeps_active_split_panes() {
        let draft_overlay_classes: Vec<String> = [
            "pointer-events-none",
            "absolute",
            "inset-0",
            "z-20",
            "flex",
            "flex-col",
            "before:basis-[max(0px,calc(50%-5rem))]",
            "*:shrink-0",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        let active_overlay_classes: Vec<String> = [
            "pointer-events-none",
            "absolute",
            "inset-x-0",
            "bottom-0",
            "z-20",
            "pt-1.5",
            "sm:pt-2",
        ]
        .into_iter()
        .map(String::from)
        .collect();

        assert!(is_macos_draft_hero_ancestor(&draft_overlay_classes));
        assert!(!is_macos_draft_hero_ancestor(&active_overlay_classes));
        assert!(is_ax_ancestor_stop_role("AXWebArea"));
        assert!(is_ax_ancestor_stop_role("AXWindow"));
        assert!(!is_ax_ancestor_stop_role("AXGroup"));

        let window = ScreenRect::new(0, 37, 1512, 877);
        let centered_card = ScreenRect::new(400, 380, 712, 112);
        let docked_card = ScreenRect::new(400, 748, 712, 112);

        // Welcome pane excluded via ancestor class even in split view with an active thread window title.
        assert!(should_exclude_macos_composer(
            is_macos_draft_hero_ancestor(&draft_overlay_classes),
            "Message New thread",
            "homelab / Active Thread",
            centered_card,
            window,
        ));
        // Welcome pane excluded even on a short window where media queries shift the card lower.
        assert!(should_exclude_macos_composer(
            is_macos_draft_hero_ancestor(&draft_overlay_classes),
            "Message New thread",
            "T3 Code",
            docked_card,
            ScreenRect::new(0, 37, 1512, 480),
        ));
        // Active thread pane next to a welcome pane stays included.
        assert!(!should_exclude_macos_composer(
            is_macos_draft_hero_ancestor(&active_overlay_classes),
            "Message Active Thread",
            "T3 Code",
            docked_card,
            window,
        ));
        // Newly submitted active thread docked at bottom stays included before auto-renaming.
        assert!(!should_exclude_macos_composer(
            is_macos_draft_hero_ancestor(&active_overlay_classes),
            "Message New thread",
            "T3 Code",
            docked_card,
            window,
        ));
        // Fallback excludes centered welcome screen when AXDOMClassList is absent on ancestors.
        assert!(should_exclude_macos_composer(
            false,
            "Message New thread",
            "T3 Code",
            centered_card,
            window,
        ));
    }
}
