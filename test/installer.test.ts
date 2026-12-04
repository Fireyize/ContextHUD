import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildWindowsCimLaunchScript,
  buildWindowsDeferredCommandLine,
  parseWindowsCimCreateOutput,
} from "../src/installer/deferred.js";
import {
  disableContextHud,
  enableContextHud,
  getInstallStatus,
  installContextHud,
  isContextHudShimAsar,
  listAsarFiles,
  packAsar,
  readAsarFile,
  readAsarPackageJson,
  rollbackContextHud,
  runDoctor,
  scheduleDeferredInstall,
  uninstallContextHud,
} from "../src/installer/index.js";
import { resolveContextHudHome } from "../src/shared/paths.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "contexthud-inst-"));
  tempDirs.push(dir);
  return dir;
}

function createFakeT3Install(root: string, version = "0.1.13"): {
  readonly appDir: string;
  readonly resourcesDir: string;
  readonly runtimeSourceDir: string;
  readonly env: NodeJS.ProcessEnv;
} {
  const appDir = path.join(root, "t3code");
  const resourcesDir = path.join(appDir, "resources");
  const unpackedDir = path.join(resourcesDir, "app.asar.unpacked");
  fs.mkdirSync(unpackedDir, { recursive: true });
  fs.writeFileSync(path.join(unpackedDir, "native.node"), "dummy");

  packAsar(
    new Map([
      [
        "package.json",
        Buffer.from(
          JSON.stringify({
            name: "t3code",
            version,
            t3codeCommitHash: "abc1234",
            main: "apps/desktop/dist-electron/boot.cjs",
          }),
          "utf8",
        ),
      ],
      ["boot.cjs", Buffer.from("module.exports = 'stock';\n", "utf8")],
    ]),
    path.join(resourcesDir, "app.asar"),
  );

  const runtimeSourceDir = path.join(root, "dist-runtime");
  fs.mkdirSync(runtimeSourceDir, { recursive: true });
  fs.writeFileSync(path.join(runtimeSourceDir, "main.cjs"), "// main\n", "utf8");
  fs.writeFileSync(path.join(runtimeSourceDir, "preload.cjs"), "// preload\n", "utf8");
  fs.writeFileSync(path.join(runtimeSourceDir, "ui.js"), "// ui\n", "utf8");

  const t3Home = path.join(root, "t3-home");
  fs.mkdirSync(path.join(t3Home, "userdata"), { recursive: true });
  fs.writeFileSync(path.join(t3Home, "userdata", "statev2.sqlite"), "");

  const hudHome = path.join(root, "contexthud-home");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    T3_HOME: t3Home,
    CONTEXTHUD_HOME: hudHome,
  };

  return { appDir, resourcesDir, runtimeSourceDir, env };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("ASAR packer and reader", () => {
  it("packs and reads back files with exact byte contents", () => {
    const dir = makeTempDir();
    const asarPath = path.join(dir, "test.asar");
    packAsar(
      new Map([
        ["package.json", Buffer.from('{"name":"demo","main":"index.js"}\n', "utf8")],
        ["index.js", Buffer.from("console.log('ok');\n", "utf8")],
      ]),
      asarPath,
    );

    expect(listAsarFiles(asarPath).sort()).toEqual(["index.js", "package.json"]);
    expect(readAsarPackageJson(asarPath)).toEqual({ name: "demo", main: "index.js" });
    expect(readAsarFile(asarPath, "index.js")?.toString("utf8")).toBe("console.log('ok');\n");
  });
});

describe("installer lifecycle", () => {
  it("never deletes _app.asar when app.asar cannot be read (Electron asar-as-directory regression)", () => {
    const root = makeTempDir();
    const fake = createFakeT3Install(root, "0.1.13");
    installContextHud({ appDir: fake.appDir, runtimeSourceDir: fake.runtimeSourceDir, env: fake.env });

    const appAsar = path.join(fake.resourcesDir, "app.asar");
    const originalAsar = path.join(fake.resourcesDir, "_app.asar");
    const originalBytes = fs.readFileSync(originalAsar);
    // Simulate Electron's patched fs: the shim app.asar is unreadable as an archive, so it is not
    // recognised as the shim and the stale-backup branch would otherwise delete _app.asar.
    fs.writeFileSync(appAsar, "not an asar archive");

    expect(() => uninstallContextHud({ appDir: fake.appDir, env: fake.env })).toThrow(/Refusing to remove/);
    expect(fs.readFileSync(originalAsar)).toEqual(originalBytes);
    expect(fs.existsSync(appAsar)).toBe(true);
  });

  it("installs, idempotently updates, disables, recovers from T3 update, rolls back, and uninstalls cleanly", async () => {
    const root = makeTempDir();
    const fake = createFakeT3Install(root, "0.1.13");

    // 1. Fresh install
    const first = installContextHud({
      appDir: fake.appDir,
      runtimeSourceDir: fake.runtimeSourceDir,
      env: fake.env,
    });
    expect(first.action).toBe("installed");
    expect(first.shimSwapped).toBe(true);
    expect(isContextHudShimAsar(path.join(fake.resourcesDir, "app.asar"))).toBe(true);
    expect(fs.existsSync(path.join(fake.resourcesDir, "_app.asar"))).toBe(true);
    expect(fs.existsSync(path.join(fake.resourcesDir, "_app.asar.unpacked"))).toBe(true);

    // 2. Idempotent re-install does not swap identical shim
    const second = installContextHud({
      appDir: fake.appDir,
      runtimeSourceDir: fake.runtimeSourceDir,
      env: fake.env,
      preserveDisabled: true,
    });
    expect(second.action).toBe("updated");
    expect(second.shimSwapped).toBe(false);

    // 3. Doctor passes
    const doctor = await runDoctor({ appDir: fake.appDir, env: fake.env });
    expect(doctor.ok).toBe(true);

    // 4. Disable / enable toggles safe-mode flag without removing shim
    disableContextHud(fake.env);
    expect(getInstallStatus({ appDir: fake.appDir, env: fake.env }).state).toBe("disabled");
    enableContextHud(fake.env);
    expect(getInstallStatus({ appDir: fake.appDir, env: fake.env }).state).toBe("installed");

    // 5. Simulate T3 Code auto-update overwriting app.asar with stock 0.1.14
    packAsar(
      new Map([
        [
          "package.json",
          Buffer.from(
            JSON.stringify({ name: "t3code", version: "0.1.14", main: "boot.cjs" }),
            "utf8",
          ),
        ],
      ]),
      path.join(fake.resourcesDir, "app.asar"),
    );
    expect(getInstallStatus({ appDir: fake.appDir, env: fake.env }).state).toBe(
      "overwritten_by_t3_update",
    );

    // Re-install picks up 0.1.14 cleanly
    const reapplied = installContextHud({
      appDir: fake.appDir,
      runtimeSourceDir: fake.runtimeSourceDir,
      env: fake.env,
    });
    expect(reapplied.action).toBe("installed");
    expect(reapplied.t3Version).toBe("0.1.14");

    // 6. Rollback restores stock 0.1.14 app.asar
    rollbackContextHud({ appDir: fake.appDir, env: fake.env });
    expect(isContextHudShimAsar(path.join(fake.resourcesDir, "app.asar"))).toBe(false);
    expect(readAsarPackageJson(path.join(fake.resourcesDir, "app.asar"))?.["version"]).toBe("0.1.14");
    expect(fs.existsSync(path.join(fake.resourcesDir, "_app.asar"))).toBe(false);
    expect(fs.existsSync(path.join(fake.resourcesDir, "_app.asar.unpacked"))).toBe(false);
    expect(fs.existsSync(path.join(fake.resourcesDir, "app.asar.unpacked", "native.node"))).toBe(true);

    // 7. Reinstall then full uninstall removes the entire ContextHUD home directory (zero residue)
    installContextHud({
      appDir: fake.appDir,
      runtimeSourceDir: fake.runtimeSourceDir,
      env: fake.env,
    });
    const hudHome = fake.env["CONTEXTHUD_HOME"]!;
    const savedCli = path.join(hudHome, "contexthud.mjs");
    fs.writeFileSync(savedCli, "// saved cli\n", "utf8");
    fs.writeFileSync(path.join(hudHome, "settings.json"), "{}\n", "utf8");
    fs.writeFileSync(path.join(hudHome, "runtime.log"), "log\n", "utf8");
    const uninst = uninstallContextHud({ appDir: fake.appDir, env: fake.env });
    expect(uninst.action).toBe("uninstalled");
    const afterUninstall = getInstallStatus({ appDir: fake.appDir, env: fake.env });
    expect(afterUninstall.state).toBe("not_installed");
    expect(afterUninstall.runtimeReady).toBe(false);
    expect(fs.existsSync(savedCli)).toBe(false);
    expect(fs.existsSync(hudHome)).toBe(false);
  });

  it("leaves zero residue when install fails before swapping app.asar", () => {
    const root = makeTempDir();
    const fake = createFakeT3Install(root, "0.1.13");
    const hudHome = fake.env["CONTEXTHUD_HOME"]!;
    expect(fs.existsSync(hudHome)).toBe(false);

    // 1. Missing runtime files should fail without creating CONTEXTHUD_HOME.
    const emptyRuntime = path.join(root, "empty-runtime");
    fs.mkdirSync(emptyRuntime, { recursive: true });
    expect(() =>
      installContextHud({
        appDir: fake.appDir,
        runtimeSourceDir: emptyRuntime,
        env: fake.env,
      }),
    ).toThrow(/Built runtime artifact missing/);
    expect(fs.existsSync(hudHome)).toBe(false);

    // 2. Locked app.asar with deferIfLocked=false should fail without creating CONTEXTHUD_HOME or temp asar.
    const lockError = Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation(() => {
      throw lockError;
    });
    try {
      expect(() =>
        installContextHud({
          appDir: fake.appDir,
          runtimeSourceDir: fake.runtimeSourceDir,
          env: fake.env,
          deferIfLocked: false,
        }),
      ).toThrow(/locking app\.asar/i);
    } finally {
      renameSpy.mockRestore();
    }
    expect(fs.existsSync(hudHome)).toBe(false);
    expect(fs.existsSync(path.join(fake.resourcesDir, "app.asar.contexthud-new"))).toBe(false);

    // 3. Default home lives inside ~/.t3/contexthud (respecting T3_HOME).
    const customT3Home = path.join(root, "custom-t3");
    expect(resolveContextHudHome({ T3_HOME: customT3Home })).toBe(
      path.join(customT3Home, "contexthud"),
    );
    expect(resolveContextHudHome({})).toBe(path.join(os.homedir(), ".t3", "contexthud"));
  });

  it("reports pending deferred installs clearly in status and doctor", async () => {
    const root = makeTempDir();
    const fake = createFakeT3Install(root, "0.1.13");
    scheduleDeferredInstall(
      {
        mode: "fresh",
        resourcesDir: fake.resourcesDir,
        appAsarPath: path.join(fake.resourcesDir, "app.asar"),
        originalAsarPath: path.join(fake.resourcesDir, "_app.asar"),
        tempAsarPath: path.join(fake.resourcesDir, "app.asar.contexthud-new"),
        unpackedDir: path.join(fake.resourcesDir, "app.asar.unpacked"),
        originalUnpackedDir: path.join(fake.resourcesDir, "_app.asar.unpacked"),
        preserveDisabled: false,
        version: "0.1.4",
        t3Version: "0.1.13",
        t3CommitHash: null,
        createdUnpackedLink: false,
        relaunchExe: null,
      },
      { env: fake.env, spawnHelper: false },
    );

    const status = getInstallStatus({ appDir: fake.appDir, env: fake.env });
    expect(status.pendingAction).toBe("install");

    const doctor = await runDoctor({ appDir: fake.appDir, env: fake.env });
    const shimCheck = doctor.checks.find((c) => c.name === "shim_status");
    expect(shimCheck?.status).toBe("ok");
    expect(shimCheck?.detail).toContain("Deferred install staged");
  });

  it("replaces a prior index.js shim without clobbering the stock _app.asar backup", () => {
    const root = makeTempDir();
    const fake = createFakeT3Install(root, "0.1.13");
    const appAsar = path.join(fake.resourcesDir, "app.asar");
    const backupAsar = path.join(fake.resourcesDir, "_app.asar");

    // Simulate a legacy index.js shim sitting in app.asar with stock T3 Code in _app.asar.
    fs.renameSync(appAsar, backupAsar);
    packAsar(
      new Map([
        ["package.json", Buffer.from(JSON.stringify({ name: "t3code", version: "0.1.13", main: "index.js", legacyShim: true }), "utf8")],
        ["index.js", Buffer.from("require('./_app.asar');\n", "utf8")],
      ]),
      appAsar,
    );

    const res = installContextHud({
      appDir: fake.appDir,
      runtimeSourceDir: fake.runtimeSourceDir,
      env: fake.env,
    });
    expect(res.shimSwapped).toBe(true);
    expect(isContextHudShimAsar(appAsar)).toBe(true);
    expect(readAsarPackageJson(backupAsar)?.["main"]).toBe("apps/desktop/dist-electron/boot.cjs");
  });

  it("launches Windows deferred waiter via hidden CIM Win32_Process.Create and falls back only on failure", () => {
    const nodeCmd = buildWindowsDeferredCommandLine(
      "C:\\Program Files\\nodejs\\node.exe",
      "C:\\Users\\O'Brien\\.t3\\contexthud\\pending-install.cjs",
      "C:\\Users\\O'Brien\\.t3\\contexthud\\pending-install.json",
      false,
    );
    expect(nodeCmd).toBe(
      `"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\O'Brien\\.t3\\contexthud\\pending-install.cjs" "C:\\Users\\O'Brien\\.t3\\contexthud\\pending-install.json"`,
    );

    const electronCmd = buildWindowsDeferredCommandLine(
      "C:\\Users\\O'Brien\\AppData\\Local\\Programs\\t3code\\T3 Code (Beta).exe",
      "C:\\Users\\O'Brien\\.t3\\contexthud\\pending-install.cjs",
      "C:\\Users\\O'Brien\\.t3\\contexthud\\pending-install.json",
      true,
    );
    expect(electronCmd).toMatch(
      /^powershell\.exe -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand [A-Za-z0-9+/=]+$/,
    );
    const encoded = electronCmd.split("-EncodedCommand ")[1]!;
    const decoded = Buffer.from(encoded, "base64").toString("utf16le");
    expect(decoded).toContain("$env:ELECTRON_RUN_AS_NODE='1'");
    expect(decoded).toContain("O''Brien");
    expect(decoded).toContain("T3 Code (Beta).exe");

    const cimScript = buildWindowsCimLaunchScript(nodeCmd, "C:\\Users\\O'Brien\\Temp");
    expect(cimScript).toContain("Win32_ProcessStartup");
    expect(cimScript).toContain("ShowWindow = [uint16]0");
    expect(cimScript).toContain("Invoke-CimMethod -ClassName Win32_Process -MethodName Create");
    expect(cimScript).toContain("O''Brien");

    expect(parseWindowsCimCreateOutput("0:4321\r\n")).toEqual({ ok: true, pid: 4321 });
    expect(parseWindowsCimCreateOutput("2:0\n")).toEqual({ ok: false, pid: null });
    expect(parseWindowsCimCreateOutput("0:0\n")).toEqual({ ok: false, pid: null });
    expect(parseWindowsCimCreateOutput("")).toEqual({ ok: false, pid: null });

    const root = makeTempDir();
    const fake = createFakeT3Install(root, "0.1.13");
    const jobBase = {
      mode: "refresh" as const,
      resourcesDir: fake.resourcesDir,
      appAsarPath: path.join(fake.resourcesDir, "app.asar"),
      originalAsarPath: path.join(fake.resourcesDir, "_app.asar"),
      tempAsarPath: path.join(fake.resourcesDir, "app.asar.contexthud-new"),
      unpackedDir: path.join(fake.resourcesDir, "app.asar.unpacked"),
      originalUnpackedDir: path.join(fake.resourcesDir, "_app.asar.unpacked"),
      preserveDisabled: false,
      version: "0.1.5",
      t3Version: "0.1.13",
      t3CommitHash: null,
      createdUnpackedLink: false,
      relaunchExe: null,
    };

    // CIM succeeds -> fallback spawn must NOT be invoked.
    let cimCalls = 0;
    let fallbackCalls = 0;
    scheduleDeferredInstall(jobBase, {
      env: fake.env,
      platform: "win32",
      isElectron: false,
      execPath: "C:\\Program Files\\nodejs\\node.exe",
      runCimSync: (_file, args) => {
        cimCalls += 1;
        expect(args).toContain("-WindowStyle");
        expect(args).toContain("Hidden");
        return { status: 0, stdout: "0:9876\r\n" };
      },
      spawnFallback: () => {
        fallbackCalls += 1;
      },
    });
    expect(cimCalls).toBe(1);
    expect(fallbackCalls).toBe(0);

    // CIM returns non-zero -> falls back to detached spawn with ELECTRON_RUN_AS_NODE=1 when in Electron.
    let fallbackEnv: NodeJS.ProcessEnv | null = null;
    scheduleDeferredInstall(jobBase, {
      env: fake.env,
      platform: "win32",
      isElectron: true,
      execPath: "C:\\Apps\\T3 Code.exe",
      runCimSync: () => ({ status: 0, stdout: "2:\r\n" }),
      spawnFallback: (_exe, _args, opts) => {
        fallbackCalls += 1;
        fallbackEnv = opts.env;
      },
    });
    expect(fallbackCalls).toBe(1);
    expect(fallbackEnv?.["ELECTRON_RUN_AS_NODE"]).toBe("1");
  });
});
