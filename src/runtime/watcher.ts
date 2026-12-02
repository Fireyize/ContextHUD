import fs from "node:fs";
import path from "node:path";

import type { TelemetryMonitor } from "../telemetry/monitor.js";
import type { ThreadSnapshot } from "../telemetry/types.js";

export interface TelemetryWatcherOptions {
  readonly monitor: TelemetryMonitor;
  readonly sqlitePath: string;
  readonly debounceMs?: number;
  readonly pollMs?: number;
  readonly onSnapshot: (threadId: string, snapshot: ThreadSnapshot | null) => void;
  readonly onError?: (error: unknown) => void;
}

/**
 * Watches T3 Code's SQLite directory for WAL/database updates and pushes
 * snapshots only for actively subscribed threads when their data changes.
 */
export class TelemetryWatcher {
  private readonly monitor: TelemetryMonitor;
  private readonly sqlitePath: string;
  private readonly debounceMs: number;
  private readonly pollMs: number;
  private readonly onSnapshot: (threadId: string, snapshot: ThreadSnapshot | null) => void;
  private readonly onError: ((error: unknown) => void) | undefined;

  private readonly watchedThreads = new Set<string>();
  private readonly lastSerialized = new Map<string, string>();
  private fsWatcher: fs.FSWatcher | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: TelemetryWatcherOptions) {
    this.monitor = options.monitor;
    this.sqlitePath = options.sqlitePath;
    this.debounceMs = options.debounceMs ?? 250;
    this.pollMs = options.pollMs ?? 2000;
    this.onSnapshot = options.onSnapshot;
    this.onError = options.onError;
  }

  setWatchedThreads(threadIds: Iterable<string>): void {
    this.watchedThreads.clear();
    for (const id of threadIds) {
      if (id) this.watchedThreads.add(id);
    }

    for (const key of this.lastSerialized.keys()) {
      if (!this.watchedThreads.has(key)) {
        this.lastSerialized.delete(key);
      }
    }

    if (this.watchedThreads.size > 0) {
      this.ensureStarted();
    } else {
      this.stop();
    }
  }

  refreshNow(): void {
    for (const threadId of this.watchedThreads) {
      try {
        const snapshot = this.monitor.getThreadSnapshot(threadId);
        const serialized = JSON.stringify(snapshot);
        if (this.lastSerialized.get(threadId) === serialized) continue;
        this.lastSerialized.set(threadId, serialized);
        this.onSnapshot(threadId, snapshot);
      } catch (error) {
        this.onError?.(error);
      }
    }
  }

  stop(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.fsWatcher) {
      try {
        this.fsWatcher.close();
      } catch {
        // ignore watcher close error
      }
      this.fsWatcher = null;
    }
  }

  private scheduleRefresh(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.refreshNow();
    }, this.debounceMs);
  }

  private ensureStarted(): void {
    if (!this.fsWatcher) {
      const dir = path.dirname(this.sqlitePath);
      const baseName = path.basename(this.sqlitePath);
      try {
        if (fs.existsSync(dir)) {
          this.fsWatcher = fs.watch(dir, (_event, filename) => {
            if (!filename || filename.startsWith(baseName)) {
              this.scheduleRefresh();
            }
          });
          this.fsWatcher.on("error", (err) => this.onError?.(err));
        }
      } catch (error) {
        this.onError?.(error);
      }
    }

    if (!this.pollTimer) {
      this.pollTimer = setInterval(() => {
        this.refreshNow();
      }, this.pollMs);
      this.pollTimer.unref?.();
    }
  }
}
