import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { reloadMainModule } from "../src/runtime/main.js";
import { createPreloadBridge, shouldExposeBridge, type IpcRendererLike } from "../src/runtime/preload.js";
import {
  injectUiScriptIntoHtml,
  installProtocolHook,
  type ProtocolHandler,
  type ProtocolLike,
} from "../src/runtime/protocolHook.js";
import { normalizeSettings, SettingsStore } from "../src/runtime/settingsStore.js";
import { generateShimSource } from "../src/runtime/shim.js";
import { IPC_CHANNELS } from "../src/shared/contract.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "contexthud-rt-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("protocolHook", () => {
  it("injects ui.js before <script type=\"module\"> in <head> and falls back cleanly without duplicating", () => {
    const t3Html =
      '<!doctype html><html><head><title>T3</title><script type="module" crossorigin src="/assets/index-abc.js"></script></head><body><div id="root"></div></body></html>';
    const patchedT3 = injectUiScriptIntoHtml(t3Html, "t3code");
    expect(patchedT3).toContain('<script defer src="t3code://app/__contexthud/ui.js"></script>');
    expect(patchedT3.indexOf("__contexthud/ui.js")).toBeLessThan(
      patchedT3.indexOf('type="module"'),
    );
    expect(injectUiScriptIntoHtml(patchedT3, "t3code")).toBe(patchedT3);

    const headOnlyHtml = "<html><head><title>T3</title></head><body><div id='root'></div></body></html>";
    const patchedHead = injectUiScriptIntoHtml(headOnlyHtml, "t3code");
    expect(patchedHead.indexOf("__contexthud/ui.js")).toBeLessThan(patchedHead.indexOf("</head>"));

    const bodyOnlyHtml = "<html><body><div id='root'></div></body></html>";
    const once = injectUiScriptIntoHtml(bodyOnlyHtml, "t3code");
    expect(once).toContain('<script defer src="t3code://app/__contexthud/ui.js"></script>');
    expect(once.indexOf("__contexthud/ui.js")).toBeLessThan(once.indexOf("</body>"));

    const twice = injectUiScriptIntoHtml(once, "t3code");
    expect(twice).toBe(once);
  });

  it("serves virtual ui.js and injects into HTML responses while leaving JS assets untouched", async () => {
    const dir = makeTempDir();
    const uiPath = path.join(dir, "ui.js");
    fs.writeFileSync(uiPath, "window.__testUi = 42;", "utf8");

    let registeredHandler: ProtocolHandler | null = null;
    const protocol: ProtocolLike = {
      handle(_scheme, handler) {
        registeredHandler = handler;
      },
    };

    installProtocolHook(protocol, { uiScriptPath: uiPath });
    protocol.handle("t3code", async (req) => {
      if (req.url.endsWith("/index.html")) {
        return new Response("<html><body>hi</body></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8", "content-length": "26" },
        });
      }
      return new Response("console.log('asset');", {
        status: 200,
        headers: { "content-type": "text/javascript" },
      });
    });

    expect(registeredHandler).not.toBeNull();
    const uiRes = await registeredHandler!(new Request("t3code://app/__contexthud/ui.js"));
    expect(uiRes.status).toBe(200);
    expect(await uiRes.text()).toBe("window.__testUi = 42;");

    const htmlRes = await registeredHandler!(new Request("t3code://app/index.html"));
    expect(htmlRes.headers.get("content-length")).toBeNull();
    expect(await htmlRes.text()).toContain("t3code://app/__contexthud/ui.js");

    const jsRes = await registeredHandler!(new Request("t3code://app/assets/main.js"));
    expect(await jsRes.text()).toBe("console.log('asset');");

    // Overwriting ui.js on disk is served immediately for cache-busted hot-reload URLs.
    fs.writeFileSync(uiPath, "window.__testUi = 99;", "utf8");
    const hotRes = await registeredHandler!(new Request("t3code://app/__contexthud/ui.js?v=0.1.1-123"));
    expect(hotRes.status).toBe(200);
    expect(hotRes.headers.get("cache-control")).toBe("no-store");
    expect(await hotRes.text()).toBe("window.__testUi = 99;");
  });

  it("reloads a CommonJS main module from disk by evicting require cache", () => {
    const dir = makeTempDir();
    const modPath = path.join(dir, "main.cjs");
    const key = "__contexthudReloadTestVal";
    const g = globalThis as Record<string, unknown>;
    delete g[key];

    fs.writeFileSync(modPath, `globalThis.${key} = "v1";`, "utf8");
    reloadMainModule(modPath);
    expect(g[key]).toBe("v1");

    fs.writeFileSync(modPath, `globalThis.${key} = "v2";`, "utf8");
    reloadMainModule(modPath);
    expect(g[key]).toBe("v2");

    delete g[key];
  });
});

describe("preload bridge", () => {
  it("exposes only on t3code://app main frames", () => {
    expect(shouldExposeBridge({ protocol: "t3code:", host: "app" }, true)).toBe(true);
    expect(shouldExposeBridge({ protocol: "t3code-dev:", host: "app" }, undefined)).toBe(true);
    expect(shouldExposeBridge({ protocol: "t3code:", host: "app" }, false)).toBe(false);
    expect(shouldExposeBridge({ protocol: "https:", host: "example.com" }, true)).toBe(false);
  });

  it("forwards allowlisted channels and strips raw IPC event objects", async () => {
    const listeners = new Map<string, (event: unknown, payload: unknown) => void>();
    const ipc: IpcRendererLike = {
      invoke: vi.fn(async () => ({ ok: true })),
      on: vi.fn((ch, fn) => {
        listeners.set(ch, fn);
      }),
      removeListener: vi.fn((ch) => {
        listeners.delete(ch);
      }),
    };

    const bridge = createPreloadBridge(ipc);
    await bridge.getSnapshot("thread-1");
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.getSnapshot, "thread-1");

    const received: unknown[] = [];
    const unsubscribe = bridge.onSnapshotUpdate((evt) => received.push(evt));
    listeners.get(IPC_CHANNELS.snapshotUpdate)?.({ sender: "secret" }, { threadId: "t1", snapshot: null });
    expect(received).toEqual([{ threadId: "t1", snapshot: null }]);

    unsubscribe();
    expect(ipc.removeListener).toHaveBeenCalledTimes(1);
  });
});

describe("SettingsStore and shim", () => {
  it("clamps thresholds and persists settings cleanly", () => {
    const dir = makeTempDir();
    const store = new SettingsStore(path.join(dir, "settings.json"));
    const updated = store.update({ corner: "top-left", warnThreshold: 0.9, criticalThreshold: 0.5 });
    expect(updated.corner).toBe("top-left");
    expect(updated.warnThreshold).toBe(0.9);
    expect(updated.criticalThreshold).toBe(0.95);

    const reloaded = new SettingsStore(path.join(dir, "settings.json"));
    expect(reloaded.get()).toEqual(updated);
    expect(normalizeSettings({ corner: "invalid" as never }).corner).toBe("composer-top");
    expect(normalizeSettings({ corner: "composer-bar" }).corner).toBe("composer-bar");
    expect(
      normalizeSettings({ barSize: "md", showBarBreakdown: true, smartCacheStyle: "bar", showSubagentSideDock: false }),
    ).toMatchObject({
      barSize: "md",
      showBarBreakdown: true,
      smartCacheStyle: "bar",
      showSubagentSideDock: false,
    });
    expect(normalizeSettings({ barSize: "huge" as never, smartCacheStyle: "weird" as never })).toMatchObject({
      barSize: "lg",
      showBarBreakdown: false,
      smartCacheStyle: "pill",
      showSubagentSideDock: true,
    });
    expect(normalizeSettings({ showPercent: "no" as never })).toMatchObject({
      showPercent: true,
      showProviderIcon: true,
      roundedBarEnd: true,
      roundedBarEndColorCoded: false,
    });
    expect(
      normalizeSettings({ showPercent: false, showProviderIcon: false, roundedBarEnd: false, roundedBarEndColorCoded: true }),
    ).toMatchObject({
      showPercent: false,
      showProviderIcon: false,
      roundedBarEnd: false,
      roundedBarEndColorCoded: true,
    });
    expect(normalizeSettings({ customAutoCompactTokens: 400_000 }).customAutoCompactTokens).toBe(400_000);
    expect(normalizeSettings({ customAutoCompactTokens: 100 }).customAutoCompactTokens).toBeNull();
  });

  it("generates a fail-open shim that always requires _app.asar", () => {
    const source = generateShimSource();
    expect(source).toContain("CONTEXTHUD_DISABLE");
    expect(source).toContain("runtime.log");
    expect(source).toContain("require(path.join(process.resourcesPath, '_app.asar'))");
  });
});
