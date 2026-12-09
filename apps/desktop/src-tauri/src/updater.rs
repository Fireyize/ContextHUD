use std::process::{Command, Stdio};
use std::sync::{
    Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::contract::{CONTEXTHUD_VERSION, EVENT_UPDATE_STATUS, UpdateStatus};
use crate::tray;

const GITHUB_LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/Fireyize/ContextHUD/releases/latest";
const GITHUB_RELEASES_FALLBACK: &str = "https://github.com/Fireyize/ContextHUD/releases/latest";
const ALLOWED_RELEASE_PREFIX: &str = "https://github.com/Fireyize/ContextHUD/";
const MIN_CHECKING_DURATION: Duration = Duration::from_millis(650);

/// Holds the latest update status shared between the system tray and inline Settings popover.
pub struct UpdateStore {
    status: Mutex<UpdateStatus>,
    in_flight: AtomicBool,
}

impl Default for UpdateStore {
    fn default() -> Self {
        Self {
            status: Mutex::new(UpdateStatus::idle()),
            in_flight: AtomicBool::new(false),
        }
    }
}

impl UpdateStore {
    #[must_use]
    pub fn get(&self) -> UpdateStatus {
        self.status
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn set(&self, app: &AppHandle, next: UpdateStatus) -> UpdateStatus {
        {
            let mut guard = self
                .status
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            *guard = next.clone();
        }
        let _ = app.emit(EVENT_UPDATE_STATUS, &next);
        tray::refresh(app);
        next
    }
}

/// Starts an asynchronous passive check against `ContextHUD`'s public GitHub Releases API.
///
/// Immediately transitions to `"checking"` so both the custom tray popup and Settings popover
/// show live progress, runs the network fetch off the UI thread, keeps the checking state visible
/// for at least [`MIN_CHECKING_DURATION`], and broadcasts the resolved status when complete.
pub fn check_for_updates(app: &AppHandle) -> UpdateStatus {
    let store = app.state::<UpdateStore>();
    if store
        .in_flight
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return store.get();
    }

    let checking = UpdateStatus {
        phase: "checking".to_string(),
        current_version: CONTEXTHUD_VERSION.to_string(),
        latest_version: None,
        release_url: None,
        notes: None,
        checked_at: None,
        error: None,
        min_shim_version: None,
    };
    let current = store.set(app, checking);

    let app_handle = app.clone();
    if thread::Builder::new()
        .name("contexthud-updater".into())
        .spawn(move || {
            let started = Instant::now();
            let resolved = perform_github_release_check(CONTEXTHUD_VERSION);
            let elapsed = started.elapsed();
            if let Some(remaining) = MIN_CHECKING_DURATION.checked_sub(elapsed) {
                thread::sleep(remaining);
            }
            let store = app_handle.state::<UpdateStore>();
            store.in_flight.store(false, Ordering::Release);
            let _ = store.set(&app_handle, resolved);
        })
        .is_err()
    {
        store.in_flight.store(false, Ordering::Release);
        return store.set(
            app,
            make_error_status(CONTEXTHUD_VERSION, "Failed to start update check"),
        );
    }

    current
}

#[derive(Debug, Deserialize)]
struct GithubReleasePayload {
    tag_name: Option<String>,
    html_url: Option<String>,
    body: Option<String>,
    message: Option<String>,
}

fn perform_github_release_check(current_version: &str) -> UpdateStatus {
    let user_agent = format!("ContextHUD/{current_version}");
    let mut cmd = Command::new("curl");
    cmd.args([
        "--silent",
        "--show-error",
        "--location",
        "--max-time",
        "6",
        "--header",
        "Accept: application/vnd.github+json",
        "--header",
        &format!("User-Agent: {user_agent}"),
        GITHUB_LATEST_RELEASE_API,
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let Ok(output) = cmd.output() else {
        return make_error_status(current_version, "Offline or unreachable");
    };
    if !output.status.success() {
        return make_error_status(current_version, "Offline or unreachable");
    }

    let Ok(body) = String::from_utf8(output.stdout) else {
        return make_error_status(current_version, "Invalid update response");
    };

    parse_github_release_response(&body, current_version, current_timestamp_ms())
}

fn parse_github_release_response(
    body: &str,
    current_version: &str,
    checked_at: Option<u64>,
) -> UpdateStatus {
    let Ok(payload) = serde_json::from_str::<GithubReleasePayload>(body) else {
        return make_error_status(current_version, "Unable to parse release info");
    };

    let Some(raw_tag) = payload.tag_name.as_deref() else {
        if payload
            .message
            .as_deref()
            .is_some_and(|msg| msg.eq_ignore_ascii_case("Not Found"))
        {
            return make_up_to_date_status(current_version, checked_at);
        }
        let reason = payload
            .message
            .filter(|msg| !msg.trim().is_empty())
            .map_or_else(
                || "Unable to check GitHub".to_string(),
                |msg| {
                    if msg.to_ascii_lowercase().contains("rate limit") {
                        "GitHub rate limit reached".to_string()
                    } else {
                        "Unable to check GitHub".to_string()
                    }
                },
            );
        return make_error_status(current_version, &reason);
    };

    let latest_version = normalize_version(raw_tag);
    if latest_version.is_empty() {
        return make_up_to_date_status(current_version, checked_at);
    }

    if is_newer_version(current_version, latest_version) {
        let release_url = payload
            .html_url
            .filter(|url| url.starts_with(ALLOWED_RELEASE_PREFIX))
            .unwrap_or_else(|| GITHUB_RELEASES_FALLBACK.to_string());
        UpdateStatus {
            phase: "available".to_string(),
            current_version: current_version.to_string(),
            latest_version: Some(latest_version.to_string()),
            release_url: Some(release_url),
            notes: payload.body,
            checked_at,
            error: None,
            min_shim_version: None,
        }
    } else {
        make_up_to_date_status(current_version, checked_at)
    }
}

fn make_up_to_date_status(current_version: &str, checked_at: Option<u64>) -> UpdateStatus {
    UpdateStatus {
        phase: "up_to_date".to_string(),
        current_version: current_version.to_string(),
        latest_version: Some(current_version.to_string()),
        release_url: None,
        notes: None,
        checked_at,
        error: None,
        min_shim_version: None,
    }
}

fn make_error_status(current_version: &str, message: &str) -> UpdateStatus {
    UpdateStatus {
        phase: "error".to_string(),
        current_version: current_version.to_string(),
        latest_version: None,
        release_url: None,
        notes: None,
        checked_at: current_timestamp_ms(),
        error: Some(message.to_string()),
        min_shim_version: None,
    }
}

fn current_timestamp_ms() -> Option<u64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
}

fn normalize_version(raw: &str) -> &str {
    raw.trim()
        .strip_prefix('v')
        .or_else(|| raw.trim().strip_prefix('V'))
        .unwrap_or_else(|| raw.trim())
}

fn parse_semver_triple(raw: &str) -> Option<(u64, u64, u64)> {
    let core = normalize_version(raw)
        .split(['-', '+'])
        .next()
        .unwrap_or("");
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

fn is_newer_version(current: &str, candidate: &str) -> bool {
    match (parse_semver_triple(current), parse_semver_triple(candidate)) {
        (Some(cur), Some(cand)) => cand > cur,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::{is_newer_version, parse_github_release_response};

    #[test]
    fn compares_semver_versions_accurately() {
        assert!(is_newer_version("0.3.0", "0.3.1"));
        assert!(is_newer_version("0.3.0", "v0.4.0"));
        assert!(is_newer_version("0.3.0", "1.0.0"));
        assert!(!is_newer_version("0.3.0", "0.3.0"));
        assert!(!is_newer_version("0.3.0", "v0.2.9"));
        assert!(!is_newer_version("0.3.0", "invalid"));
    }

    #[test]
    fn parses_newer_and_older_github_release_payloads() {
        let older = r#"{"tag_name":"v0.2.9","html_url":"https://github.com/Fireyize/ContextHUD/releases/tag/v0.2.9"}"#;
        let status = parse_github_release_response(older, "0.3.0", Some(1234));
        assert_eq!(status.phase, "up_to_date");
        assert_eq!(status.latest_version.as_deref(), Some("0.3.0"));

        let newer = r#"{"tag_name":"v0.3.1","html_url":"https://github.com/Fireyize/ContextHUD/releases/tag/v0.3.1"}"#;
        let status = parse_github_release_response(newer, "0.3.0", Some(1234));
        assert_eq!(status.phase, "available");
        assert_eq!(status.latest_version.as_deref(), Some("0.3.1"));
        assert_eq!(
            status.release_url.as_deref(),
            Some("https://github.com/Fireyize/ContextHUD/releases/tag/v0.3.1")
        );
    }

    #[test]
    fn handles_github_not_found_and_rate_limit_cleanly() {
        let not_found = r#"{"message":"Not Found"}"#;
        let status = parse_github_release_response(not_found, "0.3.0", Some(1234));
        assert_eq!(status.phase, "up_to_date");

        let rate_limited = r#"{"message":"API rate limit exceeded"}"#;
        let status = parse_github_release_response(rate_limited, "0.3.0", Some(1234));
        assert_eq!(status.phase, "error");
        assert_eq!(status.error.as_deref(), Some("GitHub rate limit reached"));
    }
}
