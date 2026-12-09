use std::io;
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use contexthud_telemetry::{ComposerMatchQuery, TelemetryMonitor, ThreadSnapshot};
use tauri::AppHandle;

use crate::overlay;

/// Refresh cadence while T3 Code is attached and the overlay is not paused.
const TELEMETRY_REFRESH_INTERVAL: Duration = Duration::from_millis(1_250);
/// Number of recent SQLite thread rows inspected when matching visible composer titles.
const TELEMETRY_CANDIDATE_LIMIT: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrackedPaneKey {
    pub pane_index: usize,
    pub thread_title: String,
}

#[derive(Debug, Default)]
struct WakeState {
    attached: bool,
    paused: bool,
    stop: bool,
    generation: u64,
    window_title: Option<String>,
    panes: Vec<TrackedPaneKey>,
}

impl WakeState {
    fn is_active(&self) -> bool {
        !self.stop && self.attached && !self.paused && !self.panes.is_empty()
    }
}

/// Event-driven wakeup handle that keeps the background telemetry worker at near-zero CPU
/// when T3 Code is closed, minimized, or paused, and wakes it immediately on pane/title changes.
#[derive(Default)]
pub struct TelemetryWake {
    state: Mutex<WakeState>,
    cvar: Condvar,
}

impl TelemetryWake {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Updates the set of visible tracked panes and wakes the worker if activity or titles changed.
    pub fn sync_tracking(
        &self,
        attached: bool,
        paused: bool,
        window_title: Option<&str>,
        panes: &[TrackedPaneKey],
    ) {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let was_active = guard.is_active();
        let next_window_title = window_title.map(str::to_string);
        let panes_changed = guard.panes != panes || guard.window_title != next_window_title;

        guard.attached = attached;
        guard.paused = paused;
        guard.window_title = next_window_title;
        guard.panes.clear();
        guard.panes.extend_from_slice(panes);

        let is_active = guard.is_active();
        if is_active && (!was_active || panes_changed) {
            guard.generation = guard.generation.wrapping_add(1);
            self.cvar.notify_all();
        } else if was_active && !is_active {
            self.cvar.notify_all();
        }
    }

    /// Updates paused state and wakes the worker immediately when resumed while attached.
    pub fn set_paused(&self, paused: bool) {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if guard.paused == paused {
            return;
        }
        guard.paused = paused;
        if guard.is_active() {
            guard.generation = guard.generation.wrapping_add(1);
        }
        self.cvar.notify_all();
    }

    /// Signals the background telemetry thread to exit cleanly.
    pub fn stop(&self) {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.stop = true;
        self.cvar.notify_all();
    }
}

/// Spawns the passive background telemetry polling loop.
pub fn spawn_loop(app: AppHandle, wake: Arc<TelemetryWake>) -> io::Result<JoinHandle<()>> {
    thread::Builder::new()
        .name("contexthud-telemetry".into())
        .spawn(move || run_loop(&app, &wake))
}

fn run_loop(app: &AppHandle, wake: &TelemetryWake) {
    let mut monitor = TelemetryMonitor::with_defaults();

    loop {
        let (window_title, panes, generation) = {
            let mut guard = wake
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            while !guard.stop && !guard.is_active() {
                guard = wake
                    .cvar
                    .wait(guard)
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
            }
            if guard.stop {
                break;
            }
            (
                guard.window_title.clone(),
                guard.panes.clone(),
                guard.generation,
            )
        };

        let queries: Vec<ComposerMatchQuery<'_>> = panes
            .iter()
            .map(|pane| {
                ComposerMatchQuery::new(&pane.thread_title)
                    .with_window_title(window_title.as_deref())
            })
            .collect();

        let resolved: Vec<Option<ThreadSnapshot>> =
            monitor.resolve_composers(&queries, TELEMETRY_CANDIDATE_LIMIT);

        let updates: Vec<(usize, String, Option<ThreadSnapshot>)> = panes
            .into_iter()
            .zip(resolved)
            .map(|(pane, snapshot)| (pane.pane_index, pane.thread_title, snapshot))
            .collect();

        overlay::apply_telemetry(app, &updates);

        // Wait until the next refresh tick, waking early on pane/title change, pause, detach, or exit.
        let mut guard = wake
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if guard.stop {
            break;
        }
        if guard.is_active() && guard.generation == generation {
            let (next_guard, _) = wake
                .cvar
                .wait_timeout(guard, TELEMETRY_REFRESH_INTERVAL)
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard = next_guard;
            if guard.stop {
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{TelemetryWake, TrackedPaneKey};

    #[test]
    fn bumps_generation_only_on_active_transition_or_pane_change() {
        let wake = TelemetryWake::new();
        let pane_a = vec![TrackedPaneKey {
            pane_index: 0,
            thread_title: "Thread A".to_string(),
        }];
        let pane_b = vec![TrackedPaneKey {
            pane_index: 0,
            thread_title: "Thread B".to_string(),
        }];

        // Detached updates do not wake.
        wake.sync_tracking(false, false, None, &[]);
        assert_eq!(wake.state.lock().expect("lock").generation, 0);

        // Attaching bumps generation once.
        wake.sync_tracking(true, false, Some("ContextHUD / Thread A"), &pane_a);
        assert_eq!(wake.state.lock().expect("lock").generation, 1);

        // Identical titles during window drag do not bump generation.
        wake.sync_tracking(true, false, Some("ContextHUD / Thread A"), &pane_a);
        assert_eq!(wake.state.lock().expect("lock").generation, 1);

        // Switching threads bumps generation immediately.
        wake.sync_tracking(true, false, Some("ContextHUD / Thread B"), &pane_b);
        assert_eq!(wake.state.lock().expect("lock").generation, 2);

        // Pausing does not bump generation; resuming while attached does.
        wake.set_paused(true);
        assert_eq!(wake.state.lock().expect("lock").generation, 2);
        wake.set_paused(false);
        assert_eq!(wake.state.lock().expect("lock").generation, 3);
    }
}
