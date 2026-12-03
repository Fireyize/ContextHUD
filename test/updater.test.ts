import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { detectWindowsT3Executable, scheduleDeferredInstall } from "../src/installer/deferred.js";
import {
  buildReleaseManifest,
  checkForUpdate,
  compareSemver,
  downloadAndStageUpdate,
  isNewerVersion,
  validateReleaseManifest,
  type FetchLike,
} from "../src/updater/index.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("semver", () => {
  it("compares stable and prerelease versions accurately", () => {
    expect(compareSemver("0.1.0", "0.1.0")).toBe(0);
    expect(isNewerVersion("0.1.1", "0.1.0")).toBe(true);
    expect(isNewerVersion("v0.2.0", "0.1.9")).toBe(true);
    expect(isNewerVersion("0.1.0-rc.1", "0.1.0")).toBe(false);
    expect(isNewerVersion("0.1.0", "0.1.0-rc.1")).toBe(true);
    expect(isNewerVersion("0.1.0-beta.2", "0.1.0-beta.1")).toBe(true);
    expect(isNewerVersion("0.1.0", "0.2.0")).toBe(false);
  });
});

describe("release manifest and updater", () => {
  it("builds, validates, checks, and stages a verified update with backup", async () => {
    const tmp = makeTempDir("contexthud-upd-");
    const builtDir = path.join(tmp, "dist-runtime");
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(homeDir, "runtime");

    fs.mkdirSync(builtDir, { recursive: true });
    fs.mkdirSync(runtimeDir, { recursive: true });

    fs.writeFileSync(path.join(runtimeDir, "main.cjs"), "// old main");
    fs.writeFileSync(path.join(runtimeDir, "preload.cjs"), "// old preload");
    fs.writeFileSync(path.join(runtimeDir, "ui.js"), "// old ui");
    fs.writeFileSync(
      path.join(homeDir, "install-receipt.json"),
      JSON.stringify({ version: "0.1.0", resourcesDir: "C:/T3/resources" }),
    );

    const newFiles: Record<string, string> = {
      "main.cjs": "// new main v0.1.1",
      "preload.cjs": "// new preload v0.1.1",
      "ui.js": "// new ui v0.1.1",
    };
    for (const [name, content] of Object.entries(newFiles)) {
      fs.writeFileSync(path.join(builtDir, name), content);
    }

    const { manifest, checksumsText } = buildReleaseManifest({
      version: "0.1.1",
      runtimeDir: builtDir,
      notes: "Bugfix release",
    });

    expect(checksumsText).toContain("main.cjs");
    expect(validateReleaseManifest(manifest).version).toBe("0.1.1");

    const fetchImpl: FetchLike = async (url) => {
      if (url.endsWith("manifest.json")) {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      for (const [name, content] of Object.entries(newFiles)) {
        if (url.endsWith(`/${name}`)) {
          return new Response(content, { status: 200 });
        }
      }
      return new Response("not found", { status: 404 });
    };

    const checked = await checkForUpdate({
      currentVersion: "0.1.0",
      manifestUrl: "https://github.com/Fireyize/ContextHUD/releases/latest/download/manifest.json",
      fetchImpl,
    });
    expect(checked.status.phase).toBe("available");
    expect(checked.status.latestVersion).toBe("0.1.1");
    expect(checked.manifest).not.toBeNull();

    const staged = await downloadAndStageUpdate(checked.manifest!, {
      env: { ...process.env, CONTEXTHUD_HOME: homeDir },
      fetchImpl,
    });
    expect(staged.version).toBe("0.1.1");
    expect(fs.readFileSync(path.join(runtimeDir, "ui.js"), "utf8")).toBe("// new ui v0.1.1");
    expect(fs.readFileSync(path.join(homeDir, "runtime.prev", "ui.js"), "utf8")).toBe("// old ui");

    const receipt = JSON.parse(fs.readFileSync(path.join(homeDir, "install-receipt.json"), "utf8"));
    expect(receipt.version).toBe("0.1.1");

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("rejects untrusted hosts, shim incompatibilities, and checksum mismatches without modifying runtime", async () => {
    const tmp = makeTempDir("contexthud-upd-bad-");
    const builtDir = path.join(tmp, "dist-runtime");
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(homeDir, "runtime");

    fs.mkdirSync(builtDir, { recursive: true });
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.writeFileSync(path.join(runtimeDir, "ui.js"), "// original intact");
    for (const name of ["main.cjs", "preload.cjs", "ui.js"]) {
      fs.writeFileSync(path.join(builtDir, name), `// good ${name}`);
    }

    const { manifest } = buildReleaseManifest({
      version: "0.2.0",
      runtimeDir: builtDir,
      minShimVersion: 2,
    });

    expect(() =>
      validateReleaseManifest({
        ...manifest,
        releaseUrl: "https://evil.example.com/release",
      }),
    ).toThrow(/untrusted/i);

    const shimCheck = await checkForUpdate({
      currentVersion: "0.1.0",
      currentShimVersion: 1,
      fetchImpl: async () => new Response(JSON.stringify(manifest), { status: 200 }),
    });
    expect(shimCheck.status.phase).toBe("shim_required");

    const { manifest: compatibleManifest } = buildReleaseManifest({
      version: "0.1.2",
      runtimeDir: builtDir,
      minShimVersion: 1,
    });

    const tamperedFetch: FetchLike = async (url) => {
      if (url.endsWith("/ui.js")) {
        return new Response("// tampered!", { status: 200 });
      }
      const name = path.basename(url);
      return new Response(`// good ${name}`, { status: 200 });
    };

    await expect(
      downloadAndStageUpdate(compatibleManifest, {
        env: { ...process.env, CONTEXTHUD_HOME: homeDir },
        fetchImpl: tamperedFetch,
      }),
    ).rejects.toThrow(/size mismatch|sha-256 mismatch/i);

    expect(fs.readFileSync(path.join(runtimeDir, "ui.js"), "utf8")).toBe("// original intact");
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe("Windows deferred install helper", () => {
  it("detects T3 Code executable and writes pending job files without spawning in dry mode", () => {
    const tmp = makeTempDir("contexthud-def-");
    const appRoot = path.join(tmp, "t3code");
    const resourcesDir = path.join(appRoot, "resources");
    const homeDir = path.join(tmp, "home");
    fs.mkdirSync(resourcesDir, { recursive: true });
    const exePath = path.join(appRoot, "T3 Code.exe");
    fs.writeFileSync(exePath, "fake-exe");

    expect(detectWindowsT3Executable(resourcesDir)).toBe(exePath);

    const scheduled = scheduleDeferredInstall(
      {
        mode: "fresh",
        resourcesDir,
        appAsarPath: path.join(resourcesDir, "app.asar"),
        originalAsarPath: path.join(resourcesDir, "_app.asar"),
        tempAsarPath: path.join(resourcesDir, "app.asar.contexthud-new"),
        unpackedDir: path.join(resourcesDir, "app.asar.unpacked"),
        originalUnpackedDir: path.join(resourcesDir, "_app.asar.unpacked"),
        preserveDisabled: false,
        version: "0.1.0",
        t3Version: "0.1.13",
        t3CommitHash: null,
        createdUnpackedLink: false,
        relaunchExe: exePath,
      },
      { env: { ...process.env, CONTEXTHUD_HOME: homeDir }, spawnHelper: false },
    );

    expect(fs.existsSync(scheduled.jobPath)).toBe(true);
    expect(fs.existsSync(scheduled.helperPath)).toBe(true);
    expect(scheduled.relaunchExe).toBe(exePath);

    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
