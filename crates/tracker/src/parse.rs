use crate::model::ScreenRect;

const COMPOSER_CLASS_NEEDLE: &str = "composer-tiptap";
const MESSAGE_PREFIX: &str = "Message";
const NEW_THREAD_TITLE: &str = "new thread";
const MIN_CENTERED_DRAFT_WINDOW_HEIGHT: i32 = 400;

/// Extracts the thread title from a composer element's UIA `Name` (`Message <Thread Title>`).
#[must_use]
pub fn parse_thread_title(raw_name: &str) -> String {
    let trimmed = raw_name.trim();
    if let Some(rest) = trimmed.strip_prefix(MESSAGE_PREFIX) {
        if rest.is_empty() {
            return String::new();
        }
        if rest.starts_with(char::is_whitespace) {
            return rest.trim().to_string();
        }
    }
    trimmed.to_string()
}

/// Extracts `<Thread Title>` from a T3 Code OS window title (`<project> / <Thread Title>`).
#[must_use]
pub fn parse_window_thread_title(window_title: &str) -> Option<String> {
    let (_, title) = window_title.split_once(" / ")?;
    let trimmed = title.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

/// Returns `true` if a UIA `ClassName` belongs to T3 Code's Tiptap composer.
#[must_use]
pub fn is_composer_class(class_name: &str) -> bool {
    class_name
        .to_ascii_lowercase()
        .contains(COMPOSER_CLASS_NEEDLE)
}

/// Returns `true` when an ancestor's CSS class tokens belong to T3 Code's centered
/// draft-hero / main-menu composer overlay (`data-chat-composer-overlay="true"` in
/// `isDraftHeroState` mode) rather than a bottom-docked active-thread composer.
#[must_use]
pub fn is_draft_hero_overlay_class_tokens<'a>(tokens: impl IntoIterator<Item = &'a str>) -> bool {
    let mut pointer_events_none = false;
    let mut absolute = false;
    let mut inset_0 = false;
    let mut bottom_0 = false;
    let mut flex_col = false;
    let mut center_basis = false;

    for token in tokens {
        match token {
            "pointer-events-none" => pointer_events_none = true,
            "absolute" => absolute = true,
            "inset-0" => inset_0 = true,
            "bottom-0" => bottom_0 = true,
            "flex-col" => flex_col = true,
            "justify-center" => center_basis = true,
            other if other.starts_with("before:basis-[") => center_basis = true,
            _ => {}
        }
    }

    if bottom_0 {
        return false;
    }
    inset_0 && (center_basis || (pointer_events_none && absolute && flex_col))
}

/// Space-separated wrapper around [`is_draft_hero_overlay_class_tokens`] for Windows UIA `ClassName`.
#[must_use]
pub fn is_draft_hero_overlay_class_name(class_name: &str) -> bool {
    is_draft_hero_overlay_class_tokens(class_name.split_ascii_whitespace())
}

/// Conservative fallback identifying a centered new-thread / main-menu composer when
/// ancestor DOM overlay classes are unavailable.
///
/// Requires all of: a non-empty app-only window title (no `<project> / <thread>`),
/// an untitled or `"New thread"` composer label, and a card floating in the vertical
/// middle band of the window (not docked at the bottom).
#[must_use]
pub fn is_centered_draft_composer(
    raw_name: &str,
    window_title: &str,
    card_rect: ScreenRect,
    window_rect: ScreenRect,
) -> bool {
    if !window_rect.is_valid()
        || !card_rect.is_valid()
        || window_rect.height < MIN_CENTERED_DRAFT_WINDOW_HEIGHT
    {
        return false;
    }
    if window_title.trim().is_empty() || parse_window_thread_title(window_title).is_some() {
        return false;
    }
    let parsed_title = parse_thread_title(raw_name);
    if !parsed_title.is_empty() && !parsed_title.eq_ignore_ascii_case(NEW_THREAD_TITLE) {
        return false;
    }

    let top_gap = card_rect.y.saturating_sub(window_rect.y);
    let bottom_gap = window_rect.bottom().saturating_sub(card_rect.bottom());
    top_gap >= window_rect.height / 5 && bottom_gap >= window_rect.height / 4
}

/// Matches T3 Code executable names while excluding `ContextHUD` itself.
#[must_use]
pub fn is_t3_process(exe_stem: &str, window_title: &str) -> bool {
    let exe = exe_stem.trim().to_ascii_lowercase();
    if exe.is_empty() || exe.contains("contexthud") {
        return false;
    }
    if exe.contains("t3") {
        return true;
    }
    if exe == "electron" {
        return window_title.to_ascii_lowercase().contains("t3 code");
    }
    false
}

#[cfg(test)]
mod tests {
    use super::{
        is_centered_draft_composer, is_composer_class, is_draft_hero_overlay_class_name,
        is_draft_hero_overlay_class_tokens, is_t3_process, parse_thread_title,
        parse_window_thread_title,
    };
    use crate::model::ScreenRect;

    #[test]
    fn parses_standard_message_prefix() {
        assert_eq!(
            parse_thread_title("Message Phase 1 Standalone Overlay"),
            "Phase 1 Standalone Overlay"
        );
    }

    #[test]
    fn trims_extra_whitespace_after_prefix() {
        assert_eq!(
            parse_thread_title("  Message   Fix DPI scaling  "),
            "Fix DPI scaling"
        );
    }

    #[test]
    fn handles_bare_message_label() {
        assert_eq!(parse_thread_title("Message"), "");
        assert_eq!(parse_thread_title("Message   "), "");
    }

    #[test]
    fn preserves_non_prefix_names() {
        assert_eq!(parse_thread_title("Messaging app"), "Messaging app");
        assert_eq!(parse_thread_title("New thread"), "New thread");
    }

    #[test]
    fn parses_window_title_suffix() {
        assert_eq!(
            parse_window_thread_title("ContextHUD / Build Phase 1"),
            Some("Build Phase 1".to_string())
        );
        assert_eq!(parse_window_thread_title("T3 Code"), None);
        assert_eq!(parse_window_thread_title("ContextHUD /   "), None);
    }

    #[test]
    fn matches_composer_tiptap_class() {
        assert!(is_composer_class("ProseMirror composer-tiptap tiptap"));
        assert!(is_composer_class("COMPOSER-TIPTAP"));
        assert!(!is_composer_class("search-input"));
    }

    #[test]
    fn matches_t3_processes_and_excludes_self() {
        assert!(is_t3_process("T3 Code", "ContextHUD / Main"));
        assert!(is_t3_process("T3 Code (Alpha)", "T3 Code"));
        assert!(is_t3_process("t3-code", "Anything"));
        assert!(is_t3_process("electron", "T3 Code - dev"));
        assert!(!is_t3_process("electron", "VS Code"));
        assert!(!is_t3_process("contexthud-desktop", "T3 Code"));
        assert!(!is_t3_process("chrome", "T3 Code - GitHub"));
    }

    #[test]
    fn detects_draft_hero_overlay_classes_and_allows_docked_thread_overlay() {
        let draft_hero = "pointer-events-none absolute inset-0 z-20 flex flex-col \
            before:basis-[max(0px,calc(50%-5rem))] *:shrink-0 \
            [@media(max-height:34rem)]:before:basis-[max(0px,calc(100%-12rem))]";
        assert!(is_draft_hero_overlay_class_name(draft_hero));

        let macos_tokens: Vec<&str> = draft_hero.split_ascii_whitespace().collect();
        assert!(is_draft_hero_overlay_class_tokens(macos_tokens));

        // Active thread composer overlay is docked to the bottom via inset-x-0 bottom-0.
        let active_thread = "pointer-events-none absolute inset-x-0 bottom-0 z-20 pt-1.5 sm:pt-2";
        assert!(!is_draft_hero_overlay_class_name(active_thread));

        // Decorative full-bleed backdrop spans without flex-col / centering basis do not match.
        assert!(!is_draft_hero_overlay_class_name(
            "pointer-events-none absolute inset-0 -z-10"
        ));
        assert!(!is_draft_hero_overlay_class_name(
            "relative z-10 w-full rounded-2xl shadow-composer"
        ));
    }

    #[test]
    fn fallback_excludes_centered_main_menu_draft_but_keeps_active_threads() {
        let window = ScreenRect::new(0, 0, 1920, 1080);
        let centered_card = ScreenRect::new(600, 480, 720, 120);
        let docked_card = ScreenRect::new(600, 910, 720, 120);

        // Main menu / new-thread welcome screen: app-only title, "Message New thread", centered.
        assert!(is_centered_draft_composer(
            "Message New thread",
            "T3 Code (Beta)",
            centered_card,
            window
        ));
        assert!(is_centered_draft_composer(
            "Message",
            "T3 Code",
            centered_card,
            window
        ));

        // Newly submitted or opened active thread docked at bottom is kept even if still named "New thread".
        assert!(!is_centered_draft_composer(
            "Message New thread",
            "T3 Code (Beta)",
            docked_card,
            window
        ));

        // Active thread with a project/thread window title is kept even if pushed up by a tall terminal drawer.
        assert!(!is_centered_draft_composer(
            "Message New thread",
            "homelab / New thread",
            centered_card,
            window
        ));
        assert!(!is_centered_draft_composer(
            "Message Fix overlay",
            "ContextHUD / Fix overlay",
            centered_card,
            window
        ));

        // Split view where welcome pane is focused (app-only title) but sibling pane is a named active thread.
        assert!(!is_centered_draft_composer(
            "Message Existing Thread",
            "T3 Code (Beta)",
            centered_card,
            window
        ));

        // Redacted empty macOS window title never triggers the fallback.
        assert!(!is_centered_draft_composer(
            "Message New thread",
            "",
            centered_card,
            window
        ));

        // Short window below threshold does not rely on geometric fallback.
        let short_window = ScreenRect::new(0, 0, 1200, 320);
        let short_card = ScreenRect::new(240, 120, 720, 80);
        assert!(!is_centered_draft_composer(
            "Message New thread",
            "T3 Code",
            short_card,
            short_window
        ));
    }
}
