import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  CONTEXTHUD_PRELOAD_VERSION,
  CONTEXTHUD_REPO,
  CONTEXTHUD_SHIM_VERSION,
} from "../shared/contract.js";
import { parseSemver } from "./semver.js";

export const RELEASE_RUNTIME_FILES = ["main.cjs", "preload.cjs", "ui.js"] as const;
export type ReleaseRuntimeFile = (typeof RELEASE_RUNTIME_FILES)[number];

export interface ReleaseFileEntry {
  readonly url: string;
  readonly sha256: string;
  readonly size: number;
}

export interface ReleaseManifest {
  readonly schemaVersion: 1;
  readonly version: string;
  readonly releasedAt: string;
  readonly minShimVersion: number;
  readonly minPreloadVersion: number;
  readonly releaseUrl: string;
  readonly notes: string;
  readonly files: Readonly<Record<ReleaseRuntimeFile, ReleaseFileEntry>>;
  readonly cli?: ReleaseFileEntry;
}

const SHA256_RE = /^[a-f0-9]{64}$/;
const TRUSTED_DOWNLOAD_HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "raw.githubusercontent.com",
]);

export function sha256Buffer(data: Buffer | Uint8Array): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function isTrustedReleaseUrl(
  rawUrl: string,
  allowedHosts: ReadonlySet<string> = TRUSTED_DOWNLOAD_HOSTS,
): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    return allowedHosts.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function validateReleaseManifest(
  raw: unknown,
  options: { readonly allowUntrustedHosts?: boolean } = {},
): ReleaseManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Release manifest must be a JSON object.");
  }
  const obj = raw as Record<string, unknown>;
  if (obj["schemaVersion"] !== 1) {
    throw new Error(`Unsupported release manifest schemaVersion: ${String(obj["schemaVersion"])}`);
  }
  if (typeof obj["version"] !== "string" || !parseSemver(obj["version"])) {
    throw new Error(`Invalid release manifest version: ${String(obj["version"])}`);
  }
  const version = obj["version"].trim().replace(/^v/, "");

  const minShimVersion = obj["minShimVersion"];
  if (typeof minShimVersion !== "number" || !Number.isInteger(minShimVersion) || minShimVersion < 1) {
    throw new Error(`Invalid release manifest minShimVersion: ${String(minShimVersion)}`);
  }

  const rawMinPreload = obj["minPreloadVersion"];
  let minPreloadVersion = 1;
  if (rawMinPreload !== undefined) {
    if (typeof rawMinPreload !== "number" || !Number.isInteger(rawMinPreload) || rawMinPreload < 1) {
      throw new Error(`Invalid release manifest minPreloadVersion: ${String(rawMinPreload)}`);
    }
    minPreloadVersion = rawMinPreload;
  }

  const releaseUrl = typeof obj["releaseUrl"] === "string" ? obj["releaseUrl"].trim() : "";
  if (!releaseUrl || (!options.allowUntrustedHosts && !isTrustedReleaseUrl(releaseUrl))) {
    throw new Error(`Invalid or untrusted releaseUrl: ${releaseUrl}`);
  }

  const releasedAt = typeof obj["releasedAt"] === "string" ? obj["releasedAt"] : "";
  const notes = typeof obj["notes"] === "string" ? obj["notes"] : "";

  const filesRaw = obj["files"];
  if (!filesRaw || typeof filesRaw !== "object" || Array.isArray(filesRaw)) {
    throw new Error("Release manifest is missing files map.");
  }

  const filesMap = {} as Record<ReleaseRuntimeFile, ReleaseFileEntry>;
  for (const name of RELEASE_RUNTIME_FILES) {
    const entry = (filesRaw as Record<string, unknown>)[name];
    filesMap[name] = validateReleaseFileEntry(entry, name, options);
  }

  let cli: ReleaseFileEntry | undefined;
  if (obj["cli"] !== undefined) {
    cli = validateReleaseFileEntry(obj["cli"], "contexthud.mjs", options);
  }

  return {
    schemaVersion: 1,
    version,
    releasedAt,
    minShimVersion,
    minPreloadVersion,
    releaseUrl,
    notes,
    files: filesMap,
    ...(cli ? { cli } : {}),
  };
}

function validateReleaseFileEntry(
  entry: unknown,
  name: string,
  options: { readonly allowUntrustedHosts?: boolean },
): ReleaseFileEntry {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error(`Release manifest is missing required file "${name}".`);
  }
  const e = entry as Record<string, unknown>;
  const url = typeof e["url"] === "string" ? e["url"].trim() : "";
  const sha256 = typeof e["sha256"] === "string" ? e["sha256"].trim().toLowerCase() : "";
  const size = e["size"];

  if (!url || (!options.allowUntrustedHosts && !isTrustedReleaseUrl(url))) {
    throw new Error(`Invalid or untrusted download URL for "${name}": ${url}`);
  }
  if (!SHA256_RE.test(sha256)) {
    throw new Error(`Invalid SHA-256 checksum for "${name}".`);
  }
  if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) {
    throw new Error(`Invalid file size for "${name}".`);
  }
  return { url, sha256, size };
}

export function buildReleaseManifest(options: {
  readonly version: string;
  readonly runtimeDir: string;
  readonly repo?: string;
  readonly notes?: string;
  readonly minShimVersion?: number;
  readonly minPreloadVersion?: number;
  readonly releasedAt?: string;
}): { readonly manifest: ReleaseManifest; readonly checksumsText: string } {
  if (!parseSemver(options.version)) {
    throw new Error(`Invalid release version: "${options.version}"`);
  }
  const cleanVersion = options.version.trim().replace(/^v/, "");
  const tag = `v${cleanVersion}`;
  const repo = options.repo ?? CONTEXTHUD_REPO;
  const baseDownloadUrl = `https://github.com/${repo}/releases/download/${tag}`;

  const files = {} as Record<ReleaseRuntimeFile, ReleaseFileEntry>;
  const sumLines: string[] = [];

  for (const name of RELEASE_RUNTIME_FILES) {
    const filePath = path.join(options.runtimeDir, name);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Missing built runtime artifact: ${filePath}`);
    }
    const buf = fs.readFileSync(filePath);
    const sha256 = sha256Buffer(buf);
    files[name] = {
      url: `${baseDownloadUrl}/${name}`,
      sha256,
      size: buf.byteLength,
    };
    sumLines.push(`${sha256}  ${name}`);
  }

  const manifest: ReleaseManifest = {
    schemaVersion: 1,
    version: cleanVersion,
    releasedAt: options.releasedAt ?? new Date().toISOString(),
    minShimVersion: options.minShimVersion ?? CONTEXTHUD_SHIM_VERSION,
    minPreloadVersion: options.minPreloadVersion ?? CONTEXTHUD_PRELOAD_VERSION,
    releaseUrl: `https://github.com/${repo}/releases/tag/${tag}`,
    notes: options.notes ?? "",
    files,
  };

  return {
    manifest,
    checksumsText: `${sumLines.join("\n")}\n`,
  };
}
