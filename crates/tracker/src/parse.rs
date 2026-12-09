const COMPOSER_CLASS_NEEDLE: &str = "composer-tiptap";
const MESSAGE_PREFIX: &str = "Message";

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
    use super::{is_composer_class, is_t3_process, parse_thread_title, parse_window_thread_title};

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
}
