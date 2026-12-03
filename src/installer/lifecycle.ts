import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { generateShimSource } from "../runtime/shim.js";
import { CONTEXTHUD_VERSION } from "../shared/contract.js";
import {
  resolveBackupsDir,
  resolveContextHudHome,
  resolveDisabledFlagPath,
  resolveReceiptPath,
  resolveRuntimeDir,
  resolveRuntimeLogPath,
} from "../shared/paths.js";
import { resolveClaudeProjectsDir, resolveT3SqlitePath } from "../telemetry/paths.js";
import { buildShimAsar, readAsarPackageJson, sha256File } from "./asar.js";
import {
  detectWindowsT3Executable,
  readPendingDeferredAction,
  scheduleDeferredInstall,
  type PendingDeferredAction,
} from "./deferred.js";
import { detectT3Install, type DetectedT3Install } from "./detect.js";

const RUNTIME_FILES = ["main.cjs", "preload.cjs", "ui.js"] as const;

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

export interface InstallResult {
  readonly action: "installed" | "updated" | "deferred";
  readonly resourcesDir: string;
  readonly t3Version: string | null;
  readonly runtimeDir: string;
  readonly shimSwapped: boolean;
  readonly receipt: InstallReceipt;
  readonly deferredRelaunchExe?: string | null;
}

export type InstallState =
  | "not_installed"
  | "installed"
  | "disabled"
  | "overwritten_by_t3_update"
  | "corrupted";

export interface StatusReport {
  readonly state: InstallState;
  readonly pendingAction: PendingDeferredAction | null;
  readonly resourcesDir: string | null;
  readonly t3Version: string | null;
  readonly installedVersion: string | null;
  readonly shimInstalled: boolean;
  readonly backupPresent: boolean;
  readonly runtimeReady: boolean;
  readonly disabled: boolean;
  readonly sqliteExists: boolean;
  readonly receipt: InstallReceipt | null;
}

export interface DoctorCheck {
  readonly name: string;
  readonly status: "ok" | "warn" | "fail";
  readonly detail: string;
  readonly hint?: string;
}

export interface DoctorReport {
  readonly ok: boolean;
  readonly checks: readonly DoctorCheck[];
}

function hasCompleteRuntimeDir(dir: string): boolean {
  return RUNTIME_FILES.every((file) => fs.existsSync(path.join(dir, file)));
}

export function findBundledRuntimeSourceDir(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "..", "runtime"),
    path.resolve(here, "runtime"),
    here,
    path.resolve(here, "..", "..", "dist", "runtime"),
  ];
  for (const candidate of candidates) {
    if (hasCompleteRuntimeDir(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function resolveBundledRuntimeSourceDir(): string {
  const found = findBundledRuntimeSourceDir();
  if (found) return found;
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..", "..", "dist", "runtime");
}

function isLockError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return code === "EBUSY" || code === "EPERM" || code === "EACCES";
}

function readReceipt(env?: NodeJS.ProcessEnv): InstallReceipt | null {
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

function validateRuntimeSourceDir(sourceDir: string): void {
  for (const file of RUNTIME_FILES) {
    const src = path.join(sourceDir, file);
    if (!fs.existsSync(src)) {
      throw new InstallError(
        "RUNTIME_NOT_BUILT",
        `Built runtime artifact missing: ${src}. Run \`pnpm build\` first.`,
      );
    }
  }
}

function stageRuntimeFiles(sourceDir: string, targetDir: string): void {
  validateRuntimeSourceDir(sourceDir);

  fs.mkdirSync(targetDir, { recursive: true });
  for (const file of RUNTIME_FILES) {
    const src = path.join(sourceDir, file);
    const dst = path.join(targetDir, file);
    const tmp = `${dst}.tmp`;
    fs.copyFileSync(src, tmp);
    fs.renameSync(tmp, dst);
  }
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

function removeContextHudHome(homeDir: string): void {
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

function saveStockBackup(
  sourceAsarPath: string,
  t3Version: string | null,
  env: NodeJS.ProcessEnv,
): void {
  const backupsDir = resolveBackupsDir(env);
  fs.mkdirSync(backupsDir, { recursive: true });
  const backupName = `app.asar.${t3Version ?? "unknown"}.bak`;
  const backupPath = path.join(backupsDir, backupName);
  if (!fs.existsSync(backupPath)) {
    fs.copyFileSync(sourceAsarPath, backupPath);
  }
}

function ensureUnpackedLink(install: DetectedT3Install, platform: NodeJS.Platform): boolean {
  if (!fs.existsSync(install.unpackedDir) || fs.existsSync(install.originalUnpackedDir)) {
    return false;
  }
  const linkType = platform === "win32" ? "junction" : "dir";
  fs.symlinkSync(install.unpackedDir, install.originalUnpackedDir, linkType);
  return true;
}

function removeUnpackedLinkIfSymlink(linkPath: string): void {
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

function requireInstall(options: LifecycleOptions): DetectedT3Install {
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

export function installContextHud(options: LifecycleOptions = {}): InstallResult {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const install = requireInstall(options);
  const runtimeSourceDir = options.runtimeSourceDir ?? resolveBundledRuntimeSourceDir();
  const effectiveVersion = options.runtimeVersion ?? CONTEXTHUD_VERSION;
  const homeDir = resolveContextHudHome(env);
  const homeExistedBefore = fs.existsSync(homeDir);
  const runtimeDir = resolveRuntimeDir(env);

  // Verify runtime inputs before creating any files on disk.
  validateRuntimeSourceDir(runtimeSourceDir);

  const shimSource = generateShimSource();
  const tempAsar = path.join(install.resourcesDir, "app.asar.contexthud-new");
  const priorReceipt = readReceipt(env);
  let shimSwapped = false;
  let createdUnpackedLink = priorReceipt?.createdUnpackedLink ?? false;

  const isPriorIndexShim =
    !install.isShimmed &&
    install.hasOriginalBackup &&
    readAsarPackageJson(install.appAsarPath)?.["main"] === "index.js" &&
    readAsarPackageJson(install.originalAsarPath)?.["main"] !== "index.js";

  if ((install.isShimmed || isPriorIndexShim) && install.hasOriginalBackup) {
    // Already shimmed: check if shim content needs refresh; avoid touching app.asar if identical.
    buildShimAsar(install.originalAsarPath, tempAsar, shimSource);
    const nextHash = sha256File(tempAsar);
    const currentHash = sha256File(install.appAsarPath);
    if (nextHash !== currentHash) {
      try {
        fs.renameSync(tempAsar, install.appAsarPath);
        shimSwapped = true;
      } catch (error) {
        if (isLockError(error) && options.deferIfLocked && platform === "win32") {
          stageRuntimeFiles(runtimeSourceDir, runtimeDir);
          const relaunchExe =
            options.relaunchOnDeferred !== false ? detectWindowsT3Executable(install.resourcesDir) : null;
          scheduleDeferredInstall(
            {
              mode: "refresh",
              cleanHomeOnAbort: false,
              resourcesDir: install.resourcesDir,
              appAsarPath: install.appAsarPath,
              originalAsarPath: install.originalAsarPath,
              tempAsarPath: tempAsar,
              unpackedDir: install.unpackedDir,
              originalUnpackedDir: install.originalUnpackedDir,
              preserveDisabled: Boolean(options.preserveDisabled),
              version: effectiveVersion,
              t3Version: install.t3Version,
              t3CommitHash: install.t3CommitHash,
              createdUnpackedLink,
              relaunchExe,
            },
            { env },
          );
          const pendingReceipt: InstallReceipt = {
            version: effectiveVersion,
            installedAt: new Date().toISOString(),
            resourcesDir: install.resourcesDir,
            t3Version: install.t3Version,
            t3CommitHash: install.t3CommitHash,
            shimSha256: nextHash,
            createdUnpackedLink,
          };
          return {
            action: "deferred",
            resourcesDir: install.resourcesDir,
            t3Version: install.t3Version,
            runtimeDir,
            shimSwapped: false,
            receipt: pendingReceipt,
            deferredRelaunchExe: relaunchExe,
          };
        }
        fs.rmSync(tempAsar, { force: true });
        if (isLockError(error)) {
          throw new InstallError(
            "APP_LOCKED",
            "T3 Code is currently running and locking app.asar. Close T3 Code completely, then re-run `contexthud install`.",
          );
        }
        throw error;
      }
    } else {
      fs.rmSync(tempAsar, { force: true });
    }
    stageRuntimeFiles(runtimeSourceDir, runtimeDir);
    if (ensureUnpackedLink(install, platform)) {
      createdUnpackedLink = true;
    }
  } else {
    // Stock app.asar (fresh install or T3 Code auto-update replaced our shim).
    // Do not write to ~/.t3/contexthud until the swap succeeds or a deferred waiter is scheduled.
    buildShimAsar(install.appAsarPath, tempAsar, shimSource);

    try {
      if (fs.existsSync(install.originalAsarPath)) {
        fs.rmSync(install.originalAsarPath, { force: true });
      }
      fs.renameSync(install.appAsarPath, install.originalAsarPath);
    } catch (error) {
      if (isLockError(error) && options.deferIfLocked && platform === "win32") {
        try {
          saveStockBackup(install.appAsarPath, install.t3Version, env);
          stageRuntimeFiles(runtimeSourceDir, runtimeDir);
          const relaunchExe =
            options.relaunchOnDeferred !== false ? detectWindowsT3Executable(install.resourcesDir) : null;
          scheduleDeferredInstall(
            {
              mode: "fresh",
              cleanHomeOnAbort: !homeExistedBefore,
              resourcesDir: install.resourcesDir,
              appAsarPath: install.appAsarPath,
              originalAsarPath: install.originalAsarPath,
              tempAsarPath: tempAsar,
              unpackedDir: install.unpackedDir,
              originalUnpackedDir: install.originalUnpackedDir,
              preserveDisabled: Boolean(options.preserveDisabled),
              version: effectiveVersion,
              t3Version: install.t3Version,
              t3CommitHash: install.t3CommitHash,
              createdUnpackedLink,
              relaunchExe,
            },
            { env },
          );
          const pendingReceipt: InstallReceipt = {
            version: effectiveVersion,
            installedAt: new Date().toISOString(),
            resourcesDir: install.resourcesDir,
            t3Version: install.t3Version,
            t3CommitHash: install.t3CommitHash,
            shimSha256: sha256File(tempAsar),
            createdUnpackedLink,
          };
          return {
            action: "deferred",
            resourcesDir: install.resourcesDir,
            t3Version: install.t3Version,
            runtimeDir,
            shimSwapped: false,
            receipt: pendingReceipt,
            deferredRelaunchExe: relaunchExe,
          };
        } catch (stageError) {
          fs.rmSync(tempAsar, { force: true });
          if (!homeExistedBefore) {
            removeContextHudHome(homeDir);
          }
          throw stageError;
        }
      }
      fs.rmSync(tempAsar, { force: true });
      if (isLockError(error)) {
        throw new InstallError(
          "APP_LOCKED",
          "T3 Code is currently running and locking app.asar. Close T3 Code completely, then re-run `contexthud install`.",
        );
      }
      throw error;
    }

    try {
      fs.renameSync(tempAsar, install.appAsarPath);
      shimSwapped = true;
      saveStockBackup(install.originalAsarPath, install.t3Version, env);
      stageRuntimeFiles(runtimeSourceDir, runtimeDir);
    } catch (error) {
      // Atomic rollback so T3 Code is never left without app.asar and no residue remains.
      try {
        if (fs.existsSync(install.originalAsarPath)) {
          fs.renameSync(install.originalAsarPath, install.appAsarPath);
        }
      } catch {
        // Best-effort rollback.
      }
      fs.rmSync(tempAsar, { force: true });
      if (!homeExistedBefore) {
        removeContextHudHome(homeDir);
      }
      throw error;
    }

    if (ensureUnpackedLink(install, platform)) {
      createdUnpackedLink = true;
    }
  }

  if (!options.preserveDisabled) {
    fs.rmSync(resolveDisabledFlagPath(env), { force: true });
  }

  const receipt: InstallReceipt = {
    version: effectiveVersion,
    installedAt: new Date().toISOString(),
    resourcesDir: install.resourcesDir,
    t3Version: install.t3Version,
    t3CommitHash: install.t3CommitHash,
    shimSha256: sha256File(install.appAsarPath),
    createdUnpackedLink,
  };

  const receiptPath = resolveReceiptPath(env);
  fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
  fs.writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");

  return {
    action: install.isShimmed ? "updated" : "installed",
    resourcesDir: install.resourcesDir,
    t3Version: install.t3Version,
    runtimeDir,
    shimSwapped,
    receipt,
  };
}

export function disableContextHud(env: NodeJS.ProcessEnv = process.env): string {
  const flagPath = resolveDisabledFlagPath(env);
  fs.mkdirSync(path.dirname(flagPath), { recursive: true });
  fs.writeFileSync(flagPath, `${new Date().toISOString()}\n`, "utf8");
  return flagPath;
}

export function enableContextHud(env: NodeJS.ProcessEnv = process.env): void {
  fs.rmSync(resolveDisabledFlagPath(env), { force: true });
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

export function getInstallStatus(options: LifecycleOptions = {}): StatusReport {
  const env = options.env ?? process.env;
  const receipt = readReceipt(env);
  const effectiveAppDir = options.appDir ?? receipt?.resourcesDir;
  const install = detectT3Install({
    ...(effectiveAppDir ? { appDir: effectiveAppDir } : {}),
    ...(options.platform ? { platform: options.platform } : {}),
    env,
  });

  const runtimeDir = resolveRuntimeDir(env);
  const runtimeReady = RUNTIME_FILES.every((f) => fs.existsSync(path.join(runtimeDir, f)));
  const disabled = fs.existsSync(resolveDisabledFlagPath(env));
  const sqliteExists = fs.existsSync(resolveT3SqlitePath(env));

  let state: InstallState = "not_installed";
  if (install?.isShimmed) {
    if (!install.hasOriginalBackup) {
      state = "corrupted";
    } else if (disabled) {
      state = "disabled";
    } else {
      state = "installed";
    }
  } else if (receipt) {
    state = "overwritten_by_t3_update";
  }

  const pendingAction = readPendingDeferredAction(env);

  return {
    state,
    pendingAction,
    resourcesDir: install?.resourcesDir ?? null,
    t3Version: install?.t3Version ?? null,
    installedVersion: receipt?.version ?? null,
    shimInstalled: Boolean(install?.isShimmed),
    backupPresent: Boolean(install?.hasOriginalBackup),
    runtimeReady,
    disabled,
    sqliteExists,
    receipt,
  };
}

export async function runDoctor(options: LifecycleOptions = {}): Promise<DoctorReport> {
  const env = options.env ?? process.env;
  const checks: DoctorCheck[] = [];

  const major = Number(process.versions.node.split(".")[0]);
  checks.push({
    name: "node_version",
    status: major >= 22 ? "ok" : "fail",
    detail: `Node ${process.versions.node}`,
    ...(major < 22 ? { hint: "Upgrade to Node 22.5+ for built-in node:sqlite." } : {}),
  });

  try {
    await import("node:sqlite");
    checks.push({ name: "node_sqlite", status: "ok", detail: "Built-in node:sqlite available" });
  } catch (err) {
    checks.push({
      name: "node_sqlite",
      status: "fail",
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  const status = getInstallStatus(options);
  if (status.resourcesDir) {
    checks.push({
      name: "t3_install",
      status: "ok",
      detail: `T3 Code ${status.t3Version ?? "unknown"} at ${status.resourcesDir}`,
    });
  } else {
    checks.push({
      name: "t3_install",
      status: "fail",
      detail: "T3 Code installation not found",
      hint: "Pass --app-dir <path-to-t3code>.",
    });
  }

  if (status.pendingAction) {
    checks.push({
      name: "shim_status",
      status: "ok",
      detail: `Deferred ${status.pendingAction} staged — one-shot exit waiter waiting for T3 Code to close`,
      hint: "Close T3 Code normally to finish automatically.",
    });
  } else if (status.state === "installed") {
    checks.push({
      name: "shim_status",
      status: "ok",
      detail: `Shim installed (v${status.installedVersion ?? "unknown"}) with stock _app.asar backup`,
    });
  } else if (status.state === "disabled") {
    checks.push({
      name: "shim_status",
      status: "warn",
      detail: "Shim installed but currently disabled via safe-mode flag",
      hint: "Run `contexthud enable` to re-enable.",
    });
  } else if (status.state === "overwritten_by_t3_update") {
    checks.push({
      name: "shim_status",
      status: "warn",
      detail: "T3 Code updated and replaced app.asar",
      hint: "Run `contexthud install` to re-apply the shim (safe while T3 Code is open; on Windows a one-shot exit waiter finishes on close).",
    });
  } else if (status.state === "corrupted") {
    checks.push({
      name: "shim_status",
      status: "fail",
      detail: "Shim app.asar found without _app.asar backup",
      hint: `Reinstall T3 Code or restore from ${resolveBackupsDir(env)}.`,
    });
  } else {
    checks.push({
      name: "shim_status",
      status: "warn",
      detail: "Not installed into T3 Code yet",
      hint: "Run `contexthud install` (safe while T3 Code is open; on Windows a one-shot exit waiter finishes on close).",
    });
  }

  checks.push({
    name: "runtime_files",
    status: status.runtimeReady ? "ok" : "warn",
    detail: status.runtimeReady
      ? `Runtime scripts staged at ${resolveRuntimeDir(env)}`
      : `Runtime scripts not staged yet in ${resolveRuntimeDir(env)}`,
  });

  const sqlitePath = resolveT3SqlitePath(env);
  checks.push({
    name: "sqlite_database",
    status: status.sqliteExists ? "ok" : "fail",
    detail: status.sqliteExists ? `Readable at ${sqlitePath}` : `Missing at ${sqlitePath}`,
  });

  const claudeDir = resolveClaudeProjectsDir(env);
  const claudeExists = fs.existsSync(claudeDir);
  checks.push({
    name: "claude_transcripts",
    status: claudeExists ? "ok" : "warn",
    detail: claudeExists
      ? `Found at ${claudeDir}`
      : `Not found at ${claudeDir} (Claude native subagent fallback inactive)`,
  });

  const logPath = resolveRuntimeLogPath(env);
  if (fs.existsSync(logPath)) {
    const lines = fs.readFileSync(logPath, "utf8").trim().split(/\r?\n/).filter(Boolean);
    checks.push({
      name: "runtime_log",
      status: lines.length > 0 ? "warn" : "ok",
      detail:
        lines.length > 0
          ? `${lines.length} runtime log line(s); latest: ${lines[lines.length - 1]}`
          : "No runtime errors logged",
    });
  } else {
    checks.push({ name: "runtime_log", status: "ok", detail: "No runtime errors logged" });
  }

  return {
    ok: checks.every((c) => c.status !== "fail"),
    checks,
  };
}
