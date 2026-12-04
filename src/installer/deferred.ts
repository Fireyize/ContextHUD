import { spawn, spawnSync } from "node:child_process";
import fs from "./realFs.js";
import os from "node:os";
import path from "node:path";

import {
  resolveContextHudHome,
  resolveDisabledFlagPath,
  resolveInstalledCliPath,
  resolvePendingJobPath,
  resolveReceiptPath,
  resolveRuntimeDir,
  resolveRuntimeLogPath,
} from "../shared/paths.js";

export type DeferredJobMode = "fresh" | "refresh" | "rollback" | "uninstall";
export type PendingDeferredAction = "install" | "rollback" | "uninstall";

export interface DeferredInstallJob {
  readonly mode: DeferredJobMode;
  readonly homeDir: string;
  readonly cleanHomeOnAbort?: boolean;
  readonly resourcesDir: string;
  readonly appAsarPath: string;
  readonly originalAsarPath: string;
  readonly tempAsarPath: string | null;
  readonly unpackedDir: string;
  readonly originalUnpackedDir: string;
  readonly receiptPath: string;
  readonly disabledFlagPath: string;
  readonly runtimeDir: string;
  readonly cliPath: string;
  readonly preserveDisabled: boolean;
  readonly logPath: string;
  readonly version: string;
  readonly t3Version: string | null;
  readonly t3CommitHash: string | null;
  readonly createdUnpackedLink: boolean;
  readonly relaunchExe: string | null;
}

export function readPendingDeferredAction(
  env: NodeJS.ProcessEnv = process.env,
): PendingDeferredAction | null {
  const jobPath = resolvePendingJobPath(env);
  try {
    const raw = JSON.parse(fs.readFileSync(jobPath, "utf8")) as { mode?: unknown };
    if (raw.mode === "fresh" || raw.mode === "refresh") return "install";
    if (raw.mode === "rollback") return "rollback";
    if (raw.mode === "uninstall") return "uninstall";
  } catch {
    // No pending deferred job.
  }
  return null;
}

export function detectWindowsT3Executable(resourcesDir: string): string | null {
  const appRoot = path.dirname(resourcesDir);
  const preferred = ["T3 Code.exe", "T3 Code (Beta).exe", "t3code.exe", "T3Code.exe"];
  for (const name of preferred) {
    const candidate = path.join(appRoot, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  try {
    const entries = fs.readdirSync(appRoot);
    const match = entries.find((name) => /^t3.*code.*\.exe$/i.test(name));
    return match ? path.join(appRoot, match) : null;
  } catch {
    return null;
  }
}

export function generateDeferredHelperSource(): string {
  return `'use strict';
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
// Under ELECTRON_RUN_AS_NODE, node:fs treats .asar archives as directories; use the unpatched fs.
const fs = (() => {
  if (process.versions.electron) {
    try { return require('original-fs'); } catch {}
  }
  return require('node:fs');
})();
const os = require('node:os');
const path = require('node:path');

const jobPath = process.argv[2];
if (!jobPath || !fs.existsSync(jobPath)) process.exit(0);
const job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));

function log(msg) {
  try {
    fs.mkdirSync(path.dirname(job.logPath), { recursive: true });
    fs.appendFileSync(job.logPath, new Date().toISOString() + ' [deferred-' + job.mode + '] ' + msg + '\\n');
  } catch {}
}

function isLockError(err) {
  const code = err && typeof err === 'object' ? err.code : '';
  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function removeUnpackedLinkIfSymlink(linkPath) {
  try {
    const stat = fs.lstatSync(linkPath);
    if (!stat.isSymbolicLink()) return;
    try {
      fs.unlinkSync(linkPath);
    } catch {
      fs.rmdirSync(linkPath);
    }
  } catch {}
}

function isSafeHomeToRemove(dirPath) {
  if (!dirPath) return false;
  const resolved = path.resolve(dirPath);
  const root = path.parse(resolved).root;
  if (resolved === root) return false;
  const userHome = path.resolve(os.homedir());
  if (resolved.toLowerCase() === userHome.toLowerCase()) return false;
  const t3Root = path.resolve(path.join(userHome, '.t3'));
  if (resolved.toLowerCase() === t3Root.toLowerCase()) return false;
  return true;
}

function removeHomeDirectory(dirPath) {
  if (!isSafeHomeToRemove(dirPath)) return;
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
    return;
  } catch {}
  try {
    for (const entry of fs.readdirSync(dirPath)) {
      try {
        fs.rmSync(path.join(dirPath, entry), { recursive: true, force: true });
      } catch {}
    }
    fs.rmdirSync(dirPath);
  } catch {}
}

function cleanupSelf() {
  try { fs.rmSync(jobPath, { force: true }); } catch {}
  try { fs.rmSync(__filename, { force: true }); } catch {}
}

function finishAndRelaunch(skipLog) {
  if (job.mode !== 'uninstall') {
    cleanupSelf();
  }
  if (job.relaunchExe && fs.existsSync(job.relaunchExe)) {
    setTimeout(() => {
      try {
        const relaunchEnv = Object.assign({}, process.env);
        delete relaunchEnv.ELECTRON_RUN_AS_NODE;
        const child = spawn(job.relaunchExe, [], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
          env: relaunchEnv,
        });
        child.unref();
      } catch (err) {
        if (!skipLog) {
          log('relaunch failed: ' + (err && err.message ? err.message : String(err)));
        }
      }
      process.exit(0);
    }, 450);
  } else {
    process.exit(0);
  }
}

function tryRollbackOrUninstall() {
  if (fs.existsSync(job.originalAsarPath)) {
    const tempOldShim = path.join(job.resourcesDir, 'app.asar.contexthud-old');
    fs.renameSync(job.appAsarPath, tempOldShim);
    try {
      fs.renameSync(job.originalAsarPath, job.appAsarPath);
    } catch (err) {
      try { fs.renameSync(tempOldShim, job.appAsarPath); } catch {}
      throw err;
    }
    try { fs.rmSync(tempOldShim, { force: true }); } catch {}
  }

  removeUnpackedLinkIfSymlink(job.originalUnpackedDir);

  if (job.mode === 'uninstall') {
    if (job.homeDir) {
      removeHomeDirectory(job.homeDir);
    } else {
      try { fs.rmSync(job.receiptPath, { force: true }); } catch {}
      if (job.runtimeDir) {
        try { fs.rmSync(job.runtimeDir, { recursive: true, force: true }); } catch {}
      }
      if (job.disabledFlagPath) {
        try { fs.rmSync(job.disabledFlagPath, { force: true }); } catch {}
      }
      if (job.cliPath) {
        try { fs.rmSync(job.cliPath, { force: true }); } catch {}
      }
      cleanupSelf();
    }
    finishAndRelaunch(true);
    return;
  }

  try { fs.rmSync(job.receiptPath, { force: true }); } catch {}
  finishAndRelaunch(false);
}

function tryInstallSwap() {
  if (!job.tempAsarPath || !fs.existsSync(job.tempAsarPath)) {
    cleanupSelf();
    process.exit(0);
  }
  if (job.mode === 'refresh') {
    fs.renameSync(job.tempAsarPath, job.appAsarPath);
  } else {
    if (fs.existsSync(job.originalAsarPath)) {
      fs.rmSync(job.originalAsarPath, { force: true });
    }
    fs.renameSync(job.appAsarPath, job.originalAsarPath);
    try {
      fs.renameSync(job.tempAsarPath, job.appAsarPath);
    } catch (err) {
      try { fs.renameSync(job.originalAsarPath, job.appAsarPath); } catch {}
      throw err;
    }
  }

  let createdUnpackedLink = Boolean(job.createdUnpackedLink);
  if (fs.existsSync(job.unpackedDir) && !fs.existsSync(job.originalUnpackedDir)) {
    try {
      fs.symlinkSync(job.unpackedDir, job.originalUnpackedDir, 'junction');
      createdUnpackedLink = true;
    } catch (err) {
      log('junction failed: ' + (err && err.message ? err.message : String(err)));
    }
  }

  if (!job.preserveDisabled) {
    try { fs.rmSync(job.disabledFlagPath, { force: true }); } catch {}
  }

  const receipt = {
    version: job.version,
    installedAt: new Date().toISOString(),
    resourcesDir: job.resourcesDir,
    t3Version: job.t3Version,
    t3CommitHash: job.t3CommitHash,
    shimSha256: sha256File(job.appAsarPath),
    createdUnpackedLink,
  };
  fs.mkdirSync(path.dirname(job.receiptPath), { recursive: true });
  fs.writeFileSync(job.receiptPath, JSON.stringify(receipt, null, 2) + '\\n', 'utf8');
  finishAndRelaunch();
}

function trySwap() {
  if (job.mode === 'rollback' || job.mode === 'uninstall') {
    tryRollbackOrUninstall();
    return;
  }
  tryInstallSwap();
}

const maxAttempts = 1500;
let attempts = 0;

function poll() {
  attempts += 1;
  try {
    trySwap();
  } catch (err) {
    if (isLockError(err) && attempts < maxAttempts) {
      setTimeout(poll, 400);
      return;
    }
    if (job.tempAsarPath) {
      try { fs.rmSync(job.tempAsarPath, { force: true }); } catch {}
    }
    if (job.cleanHomeOnAbort && job.homeDir) {
      removeHomeDirectory(job.homeDir);
    } else {
      log('aborted after ' + attempts + ' attempts: ' + (err && err.message ? err.message : String(err)));
      cleanupSelf();
    }
    process.exit(1);
  }
}

setTimeout(poll, 400);
`;
}

function escapePowerShellSingleQuoted(value: string): string {
  return value.replace(/'/g, "''");
}

function quoteWin32Arg(arg: string): string {
  if (arg.length === 0) return '""';
  const escaped = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1");
  return `"${escaped}"`;
}

function resolvePowerShellExe(env: NodeJS.ProcessEnv): string {
  const systemRoot = env["SystemRoot"] || env["WINDIR"];
  if (systemRoot) {
    const fullPath = path.join(
      systemRoot,
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    if (fs.existsSync(fullPath)) return fullPath;
  }
  return "powershell.exe";
}

export function buildWindowsDeferredCommandLine(
  execPath: string,
  helperPath: string,
  jobPath: string,
  isElectron: boolean,
): string {
  if (!isElectron) {
    return `${quoteWin32Arg(execPath)} ${quoteWin32Arg(helperPath)} ${quoteWin32Arg(jobPath)}`;
  }
  const innerScript =
    `$env:ELECTRON_RUN_AS_NODE='1'; & '${escapePowerShellSingleQuoted(execPath)}' ` +
    `'${escapePowerShellSingleQuoted(helperPath)}' '${escapePowerShellSingleQuoted(jobPath)}'`;
  const encoded = Buffer.from(innerScript, "utf16le").toString("base64");
  return `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ${encoded}`;
}

export function buildWindowsCimLaunchScript(commandLine: string, cwd: string): string {
  const escapedCmd = escapePowerShellSingleQuoted(commandLine);
  const escapedCwd = escapePowerShellSingleQuoted(cwd);
  return (
    `$sc = Get-CimClass -ClassName Win32_ProcessStartup; ` +
    `$si = New-CimInstance -CimClass $sc -Property @{ ShowWindow = [uint16]0 } -ClientOnly; ` +
    `$res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ ` +
    `CommandLine = '${escapedCmd}'; ` +
    `CurrentDirectory = '${escapedCwd}'; ` +
    `ProcessStartupInformation = $si }; ` +
    `Write-Output ("{0}:{1}" -f $res.ReturnValue, $res.ProcessId)`
  );
}

export function parseWindowsCimCreateOutput(stdout: string): {
  readonly ok: boolean;
  readonly pid: number | null;
} {
  const match = /^0:([1-9]\d*)\s*$/m.exec(stdout);
  if (!match) return { ok: false, pid: null };
  const pid = Number.parseInt(match[1] ?? "", 10);
  return Number.isSafeInteger(pid) && pid > 0 ? { ok: true, pid } : { ok: false, pid: null };
}

export interface ScheduleDeferredOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly spawnHelper?: boolean;
  readonly platform?: NodeJS.Platform;
  readonly isElectron?: boolean;
  readonly execPath?: string;
  readonly runCimSync?: (
    file: string,
    args: readonly string[],
    cwd: string,
  ) => { readonly status: number | null; readonly stdout: string };
  readonly spawnFallback?: (
    execPath: string,
    args: readonly string[],
    options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
  ) => void;
}

export function scheduleDeferredInstall(
  jobInput: Omit<
    DeferredInstallJob,
    "homeDir" | "receiptPath" | "disabledFlagPath" | "runtimeDir" | "cliPath" | "logPath"
  >,
  options: ScheduleDeferredOptions = {},
): { readonly jobPath: string; readonly helperPath: string; readonly relaunchExe: string | null } {
  const env = options.env ?? process.env;
  const homeDir = resolveContextHudHome(env);
  fs.mkdirSync(homeDir, { recursive: true });

  const jobPath = resolvePendingJobPath(env);
  const helperPath = path.join(homeDir, "pending-install.cjs");
  const fullJob: DeferredInstallJob = {
    ...jobInput,
    homeDir,
    receiptPath: resolveReceiptPath(env),
    disabledFlagPath: resolveDisabledFlagPath(env),
    runtimeDir: resolveRuntimeDir(env),
    cliPath: resolveInstalledCliPath(env),
    logPath: resolveRuntimeLogPath(env),
  };

  fs.writeFileSync(jobPath, `${JSON.stringify(fullJob, null, 2)}\n`, "utf8");
  fs.writeFileSync(helperPath, generateDeferredHelperSource(), "utf8");

  if (options.spawnHelper !== false) {
    const platform = options.platform ?? process.platform;
    const isElectron = options.isElectron ?? Boolean(process.versions?.["electron"]);
    const execPath = options.execPath ?? process.execPath;
    const cwd = os.tmpdir();
    let launchedViaCim = false;

    if (platform === "win32") {
      // Launch via WMI/CIM so the waiter is parented by WmiPrvSE.exe outside the caller's Job Object.
      const commandLine = buildWindowsDeferredCommandLine(execPath, helperPath, jobPath, isElectron);
      const script = buildWindowsCimLaunchScript(commandLine, cwd);
      const psExe = resolvePowerShellExe(env);
      const psArgs = [
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-Command",
        script,
      ];
      try {
        const res = options.runCimSync
          ? options.runCimSync(psExe, psArgs, cwd)
          : spawnSync(psExe, psArgs, {
              cwd,
              encoding: "utf8",
              windowsHide: true,
              timeout: 15_000,
            });
        if (res.status === 0 && parseWindowsCimCreateOutput(res.stdout ?? "").ok) {
          launchedViaCim = true;
        }
      } catch {
        // Fall through to detached spawn fallback.
      }
    }

    if (!launchedViaCim) {
      const helperEnv = isElectron
        ? { ...process.env, ELECTRON_RUN_AS_NODE: "1" }
        : process.env;
      if (options.spawnFallback) {
        options.spawnFallback(execPath, [helperPath, jobPath], { cwd, env: helperEnv });
      } else {
        const child = spawn(execPath, [helperPath, jobPath], {
          cwd,
          env: helperEnv,
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        });
        child.unref();
      }
    }
  }

  return {
    jobPath,
    helperPath,
    relaunchExe: fullJob.relaunchExe,
  };
}
