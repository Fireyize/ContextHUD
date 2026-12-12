use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
    mpsc,
};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Error as UpdaterError, Update, UpdaterExt};

use crate::contract::{CONTEXTHUD_VERSION, EVENT_UPDATE_STATUS, UpdateStatus};
use crate::tray;

const RELEASES_LATEST_URL: &str = "https://github.com/Fireyize/ContextHUD/releases/latest";
const ALLOWED_RELEASE_PREFIX: &str = "https://github.com/Fireyize/ContextHUD/";
const CHECK_TIMEOUT: Duration = Duration::from_secs(10);
const SHUTDOWN_WAIT: Duration = Duration::from_secs(3);
const MIN_CHECKING_DURATION: Duration = Duration::from_millis(650);
const STARTUP_CHECK_DELAY: Duration = Duration::from_secs(5);
const STARTUP_SLEEP_SLICE: Duration = Duration::from_millis(250);

/// Holds the latest update status shared between the system tray and inline Settings popover,
/// plus the signed update found by the last check so one click can install it.
pub struct UpdateStore {
    status: Mutex<UpdateStatus>,
    pending: Mutex<Option<Update>>,
    in_flight: AtomicBool,
    exiting: AtomicBool,
}

impl Default for UpdateStore {
    fn default() -> Self {
        Self {
            status: Mutex::new(UpdateStatus::idle()),
            pending: Mutex::new(None),
            in_flight: AtomicBool::new(false),
            exiting: AtomicBool::new(false),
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

    fn begin(&self) -> bool {
        self.in_flight
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }

    fn finish(&self) {
        self.in_flight.store(false, Ordering::Release);
    }

    fn pending(&self) -> std::sync::MutexGuard<'_, Option<Update>> {
        self.pending
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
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
            if store.get().phase != "idle" || !store.begin() {
                return;
            }
            let fetched = check_now(&app);
            store.finish();

            if stop.load(Ordering::Acquire) {
                return;
            }
            if let Some(next) = resolve_quiet_startup_update(&store.get(), fetched) {
                let _ = store.set(&app, next);
            }
        });
}

/// Starts an asynchronous check of `ContextHUD`'s signed `latest.json` on GitHub Releases.
///
/// Immediately transitions to `"checking"` so both the custom tray popup and Settings popover
/// show live progress. Nothing is downloaded until the user clicks Update.
pub fn check_for_updates(app: &AppHandle) -> UpdateStatus {
    let store = app.state::<UpdateStore>();
    if !store.begin() {
        return store.get();
    }
    let current = store.set(app, base_status("checking"));

    let handle = app.clone();
    let spawned = thread::Builder::new()
        .name("contexthud-updater".into())
        .spawn(move || {
            let started = Instant::now();
            let resolved = check_now(&handle);
            if let Some(remaining) = MIN_CHECKING_DURATION.checked_sub(started.elapsed()) {
                thread::sleep(remaining);
            }
            let store = handle.state::<UpdateStore>();
            store.finish();
            let _ = store.set(&handle, resolved);
        });
    if spawned.is_err() {
        store.finish();
        return store.set(app, error_status("Failed to start update check", None));
    }
    current
}

/// Downloads the update, verifies its minisign signature, installs it and relaunches.
///
/// On Windows the plugin hands over to the NSIS installer (`/P /UPDATE /R`) and exits this
/// process; the installer relaunches the new version. On macOS the `.app` bundle is replaced
/// in place and the app restarts itself. Failures land in `"error"` with the release page as
/// a manual fallback.
pub fn install_update(app: &AppHandle) -> UpdateStatus {
    let store = app.state::<UpdateStore>();
    if !store.begin() {
        return store.get();
    }
    let latest_version = store.get().latest_version;
    let current = store.set(app, progress_status("downloading", latest_version, None));

    let handle = app.clone();
    let spawned = thread::Builder::new()
        .name("contexthud-update-install".into())
        .spawn(move || {
            if let Some(failed) = run_install(&handle) {
                let store = handle.state::<UpdateStore>();
                store.finish();
                let _ = store.set(&handle, failed);
            }
        });
    if spawned.is_err() {
        store.finish();
        return store.set(
            app,
            error_status("Failed to start update", Some(RELEASES_LATEST_URL)),
        );
    }
    current
}

/// Runs the install and returns the status to show if it fails. Returns `None` when the app
/// is restarting into the new version.
fn run_install(app: &AppHandle) -> Option<UpdateStatus> {
    let store = app.state::<UpdateStore>();
    let pending = store.pending().take();
    let mut update = match pending {
        Some(update) => update,
        None => match tauri::async_runtime::block_on(fetch_update(app)) {
            Ok(Some(update)) => update,
            Ok(None) => return Some(up_to_date_status()),
            Err(err) => {
                return Some(error_status(
                    check_error_message(&err),
                    Some(RELEASES_LATEST_URL),
                ));
            }
        },
    };
    // The short check timeout must not cut off a slow download.
    update.timeout = None;
    let version = update.version.clone();
    let release_url = release_url_for(&update.raw_json, &version);

    let mut downloaded: u64 = 0;
    let mut shown: Option<u8> = None;
    let result = tauri::async_runtime::block_on(update.download_and_install(
        |chunk, total| {
            downloaded = downloaded.saturating_add(u64::try_from(chunk).unwrap_or(0));
            let percent = download_percent(downloaded, total);
            if percent.is_some() && percent != shown {
                shown = percent;
                let _ = store.set(
                    app,
                    progress_status("downloading", Some(version.clone()), percent),
                );
            }
        },
        || {
            let _ = store.set(
                app,
                progress_status("installing", Some(version.clone()), None),
            );
        },
    ));

    match result {
        Ok(()) => {
            let _ = store.set(
                app,
                progress_status("restarting", Some(version.clone()), None),
            );
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                crate::begin_shutdown(&handle);
                handle.restart();
            });
            None
        }
        Err(err) => {
            if store.exiting.load(Ordering::Acquire) {
                // Windows already tore down the tray before the installer failed to start:
                // relaunch so the user is not left with an invisible process.
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || handle.restart());
                return None;
            }
            Some(error_status(
                install_error_message(&err),
                Some(&release_url),
            ))
        }
    }
}

fn check_now(app: &AppHandle) -> UpdateStatus {
    let store = app.state::<UpdateStore>();
    match tauri::async_runtime::block_on(fetch_update(app)) {
        Ok(Some(update)) => {
            let status = available_status(&update);
            *store.pending() = Some(update);
            status
        }
        Ok(None) => {
            *store.pending() = None;
            up_to_date_status()
        }
        Err(err) => {
            let fallback = (!is_network_error(&err)).then_some(RELEASES_LATEST_URL);
            error_status(check_error_message(&err), fallback)
        }
    }
}

async fn fetch_update(app: &AppHandle) -> tauri_plugin_updater::Result<Option<Update>> {
    let handle = app.clone();
    app.updater_builder()
        .timeout(CHECK_TIMEOUT)
        .on_before_exit(move || prepare_for_installer_exit(&handle))
        .build()?
        .check()
        .await
}

/// True once the Windows installer hand-off has begun. Closing the last window would otherwise
/// end the event loop and the process before the plugin gets to launch the installer, so the
/// run loop keeps the process alive until the plugin starts the installer and calls `exit(0)`.
pub fn is_handing_off_to_installer(app: &AppHandle) -> bool {
    app.state::<UpdateStore>().exiting.load(Ordering::Acquire)
}

/// Runs right before the Windows installer starts and the plugin calls `exit(0)`, which skips
/// destructors. Tears down the tray icon and windows on the main thread and waits, so no ghost
/// tray icon is left behind.
fn prepare_for_installer_exit(app: &AppHandle) {
    app.state::<UpdateStore>()
        .exiting
        .store(true, Ordering::Release);
    let (done_tx, done_rx) = mpsc::channel();
    let handle = app.clone();
    let queued = app.run_on_main_thread(move || {
        crate::begin_shutdown(&handle);
        handle.cleanup_before_exit();
        let _ = done_tx.send(());
    });
    if queued.is_ok() {
        let _ = done_rx.recv_timeout(SHUTDOWN_WAIT);
    }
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

fn is_network_error(err: &UpdaterError) -> bool {
    matches!(err, UpdaterError::Reqwest(_) | UpdaterError::Network(_))
}

fn check_error_message(err: &UpdaterError) -> &'static str {
    if is_network_error(err) {
        "Offline or unreachable"
    } else {
        "Unable to check for updates"
    }
}

fn install_error_message(err: &UpdaterError) -> &'static str {
    match err {
        UpdaterError::Minisign(_) | UpdaterError::Base64(_) | UpdaterError::SignatureUtf8(_) => {
            "Signature check failed"
        }
        UpdaterError::Reqwest(_) | UpdaterError::Network(_) => "Download failed",
        _ => "Install failed",
    }
}

fn download_percent(downloaded: u64, total: Option<u64>) -> Option<u8> {
    let total = total.filter(|total| *total > 0)?;
    u8::try_from(downloaded.min(total).saturating_mul(100) / total).ok()
}

fn release_url_for(raw_json: &serde_json::Value, version: &str) -> String {
    raw_json
        .get("url")
        .and_then(serde_json::Value::as_str)
        .filter(|url| url.starts_with(ALLOWED_RELEASE_PREFIX))
        .map_or_else(
            || format!("{ALLOWED_RELEASE_PREFIX}releases/tag/v{version}"),
            str::to_string,
        )
}

fn base_status(phase: &str) -> UpdateStatus {
    UpdateStatus {
        phase: phase.to_string(),
        ..UpdateStatus::idle()
    }
}

fn available_status(update: &Update) -> UpdateStatus {
    UpdateStatus {
        latest_version: Some(update.version.clone()),
        release_url: Some(release_url_for(&update.raw_json, &update.version)),
        notes: update.body.clone().filter(|notes| !notes.trim().is_empty()),
        checked_at: current_timestamp_ms(),
        ..base_status("available")
    }
}

fn progress_status(
    phase: &str,
    latest_version: Option<String>,
    progress: Option<u8>,
) -> UpdateStatus {
    UpdateStatus {
        latest_version,
        progress,
        ..base_status(phase)
    }
}

fn up_to_date_status() -> UpdateStatus {
    UpdateStatus {
        latest_version: Some(CONTEXTHUD_VERSION.to_string()),
        checked_at: current_timestamp_ms(),
        ..base_status("up_to_date")
    }
}

fn error_status(message: &str, release_url: Option<&str>) -> UpdateStatus {
    UpdateStatus {
        release_url: release_url.map(str::to_string),
        checked_at: current_timestamp_ms(),
        error: Some(message.to_string()),
        ..base_status("error")
    }
}

fn current_timestamp_ms() -> Option<u64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
}

#[cfg(test)]
mod tests {
    use super::{
        base_status, download_percent, error_status, release_url_for, resolve_quiet_startup_update,
        up_to_date_status,
    };
    use crate::contract::UpdateStatus;

    #[test]
    fn reads_release_url_only_from_contexthud_github() {
        let trusted = serde_json::json!({
            "url": "https://github.com/Fireyize/ContextHUD/releases/tag/v0.3.4"
        });
        assert_eq!(
            release_url_for(&trusted, "0.3.4"),
            "https://github.com/Fireyize/ContextHUD/releases/tag/v0.3.4"
        );

        let untrusted = serde_json::json!({ "url": "https://evil.example/fake" });
        assert_eq!(
            release_url_for(&untrusted, "0.4.0"),
            "https://github.com/Fireyize/ContextHUD/releases/tag/v0.4.0"
        );
        assert_eq!(
            release_url_for(&serde_json::json!({}), "0.4.0"),
            "https://github.com/Fireyize/ContextHUD/releases/tag/v0.4.0"
        );
    }

    #[test]
    fn computes_download_percent_and_hides_unknown_totals() {
        assert_eq!(download_percent(0, Some(200)), Some(0));
        assert_eq!(download_percent(50, Some(200)), Some(25));
        assert_eq!(download_percent(250, Some(200)), Some(100));
        assert_eq!(download_percent(50, None), None);
        assert_eq!(download_percent(50, Some(0)), None);
    }

    #[test]
    fn quiet_startup_check_suppresses_errors_and_only_surfaces_newer_releases() {
        let idle = UpdateStatus::idle();

        // Offline/error and up-to-date stay completely silent on startup.
        assert!(resolve_quiet_startup_update(&idle, error_status("Offline", None)).is_none());
        assert!(resolve_quiet_startup_update(&idle, up_to_date_status()).is_none());

        let available = UpdateStatus {
            latest_version: Some("0.3.5".to_string()),
            ..base_status("available")
        };

        // Strictly newer version surfaces subtly when idle.
        let surfaced = resolve_quiet_startup_update(&idle, available.clone()).expect("surfaced");
        assert_eq!(surfaced.phase, "available");
        assert_eq!(surfaced.latest_version.as_deref(), Some("0.3.5"));

        // Never overrides an explicit manual check that already happened.
        assert!(resolve_quiet_startup_update(&up_to_date_status(), available).is_none());
    }
}
