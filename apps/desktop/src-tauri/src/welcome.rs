use tauri::{AppHandle, LogicalSize, Manager, Size, WebviewUrl, WebviewWindowBuilder};

pub const WELCOME_LABEL: &str = "welcome";
pub const JUST_INSTALLED_FLAG: &str = "--just-installed";

const DEFAULT_WELCOME_WIDTH: f64 = 432.0;
const DEFAULT_WELCOME_HEIGHT: f64 = 468.0;
const MIN_WELCOME_WIDTH: f64 = 360.0;
const MAX_WELCOME_WIDTH: f64 = 520.0;
const MIN_WELCOME_HEIGHT: f64 = 320.0;
const MAX_WELCOME_HEIGHT: f64 = 640.0;

/// Returns true only when the executable was launched with `--just-installed`.
/// Normal launches (Start Menu, Launch at Startup, direct execution) stay silent in the tray.
#[must_use]
pub fn has_just_installed_flag<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter()
        .skip(1)
        .any(|arg| arg.as_ref() == JUST_INSTALLED_FLAG)
}

/// Creates the hidden, frameless dark post-install card window.
/// The frontend reveals it via [`show`] once initial layout and state have painted.
pub fn spawn(app: &AppHandle) -> tauri::Result<()> {
    if app.get_webview_window(WELCOME_LABEL).is_some() {
        return Ok(());
    }

    let url = WebviewUrl::App("index.html?view=welcome".into());
    WebviewWindowBuilder::new(app, WELCOME_LABEL, url)
        .title("ContextHUD")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .center()
        .visible(false)
        .inner_size(DEFAULT_WELCOME_WIDTH, DEFAULT_WELCOME_HEIGHT)
        .build()?;

    Ok(())
}

/// Resizes the post-install card to its exact measured content bounds, centers it, and reveals it.
pub fn show(app: &AppHandle, logical_width: f64, logical_height: f64) {
    let Some(webview) = app.get_webview_window(WELCOME_LABEL) else {
        return;
    };
    if logical_width.is_finite() && logical_height.is_finite() {
        let width = logical_width.clamp(MIN_WELCOME_WIDTH, MAX_WELCOME_WIDTH);
        let height = logical_height.clamp(MIN_WELCOME_HEIGHT, MAX_WELCOME_HEIGHT);
        let _ = webview.set_size(Size::Logical(LogicalSize::new(width, height)));
    }
    let _ = webview.center();
    let _ = webview.show();
    let _ = webview.set_focus();
}

/// Closes only the post-install finish card while `ContextHUD` continues running in the system tray.
pub fn close(app: &AppHandle) {
    if let Some(webview) = app.get_webview_window(WELCOME_LABEL) {
        let _ = webview.hide();
        let _ = webview.close();
    }
}

#[cfg(test)]
mod tests {
    use super::has_just_installed_flag;

    #[test]
    fn detects_just_installed_flag_only_when_passed_as_argument() {
        assert!(!has_just_installed_flag(["contexthud-desktop.exe"]));
        assert!(!has_just_installed_flag([
            "contexthud-desktop.exe",
            "--minimized"
        ]));
        assert!(!has_just_installed_flag([
            "contexthud-desktop.exe",
            "--just-installed=true"
        ]));
        assert!(!has_just_installed_flag(["--just-installed"]));
        assert!(has_just_installed_flag([
            "contexthud-desktop.exe",
            "--just-installed"
        ]));
        assert!(has_just_installed_flag([
            "contexthud-desktop.exe",
            "--other",
            "--just-installed"
        ]));
    }
}
