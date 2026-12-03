import {
  ALLOWED_EVENT_CHANNELS,
  ALLOWED_INVOKE_CHANNELS,
  CONTEXTHUD_VERSION,
  IPC_CHANNELS,
  type ContextHudBridge,
  type OverlaySettings,
  type SnapshotUpdateEvent,
  type UninstallResult,
  type UpdateStatus,
} from "../shared/contract.js";
import type { ThreadSnapshot } from "../telemetry/types.js";

export interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
  removeListener(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
}

export interface ContextBridgeLike {
  exposeInMainWorld(apiKey: string, api: unknown): void;
}

export function shouldExposeBridge(
  loc: { readonly protocol: string; readonly host: string },
  isMainFrame: boolean | undefined,
): boolean {
  return (
    (loc.protocol === "t3code:" || loc.protocol === "t3code-dev:") &&
    loc.host === "app" &&
    isMainFrame !== false
  );
}

export function createPreloadBridge(ipc: IpcRendererLike): ContextHudBridge {
  const invokeSafe = <T>(channel: string, payload?: unknown): Promise<T> => {
    if (!ALLOWED_INVOKE_CHANNELS.has(channel)) {
      return Promise.reject(new Error(`contexthud: channel ${channel} is not allowed`));
    }
    return ipc.invoke(channel, payload) as Promise<T>;
  };

  return Object.freeze({
    version: CONTEXTHUD_VERSION,
    getSnapshot: (threadId: string) =>
      invokeSafe<ThreadSnapshot | null>(IPC_CHANNELS.getSnapshot, threadId),
    listRecent: (limit?: number) =>
      invokeSafe<readonly ThreadSnapshot[]>(IPC_CHANNELS.listRecent, limit),
    subscribe: (threadId: string) =>
      invokeSafe<ThreadSnapshot | null>(IPC_CHANNELS.subscribe, threadId),
    unsubscribe: () => invokeSafe<void>(IPC_CHANNELS.unsubscribe),
    getSettings: () => invokeSafe<OverlaySettings>(IPC_CHANNELS.getSettings),
    setSettings: (patch: Partial<OverlaySettings>) =>
      invokeSafe<OverlaySettings>(IPC_CHANNELS.setSettings, patch),
    onSnapshotUpdate: (callback: (event: SnapshotUpdateEvent) => void): (() => void) => {
      if (!ALLOWED_EVENT_CHANNELS.has(IPC_CHANNELS.snapshotUpdate)) {
        throw new Error("contexthud: snapshotUpdate channel is not allowed");
      }
      if (typeof callback !== "function") {
        throw new Error("contexthud: callback must be a function");
      }
      const listener = (_event: unknown, payload: unknown): void => {
        try {
          if (payload && typeof payload === "object") {
            callback(payload as SnapshotUpdateEvent);
          }
        } catch {
          // Never allow page callback failures to disrupt IPC delivery.
        }
      };
      ipc.on(IPC_CHANNELS.snapshotUpdate, listener);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        ipc.removeListener(IPC_CHANNELS.snapshotUpdate, listener);
      };
    },
    getUpdateStatus: () => invokeSafe<UpdateStatus>(IPC_CHANNELS.getUpdateStatus),
    checkForUpdates: () => invokeSafe<UpdateStatus>(IPC_CHANNELS.checkUpdate),
    applyUpdate: () => invokeSafe<UpdateStatus>(IPC_CHANNELS.applyUpdate),
    relaunchApp: () => invokeSafe<void>(IPC_CHANNELS.relaunchApp),
    uninstall: () => invokeSafe<UninstallResult>(IPC_CHANNELS.uninstall),
    onUpdateStatus: (callback: (status: UpdateStatus) => void): (() => void) => {
      if (!ALLOWED_EVENT_CHANNELS.has(IPC_CHANNELS.updateStatus)) {
        throw new Error("contexthud: updateStatus channel is not allowed");
      }
      if (typeof callback !== "function") {
        throw new Error("contexthud: callback must be a function");
      }
      const listener = (_event: unknown, payload: unknown): void => {
        try {
          if (payload && typeof payload === "object") {
            callback(payload as UpdateStatus);
          }
        } catch {
          // Never allow page callback failures to disrupt IPC delivery.
        }
      };
      ipc.on(IPC_CHANNELS.updateStatus, listener);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        ipc.removeListener(IPC_CHANNELS.updateStatus, listener);
      };
    },
  });
}

function bootPreload(): void {
  if (typeof window === "undefined" || typeof window.location === "undefined") return;
  const isMainFrame = (process as { isMainFrame?: boolean }).isMainFrame;
  if (!shouldExposeBridge(window.location, isMainFrame)) return;

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const electron = require("electron") as {
    contextBridge?: ContextBridgeLike;
    ipcRenderer?: IpcRendererLike;
  };
  if (!electron.contextBridge || !electron.ipcRenderer) return;

  electron.contextBridge.exposeInMainWorld(
    "__contexthud",
    createPreloadBridge(electron.ipcRenderer),
  );
}

try {
  if (typeof require === "function" && typeof process !== "undefined" && process.versions?.["electron"]) {
    bootPreload();
  }
} catch {
  // Fail-open in preload: never break T3 Code's renderer.
}
