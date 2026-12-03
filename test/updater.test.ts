import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  detectWindowsT3Executable,
  readPendingDeferredAction,
  scheduleDeferredInstall,
} from "../src/installer/deferred.js";
import { startMainRuntime } from "../src/runtime/main.js";
import {
  CONTEXTHUD_PRELOAD_VERSION,
  IPC_CHANNELS,
  type UninstallResult,
  type UpdateStatus,
} from "../src/shared/contract.js";
import {
  buildReleaseManifest,
  checkForUpdate,
  compareSemver,
  downloadAndStageUpdate,
  downloadReleaseRuntimeToTemp,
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

  it("defaults omitted minPreloadVersion to 1 for backward compatibility", () => {
    const tmp = makeTempDir("contexthud-upd-compat-");
    for (const name of ["main.cjs", "preload.cjs", "ui.js"]) {
      fs.writeFileSync(path.join(tmp, name), `// ${name}`);
    }
    const { manifest } = buildReleaseManifest({ version: "0.1.1", runtimeDir: tmp });
    const legacyRaw = { ...manifest } as Record<string, unknown>;
    delete legacyRaw["minPreloadVersion"];
    expect(validateReleaseManifest(legacyRaw).minPreloadVersion).toBe(1);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("validates optional cli entry and downloads verified runtime into a temp folder for standalone installs", async () => {
    const tmp = makeTempDir("contexthud-upd-standalone-");
    const files: Record<string, string> = {
      "main.cjs": "// standalone main v0.1.4",
      "preload.cjs": "// standalone preload v0.1.4",
      "ui.js": "// standalone ui v0.1.4",
    };
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(tmp, name), content);
    }

    const { manifest } = buildReleaseManifest({ version: "0.1.4", runtimeDir: tmp });
    const manifestWithCli = {
      ...manifest,
      cli: {
        url: "https://github.com/Fireyize/ContextHUD/releases/download/v0.1.4/contexthud.mjs",
        sha256: "a".repeat(64),
        size: 1024,
      },
    };
    expect(validateReleaseManifest(manifestWithCli).cli?.size).toBe(1024);
    expect(() =>
      validateReleaseManifest({
        ...manifest,
        cli: {
          url: "https://evil.example.com/contexthud.mjs",
          sha256: "a".repeat(64),
          size: 1024,
        },
      }),
    ).toThrow(/untrusted/i);

    const fetchImpl: FetchLike = async (url) => {
      if (url.endsWith("/v0.1.4/manifest.json")) {
        return new Response(JSON.stringify(manifestWithCli), { status: 200 });
      }
      for (const [name, content] of Object.entries(files)) {
        if (url.endsWith(`/${name}`)) {
          return new Response(content, { status: 200 });
        }
      }
      return new Response("not found", { status: 404 });
    };

    const downloaded = await downloadReleaseRuntimeToTemp({
      version: "0.1.4",
      fetchImpl,
    });
    expect(downloaded.manifest.version).toBe("0.1.4");
    expect(fs.readFileSync(path.join(downloaded.runtimeDir, "ui.js"), "utf8")).toBe(
      "// standalone ui v0.1.4",
    );
    downloaded.cleanup();
    expect(fs.existsSync(downloaded.runtimeDir)).toBe(false);

    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe("live hot-reload runtime updates", () => {
  function createMockElectron() {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const quitListeners = new Set<() => void>();
    let protocolWrapCount = 0;
    let preloadRegisterCount = 0;

    const protocol = {
      handle(_scheme: string, _handler: (req: Request) => Promise<Response> | Response) {
        protocolWrapCount += 1;
      },
    };

    const electron = {
      app: {
        isReady: () => true,
        whenReady: () => Promise.resolve(),
        on: (event: string, listener: () => void) => {
          if (event === "before-quit") quitListeners.add(listener);
        },
        removeListener: (event: string, listener: () => void) => {
          if (event === "before-quit") quitListeners.delete(listener);
        },
      },
      protocol,
      session: {
        defaultSession: {
          registerPreloadScript: () => {
            preloadRegisterCount += 1;
            return "preload-1";
          },
        },
      },
      ipcMain: {
        handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
          if (handlers.has(channel)) {
            throw new Error(`Attempted to register a second handler for '${channel}'`);
          }
          handlers.set(channel, listener);
        },
        removeHandler: (channel: string) => {
          handlers.delete(channel);
        },
      },
    };

    const makeWindow = (id: number) => {
      const sent: Array<{ channel: string; payload: unknown }> = [];
      const wc = {
        id,
        isDestroyed: () => false,
        send: (channel: string, payload: unknown) => {
          sent.push({ channel, payload });
        },
        once: () => {},
      };
      const event = { sender: wc, senderFrame: { url: "t3code://app/chat" } };
      return { wc, event, sent };
    };

    return {
      electron,
      handlers,
      quitListeners,
      makeWindow,
      getPreloadRegisterCount: () => preloadRegisterCount,
      getProtocolWrapCount: () => protocolWrapCount,
    };
  }

  it("hot-reloads main runtime in place and notifies all open windows without restarting", async () => {
    const tmp = makeTempDir("contexthud-hot-");
    const builtDir = path.join(tmp, "built");
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(homeDir, "runtime");
    fs.mkdirSync(builtDir, { recursive: true });
    fs.mkdirSync(runtimeDir, { recursive: true });

    for (const name of ["main.cjs", "preload.cjs", "ui.js"]) {
      fs.writeFileSync(path.join(runtimeDir, name), `// v0.1.0 ${name}`);
      fs.writeFileSync(path.join(builtDir, name), `// v0.1.1 ${name}`);
    }

    const { manifest } = buildReleaseManifest({
      version: "0.1.1",
      runtimeDir: builtDir,
      minShimVersion: 1,
      minPreloadVersion: 1,
    });

    const mock = createMockElectron();
    const env = { ...process.env, CONTEXTHUD_HOME: homeDir, CONTEXTHUD_NO_UPDATE_CHECK: "1" };
    let reloadCalls = 0;

    startMainRuntime(mock.electron, env, {
      currentVersion: "0.1.0",
      checkForUpdateImpl: async () => ({
        manifest,
        status: {
          phase: "available",
          currentVersion: "0.1.0",
          latestVersion: "0.1.1",
          releaseUrl: manifest.releaseUrl,
          notes: null,
          checkedAt: Date.now(),
          error: null,
          minShimVersion: 1,
        },
      }),
      downloadAndStageUpdateImpl: async () => ({
        version: "0.1.1",
        runtimeDir,
        backupDir: path.join(homeDir, "runtime.prev"),
        filesUpdated: ["main.cjs", "preload.cjs", "ui.js"],
      }),
      reloadMainImpl: () => {
        reloadCalls += 1;
        // Simulate the newly loaded main.cjs (v0.1.1) booting into the same Electron process.
        startMainRuntime(mock.electron, env, { currentVersion: "0.1.1" });
      },
    });

    const win1 = mock.makeWindow(1);
    const win2 = mock.makeWindow(2);
    // Register both windows as update listeners.
    mock.handlers.get(IPC_CHANNELS.getUpdateStatus)!(win1.event);
    mock.handlers.get(IPC_CHANNELS.getUpdateStatus)!(win2.event);

    const applied = (await mock.handlers.get(IPC_CHANNELS.applyUpdate)!(win1.event)) as UpdateStatus;
    expect(reloadCalls).toBe(1);
    expect(applied.phase).toBe("updated");
    expect(applied.currentVersion).toBe("0.1.1");
    expect(applied.hotReloadToken).toBeTruthy();

    // Both windows received the live hot-reload notification with matching token.
    const win1Updated = win1.sent.find((m) => (m.payload as UpdateStatus).phase === "updated");
    const win2Updated = win2.sent.find((m) => (m.payload as UpdateStatus).phase === "updated");
    expect((win1Updated?.payload as UpdateStatus)?.hotReloadToken).toBe(applied.hotReloadToken);
    expect((win2Updated?.payload as UpdateStatus)?.hotReloadToken).toBe(applied.hotReloadToken);

    // Preload registration and before-quit listener did not duplicate across hot-reload.
    expect(mock.getPreloadRegisterCount()).toBe(1);
    expect(mock.quitListeners.size).toBe(1);

    // The newly mounted v0.1.1 IPC handler responds with the updated version.
    const liveStatus = mock.handlers.get(IPC_CHANNELS.getUpdateStatus)!(win1.event) as UpdateStatus;
    expect(liveStatus.phase).toBe("updated");
    expect(liveStatus.currentVersion).toBe("0.1.1");

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("falls back to staged restart when release requires a newer preload or reload throws", async () => {
    const tmp = makeTempDir("contexthud-hot-fb-");
    const builtDir = path.join(tmp, "built");
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(homeDir, "runtime");
    fs.mkdirSync(builtDir, { recursive: true });
    fs.mkdirSync(runtimeDir, { recursive: true });
    for (const name of ["main.cjs", "preload.cjs", "ui.js"]) {
      fs.writeFileSync(path.join(runtimeDir, name), `// ${name}`);
      fs.writeFileSync(path.join(builtDir, name), `// new ${name}`);
    }

    // Case 1: minPreloadVersion > running preload version
    const { manifest: preloadBump } = buildReleaseManifest({
      version: "0.2.0",
      runtimeDir: builtDir,
      minPreloadVersion: CONTEXTHUD_PRELOAD_VERSION + 1,
    });
    const mock1 = createMockElectron();
    const env = { ...process.env, CONTEXTHUD_HOME: homeDir, CONTEXTHUD_NO_UPDATE_CHECK: "1" };
    let reloadAttempted = false;

    startMainRuntime(mock1.electron, env, {
      currentVersion: "0.1.0",
      checkForUpdateImpl: async () => ({
        manifest: preloadBump,
        status: {
          phase: "available",
          currentVersion: "0.1.0",
          latestVersion: "0.2.0",
          releaseUrl: preloadBump.releaseUrl,
          notes: null,
          checkedAt: Date.now(),
          error: null,
          minShimVersion: 1,
        },
      }),
      downloadAndStageUpdateImpl: async () => ({
        version: "0.2.0",
        runtimeDir,
        backupDir: path.join(homeDir, "runtime.prev"),
        filesUpdated: ["main.cjs", "preload.cjs", "ui.js"],
      }),
      reloadMainImpl: () => {
        reloadAttempted = true;
      },
    });

    const w1 = mock1.makeWindow(1);
    const res1 = (await mock1.handlers.get(IPC_CHANNELS.applyUpdate)!(w1.event)) as UpdateStatus;
    expect(reloadAttempted).toBe(false);
    expect(res1.phase).toBe("staged");

    // Case 2: reloadMainImpl throws -> falls back to staged without losing IPC handlers
    const { manifest: compatible } = buildReleaseManifest({
      version: "0.1.2",
      runtimeDir: builtDir,
      minPreloadVersion: 1,
    });
    const mock2 = createMockElectron();
    startMainRuntime(mock2.electron, env, {
      currentVersion: "0.1.0",
      checkForUpdateImpl: async () => ({
        manifest: compatible,
        status: {
          phase: "available",
          currentVersion: "0.1.0",
          latestVersion: "0.1.2",
          releaseUrl: compatible.releaseUrl,
          notes: null,
          checkedAt: Date.now(),
          error: null,
          minShimVersion: 1,
        },
      }),
      downloadAndStageUpdateImpl: async () => ({
        version: "0.1.2",
        runtimeDir,
        backupDir: path.join(homeDir, "runtime.prev"),
        filesUpdated: ["main.cjs", "preload.cjs", "ui.js"],
      }),
      reloadMainImpl: () => {
        throw new Error("simulated syntax error in new main.cjs");
      },
    });

    const w2 = mock2.makeWindow(2);
    const res2 = (await mock2.handlers.get(IPC_CHANNELS.applyUpdate)!(w2.event)) as UpdateStatus;
    expect(res2.phase).toBe("staged");
    expect((mock2.handlers.get(IPC_CHANNELS.getUpdateStatus)!(w2.event) as UpdateStatus).phase).toBe("staged");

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
    expect(readPendingDeferredAction({ ...process.env, CONTEXTHUD_HOME: homeDir })).toBe("install");

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("executes deferred uninstall helper cleanly and restores stock app.asar", () => {
    const tmp = makeTempDir("contexthud-def-uninst-");
    const appRoot = path.join(tmp, "t3code");
    const resourcesDir = path.join(appRoot, "resources");
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(homeDir, "runtime");
    fs.mkdirSync(resourcesDir, { recursive: true });
    fs.mkdirSync(runtimeDir, { recursive: true });

    const appAsar = path.join(resourcesDir, "app.asar");
    const originalAsar = path.join(resourcesDir, "_app.asar");
    const backupsDir = path.join(homeDir, "backups");
    fs.mkdirSync(backupsDir, { recursive: true });
    fs.writeFileSync(appAsar, "shim-bytes");
    fs.writeFileSync(originalAsar, "stock-bytes");
    fs.writeFileSync(path.join(runtimeDir, "main.cjs"), "// main");
    fs.writeFileSync(path.join(backupsDir, "app.asar.0.1.13.bak"), "stock-bytes");
    fs.writeFileSync(path.join(homeDir, "settings.json"), "{}");
    fs.writeFileSync(path.join(homeDir, "runtime.log"), "log");
    fs.writeFileSync(path.join(homeDir, "install-receipt.json"), "{}");
    fs.writeFileSync(path.join(homeDir, "disabled"), "1");
    fs.writeFileSync(path.join(homeDir, "contexthud.mjs"), "// cli");

    const env = { ...process.env, CONTEXTHUD_HOME: homeDir };
    const scheduled = scheduleDeferredInstall(
      {
        mode: "uninstall",
        resourcesDir,
        appAsarPath: appAsar,
        originalAsarPath: originalAsar,
        tempAsarPath: null,
        unpackedDir: path.join(resourcesDir, "app.asar.unpacked"),
        originalUnpackedDir: path.join(resourcesDir, "_app.asar.unpacked"),
        preserveDisabled: false,
        version: "0.2.1",
        t3Version: "0.1.13",
        t3CommitHash: null,
        createdUnpackedLink: false,
        relaunchExe: null,
      },
      { env, spawnHelper: false },
    );

    expect(readPendingDeferredAction(env)).toBe("uninstall");
    execFileSync(process.execPath, [scheduled.helperPath, scheduled.jobPath], {
      cwd: tmp,
      timeout: 10_000,
    });

    expect(fs.readFileSync(appAsar, "utf8")).toBe("stock-bytes");
    expect(fs.existsSync(originalAsar)).toBe(false);
    expect(fs.existsSync(homeDir)).toBe(false);

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("handles in-app uninstall IPC for deferred and immediate flows and strips ELECTRON_RUN_AS_NODE on relaunch", async () => {
    const tmp = makeTempDir("contexthud-ipc-uninst-");
    const homeDir = path.join(tmp, "home");
    const env = { ...process.env, CONTEXTHUD_HOME: homeDir, CONTEXTHUD_NO_UPDATE_CHECK: "1" };

    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    let quitCalls = 0;
    let relaunchCalls = 0;
    const electron = {
      app: {
        isReady: () => true,
        whenReady: () => Promise.resolve(),
        on: () => {},
        removeListener: () => {},
        quit: () => {
          quitCalls += 1;
        },
        relaunch: () => {
          relaunchCalls += 1;
        },
      },
      protocol: { handle: () => {} },
      session: { defaultSession: { registerPreloadScript: () => "p1" } },
      ipcMain: {
        handle: (ch: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
          handlers.set(ch, fn);
        },
        removeHandler: (ch: string) => {
          handlers.delete(ch);
        },
      },
    };
    const trustedEvent = {
      sender: { id: 1, isDestroyed: () => false, send: () => {}, once: () => {} },
      senderFrame: { url: "t3code://app/chat" },
    };

    const teardown1 = startMainRuntime(electron, env, {
      uninstallImpl: () => ({
        action: "deferred",
        resourcesDir: "C:/T3/resources",
        deferredRelaunchExe: "C:/T3/T3 Code.exe",
      }),
    });
    const deferredRes = handlers.get(IPC_CHANNELS.uninstall)!(trustedEvent) as UninstallResult;
    expect(deferredRes.ok).toBe(true);
    expect(deferredRes.action).toBe("deferred");
    await new Promise((r) => setTimeout(r, 230));
    expect(quitCalls).toBe(1);
    expect(relaunchCalls).toBe(0);
    teardown1();

    const teardown2 = startMainRuntime(electron, env, {
      uninstallImpl: () => ({
        action: "uninstalled",
        resourcesDir: "/Applications/T3.app/Contents/Resources",
      }),
    });
    const immediateRes = handlers.get(IPC_CHANNELS.uninstall)!(trustedEvent) as UninstallResult;
    expect(immediateRes.ok).toBe(true);
    expect(immediateRes.action).toBe("uninstalled");
    await new Promise((r) => setTimeout(r, 230));
    expect(relaunchCalls).toBe(1);
    expect(quitCalls).toBe(2);
    teardown2();

    const scheduled = scheduleDeferredInstall(
      {
        mode: "uninstall",
        resourcesDir: tmp,
        appAsarPath: path.join(tmp, "app.asar"),
        originalAsarPath: path.join(tmp, "_app.asar"),
        tempAsarPath: null,
        unpackedDir: path.join(tmp, "app.asar.unpacked"),
        originalUnpackedDir: path.join(tmp, "_app.asar.unpacked"),
        preserveDisabled: false,
        version: "0.2.2",
        t3Version: "0.1.13",
        t3CommitHash: null,
        createdUnpackedLink: false,
        relaunchExe: null,
      },
      { env, spawnHelper: false },
    );
    const helperSrc = fs.readFileSync(scheduled.helperPath, "utf8");
    expect(helperSrc).toContain("delete relaunchEnv.ELECTRON_RUN_AS_NODE");

    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
