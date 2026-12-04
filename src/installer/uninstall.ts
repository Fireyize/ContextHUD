import fs from "./realFs.js";
import os from "node:os";
import path from "node:path";

import { CONTEXTHUD_VERSION } from "../shared/contract.js";
import { readAsarPackageJson } from "./asar.js";
import { resolveContextHudHome, resolveReceiptPath } from "../shared/paths.js";
import { detectWindowsT3Executable, scheduleDeferredInstall } from "./deferred.js";
import { detectT3Install, type DetectedT3Install } from "./detect.js";

export type InstallErrorCode =
  | "T3_NOT_FOUND"
  | "RUNTIME_NOT_BUILT"
  | "APP_LOCKED"
  | "BACKUP_MISSING";

export class InstallError extends Error {
  readonly code: InstallErrorCode;

  constructor(code: InstallErrorCode, message: string) {
    super(message);
    this.name = "InstallError";
    this.code = code;
  }
}

export interface InstallReceipt {
  readonly version: string;
  readonly installedAt: string;
  readonly resourcesDir: string;
  readonly t3Version: string | null;
  readonly t3CommitHash: string | null;
  readonly shimSha256: string;
  readonly createdUnpackedLink: boolean;
}

export interface LifecycleOptions {
  readonly appDir?: string;
  readonly runtimeSourceDir?: string;
  readonly runtimeVersion?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly preserveDisabled?: boolean;
  readonly deferIfLocked?: boolean;
  readonly relaunchOnDeferred?: boolean;
}

export interface RollbackResult {
  readonly action: "rolled_back" | "uninstalled" | "deferred";
  readonly resourcesDir: string;
  readonly deferredRelaunchExe?: string | null;
}

export function isLockError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return code === "EBUSY" || code === "EPERM" || code === "EACCES";
}

export function readReceipt(env?: NodeJS.ProcessEnv): InstallReceipt | null {
  const receiptPath = resolveReceiptPath(env);
  try {
    const raw = JSON.parse(fs.readFileSync(receiptPath, "utf8")) as Partial<InstallReceipt>;
    if (typeof raw.resourcesDir === "string" && typeof raw.version === "string") {
      return raw as InstallReceipt;
    }
  } catch {
    // Missing or unreadable receipt.
  }
  return null;
}

export function isReadableStockAsar(asarPath: string): boolean {
  const pkg = readAsarPackageJson(asarPath);
  return pkg !== null && pkg["contexthudShim"] !== true && pkg["main"] !== "index.js";
}

function isSafeHomeToRemove(dirPath: string): boolean {
  if (!dirPath) return false;
  const resolved = path.resolve(dirPath);
  const root = path.parse(resolved).root;
  if (resolved === root) return false;
  const userHome = path.resolve(os.homedir());
  if (resolved.toLowerCase() === userHome.toLowerCase()) return false;
  const t3Root = path.resolve(path.join(userHome, ".t3"));
  if (resolved.toLowerCase() === t3Root.toLowerCase()) return false;
  return true;
}

export function removeContextHudHome(homeDir: string): void {
  if (!isSafeHomeToRemove(homeDir) || !fs.existsSync(homeDir)) return;
  try {
    fs.rmSync(homeDir, { recursive: true, force: true });
    return;
  } catch {
    // Fall back to removing individual entries if a shell cwd locks the directory itself.
  }
  try {
    for (const entry of fs.readdirSync(homeDir)) {
      try {
        fs.rmSync(path.join(homeDir, entry), { recursive: true, force: true });
      } catch {
        // Best-effort per-entry cleanup.
      }
    }
    fs.rmdirSync(homeDir);
  } catch {
    // Best-effort directory cleanup.
  }
}

export function removeUnpackedLinkIfSymlink(linkPath: string): void {
  try {
    const stat = fs.lstatSync(linkPath);
    if (!stat.isSymbolicLink()) return;
    try {
      fs.unlinkSync(linkPath);
    } catch {
      // Windows NTFS junctions are directory reparse points and require rmdirSync.
      fs.rmdirSync(linkPath);
    }
  } catch {
    // Link absent or already cleaned up.
  }
}

export function requireInstall(options: LifecycleOptions): DetectedT3Install {
  const detected = detectT3Install({
    ...(options.appDir ? { appDir: options.appDir } : {}),
    ...(options.platform ? { platform: options.platform } : {}),
    ...(options.env ? { env: options.env } : {}),
  });
  if (!detected) {
    throw new InstallError(
      "T3_NOT_FOUND",
      "Could not locate a T3 Code installation. Pass --app-dir <path-to-t3code>.",
    );
  }
  return detected;
}

function rollbackOrUninstall(
  mode: "rollback" | "uninstall",
  options: LifecycleOptions = {},
): RollbackResult {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const receipt = readReceipt(env);
  const effectiveAppDir = options.appDir ?? receipt?.resourcesDir;
  const install = requireInstall({
    ...options,
    ...(effectiveAppDir ? { appDir: effectiveAppDir } : {}),
  });

  if (install.isShimmed) {
    if (!install.hasOriginalBackup) {
      throw new InstallError(
        "BACKUP_MISSING",
        `Cannot roll back: ${install.originalAsarPath} is missing.`,
      );
    }

    const tempOldShim = path.join(install.resourcesDir, "app.asar.contexthud-old");
    try {
      fs.renameSync(install.appAsarPath, tempOldShim);
    } catch (error) {
      if (isLockError(error) && options.deferIfLocked && platform === "win32") {
        const relaunchExe =
          options.relaunchOnDeferred !== false
            ? detectWindowsT3Executable(install.resourcesDir)
            : null;
        scheduleDeferredInstall(
          {
            mode,
            resourcesDir: install.resourcesDir,
            appAsarPath: install.appAsarPath,
            originalAsarPath: install.originalAsarPath,
            tempAsarPath: null,
            unpackedDir: install.unpackedDir,
            originalUnpackedDir: install.originalUnpackedDir,
            preserveDisabled: false,
            version: receipt?.version ?? CONTEXTHUD_VERSION,
            t3Version: install.t3Version,
            t3CommitHash: install.t3CommitHash,
            createdUnpackedLink: receipt?.createdUnpackedLink ?? false,
            relaunchExe,
          },
          { env },
        );
        return {
          action: "deferred",
          resourcesDir: install.resourcesDir,
          deferredRelaunchExe: relaunchExe,
        };
      }
      if (isLockError(error)) {
        throw new InstallError(
          "APP_LOCKED",
          "T3 Code is currently running and locking app.asar. Close T3 Code completely, then re-run rollback/uninstall.",
        );
      }
      throw error;
    }

    try {
      fs.renameSync(install.originalAsarPath, install.appAsarPath);
    } catch (error) {
      try {
        fs.renameSync(tempOldShim, install.appAsarPath);
      } catch {
        // Best-effort restore.
      }
      throw error;
    }

    fs.rmSync(tempOldShim, { force: true });
  } else if (install.hasOriginalBackup) {
    // T3 Code already overwrote app.asar with a fresh stock bundle; remove stale _app.asar.
    // Only delete it when app.asar is positively readable as a stock bundle. If app.asar
    // cannot be read, _app.asar may be T3's only real copy, so refuse instead of deleting it.
    if (!isReadableStockAsar(install.appAsarPath)) {
      throw new InstallError(
        "BACKUP_MISSING",
        `Refusing to remove ${install.originalAsarPath}: could not confirm that ${install.appAsarPath} is a stock T3 Code bundle. ` +
          "Close T3 Code and run the uninstall command from a terminal.",
      );
    }
    fs.rmSync(install.originalAsarPath, { force: true });
  }

  removeUnpackedLinkIfSymlink(install.originalUnpackedDir);

  if (mode === "uninstall") {
    removeContextHudHome(resolveContextHudHome(env));
  } else {
    fs.rmSync(resolveReceiptPath(env), { force: true });
  }

  return {
    action: mode === "uninstall" ? "uninstalled" : "rolled_back",
    resourcesDir: install.resourcesDir,
  };
}

export function rollbackContextHud(options: LifecycleOptions = {}): RollbackResult {
  return rollbackOrUninstall("rollback", options);
}

export function uninstallContextHud(options: LifecycleOptions = {}): RollbackResult {
  return rollbackOrUninstall("uninstall", options);
}
