import fs from "./realFs.js";
import os from "node:os";
import path from "node:path";

import { isContextHudShimAsar, readAsarPackageJson } from "./asar.js";

export interface DetectedT3Install {
  readonly resourcesDir: string;
  readonly appAsarPath: string;
  readonly originalAsarPath: string;
  readonly unpackedDir: string;
  readonly originalUnpackedDir: string;
  readonly isShimmed: boolean;
  readonly hasOriginalBackup: boolean;
  readonly t3Version: string | null;
  readonly t3CommitHash: string | null;
}

function getCandidateResourcesDirs(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): readonly string[] {
  const home = os.homedir();
  if (platform === "win32") {
    const localAppData = env["LOCALAPPDATA"] || path.join(home, "AppData", "Local");
    const programFiles = env["ProgramFiles"] || "C:\\Program Files";
    return [
      path.join(localAppData, "Programs", "t3code", "resources"),
      path.join(localAppData, "Programs", "T3 Code", "resources"),
      path.join(localAppData, "Programs", "T3 Code (Beta)", "resources"),
      path.join(programFiles, "T3 Code", "resources"),
      path.join(programFiles, "t3code", "resources"),
    ];
  }
  if (platform === "darwin") {
    return [
      "/Applications/T3 Code.app/Contents/Resources",
      "/Applications/T3 Code (Beta).app/Contents/Resources",
      path.join(home, "Applications", "T3 Code.app", "Contents", "Resources"),
      path.join(home, "Applications", "T3 Code (Beta).app", "Contents", "Resources"),
    ];
  }
  return [
    "/opt/T3 Code/resources",
    "/opt/t3code/resources",
    "/usr/lib/t3code/resources",
    path.join(home, ".local", "share", "t3code", "resources"),
  ];
}

function normalizeResourcesDir(candidate: string): string | null {
  const direct = path.join(candidate, "app.asar");
  if (fs.existsSync(direct)) return candidate;

  const nested = path.join(candidate, "resources", "app.asar");
  if (fs.existsSync(nested)) return path.join(candidate, "resources");

  const macNested = path.join(candidate, "Contents", "Resources", "app.asar");
  if (fs.existsSync(macNested)) return path.join(candidate, "Contents", "Resources");

  return null;
}

export function detectT3Install(options: {
  readonly appDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
} = {}): DetectedT3Install | null {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const candidates = options.appDir
    ? [options.appDir]
    : getCandidateResourcesDirs(platform, env);

  for (const candidate of candidates) {
    const resourcesDir = normalizeResourcesDir(candidate);
    if (!resourcesDir) continue;

    const appAsarPath = path.join(resourcesDir, "app.asar");
    const originalAsarPath = path.join(resourcesDir, "_app.asar");
    const unpackedDir = path.join(resourcesDir, "app.asar.unpacked");
    const originalUnpackedDir = path.join(resourcesDir, "_app.asar.unpacked");

    const isShimmed = isContextHudShimAsar(appAsarPath);
    const hasOriginalBackup = fs.existsSync(originalAsarPath);
    const metadataSource = isShimmed && hasOriginalBackup ? originalAsarPath : appAsarPath;
    const pkg = readAsarPackageJson(metadataSource);

    return {
      resourcesDir,
      appAsarPath,
      originalAsarPath,
      unpackedDir,
      originalUnpackedDir,
      isShimmed,
      hasOriginalBackup,
      t3Version: typeof pkg?.["version"] === "string" ? pkg["version"] : null,
      t3CommitHash: typeof pkg?.["t3codeCommitHash"] === "string" ? pkg["t3codeCommitHash"] : null,
    };
  }

  return null;
}
