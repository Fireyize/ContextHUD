import fs from "node:fs";
import path from "node:path";

import {
  CONTEXTHUD_VERSION,
  IPC_CHANNELS,
  type OverlaySettings,
  type SnapshotUpdateEvent,
  type UpdateStatus,
} from "../shared/contract.js";
import { resolveRuntimeDir, resolveRuntimeLogPath, resolveSettingsPath } from "../shared/paths.js";
import { TelemetryMonitor } from "../telemetry/monitor.js";
import { resolveT3SqlitePath } from "../telemetry/paths.js";
import {
  checkForUpdate,
  downloadAndStageUpdate,
  type ReleaseManifest,
} from "../updater/index.js";
import { installProtocolHook, type ProtocolLike } from "./protocolHook.js";
import { SettingsStore } from "./settingsStore.js";
import { TelemetryWatcher } from "./watcher.js";

interface WebContentsLike {
  readonly id: number;
  isDestroyed(): boolean;
  send(channel: string, payload: unknown): void;
  once(event: "destroyed", listener: () => void): void;
}

interface IpcMainEventLike {
  readonly sender: WebContentsLike;
  readonly senderFrame?: { readonly url?: string; readonly top?: unknown };
}

interface ElectronMainLike {
  readonly app: {
    whenReady(): Promise<void>;
    on(event: string, listener: () => void): void;
    relaunch?: () => void;
    quit?: () => void;
  };
  readonly protocol: ProtocolLike;
  readonly session: {
    readonly defaultSession: {
      registerPreloadScript?: (script: { type: string; filePath: string }) => string;
      getPreloads?: () => string[];
      setPreloads?: (preloads: string[]) => void;
    };
  };
  readonly ipcMain: {
    handle(channel: string, listener: (event: IpcMainEventLike, ...args: unknown[]) => unknown): void;
  };
}

function logRuntime(message: string, error?: unknown): void {
  try {
    const logPath = resolveRuntimeLogPath();
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const detail = error instanceof Error ? (error.stack ?? error.message) : error ? String(error) : "";
    const suffix = detail ? ` ${detail}` : "";
    fs.appendFileSync(logPath, `${new Date().toISOString()} [main] ${message}${suffix}\n`);
  } catch {
    // Logging must never throw into T3 Code.
  }
}

export function isTrustedSender(event: IpcMainEventLike): boolean {
  const frame = event.senderFrame;
  if (!frame || typeof frame.url !== "string") return false;
  if (frame.top && frame.top !== frame) return false;
  try {
    const u = new URL(frame.url);
    return (u.protocol === "t3code:" || u.protocol === "t3code-dev:") && u.host === "app";
  } catch {
    return false;
  }
}

function registerPreload(electron: ElectronMainLike, preloadPath: string): void {
  if (!fs.existsSync(preloadPath)) {
    logRuntime(`preload script missing at ${preloadPath}`);
    return;
  }
  const ses = electron.session.defaultSession;
  if (typeof ses.registerPreloadScript === "function") {
    ses.registerPreloadScript({ type: "frame", filePath: preloadPath });
    return;
  }
  if (typeof ses.setPreloads === "function") {
    const existing = typeof ses.getPreloads === "function" ? ses.getPreloads() : [];
    if (!existing.includes(preloadPath)) {
      ses.setPreloads([...existing, preloadPath]);
    }
  }
}

export function startMainRuntime(electron: ElectronMainLike, env: NodeJS.ProcessEnv = process.env): void {
  const runtimeDir = resolveRuntimeDir(env);
  const uiScriptPath = path.join(runtimeDir, "ui.js");
  const preloadPath = path.join(runtimeDir, "preload.cjs");
  const sqlitePath = resolveT3SqlitePath(env);
  const monitor = new TelemetryMonitor({ sqlitePath });
  const settingsStore = new SettingsStore(resolveSettingsPath(env));

  installProtocolHook(electron.protocol, {
    uiScriptPath,
    onError: (err) => logRuntime("protocol hook error", err),
  });

  const subscribers = new Map<number, { contents: WebContentsLike; threadId: string }>();
  const updateListeners = new Map<number, WebContentsLike>();

  let updateStatus: UpdateStatus = {
    phase: "idle",
    currentVersion: CONTEXTHUD_VERSION,
    latestVersion: null,
    releaseUrl: null,
    notes: null,
    checkedAt: null,
    error: null,
    minShimVersion: null,
  };
  let latestManifest: ReleaseManifest | null = null;
  let updateInFlight: Promise<UpdateStatus> | null = null;

  const trackWindow = (contents: WebContentsLike): void => {
    if (updateListeners.has(contents.id)) return;
    updateListeners.set(contents.id, contents);
    contents.once("destroyed", () => {
      updateListeners.delete(contents.id);
    });
  };

  const setUpdateStatus = (next: UpdateStatus): UpdateStatus => {
    updateStatus = next;
    for (const [id, contents] of updateListeners) {
      if (contents.isDestroyed()) {
        updateListeners.delete(id);
        continue;
      }
      try {
        contents.send(IPC_CHANNELS.updateStatus, next);
      } catch (err) {
        logRuntime("failed to push update status", err);
      }
    }
    return next;
  };

  const runUpdateCheck = async (silentOnError: boolean): Promise<UpdateStatus> => {
    if (updateStatus.phase === "downloading" || updateStatus.phase === "staged") {
      return updateStatus;
    }
    if (updateInFlight) return updateInFlight;

    if (!silentOnError) {
      setUpdateStatus({ ...updateStatus, phase: "checking", error: null });
    }

    updateInFlight = (async () => {
      const result = await checkForUpdate({ currentVersion: CONTEXTHUD_VERSION });
      if (result.manifest) latestManifest = result.manifest;
      if (silentOnError && result.status.phase === "error") {
        // Keep UI calm if offline or before first release is published.
        return updateStatus;
      }
      return setUpdateStatus(result.status);
    })().finally(() => {
      updateInFlight = null;
    });

    return updateInFlight;
  };

  const runApplyUpdate = async (): Promise<UpdateStatus> => {
    if (updateStatus.phase === "staged") return updateStatus;
    if (updateInFlight) return updateInFlight;

    updateInFlight = (async () => {
      let manifest = latestManifest;
      if (!manifest || updateStatus.phase !== "available") {
        const checked = await checkForUpdate({ currentVersion: CONTEXTHUD_VERSION });
        if (checked.manifest) latestManifest = checked.manifest;
        if (checked.status.phase !== "available" || !checked.manifest) {
          return setUpdateStatus(checked.status);
        }
        manifest = checked.manifest;
      }

      setUpdateStatus({
        ...updateStatus,
        phase: "downloading",
        latestVersion: manifest.version,
        releaseUrl: manifest.releaseUrl,
        notes: manifest.notes || null,
        error: null,
        minShimVersion: manifest.minShimVersion,
      });

      try {
        await downloadAndStageUpdate(manifest, { env });
        return setUpdateStatus({
          phase: "staged",
          currentVersion: CONTEXTHUD_VERSION,
          latestVersion: manifest.version,
          releaseUrl: manifest.releaseUrl,
          notes: manifest.notes || null,
          checkedAt: Date.now(),
          error: null,
          minShimVersion: manifest.minShimVersion,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logRuntime("update staging failed", err);
        return setUpdateStatus({
          ...updateStatus,
          phase: "error",
          checkedAt: Date.now(),
          error: message,
        });
      }
    })().finally(() => {
      updateInFlight = null;
    });

    return updateInFlight;
  };

  const watcher = new TelemetryWatcher({
    monitor,
    sqlitePath,
    onSnapshot: (threadId, snapshot) => {
      const payload: SnapshotUpdateEvent = { threadId, snapshot };
      for (const [id, entry] of subscribers) {
        if (entry.contents.isDestroyed()) {
          subscribers.delete(id);
          continue;
        }
        if (entry.threadId === threadId) {
          try {
            entry.contents.send(IPC_CHANNELS.snapshotUpdate, payload);
          } catch (err) {
            logRuntime("failed to push snapshot", err);
          }
        }
      }
    },
    onError: (err) => logRuntime("watcher error", err),
  });

  const syncWatchedThreads = (): void => {
    const ids = new Set<string>();
    for (const [id, entry] of subscribers) {
      if (entry.contents.isDestroyed()) {
        subscribers.delete(id);
        continue;
      }
      ids.add(entry.threadId);
    }
    watcher.setWatchedThreads(ids);
  };

  let startupUpdateTimer: ReturnType<typeof setTimeout> | null = null;
  electron.app.on("before-quit", () => {
    watcher.stop();
    if (startupUpdateTimer) {
      clearTimeout(startupUpdateTimer);
      startupUpdateTimer = null;
    }
  });

  electron.app
    .whenReady()
    .then(() => {
      registerPreload(electron, preloadPath);

      electron.ipcMain.handle(IPC_CHANNELS.getSnapshot, (event, threadId) => {
        if (!isTrustedSender(event) || typeof threadId !== "string" || threadId.length === 0) {
          return null;
        }
        try {
          return monitor.getThreadSnapshot(threadId);
        } catch (err) {
          logRuntime("getSnapshot failed", err);
          return null;
        }
      });

      electron.ipcMain.handle(IPC_CHANNELS.listRecent, (event, limit) => {
        if (!isTrustedSender(event)) return [];
        const safeLimit = typeof limit === "number" && Number.isInteger(limit) && limit > 0 ? Math.min(limit, 50) : 10;
        try {
          return monitor.listRecentThreads(safeLimit);
        } catch (err) {
          logRuntime("listRecent failed", err);
          return [];
        }
      });

      electron.ipcMain.handle(IPC_CHANNELS.subscribe, (event, threadId) => {
        if (!isTrustedSender(event) || typeof threadId !== "string" || threadId.length === 0) {
          return null;
        }
        const contents = event.sender;
        const alreadyTracked = subscribers.has(contents.id);
        subscribers.set(contents.id, { contents, threadId });
        if (!alreadyTracked) {
          contents.once("destroyed", () => {
            subscribers.delete(contents.id);
            syncWatchedThreads();
          });
        }
        syncWatchedThreads();
        try {
          return monitor.getThreadSnapshot(threadId);
        } catch (err) {
          logRuntime("subscribe initial snapshot failed", err);
          return null;
        }
      });

      electron.ipcMain.handle(IPC_CHANNELS.unsubscribe, (event) => {
        if (!isTrustedSender(event)) return;
        subscribers.delete(event.sender.id);
        syncWatchedThreads();
      });

      electron.ipcMain.handle(IPC_CHANNELS.getSettings, (event) => {
        if (!isTrustedSender(event)) return settingsStore.get();
        return settingsStore.get();
      });

      electron.ipcMain.handle(IPC_CHANNELS.setSettings, (event, patch) => {
        if (!isTrustedSender(event)) return settingsStore.get();
        if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
          return settingsStore.get();
        }
        return settingsStore.update(patch as Partial<OverlaySettings>);
      });

      electron.ipcMain.handle(IPC_CHANNELS.getUpdateStatus, (event) => {
        if (!isTrustedSender(event)) return updateStatus;
        trackWindow(event.sender);
        return updateStatus;
      });

      electron.ipcMain.handle(IPC_CHANNELS.checkUpdate, (event) => {
        if (!isTrustedSender(event)) return updateStatus;
        trackWindow(event.sender);
        return runUpdateCheck(false);
      });

      electron.ipcMain.handle(IPC_CHANNELS.applyUpdate, (event) => {
        if (!isTrustedSender(event)) return updateStatus;
        trackWindow(event.sender);
        return runApplyUpdate();
      });

      electron.ipcMain.handle(IPC_CHANNELS.relaunchApp, (event) => {
        if (!isTrustedSender(event)) return;
        if (updateStatus.phase !== "staged") return;
        if (typeof electron.app.relaunch === "function" && typeof electron.app.quit === "function") {
          electron.app.relaunch();
          electron.app.quit();
        }
      });

      if (env["CONTEXTHUD_NO_UPDATE_CHECK"] !== "1") {
        startupUpdateTimer = setTimeout(() => {
          startupUpdateTimer = null;
          void runUpdateCheck(true);
        }, 15_000);
        if (typeof startupUpdateTimer.unref === "function") {
          startupUpdateTimer.unref();
        }
      }
    })
    .catch((err) => logRuntime("whenReady setup failed", err));
}

try {
  if (typeof require === "function" && typeof process !== "undefined" && process.versions?.["electron"]) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require("electron") as ElectronMainLike;
    startMainRuntime(electron);
  }
} catch (error) {
  logRuntime("main runtime boot failed (fail-open)", error);
}
