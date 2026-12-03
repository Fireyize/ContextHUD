import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { resolveContextHudHome, resolveDisabledFlagPath, resolveReceiptPath, resolveRuntimeLogPath } from "../shared/paths.js";

export interface DeferredInstallJob {
  readonly mode: "fresh" | "refresh";
  readonly resourcesDir: string;
  readonly appAsarPath: string;
  readonly originalAsarPath: string;
  readonly tempAsarPath: string;
  readonly unpackedDir: string;
  readonly originalUnpackedDir: string;
  readonly receiptPath: string;
  readonly disabledFlagPath: string;
  readonly preserveDisabled: boolean;
  readonly logPath: string;
  readonly version: string;
  readonly t3Version: string | null;
  readonly t3CommitHash: string | null;
  readonly createdUnpackedLink: boolean;
  readonly relaunchExe: string | null;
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
const fs = require('node:fs');
const path = require('node:path');

const jobPath = process.argv[2];
if (!jobPath || !fs.existsSync(jobPath)) process.exit(0);
const job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));

function log(msg) {
  try {
    fs.mkdirSync(path.dirname(job.logPath), { recursive: true });
    fs.appendFileSync(job.logPath, new Date().toISOString() + ' [deferred-install] ' + msg + '\\n');
  } catch {}
}

function isLockError(err) {
  const code = err && typeof err === 'object' ? err.code : '';
  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function cleanupSelf() {
  try { fs.rmSync(jobPath, { force: true }); } catch {}
  try { fs.rmSync(__filename, { force: true }); } catch {}
}

function trySwap() {
  if (!fs.existsSync(job.tempAsarPath)) {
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
  cleanupSelf();

  if (job.relaunchExe && fs.existsSync(job.relaunchExe)) {
    setTimeout(() => {
      try {
        const child = spawn(job.relaunchExe, [], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
        child.unref();
      } catch (err) {
        log('relaunch failed: ' + (err && err.message ? err.message : String(err)));
      }
      process.exit(0);
    }, 450);
  } else {
    process.exit(0);
  }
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
    log('aborted after ' + attempts + ' attempts: ' + (err && err.message ? err.message : String(err)));
    try { fs.rmSync(job.tempAsarPath, { force: true }); } catch {}
    cleanupSelf();
    process.exit(1);
  }
}

setTimeout(poll, 400);
`;
}

export function scheduleDeferredInstall(
  jobInput: Omit<DeferredInstallJob, "receiptPath" | "disabledFlagPath" | "logPath">,
  options: {
    readonly env?: NodeJS.ProcessEnv;
    readonly spawnHelper?: boolean;
  } = {},
): { readonly jobPath: string; readonly helperPath: string; readonly relaunchExe: string | null } {
  const env = options.env ?? process.env;
  const homeDir = resolveContextHudHome(env);
  fs.mkdirSync(homeDir, { recursive: true });

  const jobPath = path.join(homeDir, "pending-install.json");
  const helperPath = path.join(homeDir, "pending-install.cjs");
  const fullJob: DeferredInstallJob = {
    ...jobInput,
    receiptPath: resolveReceiptPath(env),
    disabledFlagPath: resolveDisabledFlagPath(env),
    logPath: resolveRuntimeLogPath(env),
  };

  fs.writeFileSync(jobPath, `${JSON.stringify(fullJob, null, 2)}\n`, "utf8");
  fs.writeFileSync(helperPath, generateDeferredHelperSource(), "utf8");

  if (options.spawnHelper !== false) {
    const child = spawn(process.execPath, [helperPath, jobPath], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
  }

  return {
    jobPath,
    helperPath,
    relaunchExe: fullJob.relaunchExe,
  };
}
