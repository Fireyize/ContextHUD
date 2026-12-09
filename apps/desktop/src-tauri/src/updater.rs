use std::process::{Command, Stdio};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::contract::{CONTEXTHUD_VERSION, EVENT_UPDATE_STATUS, UpdateStatus};
use crate::tray;

const GITHUB_LATEST_JSON_URL: &str =
    "https://github.com/Fireyize/ContextHUD/releases/latest/download/latest.json";
const GITHUB_RELEASES_LATEST_URL: &str = "https://github.com/Fireyize/ContextHUD/releases/latest";
const GITHUB_LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/Fireyize/ContextHUD/releases/latest";
const GITHUB_RELEASE_TAG_PREFIX: &str = "https://github.com/Fireyize/ContextHUD/releases/tag/";
const ALLOWED_RELEASE_PREFIX: &str = "https://github.com/Fireyize/ContextHUD/";
const MIN_CHECKING_DURATION: Duration = Duration::from_millis(650);
const STARTUP_CHECK_DELAY: Duration = Duration::from_secs(5);
const STARTUP_SLEEP_SLICE: Duration = Duration::from_millis(250);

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

/// Schedules a quiet, non-blocking startup update check on a background thread.
///
/// Waits briefly after launch, fails silently when offline or unreachable (never surfaces an
/// error banner), never downloads or installs anything automatically, and only updates the
/// tray badge if a strictly newer release version exists.
pub fn spawn_startup_check(app: AppHandle, stop: Arc<AtomicBool>) {
    let _ = thread::Builder::new()
        .name("contexthud-startup-update".into())
        .spawn(move || {
            let deadline = Instant::now() + STARTUP_CHECK_DELAY;
            while Instant::now() < deadline {
                if stop.load(Ordering::Acquire) {
                    return;
                }
                thread::sleep(STARTUP_SLEEP_SLICE);
            }
            if stop.load(Ordering::Acquire) {
                return;
            }

            let store = app.state::<UpdateStore>();
            if store.get().phase != "idle" {
                return;
            }
            if store
                .in_flight
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .is_err()
            {
                return;
            }

            let fetched = perform_passive_update_check(CONTEXTHUD_VERSION);
            store.in_flight.store(false, Ordering::Release);

            if stop.load(Ordering::Acquire) {
                return;
            }

            let current = store.get();
            if let Some(next) = resolve_quiet_startup_update(&current, fetched) {
                let _ = store.set(&app, next);
            }
        });
}

/// Starts an asynchronous passive check against `ContextHUD`'s public GitHub Releases.
///
/// Checks `releases/latest/download/latest.json` first (no REST API rate limit), falling back to
/// the `/releases/latest` redirect and GitHub Releases API if needed. Immediately transitions to
/// `"checking"` so both the custom tray popup and Settings popover show live progress.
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
            let resolved = perform_passive_update_check(CONTEXTHUD_VERSION);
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
struct LatestJsonPayload {
    version: Option<String>,
    notes: Option<String>,
    url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GithubReleasePayload {
    tag_name: Option<String>,
    html_url: Option<String>,
    body: Option<String>,
    message: Option<String>,
}

enum HttpFetchOutcome {
    Ok(String),
    NotFound,
    HttpError,
    NetworkError,
}

fn perform_passive_update_check(current_version: &str) -> UpdateStatus {
    let checked_at = current_timestamp_ms();

    // 1. Primary path: GitHub Release CDN `latest.json` (no 60 req/hr REST API rate limit).
    match fetch_http_body(GITHUB_LATEST_JSON_URL, current_version, None) {
        HttpFetchOutcome::Ok(body) => {
            if let Some(status) = parse_latest_json_response(&body, current_version, checked_at) {
                return status;
            }
        }
        HttpFetchOutcome::NetworkError => {
            return make_error_status(current_version, "Offline or unreachable");
        }
        HttpFetchOutcome::NotFound | HttpFetchOutcome::HttpError => {}
    }

    // 2. Fallback path: follow `/releases/latest` redirect without hitting the REST API.
    if let Some(effective_url) =
        fetch_effective_redirect_url(GITHUB_RELEASES_LATEST_URL, current_version)
        && let Some(status) =
            parse_release_redirect_url(&effective_url, current_version, checked_at)
    {
        return status;
    }

    // 3. Final fallback: GitHub Releases REST API.
    perform_github_release_api_check(current_version, checked_at)
}

fn configure_curl_command(current_version: &str) -> Command {
    let user_agent = format!("ContextHUD/{current_version}");
    let mut cmd = Command::new("curl");
    cmd.args([
        "--silent",
        "--show-error",
        "--location",
        "--max-time",
        "6",
        "--header",
        &format!("User-Agent: {user_agent}"),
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

    cmd
}

fn fetch_http_body(
    url: &str,
    current_version: &str,
    accept_header: Option<&str>,
) -> HttpFetchOutcome {
    let mut cmd = configure_curl_command(current_version);
    if let Some(accept) = accept_header {
        cmd.args(["--header", &format!("Accept: {accept}")]);
    }
    cmd.args(["--write-out", "\n%{http_code}", url]);

    let Ok(output) = cmd.output() else {
        return HttpFetchOutcome::NetworkError;
    };
    if !output.status.success() {
        return HttpFetchOutcome::NetworkError;
    }
    let Ok(raw) = String::from_utf8(output.stdout) else {
        return HttpFetchOutcome::HttpError;
    };
    let Some((body, status_str)) = raw.rsplit_once('\n') else {
        return HttpFetchOutcome::HttpError;
    };
    let Ok(status_code) = status_str.trim().parse::<u16>() else {
        return HttpFetchOutcome::HttpError;
    };

    match status_code {
        200..=299 => HttpFetchOutcome::Ok(body.to_string()),
        404 => HttpFetchOutcome::NotFound,
        0 => HttpFetchOutcome::NetworkError,
        _ => HttpFetchOutcome::HttpError,
    }
}

fn fetch_effective_redirect_url(url: &str, current_version: &str) -> Option<String> {
    let mut cmd = configure_curl_command(current_version);
    cmd.args(["--head", "--write-out", "\n%{url_effective}", url]);

    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8(output.stdout).ok()?;
    stdout
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .map(|line| line.trim().to_string())
}

fn perform_github_release_api_check(
    current_version: &str,
    checked_at: Option<u64>,
) -> UpdateStatus {
    let mut cmd = configure_curl_command(current_version);
    cmd.args([
        "--header",
        "Accept: application/vnd.github+json",
        GITHUB_LATEST_RELEASE_API,
    ]);

    let Ok(output) = cmd.output() else {
        return make_error_status(current_version, "Offline or unreachable");
    };
    if !output.status.success() {
        return make_error_status(current_version, "Offline or unreachable");
    }

    let Ok(body) = String::from_utf8(output.stdout) else {
        return make_error_status(current_version, "Invalid update response");
    };

    parse_github_release_response(&body, current_version, checked_at)
}

fn resolve_quiet_startup_update(
    current: &UpdateStatus,
    fetched: UpdateStatus,
) -> Option<UpdateStatus> {
    if current.phase != "idle" {
        return None;
    }
    if fetched.phase == "available" && fetched.latest_version.is_some() {
        Some(fetched)
    } else {
        None
    }
}

fn parse_latest_json_response(
    body: &str,
    current_version: &str,
    checked_at: Option<u64>,
) -> Option<UpdateStatus> {
    let payload = serde_json::from_str::<LatestJsonPayload>(body).ok()?;
    let raw_version = payload.version.as_deref()?;
    let latest_version = normalize_version(raw_version);
    parse_semver_triple(latest_version)?;

    if is_newer_version(current_version, latest_version) {
        let release_url = payload
            .url
            .filter(|url| url.starts_with(ALLOWED_RELEASE_PREFIX))
            .unwrap_or_else(|| format!("{GITHUB_RELEASE_TAG_PREFIX}v{latest_version}"));
        let notes = payload.notes.filter(|n| !n.trim().is_empty());
        Some(UpdateStatus {
            phase: "available".to_string(),
            current_version: current_version.to_string(),
            latest_version: Some(latest_version.to_string()),
            release_url: Some(release_url),
            notes,
            checked_at,
            error: None,
            min_shim_version: None,
        })
    } else {
        Some(make_up_to_date_status(current_version, checked_at))
    }
}

fn parse_release_redirect_url(
    effective_url: &str,
    current_version: &str,
    checked_at: Option<u64>,
) -> Option<UpdateStatus> {
    let trimmed = effective_url.trim();
    let raw_tag = trimmed
        .strip_prefix(GITHUB_RELEASE_TAG_PREFIX)?
        .split(['?', '#', '/'])
        .next()?
        .trim();
    let latest_version = normalize_version(raw_tag);
    parse_semver_triple(latest_version)?;

    if is_newer_version(current_version, latest_version) {
        Some(UpdateStatus {
            phase: "available".to_string(),
            current_version: current_version.to_string(),
            latest_version: Some(latest_version.to_string()),
            release_url: Some(format!("{GITHUB_RELEASE_TAG_PREFIX}{raw_tag}")),
            notes: None,
            checked_at,
            error: None,
            min_shim_version: None,
        })
    } else {
        Some(make_up_to_date_status(current_version, checked_at))
    }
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
            .unwrap_or_else(|| GITHUB_RELEASES_LATEST_URL.to_string());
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
    use super::{
        is_newer_version, make_error_status, make_up_to_date_status, parse_github_release_response,
        parse_latest_json_response, parse_release_redirect_url, resolve_quiet_startup_update,
    };
    use crate::contract::UpdateStatus;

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
    fn parses_latest_json_with_newer_older_and_untrusted_urls() {
        let newer = r#"{"version":"0.3.1","notes":"Faster tracking.","url":"https://github.com/Fireyize/ContextHUD/releases/tag/v0.3.1"}"#;
        let status = parse_latest_json_response(newer, "0.3.0", Some(5000)).expect("valid latest");
        assert_eq!(status.phase, "available");
        assert_eq!(status.latest_version.as_deref(), Some("0.3.1"));
        assert_eq!(status.notes.as_deref(), Some("Faster tracking."));
        assert_eq!(
            status.release_url.as_deref(),
            Some("https://github.com/Fireyize/ContextHUD/releases/tag/v0.3.1")
        );

        // Missing or untrusted URL falls back to the canonical GitHub tag URL.
        let tauri_shape = r#"{"version":"v0.4.0","notes":"","url":"https://evil.example/fake"}"#;
        let status =
            parse_latest_json_response(tauri_shape, "0.3.0", Some(5000)).expect("valid fallback");
        assert_eq!(status.phase, "available");
        assert_eq!(status.latest_version.as_deref(), Some("0.4.0"));
        assert_eq!(status.notes, None);
        assert_eq!(
            status.release_url.as_deref(),
            Some("https://github.com/Fireyize/ContextHUD/releases/tag/v0.4.0")
        );

        let same = r#"{"version":"0.3.0","notes":"Current"}"#;
        let status = parse_latest_json_response(same, "0.3.0", Some(5000)).expect("same version");
        assert_eq!(status.phase, "up_to_date");

        assert!(parse_latest_json_response("not json", "0.3.0", Some(5000)).is_none());
        assert!(parse_latest_json_response(r#"{"version":"bad"}"#, "0.3.0", Some(5000)).is_none());
    }

    #[test]
    fn parses_github_releases_latest_redirect_url() {
        let newer = parse_release_redirect_url(
            "https://github.com/Fireyize/ContextHUD/releases/tag/v0.3.2",
            "0.3.0",
            Some(42),
        )
        .expect("redirect parsed");
        assert_eq!(newer.phase, "available");
        assert_eq!(newer.latest_version.as_deref(), Some("0.3.2"));
        assert_eq!(
            newer.release_url.as_deref(),
            Some("https://github.com/Fireyize/ContextHUD/releases/tag/v0.3.2")
        );

        let current = parse_release_redirect_url(
            "https://github.com/Fireyize/ContextHUD/releases/tag/v0.3.0",
            "0.3.0",
            Some(42),
        )
        .expect("current redirect");
        assert_eq!(current.phase, "up_to_date");

        assert!(
            parse_release_redirect_url(
                "https://github.com/Fireyize/ContextHUD/releases",
                "0.3.0",
                Some(42),
            )
            .is_none()
        );
    }

    #[test]
    fn quiet_startup_check_suppresses_errors_and_only_surfaces_newer_releases() {
        let idle = UpdateStatus::idle();

        // Offline/error and up-to-date stay completely silent on startup.
        assert!(
            resolve_quiet_startup_update(&idle, make_error_status("0.3.0", "Offline")).is_none()
        );
        assert!(
            resolve_quiet_startup_update(&idle, make_up_to_date_status("0.3.0", Some(100)))
                .is_none()
        );

        let available =
            parse_latest_json_response(r#"{"version":"0.3.1","notes":"Fix"}"#, "0.3.0", Some(100))
                .expect("available");

        // Strictly newer version surfaces subtly when idle.
        let surfaced = resolve_quiet_startup_update(&idle, available.clone()).expect("surfaced");
        assert_eq!(surfaced.phase, "available");
        assert_eq!(surfaced.latest_version.as_deref(), Some("0.3.1"));

        // Never overrides an explicit manual check that already happened.
        let already_checked = make_up_to_date_status("0.3.0", Some(50));
        assert!(resolve_quiet_startup_update(&already_checked, available).is_none());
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
