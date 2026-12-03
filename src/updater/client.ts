import fs from "node:fs";
import path from "node:path";

import {
  CONTEXTHUD_SHIM_VERSION,
  CONTEXTHUD_VERSION,
  DEFAULT_UPDATE_MANIFEST_URL,
  type UpdateStatus,
} from "../shared/contract.js";
import { resolveContextHudHome, resolveReceiptPath, resolveRuntimeDir } from "../shared/paths.js";
import {
  RELEASE_RUNTIME_FILES,
  sha256Buffer,
  validateReleaseManifest,
  type ReleaseManifest,
  type ReleaseRuntimeFile,
} from "./manifest.js";
import { isNewerVersion } from "./semver.js";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface UpdateCheckOptions {
  readonly currentVersion?: string;
  readonly currentShimVersion?: number;
  readonly manifestUrl?: string;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
  readonly allowUntrustedHosts?: boolean;
}

export interface UpdateCheckResult {
  readonly status: UpdateStatus;
  readonly manifest: ReleaseManifest | null;
}

export interface StageUpdateOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
  readonly currentShimVersion?: number;
}

export interface StageUpdateResult {
  readonly version: string;
  readonly runtimeDir: string;
  readonly backupDir: string;
  readonly filesUpdated: readonly ReleaseRuntimeFile[];
}

async function fetchWithTimeout(
  url: string,
  fetchImpl: FetchLike,
  timeoutMs: number,
  accept: string,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      method: "GET",
      redirect: "follow",
      headers: {
        Accept: accept,
        "Cache-Control": "no-cache",
        "User-Agent": `ContextHUD/${CONTEXTHUD_VERSION}`,
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function checkForUpdate(options: UpdateCheckOptions = {}): Promise<UpdateCheckResult> {
  const currentVersion = options.currentVersion ?? CONTEXTHUD_VERSION;
  const currentShimVersion = options.currentShimVersion ?? CONTEXTHUD_SHIM_VERSION;
  const manifestUrl =
    options.manifestUrl ??
    process.env["CONTEXTHUD_UPDATE_URL"]?.trim() ??
    DEFAULT_UPDATE_MANIFEST_URL;
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as FetchLike);
  const timeoutMs = options.timeoutMs ?? 12_000;
  const checkedAt = Date.now();

  try {
    const res = await fetchWithTimeout(manifestUrl, fetchImpl, timeoutMs, "application/json");
    if (!res.ok) {
      return {
        manifest: null,
        status: {
          phase: "error",
          currentVersion,
          latestVersion: null,
          releaseUrl: null,
          notes: null,
          checkedAt,
          error: `Release check returned HTTP ${res.status}`,
          minShimVersion: null,
        },
      };
    }

    const raw = (await res.json()) as unknown;
    const manifest = validateReleaseManifest(
      raw,
      options.allowUntrustedHosts ? { allowUntrustedHosts: true } : {},
    );

    if (!isNewerVersion(manifest.version, currentVersion)) {
      return {
        manifest,
        status: {
          phase: "up_to_date",
          currentVersion,
          latestVersion: manifest.version,
          releaseUrl: manifest.releaseUrl,
          notes: manifest.notes || null,
          checkedAt,
          error: null,
          minShimVersion: manifest.minShimVersion,
        },
      };
    }

    if (manifest.minShimVersion > currentShimVersion) {
      return {
        manifest,
        status: {
          phase: "shim_required",
          currentVersion,
          latestVersion: manifest.version,
          releaseUrl: manifest.releaseUrl,
          notes: manifest.notes || null,
          checkedAt,
          error: `v${manifest.version} requires a bootstrap shim update. Re-run the installer to upgrade.`,
          minShimVersion: manifest.minShimVersion,
        },
      };
    }

    return {
      manifest,
      status: {
        phase: "available",
        currentVersion,
        latestVersion: manifest.version,
        releaseUrl: manifest.releaseUrl,
        notes: manifest.notes || null,
        checkedAt,
        error: null,
        minShimVersion: manifest.minShimVersion,
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      manifest: null,
      status: {
        phase: "error",
        currentVersion,
        latestVersion: null,
        releaseUrl: null,
        notes: null,
        checkedAt,
        error: message,
        minShimVersion: null,
      },
    };
  }
}

export async function downloadAndStageUpdate(
  manifest: ReleaseManifest,
  options: StageUpdateOptions = {},
): Promise<StageUpdateResult> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as FetchLike);
  const timeoutMs = options.timeoutMs ?? 25_000;
  const currentShimVersion = options.currentShimVersion ?? CONTEXTHUD_SHIM_VERSION;

  if (manifest.minShimVersion > currentShimVersion) {
    throw new Error(
      `Release v${manifest.version} requires shim v${manifest.minShimVersion} (installed shim v${currentShimVersion}). Re-run \`contexthud install\`.`,
    );
  }

  const homeDir = resolveContextHudHome(env);
  const runtimeDir = resolveRuntimeDir(env);
  const stagingDir = path.join(homeDir, `runtime.staging-${Date.now()}`);
  const backupDir = path.join(homeDir, "runtime.prev");

  fs.mkdirSync(stagingDir, { recursive: true });

  try {
    for (const fileName of RELEASE_RUNTIME_FILES) {
      const entry = manifest.files[fileName];
      const res = await fetchWithTimeout(entry.url, fetchImpl, timeoutMs, "application/octet-stream");
      if (!res.ok) {
        throw new Error(`Failed to download ${fileName} (HTTP ${res.status}).`);
      }
      const data = Buffer.from(await res.arrayBuffer());
      if (data.byteLength !== entry.size) {
        throw new Error(
          `Size mismatch for ${fileName}: expected ${entry.size} bytes, received ${data.byteLength}.`,
        );
      }
      const actualHash = sha256Buffer(data);
      if (actualHash !== entry.sha256) {
        throw new Error(
          `SHA-256 mismatch for ${fileName}: expected ${entry.sha256}, got ${actualHash}.`,
        );
      }
      fs.writeFileSync(path.join(stagingDir, fileName), data);
    }

    // Preserve previous runtime files so users can inspect or recover if needed.
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.rmSync(backupDir, { recursive: true, force: true });
    fs.mkdirSync(backupDir, { recursive: true });
    for (const fileName of RELEASE_RUNTIME_FILES) {
      const existing = path.join(runtimeDir, fileName);
      if (fs.existsSync(existing)) {
        fs.copyFileSync(existing, path.join(backupDir, fileName));
      }
    }

    // Atomically swap verified runtime files into place.
    for (const fileName of RELEASE_RUNTIME_FILES) {
      const stagedPath = path.join(stagingDir, fileName);
      const targetPath = path.join(runtimeDir, fileName);
      const tmpTarget = `${targetPath}.new`;
      fs.copyFileSync(stagedPath, tmpTarget);
      fs.renameSync(tmpTarget, targetPath);
    }

    // Refresh install receipt version if present.
    const receiptPath = resolveReceiptPath(env);
    if (fs.existsSync(receiptPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(receiptPath, "utf8")) as Record<string, unknown>;
        raw["version"] = manifest.version;
        raw["updatedAt"] = new Date().toISOString();
        fs.writeFileSync(receiptPath, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
      } catch {
        // Non-fatal: runtime files are already verified and staged.
      }
    }

    return {
      version: manifest.version,
      runtimeDir,
      backupDir,
      filesUpdated: RELEASE_RUNTIME_FILES,
    };
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}
