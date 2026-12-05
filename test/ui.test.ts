import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CONTEXTHUD_VERSION,
  DEFAULT_OVERLAY_SETTINGS,
  type ContextHudBridge,
  type OverlaySettings,
  type SnapshotUpdateEvent,
  type UpdateStatus,
} from "../src/shared/contract.js";
import type { ThreadSnapshot } from "../src/telemetry/types.js";
import { buildOverlayViewModel, buildSmartCacheViewModel, getContextSeverity } from "../src/ui/model.js";
import {
  computeComposerAnchorTop,
  formatCapInput,
  isBottomDockedComposerOverlay,
  isLikelyTransientTopComposerRect,
  isUpdateFeatured,
  mountOverlay,
  parseCustomCapInput,
  renderUpdateJumpCue,
  renderUpdateSection,
  updatePhaseToStatusMark,
} from "../src/ui/overlay.js";
import { resetRemoteTelemetryStoreForTests } from "../src/ui/remoteTelemetry.js";
import { parseActiveThreadRoute } from "../src/ui/route.js";
import { renderStatusMarkMarkup } from "../src/ui/statusMark.js";

describe("parseActiveThreadRoute", () => {
  it("parses #/<env>/<thread> hashes and ignores reserved routes", () => {
    expect(parseActiveThreadRoute({ hash: "#/env-local/thread-123", pathname: "/" })).toEqual({
      environmentId: "env-local",
      threadId: "thread-123",
    });
    expect(parseActiveThreadRoute({ hash: "#/settings/general", pathname: "/" })).toBeNull();
    expect(parseActiveThreadRoute({ hash: "#/env-local/settings", pathname: "/" })).toBeNull();
    expect(parseActiveThreadRoute({ hash: "#/env-local/draft", pathname: "/" })).toBeNull();
    expect(parseActiveThreadRoute({ hash: "#/env-local/new", pathname: "/" })).toBeNull();
    expect(parseActiveThreadRoute({ hash: "#/welcome/start", pathname: "/" })).toBeNull();
    expect(parseActiveThreadRoute({ hash: "", pathname: "/settings" })).toBeNull();
    expect(parseActiveThreadRoute({ hash: "", pathname: "/env-1/thread-abc" })).toEqual({
      environmentId: "env-1",
      threadId: "thread-abc",
    });
    expect(parseActiveThreadRoute({ hash: "#/issues/123", pathname: "/" })).toBeNull();
    expect(parseActiveThreadRoute({ hash: "#/pull-requests/42", pathname: "/" })).toBeNull();
    expect(parseActiveThreadRoute({ hash: "#/usage/summary", pathname: "/" })).toBeNull();
    expect(parseActiveThreadRoute({ hash: "#/workflows/run-1", pathname: "/" })).toBeNull();
    expect(parseActiveThreadRoute({ hash: "#/linked/env-a", pathname: "/" })).toBeNull();
    expect(parseActiveThreadRoute({ hash: "#/linked/env-a/env-b/thread-remote", pathname: "/" })).toEqual({
      viaEnvironmentId: "env-a",
      environmentId: "env-b",
      threadId: "thread-remote",
    });
    expect(parseActiveThreadRoute({ hash: "", pathname: "/linked/env-a/env-b/thread-remote" })).toEqual({
      viaEnvironmentId: "env-a",
      environmentId: "env-b",
      threadId: "thread-remote",
    });
  });

  it("identifies transient top-of-viewport composer rects during chat mount", () => {
    expect(isLikelyTransientTopComposerRect({ top: 48, bottom: 148 }, 800)).toBe(true);
    expect(isLikelyTransientTopComposerRect({ top: 660, bottom: 760 }, 800)).toBe(false);
    expect(isLikelyTransientTopComposerRect({ top: 200, bottom: 780 }, 800)).toBe(false);
    expect(isLikelyTransientTopComposerRect({ top: 40, bottom: 140 }, 300)).toBe(false);
  });
});

describe("buildOverlayViewModel", () => {
  it("computes context severity thresholds and sorts active subagents first", () => {
    expect(
      getContextSeverity({ usedTokens: 75_000, maxTokens: 100_000, ratio: 0.75 }, DEFAULT_OVERLAY_SETTINGS),
    ).toBe("warn");
    expect(
      getContextSeverity({ usedTokens: 90_000, maxTokens: 100_000, ratio: 0.9 }, DEFAULT_OVERLAY_SETTINGS),
    ).toBe("critical");
    expect(getContextSeverity(null, DEFAULT_OVERLAY_SETTINGS)).toBe("unknown");

    const snapshot: ThreadSnapshot = {
      threadId: "t-1",
      title: "Refactor auth flow",
      provider: "claudeAgent",
      updatedAt: "2026-12-02T23:00:00Z",
      parent: {
        id: "t-1",
        role: "parent",
        title: "Refactor auth flow",
        provider: "claudeAgent",
        model: "claude-opus-4-6",
        status: "running",
        origin: null,
        context: { usedTokens: 150_000, maxTokens: 200_000, ratio: 0.75 },
        cumulative: {
          totalTokens: 1_500_000,
          inputTokens: 1_450_000,
          uncachedInputTokens: 50_000,
          cachedInputTokens: 1_300_000,
          cacheCreationTokens: 100_000,
          outputTokens: 50_000,
          reasoningTokens: 0,
          requestCount: 12,
        },
        source: "sqlite_turns",
        startedAt: null,
        completedAt: null,
        updatedAt: null,
      },
      subagents: [
        {
          id: "sub-done",
          role: "subagent",
          title: "Finished researcher",
          provider: "claudeAgent",
          model: "claude-sonnet-4-6",
          status: "completed",
          origin: "provider_native",
          context: null,
          cumulative: null,
          source: "unavailable",
          startedAt: null,
          completedAt: null,
          updatedAt: null,
        },
        {
          id: "sub-live",
          role: "subagent",
          title: "Active reviewer",
          provider: "codex",
          model: "gpt-5.4",
          status: "running",
          origin: "app_owned",
          context: { usedTokens: 50_000, maxTokens: 200_000, ratio: 0.25 },
          cumulative: {
            totalTokens: 250_000,
            inputTokens: 240_000,
            uncachedInputTokens: 40_000,
            cachedInputTokens: 200_000,
            cacheCreationTokens: 0,
            outputTokens: 10_000,
            reasoningTokens: 4_000,
            requestCount: 3,
          },
          source: "sqlite_turns",
          startedAt: null,
          completedAt: null,
          updatedAt: null,
        },
      ],
      totals: {
        totalTokens: 1_750_000,
        inputTokens: 1_690_000,
        uncachedInputTokens: 90_000,
        cachedInputTokens: 1_500_000,
        cacheCreationTokens: 100_000,
        outputTokens: 60_000,
        reasoningTokens: 4_000,
        requestCount: 15,
      },
      activeAgentCount: 2,
      totalAgentCount: 3,
    };

    const vm = buildOverlayViewModel(snapshot, DEFAULT_OVERLAY_SETTINGS);
    expect(vm.hasThread).toBe(true);
    expect(vm.hasTelemetry).toBe(true);
    expect(vm.leadUsedTokens).toBe(150_000);
    expect(vm.leadMaxTokens).toBe(200_000);
    expect(vm.leadSeverity).toBe("warn");
    expect(vm.leadContextLabel).toBe("75%");
    expect(vm.totalTokensLabel).toBe("1.75M");
    expect(vm.agentsBadge).toBe("2 active · 3");
    expect(vm.subagents[0]?.id).toBe("sub-live");
    expect(vm.subagents[1]?.id).toBe("sub-done");
    expect(vm.subagents[1]?.contextLabel).toBe("—");
    expect(vm.subagents[1]?.cumulativeLabel).toBe("—");
    expect(vm.totalRequestCount).toBe(15);
    expect(vm.parent?.breakdownBars.map((b) => b.kind)).toEqual([
      "cached",
      "uncached",
      "write",
      "output",
    ]);
    expect(vm.parent?.breakdownBars.find((b) => b.kind === "cached")?.percent).toBe(87);
  });

  it("classifies Smart Cache warming, active, cooling, and cold states clearly", () => {
    const baseTime = Date.parse("2026-12-03T01:00:00Z");

    const warming = buildSmartCacheViewModel(
      {
        hitRatio: 0,
        lastTurnAt: "2026-12-03T00:55:00Z",
        ttlSeconds: 3600,
        ttlSource: "exact_claude_1h",
        sampleCount: 1,
      },
      baseTime,
    );
    expect(warming?.state).toBe("warming");
    expect(warming?.pillLabel).toBe("Cache warming");
    expect(warming?.compactTimer).toBe("55m");

    const warm = buildSmartCacheViewModel(
      {
        hitRatio: 0.94,
        lastTurnAt: "2026-12-03T00:47:00Z",
        ttlSeconds: 3600,
        ttlSource: "exact_claude_1h",
        sampleCount: 3,
      },
      baseTime,
    );
    expect(warm?.state).toBe("warm");
    expect(warm?.pillLabel).toBe("Cache 94%");
    expect(warm?.compactTimer).toBe("47m");

    const cooling = buildSmartCacheViewModel(
      {
        hitRatio: 0.94,
        lastTurnAt: "2026-12-03T00:05:00Z",
        ttlSeconds: 3600,
        ttlSource: "exact_claude_1h",
        sampleCount: 3,
      },
      baseTime,
    );
    expect(cooling?.state).toBe("cooling");
    expect(cooling?.pillLabel).toBe("Cache 94%");
    expect(cooling?.compactTimer).toBe("5m left");

    const cold = buildSmartCacheViewModel(
      {
        hitRatio: 0.99,
        lastTurnAt: "2026-12-02T23:30:00Z",
        ttlSeconds: 3600,
        ttlSource: "exact_claude_1h",
        sampleCount: 3,
      },
      baseTime,
    );
    expect(cold?.state).toBe("cold");
    expect(cold?.pillLabel).toBe("Cache cold");
    expect(cold?.compactTimer).toBe("");

    // Tooltip text stays static across 1-second timer ticks so native Windows tooltips never flicker.
    const warmTick2 = buildSmartCacheViewModel(
      {
        hitRatio: 0.94,
        lastTurnAt: "2026-12-03T00:47:00Z",
        ttlSeconds: 3600,
        ttlSource: "exact_claude_1h",
        sampleCount: 3,
      },
      baseTime + 1_000,
    );
    expect(warm?.pillTitle).toBe(warmTick2?.pillTitle);
  });

  it("marks empty threads without telemetry so the overlay stays hidden on start screens", () => {
    const emptySnapshot: ThreadSnapshot = {
      threadId: "t-empty",
      title: "New thread",
      provider: "claudeAgent",
      updatedAt: "2026-12-03T01:00:00Z",
      parent: {
        id: "t-empty",
        role: "parent",
        title: "New thread",
        provider: "claudeAgent",
        model: null,
        status: "idle",
        origin: null,
        context: null,
        cumulative: null,
        source: "unavailable",
        startedAt: null,
        completedAt: null,
        updatedAt: null,
      },
      subagents: [],
      totals: null,
      activeAgentCount: 0,
      totalAgentCount: 1,
    };

    const vm = buildOverlayViewModel(emptySnapshot, DEFAULT_OVERLAY_SETTINGS);
    expect(vm.hasThread).toBe(true);
    expect(vm.hasTelemetry).toBe(false);
  });
});

describe("Updates card & StatusMark", () => {
  const baseStatus: UpdateStatus = {
    phase: "idle",
    currentVersion: "0.1.1",
    latestVersion: null,
    releaseUrl: null,
    notes: null,
    checkedAt: null,
    error: null,
    minShimVersion: null,
  };

  it("maps update phases to StatusMark states and features active updates at top of settings", () => {
    expect(updatePhaseToStatusMark("idle")).toBe("pending");
    expect(updatePhaseToStatusMark("checking")).toBe("running");
    expect(updatePhaseToStatusMark("downloading")).toBe("running");
    expect(updatePhaseToStatusMark("up_to_date")).toBe("done");
    expect(updatePhaseToStatusMark("updated")).toBe("done");
    expect(updatePhaseToStatusMark("error")).toBe("failed");

    expect(isUpdateFeatured(baseStatus)).toBe(false);
    expect(isUpdateFeatured({ ...baseStatus, phase: "up_to_date" })).toBe(false);
    expect(isUpdateFeatured({ ...baseStatus, phase: "available", latestVersion: "0.1.2" })).toBe(true);
    expect(isUpdateFeatured({ ...baseStatus, phase: "updated", latestVersion: "0.1.2" })).toBe(true);
  });

  it("renders clean Updates copy with Lucide icons and no system emojis on action CTAs", () => {
    const idleHtml = renderUpdateSection(baseStatus, true);
    expect(idleHtml).toContain("Updates");
    expect(idleHtml).toContain("status-mark");
    expect(idleHtml).not.toContain("never auto-updates");

    const availableStatus: UpdateStatus = {
      ...baseStatus,
      phase: "available",
      latestVersion: "0.1.3",
      releaseUrl: "https://github.com/Fireyize/ContextHUD/releases/tag/v0.1.3",
    };
    const availableHtml = renderUpdateSection(availableStatus, true);
    expect(availableHtml).toContain('data-featured="true"');
    expect(availableHtml).toContain("update-cta-btn");
    expect(availableHtml).toContain("Update to v0.1.3");
    expect(availableHtml).toContain("<svg");
    expect(availableHtml).not.toMatch(/[✨⚡🔄📦]/u);

    const jumpHtml = renderUpdateJumpCue(availableStatus, true);
    expect(jumpHtml).toContain('data-action="scroll-to-updates"');
    expect(jumpHtml).toContain("v0.1.3 is ready");
    expect(renderUpdateJumpCue(baseStatus, true)).toBe("");

    const mark = renderStatusMarkMarkup({ status: "running", size: 18 });
    expect(mark).toContain('data-status="running"');
    expect(mark).toContain('data-indeterminate=""');
  });

  it("parses and formats custom token cap shorthand cleanly", () => {
    expect(parseCustomCapInput("")).toBeNull();
    expect(parseCustomCapInput("   ")).toBeNull();
    expect(parseCustomCapInput("180k")).toBe(180_000);
    expect(parseCustomCapInput("180K")).toBe(180_000);
    expect(parseCustomCapInput("1.5m")).toBe(1_500_000);
    expect(parseCustomCapInput("250,000")).toBe(250_000);
    expect(parseCustomCapInput("10000")).toBe(10_000);
    expect(parseCustomCapInput("9999")).toBe("invalid");
    expect(parseCustomCapInput("20M")).toBe("invalid");
    expect(parseCustomCapInput("abc")).toBe("invalid");

    expect(formatCapInput(null)).toBe("");
    expect(formatCapInput(180_000)).toBe("180k");
    expect(formatCapInput(1_500_000)).toBe("1.5M");
    expect(formatCapInput(123_456)).toBe("123456");
  });
});

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

class FakeStyle {
  private readonly props = new Map<string, string>();
  display = "";
  top = "";
  right = "";
  bottom = "";
  left = "";
  width = "";
  opacity = "";

  setProperty(name: string, value: string): void {
    this.props.set(name, value);
  }

  getPropertyValue(name: string): string {
    return this.props.get(name) ?? "";
  }

  removeProperty(name: string): void {
    this.props.delete(name);
  }
}

function matchesSimpleSelector(el: FakeElement, selector: string): boolean {
  const parts = selector.split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length > 1) return parts.some((p) => matchesSimpleSelector(el, p));

  const tokens = selector.match(/(?:\.[a-zA-Z0-9_-]+|\[[^\]]+\]|^[a-zA-Z0-9_-]+)/g) ?? [];
  if (tokens.length === 0) return false;
  for (const token of tokens) {
    if (token.startsWith(".")) {
      const cls = token.slice(1);
      if (!el.className.split(/\s+/).includes(cls)) return false;
    } else if (token.startsWith("[")) {
      const inner = token.slice(1, -1);
      const eq = inner.indexOf("=");
      if (eq === -1) {
        if (!el.hasAttribute(inner)) return false;
      } else {
        const attr = inner.slice(0, eq).trim();
        const rawVal = inner.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
        if (el.getAttribute(attr) !== rawVal) return false;
      }
    } else if (el.tagName !== token.toUpperCase()) {
      return false;
    }
  }
  return true;
}

function parseMiniHtml(html: string): FakeElement[] {
  const roots: FakeElement[] = [];
  const stack: FakeElement[] = [];
  const voidTags = new Set(["circle", "path", "rect", "line", "br", "hr", "img", "input"]);
  const tokenRe = /<(\/?)([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(html)) !== null) {
    const [, closing, tag, attrStr, text] = match;
    if (text !== undefined) {
      const top = stack[stack.length - 1];
      if (top) top.rawText += text;
      continue;
    }
    const lowerTag = (tag ?? "div").toLowerCase();
    if (closing) {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i]?.tagName === lowerTag.toUpperCase()) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const el = new FakeElement(lowerTag);
    const attrs = attrStr ?? "";
    const selfClosing = attrs.trimEnd().endsWith("/") || voidTags.has(lowerTag);
    const attrRe = /([a-zA-Z0-9:_-]+)(?:\s*=\s*"([^"]*)")?/g;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrRe.exec(attrs)) !== null) {
      const name = attrMatch[1];
      if (!name || name === "/") continue;
      const val = attrMatch[2] ?? "";
      if (name === "class") el.className = val;
      else if (name === "id") el.id = val;
      else if (name === "value" && lowerTag === "input") {
        el.value = val;
        el.setAttribute(name, val);
      } else el.setAttribute(name, val);
    }
    const parent = stack[stack.length - 1];
    if (parent) parent.appendChild(el);
    else roots.push(el);
    if (!selfClosing) stack.push(el);
  }
  return roots;
}

class FakeElement {
  readonly tagName: string;
  id = "";
  className = "";
  readonly style = new FakeStyle();
  readonly attrs = new Map<string, string>();
  readonly children: FakeElement[] = [];
  readonly classList = {
    add: (cls: string): void => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      set.add(cls);
      this.className = [...set].join(" ");
    },
    remove: (cls: string): void => {
      this.className = this.className
        .split(/\s+/)
        .filter((c) => c && c !== cls)
        .join(" ");
    },
  };
  parentElement: FakeElement | null = null;
  shadowRoot: FakeElement | null = null;
  scrollTop = 0;
  scrollHeight = 520;
  clientHeight = 320;
  offsetTop = 0;
  value = "";
  rawText = "";
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

  scrollTo(options?: { top?: number }): void {
    if (options && typeof options.top === "number") {
      this.scrollTop = options.top;
    }
  }

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.tagName === "BODY" || cur.tagName === "SHADOW-ROOT") return true;
      cur = cur.parentElement;
    }
    return false;
  }

  get childElementCount(): number {
    return this.children.length;
  }

  get dataset(): Record<string, string | undefined> {
    const out: Record<string, string | undefined> = {};
    for (const [k, v] of this.attrs) {
      if (k.startsWith("data-")) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        out[camel] = v;
      }
    }
    return out;
  }

  get textContent(): string {
    return this.rawText + this.children.map((c) => c.textContent).join("");
  }

  set textContent(val: string) {
    this.rawText = val;
    this.children.length = 0;
  }

  get innerHTML(): string {
    return this.rawText;
  }

  set innerHTML(html: string) {
    this.children.length = 0;
    this.rawText = html;
    for (const child of parseMiniHtml(html)) {
      this.appendChild(child);
    }
  }

  attachShadow(): FakeElement {
    const sr = new FakeElement("shadow-root");
    this.shadowRoot = sr;
    return sr;
  }

  append(...nodes: FakeElement[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  appendChild(node: FakeElement): FakeElement {
    if (node.parentElement) {
      const idx = node.parentElement.children.indexOf(node);
      if (idx >= 0) node.parentElement.children.splice(idx, 1);
    }
    node.parentElement = this;
    this.children.push(node);
    return node;
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.children.length = 0;
    this.rawText = "";
    this.append(...nodes);
  }

  remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  contains(target: unknown): boolean {
    let cur = target as FakeElement | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (matchesSimpleSelector(cur, selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (matchesSimpleSelector(child, selector)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  addEventListener(type: string, fn: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  dispatchEvent(type: string, event: Record<string, unknown>): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(event);
    }
  }

  getBoundingClientRect(): DOMRect {
    return {
      left: 100,
      top: 620,
      right: 780,
      bottom: 720,
      width: 680,
      height: 100,
      x: 100,
      y: 620,
      toJSON: () => ({}),
    } as DOMRect;
  }
}

function makeTelemetrySnapshot(threadId = "thread-1"): ThreadSnapshot {
  return {
    threadId,
    title: "Live Updater Test",
    provider: "claudeAgent",
    updatedAt: "2026-12-03T07:00:00Z",
    parent: {
      id: threadId,
      role: "parent",
      title: "Live Updater Test",
      provider: "claudeAgent",
      model: "claude-opus-4-6",
      status: "idle",
      origin: null,
      context: { usedTokens: 40_000, maxTokens: 200_000, ratio: 0.2 },
      cumulative: {
        totalTokens: 120_000,
        inputTokens: 110_000,
        uncachedInputTokens: 10_000,
        cachedInputTokens: 90_000,
        cacheCreationTokens: 10_000,
        outputTokens: 10_000,
        reasoningTokens: 0,
        requestCount: 4,
      },
      source: "sqlite_turns",
      startedAt: null,
      completedAt: null,
      updatedAt: null,
    },
    subagents: [],
    totals: {
      totalTokens: 120_000,
      inputTokens: 110_000,
      uncachedInputTokens: 10_000,
      cachedInputTokens: 90_000,
      cacheCreationTokens: 10_000,
      outputTokens: 10_000,
      reasoningTokens: 0,
      requestCount: 4,
    },
    activeAgentCount: 0,
    totalAgentCount: 1,
  };
}

function setupFakeBrowserEnv(hash = "#/env-local/thread-1") {
  const body = new FakeElement("body");
  const head = new FakeElement("head");
  const documentElement = new FakeElement("html");
  const composer = new FakeElement("div");
  composer.setAttribute("data-chat-composer-main-surface", "true");
  body.appendChild(composer);

  const g = globalThis as Record<string, unknown>;
  const fakeWindow: Record<string, unknown> = {
    location: { hash, pathname: "/", protocol: "t3code:", host: "app" },
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => {},
    removeEventListener: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    matchMedia: () => ({ matches: false }),
  };
  const fakeDocument = {
    body,
    head,
    documentElement,
    readyState: "complete",
    createElement: (tag: string) => new FakeElement(tag),
    querySelector: (selector: string) => {
      if (selector.includes("data-chat-composer-main-surface")) return composer;
      return body.querySelector(selector);
    },
    querySelectorAll: () => [],
    addEventListener: () => {},
  };

  g["window"] = fakeWindow;
  g["document"] = fakeDocument;
  g["history"] = { pushState: () => {}, replaceState: () => {} };

  return {
    body,
    head,
    documentElement,
    fakeWindow,
    cleanup: () => {
      const teardown = fakeWindow["__contexthudTeardown"] as (() => void) | undefined;
      teardown?.();
      delete g["window"];
      delete g["document"];
      delete g["history"];
      delete g["ResizeObserver"];
      delete g["MutationObserver"];
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

describe("Overlay hot-reload boot preservation & GitHub CTA", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    vi.useRealTimers();
    resetRemoteTelemetryStoreForTests();
    for (const fn of cleanups.splice(0)) fn();
  });

  it("keeps restored Settings open across hot-reload boot ordering and plays StatusMark celebration", async () => {
    vi.useFakeTimers();
    const env = setupFakeBrowserEnv("#/env-local/thread-1");
    cleanups.push(env.cleanup);

    env.fakeWindow["__contexthudReloadState"] = { popoverMode: "settings", fromHotReload: true };

    const settingsDef = createDeferred<OverlaySettings>();
    const updateDef = createDeferred<UpdateStatus>();
    const subscribeDef = createDeferred<ThreadSnapshot | null>();
    let onUpdateCb: ((status: UpdateStatus) => void) | null = null;

    const bridge: ContextHudBridge = {
      version: CONTEXTHUD_VERSION,
      getSnapshot: async () => null,
      listRecent: async () => [],
      subscribe: () => subscribeDef.promise,
      unsubscribe: async () => {},
      getSettings: () => settingsDef.promise,
      setSettings: async (patch) => ({ ...DEFAULT_OVERLAY_SETTINGS, ...patch }),
      onSnapshotUpdate: (_cb: (event: SnapshotUpdateEvent) => void) => () => {},
      getUpdateStatus: () => updateDef.promise,
      checkForUpdates: async () => ({
        phase: "up_to_date",
        currentVersion: CONTEXTHUD_VERSION,
        latestVersion: CONTEXTHUD_VERSION,
        releaseUrl: null,
        notes: null,
        checkedAt: Date.now(),
        error: null,
        minShimVersion: 1,
      }),
      onUpdateStatus: (cb) => {
        onUpdateCb = cb;
        return () => {
          onUpdateCb = null;
        };
      },
    };

    mountOverlay(bridge);

    // Resolve update status and settings BEFORE subscribe() resolves with telemetry.
    updateDef.resolve({
      phase: "updated",
      currentVersion: CONTEXTHUD_VERSION,
      latestVersion: CONTEXTHUD_VERSION,
      releaseUrl: `https://github.com/Fireyize/ContextHUD/releases/tag/v${CONTEXTHUD_VERSION}`,
      notes: "Hot reload fix",
      checkedAt: Date.now(),
      error: null,
      minShimVersion: 1,
      hotReloadToken: `${CONTEXTHUD_VERSION}-123`,
    });
    settingsDef.resolve(DEFAULT_OVERLAY_SETTINGS);
    await flushMicrotasks();

    // Now telemetry arrives: Settings renders open and scrolls to bottom Updates card with celebration.
    subscribeDef.resolve(makeTelemetrySnapshot("thread-1"));
    await flushMicrotasks();

    const host = env.body.children.find((c) => c.id === "contexthud-overlay-host");
    expect(host?.style.display).toBe("");
    const shadow = host?.shadowRoot;
    const settingsPop = shadow?.querySelector('[data-settings-popover="true"]');
    expect(settingsPop).not.toBeNull();
    expect(settingsPop?.querySelector(".pop-title")?.textContent).toBe("Settings");

    const bottomSlot = settingsPop?.querySelector('[data-update-slot="bottom"]');
    expect(bottomSlot?.childElementCount).toBeGreaterThan(0);
    expect(bottomSlot?.textContent).toContain(`Updated to v${CONTEXTHUD_VERSION}`);
    const popBody = settingsPop?.querySelector(".pop-body");
    expect(popBody?.scrollTop).toBe(200);

    // Celebration starts in "running" and transitions to "done" after 260ms.
    const mark = settingsPop?.querySelector(".status-mark");
    expect(mark?.getAttribute("data-status")).toBe("running");

    vi.advanceTimersByTime(270);
    expect(mark?.getAttribute("data-status")).toBe("done");
    expect(onUpdateCb).not.toBeNull();
  });

  it("keeps Updates fixed at bottom, offers top scroll pill, supports custom cap input, and renders specular GitHub CTA", async () => {
    const env = setupFakeBrowserEnv("#/env-local/thread-1");
    cleanups.push(env.cleanup);

    env.fakeWindow["__contexthudReloadState"] = { popoverMode: "settings", fromHotReload: false };

    let onUpdateCb: ((status: UpdateStatus) => void) | null = null;
    const savedPatches: Array<Partial<OverlaySettings>> = [];
    const bridge: ContextHudBridge = {
      version: CONTEXTHUD_VERSION,
      getSnapshot: async () => null,
      listRecent: async () => [],
      subscribe: async () => makeTelemetrySnapshot("thread-1"),
      unsubscribe: async () => {},
      getSettings: async () => DEFAULT_OVERLAY_SETTINGS,
      setSettings: async (patch) => {
        savedPatches.push(patch);
        return { ...DEFAULT_OVERLAY_SETTINGS, ...patch };
      },
      onSnapshotUpdate: () => () => {},
      getUpdateStatus: async () => ({
        phase: "idle",
        currentVersion: CONTEXTHUD_VERSION,
        latestVersion: null,
        releaseUrl: null,
        notes: null,
        checkedAt: null,
        error: null,
        minShimVersion: 1,
      }),
      checkForUpdates: async () => ({
        phase: "available",
        currentVersion: CONTEXTHUD_VERSION,
        latestVersion: "0.1.4",
        releaseUrl: "https://github.com/Fireyize/ContextHUD/releases/tag/v0.1.4",
        notes: null,
        checkedAt: Date.now(),
        error: null,
        minShimVersion: 1,
      }),
      onUpdateStatus: (cb) => {
        onUpdateCb = cb;
        return () => {};
      },
    };

    mountOverlay(bridge);
    await flushMicrotasks();

    const host = env.body.children.find((c) => c.id === "contexthud-overlay-host");
    const shadow = host?.shadowRoot;
    const root = shadow?.querySelector(".root");
    const popBody = shadow?.querySelector(".pop-body");
    expect(popBody).not.toBeNull();

    // User scrolled down to the bottom of Settings to click Check: Updates stays in place (scrollTop preserved).
    popBody!.scrollTop = 180;
    onUpdateCb?.({
      phase: "available",
      currentVersion: CONTEXTHUD_VERSION,
      latestVersion: "0.1.4",
      releaseUrl: "https://github.com/Fireyize/ContextHUD/releases/tag/v0.1.4",
      notes: null,
      checkedAt: Date.now(),
      error: null,
      minShimVersion: 1,
    });

    const bottomSlot = shadow?.querySelector('[data-update-slot="bottom"]');
    expect(bottomSlot?.childElementCount).toBeGreaterThan(0);
    expect(bottomSlot?.textContent).toContain("Update to v0.1.4");
    expect(popBody!.scrollTop).toBe(180);

    // Top scroll pill lands on [data-update-section] (keeping Updates + Star visible above Manage).
    const jumpPill = shadow?.querySelector('[data-action="scroll-to-updates"]');
    const updateSection = shadow?.querySelector('[data-update-section="true"]');
    expect(jumpPill).not.toBeNull();
    expect(updateSection).not.toBeNull();
    updateSection!.offsetTop = 148;
    popBody!.scrollTop = 0;
    root?.dispatchEvent("click", { target: jumpPill });
    expect(popBody!.scrollTop).toBe(140);

    // Settings footer places Updates -> Star on GitHub -> Manage in that exact order.
    const bodyChildren = popBody!.children;
    const updateSlotIdx = bodyChildren.findIndex((c) => c.getAttribute("data-update-slot") === "bottom");
    const githubIdx = bodyChildren.findIndex((c) => c.getAttribute("data-github-cta") === "true");
    const manageSlotIdx = bodyChildren.findIndex((c) => c.getAttribute("data-manage-slot") === "true");
    expect(updateSlotIdx).toBeGreaterThan(-1);
    expect(githubIdx).toBeGreaterThan(updateSlotIdx);
    expect(manageSlotIdx).toBeGreaterThan(githubIdx);

    // Custom cap input parses shorthand, validates invalid inputs, and persists settings.
    const capInput = shadow?.querySelector("[data-custom-cap-input]");
    const capApply = shadow?.querySelector('[data-action="apply-custom-cap"]');
    const capError = shadow?.querySelector("[data-custom-cap-error]");
    expect(capInput).not.toBeNull();
    expect(capApply).not.toBeNull();

    capInput!.value = "500";
    root?.dispatchEvent("click", { target: capApply });
    expect(capInput?.getAttribute("data-invalid")).toBe("true");
    expect(capError?.hasAttribute("hidden")).toBe(false);
    expect(savedPatches.length).toBe(0);

    capInput!.value = "180k";
    root?.dispatchEvent("click", { target: capApply });
    expect(capInput?.getAttribute("data-invalid")).toBeNull();
    expect(capInput?.getAttribute("data-active")).toBe("true");
    expect(capError?.hasAttribute("hidden")).toBe(true);
    expect(savedPatches).toEqual([{ customAutoCompactTokens: 180_000 }]);

    // GitHub CTA has specular canvas, Lucide star icon, clean grounded copy, and zero em dashes.
    const githubCta = shadow?.querySelector('[data-github-cta="true"]');
    expect(githubCta).not.toBeNull();
    expect(githubCta?.querySelector(".github-btn-canvas")).not.toBeNull();
    expect(githubCta?.querySelector(".github-btn-star svg")).not.toBeNull();
    expect(githubCta?.textContent).toContain("Star ContextHUD on GitHub");
    expect(githubCta?.textContent).toContain("Free and open source, built solo 😊");
    expect(githubCta?.textContent).not.toContain("—");
  });

  it("celebrates hot-reload even when subscribe() resolves before getUpdateStatus()", async () => {
    vi.useFakeTimers();
    const env = setupFakeBrowserEnv("#/env-local/thread-1");
    cleanups.push(env.cleanup);

    env.fakeWindow["__contexthudReloadState"] = { popoverMode: "settings", fromHotReload: true };

    const updateDef = createDeferred<UpdateStatus>();
    const bridge: ContextHudBridge = {
      version: CONTEXTHUD_VERSION,
      getSnapshot: async () => null,
      listRecent: async () => [],
      subscribe: async () => makeTelemetrySnapshot("thread-1"),
      unsubscribe: async () => {},
      getSettings: async () => DEFAULT_OVERLAY_SETTINGS,
      setSettings: async (patch) => ({ ...DEFAULT_OVERLAY_SETTINGS, ...patch }),
      onSnapshotUpdate: () => () => {},
      getUpdateStatus: () => updateDef.promise,
      checkForUpdates: async () => ({
        phase: "up_to_date",
        currentVersion: CONTEXTHUD_VERSION,
        latestVersion: CONTEXTHUD_VERSION,
        releaseUrl: null,
        notes: null,
        checkedAt: Date.now(),
        error: null,
        minShimVersion: 1,
      }),
    };

    mountOverlay(bridge);
    await flushMicrotasks();

    const host = env.body.children.find((c) => c.id === "contexthud-overlay-host");
    const shadow = host?.shadowRoot;
    const popBody = shadow?.querySelector(".pop-body");
    expect(popBody).not.toBeNull();
    popBody!.scrollTop = 0;

    // Now getUpdateStatus resolves with phase "updated" after Settings is already mounted.
    updateDef.resolve({
      phase: "updated",
      currentVersion: CONTEXTHUD_VERSION,
      latestVersion: CONTEXTHUD_VERSION,
      releaseUrl: `https://github.com/Fireyize/ContextHUD/releases/tag/v${CONTEXTHUD_VERSION}`,
      notes: null,
      checkedAt: Date.now(),
      error: null,
      minShimVersion: 1,
      hotReloadToken: `${CONTEXTHUD_VERSION}-456`,
    });
    await flushMicrotasks();

    const bottomSlot = shadow?.querySelector('[data-update-slot="bottom"]');
    expect(bottomSlot?.childElementCount).toBeGreaterThan(0);
    expect(bottomSlot?.textContent).toContain(`Updated to v${CONTEXTHUD_VERSION}`);
    expect(popBody!.scrollTop).toBe(200);

    const mark = shadow?.querySelector(".status-mark");
    expect(mark?.getAttribute("data-status")).toBe("running");

    vi.advanceTimersByTime(270);
    expect(mark?.getAttribute("data-status")).toBe("done");
  });

  it("orders corner buttons spatially and supports Hide/Restore and confirmed Uninstall in Settings", async () => {
    const env = setupFakeBrowserEnv("#/env-local/thread-1");
    cleanups.push(env.cleanup);

    env.fakeWindow["__contexthudReloadState"] = { popoverMode: "settings", fromHotReload: false };

    let currentSettings: OverlaySettings = { ...DEFAULT_OVERLAY_SETTINGS };
    const uninstallCalls: number[] = [];
    const bridge: ContextHudBridge = {
      version: CONTEXTHUD_VERSION,
      getSnapshot: async () => null,
      listRecent: async () => [],
      subscribe: async () => makeTelemetrySnapshot("thread-1"),
      unsubscribe: async () => {},
      getSettings: async () => currentSettings,
      setSettings: async (patch) => {
        currentSettings = { ...currentSettings, ...patch };
        return currentSettings;
      },
      onSnapshotUpdate: () => () => {},
      uninstall: async () => {
        uninstallCalls.push(1);
        return {
          ok: true,
          action: "deferred",
          message: "Restarting T3 Code to finish uninstall…",
        };
      },
    };

    mountOverlay(bridge);
    await flushMicrotasks();

    const host = env.body.children.find((c) => c.id === "contexthud-overlay-host");
    const shadow = host?.shadowRoot;
    const root = shadow?.querySelector(".root");
    const settingsPop = shadow?.querySelector('[data-settings-popover="true"]');
    expect(settingsPop).not.toBeNull();

    // 2x2 corner grid follows spatial order: Top left, Top right, Bottom left, Bottom right.
    const cornerButtons = settingsPop!
      .querySelectorAll('[data-action="set-corner"]')
      .map((btn) => btn.getAttribute("data-value"));
    expect(cornerButtons).toEqual([
      "composer-top",
      "top-left",
      "top-right",
      "bottom-left",
      "bottom-right",
    ]);

    // Uninstall prompts inline confirmation before calling bridge.uninstall() and scrolls Manage into view.
    const popBody = settingsPop!.querySelector(".pop-body");
    popBody!.scrollTop = 0;
    const uninstallBtn = settingsPop!.querySelector('[data-action="prompt-uninstall"]');
    expect(uninstallBtn).not.toBeNull();
    root?.dispatchEvent("click", { target: uninstallBtn });
    expect(uninstallCalls.length).toBe(0);
    const confirmBox = shadow?.querySelector('[data-uninstall-confirm="true"]');
    expect(confirmBox).not.toBeNull();
    expect(popBody!.scrollTop).toBe(200);

    // Cancel returns cleanly without uninstalling.
    const cancelBtn = shadow?.querySelector('[data-action="cancel-uninstall"]');
    root?.dispatchEvent("click", { target: cancelBtn });
    expect(shadow?.querySelector('[data-uninstall-confirm="true"]')).toBeNull();
    expect(uninstallCalls.length).toBe(0);

    // Hide shrinks the HUD to the unobtrusive corner restore chip and closes Settings.
    const hideBtn = shadow?.querySelector('[data-action="hide-hud"]');
    expect(hideBtn).not.toBeNull();
    root?.dispatchEvent("click", { target: hideBtn });
    await flushMicrotasks();
    expect(currentSettings.hidden).toBe(true);
    expect(shadow?.querySelector('[data-settings-popover="true"]')).toBeNull();
    const restoreChip = shadow?.querySelector('[data-action="show-hud"]');
    expect(restoreChip).not.toBeNull();

    // Clicking the restore chip brings back the full bar.
    root?.dispatchEvent("click", { target: restoreChip });
    await flushMicrotasks();
    expect(currentSettings.hidden).toBe(false);
    expect(shadow?.querySelector('[data-action="show-hud"]')).toBeNull();
    expect(shadow?.querySelector(".bar-dock")).not.toBeNull();

    // Re-open Settings and confirm Uninstall.
    const settingsTrigger = shadow?.querySelector('[data-action="toggle-settings"]');
    root?.dispatchEvent("click", { target: settingsTrigger });
    const promptBtn2 = shadow?.querySelector('[data-action="prompt-uninstall"]');
    root?.dispatchEvent("click", { target: promptBtn2 });
    const confirmBtn = shadow?.querySelector('[data-action="confirm-uninstall"]');
    expect(confirmBtn).not.toBeNull();
    root?.dispatchEvent("click", { target: confirmBtn });
    await flushMicrotasks();
    expect(uninstallCalls.length).toBe(1);
    expect(shadow?.querySelector(".uninstall-status")?.textContent).toContain(
      "Restarting T3 Code to finish uninstall",
    );
  });

  it("prevents top-of-screen flash on chat open, clears stale snapshots on switch, and gates corner pill on mounted composer", async () => {
    const env = setupFakeBrowserEnv("#/");
    cleanups.push(env.cleanup);

    let rafId = 0;
    const rafQueue = new Map<number, FrameRequestCallback>();
    const flushRaf = (): void => {
      const pending = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of pending) cb(performance.now());
    };
    const windowListeners = new Map<string, Array<() => void>>();
    env.fakeWindow["requestAnimationFrame"] = (cb: FrameRequestCallback) => {
      const id = ++rafId;
      rafQueue.set(id, cb);
      return id;
    };
    env.fakeWindow["cancelAnimationFrame"] = (id: number) => {
      rafQueue.delete(id);
    };
    env.fakeWindow["addEventListener"] = (type: string, cb: () => void) => {
      const list = windowListeners.get(type) ?? [];
      list.push(cb);
      windowListeners.set(type, list);
    };

    const composer = env.body.querySelector('[data-chat-composer-main-surface="true"]')!;
    let composerRect = { left: 100, top: 48, right: 780, bottom: 148, width: 680, height: 100 };
    composer.getBoundingClientRect = () =>
      ({ ...composerRect, x: composerRect.left, y: composerRect.top, toJSON: () => ({}) }) as DOMRect;
    // Start with no composer mounted (starting menu).
    composer.remove();

    let currentSettings: OverlaySettings = { ...DEFAULT_OVERLAY_SETTINGS, corner: "composer-top" };
    const thread2Def = createDeferred<ThreadSnapshot | null>();
    const bridge: ContextHudBridge = {
      version: CONTEXTHUD_VERSION,
      getSnapshot: async () => null,
      listRecent: async () => [],
      subscribe: async (id) => {
        if (id === "thread-2") return thread2Def.promise;
        return makeTelemetrySnapshot(id);
      },
      unsubscribe: async () => {},
      getSettings: async () => currentSettings,
      setSettings: async (patch) => {
        currentSettings = { ...currentSettings, ...patch };
        return currentSettings;
      },
      onSnapshotUpdate: () => () => {},
    };

    mountOverlay(bridge);
    await flushMicrotasks();

    const host = env.body.children.find((c) => c.id === "contexthud-overlay-host")!;
    expect(host.style.display).toBe("none");

    // Navigate from starting menu to thread-1 while composer transiently sits at top of screen.
    (env.fakeWindow["location"] as { hash: string }).hash = "#/env-local/thread-1";
    env.body.appendChild(composer);
    for (const fn of windowListeners.get("hashchange") ?? []) fn();
    await flushMicrotasks();

    // Even with snapshot loaded, bar stays hidden while composer is transiently at top.
    expect(host.style.display).toBe("none");
    flushRaf();
    expect(host.style.display).toBe("none");

    // Timeline finishes rendering and pushes composer to bottom; 2 stable frames reveal bar cleanly.
    composerRect = { left: 100, top: 660, right: 780, bottom: 760, width: 680, height: 100 };
    flushRaf();
    expect(host.style.display).toBe("none");
    flushRaf();
    expect(host.style.display).toBe("");
    expect(host.style.bottom).toBe("148px");

    // Switching to thread-2 immediately clears stale thread-1 telemetry while thread-2 loads.
    (env.fakeWindow["location"] as { hash: string }).hash = "#/env-local/thread-2";
    for (const fn of windowListeners.get("hashchange") ?? []) fn();
    expect(host.style.display).toBe("none");
    expect(host.shadowRoot?.querySelector(".bar-dock")).toBeNull();

    // Even if composer is already settled, thread-2 does not show stale thread-1 data before resolving.
    flushRaf();
    flushRaf();
    expect(host.style.display).toBe("none");

    // In corner pill mode, unmounting the composer keeps the pill hidden (no starting-menu bleed).
    currentSettings = { ...DEFAULT_OVERLAY_SETTINGS, corner: "bottom-right" };
    thread2Def.resolve(makeTelemetrySnapshot("thread-2"));
    await flushMicrotasks();
    expect(host.style.display).toBe("");

    composer.remove();
    (env.fakeWindow["location"] as { hash: string }).hash = "#/env-local/thread-3";
    for (const fn of windowListeners.get("hashchange") ?? []) fn();
    await flushMicrotasks();
    flushRaf();
    flushRaf();
    expect(host.style.display).toBe("none");
  });

  it("shrinks the bottom corner pill step by step when it collides with the composer, and lifts only as a last resort", async () => {
    const env = setupFakeBrowserEnv();
    cleanups.push(env.cleanup);

    const rafQueue: FrameRequestCallback[] = [];
    env.fakeWindow["requestAnimationFrame"] = (cb: FrameRequestCallback) => rafQueue.push(cb);
    const flushRaf = (): void => {
      for (const cb of rafQueue.splice(0)) cb(performance.now());
    };
    const windowListeners = new Map<string, Array<() => void>>();
    env.fakeWindow["addEventListener"] = (type: string, cb: () => void) => {
      const list = windowListeners.get(type) ?? [];
      list.push(cb);
      windowListeners.set(type, list);
    };
    const resize = (): void => {
      for (const fn of windowListeners.get("resize") ?? []) fn();
      flushRaf();
    };

    const rect = (left: number, top: number, right: number, bottom: number): DOMRect =>
      ({ left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
    const composer = env.body.querySelector('[data-chat-composer-main-surface="true"]')!;
    composer.getBoundingClientRect = () => rect(100, 660, 780, 760);

    const settings: OverlaySettings = { ...DEFAULT_OVERLAY_SETTINGS, corner: "bottom-right" };
    const bridge: ContextHudBridge = {
      version: CONTEXTHUD_VERSION,
      getSnapshot: async () => null,
      listRecent: async () => [],
      subscribe: async (id) => makeTelemetrySnapshot(id),
      unsubscribe: async () => {},
      getSettings: async () => settings,
      setSettings: async () => settings,
      onSnapshotUpdate: () => () => {},
    };

    mountOverlay(bridge);
    await flushMicrotasks();
    flushRaf();
    flushRaf();

    const host = env.body.children.find((c) => c.id === "contexthud-overlay-host")!;
    const barSlot = host.shadowRoot!.querySelector(".root")!.children[1]!;
    expect(host.getAttribute("data-corner")).toBe("bottom-right");
    expect(host.style.display).toBe("");

    // Pill width per shrink step (0: full, 1: no "Cache" word, 2: no cache %, 3: no token count).
    let leftBySqueeze = [600, 700, 800, 850];
    barSlot.getBoundingClientRect = () => {
      const left = leftBySqueeze[Number(host.getAttribute("data-squeeze") ?? "0")]!;
      return rect(left, 756, 1266, 786);
    };

    // Composer right edge is 780 (+8 gap): the pill fits once its left edge passes 788, at step 2.
    resize();
    expect(host.getAttribute("data-squeeze")).toBe("2");
    expect(host.style.bottom).toBe("");

    // A wide-open corner keeps the full pill.
    leftBySqueeze = [900, 950, 1000, 1050];
    resize();
    expect(host.getAttribute("data-squeeze")).toBe("0");
    expect(host.style.bottom).toBe("");

    // Even the smallest pill collides: it lifts above the composer (800 - 660 + 8 = 148px).
    leftBySqueeze = [300, 400, 500, 600];
    resize();
    expect(host.getAttribute("data-squeeze")).toBe("3");
    expect(host.style.bottom).toBe("148px");

    // Room again: back in the corner with the full pill.
    leftBySqueeze = [900, 950, 1000, 1050];
    resize();
    expect(host.getAttribute("data-squeeze")).toBe("0");
    expect(host.style.bottom).toBe("");
  });

  it("keeps the composer bar above the composer after a thread switch (corner fit never resets its offset)", async () => {
    const env = setupFakeBrowserEnv("#/env-local/thread-1");
    cleanups.push(env.cleanup);

    const g = globalThis as Record<string, unknown>;
    const roCallbacks: Array<() => void> = [];
    class FakeResizeObserver {
      constructor(cb: () => void) {
        roCallbacks.push(cb);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    g["ResizeObserver"] = FakeResizeObserver;

    const rafQueue: FrameRequestCallback[] = [];
    env.fakeWindow["requestAnimationFrame"] = (cb: FrameRequestCallback) => rafQueue.push(cb);
    const flushRaf = (): void => {
      for (const cb of rafQueue.splice(0)) cb(performance.now());
    };
    const windowListeners = new Map<string, Array<() => void>>();
    env.fakeWindow["addEventListener"] = (type: string, cb: () => void) => {
      const list = windowListeners.get(type) ?? [];
      list.push(cb);
      windowListeners.set(type, list);
    };

    const composer = env.body.querySelector('[data-chat-composer-main-surface="true"]')!;
    composer.getBoundingClientRect = () =>
      ({ left: 100, top: 660, right: 780, bottom: 760, width: 680, height: 100, x: 100, y: 660, toJSON: () => ({}) }) as DOMRect;

    const settings: OverlaySettings = { ...DEFAULT_OVERLAY_SETTINGS, corner: "composer-bar" };
    const bridge: ContextHudBridge = {
      version: CONTEXTHUD_VERSION,
      getSnapshot: async () => null,
      listRecent: async () => [],
      subscribe: async (id) => makeTelemetrySnapshot(id),
      unsubscribe: async () => {},
      getSettings: async () => settings,
      setSettings: async () => settings,
      onSnapshotUpdate: () => () => {},
    };

    mountOverlay(bridge);
    await flushMicrotasks();
    flushRaf();
    flushRaf();

    const host = env.body.children.find((c) => c.id === "contexthud-overlay-host")!;
    expect(host.style.display).toBe("");
    expect(host.style.bottom).toBe("148px");

    // Switch threads; the bar's resize observer fires while the bar is momentarily unanchored.
    (env.fakeWindow["location"] as { hash: string }).hash = "#/env-local/thread-2";
    for (const fn of windowListeners.get("hashchange") ?? []) fn();
    for (const cb of roCallbacks) cb();
    await flushMicrotasks();
    flushRaf();
    flushRaf();
    for (const cb of roCallbacks) cb();
    flushRaf();

    expect(host.style.display).toBe("");
    expect(host.style.bottom).toBe("148px");
  });

  it("renders remote/linked thread telemetry from passive WebSocket frames when local SQLite returns null", async () => {
    const env = setupFakeBrowserEnv("#/linked/env-local/env-pi/thread-remote");
    cleanups.push(env.cleanup);

    let activeSocket: { emitMessage: (data: unknown) => void } | null = null;
    class FakeWebSocket {
      private readonly listeners = new Map<string, Array<(evt: { data: unknown }) => void>>();
      constructor(_url: string) {
        activeSocket = this;
      }
      addEventListener(type: string, fn: (evt: { data: unknown }) => void): void {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      emitMessage(data: unknown): void {
        for (const fn of this.listeners.get("message") ?? []) fn({ data });
      }
    }
    env.fakeWindow["WebSocket"] = FakeWebSocket;

    const bridge: ContextHudBridge = {
      version: CONTEXTHUD_VERSION,
      getSnapshot: async () => null,
      listRecent: async () => [],
      subscribe: async () => null, // Remote thread does not exist in local SQLite.
      unsubscribe: async () => {},
      getSettings: async () => DEFAULT_OVERLAY_SETTINGS,
      setSettings: async (patch) => ({ ...DEFAULT_OVERLAY_SETTINGS, ...patch }),
      onSnapshotUpdate: () => () => {},
    };

    mountOverlay(bridge);
    await flushMicrotasks();

    const host = env.body.children.find((c) => c.id === "contexthud-overlay-host")!;
    expect(host.style.display).toBe("none");

    // T3 opens its remote environment WebSocket through the passively observed constructor.
    const WsCtor = env.fakeWindow["WebSocket"] as new (url: string) => FakeWebSocket;
    new WsCtor("ws://pi.local:3773/ws");
    expect(activeSocket).not.toBeNull();

    activeSocket!.emitMessage(
      JSON.stringify({
        _tag: "Chunk",
        requestId: 3,
        values: [
          {
            kind: "snapshot",
            projection: {
              thread: {
                id: "thread-remote",
                title: "Pi Agent",
                providerInstanceId: "claudeAgent",
                activeProviderThreadId: "pt-r1",
              },
              providerThreads: [
                {
                  id: "pt-r1",
                  driver: "claudeAgent",
                  appThreadId: "thread-remote",
                  status: "active",
                  contextUsage: { usedTokens: 60_000, maxTokens: 200_000 },
                },
              ],
              providerTurns: [
                {
                  id: "turn-r1",
                  providerThreadId: "pt-r1",
                  ordinal: 1,
                  status: "completed",
                  turnTokenUsage: {
                    usageScope: "main_agent",
                    usageStatus: "complete",
                    inputTokens: 60_000,
                    cachedInputTokens: 50_000,
                    outputTokens: 2_000,
                    models: ["claude-sonnet-4-6"],
                  },
                },
              ],
              subagents: [],
              runs: [],
              messages: [],
            },
          },
        ],
      }),
    );

    expect(host.style.display).toBe("");
    expect(host.shadowRoot?.querySelector("[data-lead-pct]")?.textContent).toBe("30%");

    // Live delta updates the remote HUD bar immediately.
    activeSocket!.emitMessage(
      JSON.stringify({
        _tag: "Chunk",
        requestId: 3,
        values: [
          {
            kind: "event",
            sequence: 2,
            event: {
              type: "provider-thread.updated",
              threadId: "thread-remote",
              occurredAt: "2026-12-03T12:30:00Z",
              payload: {
                id: "pt-r1",
                driver: "claudeAgent",
                appThreadId: "thread-remote",
                status: "active",
                contextUsage: { usedTokens: 100_000, maxTokens: 200_000 },
              },
            },
          },
        ],
      }),
    );

    expect(host.shadowRoot?.querySelector("[data-lead-bar]")?.style.width).toBe("50%");
    expect((host.shadowRoot?.querySelector(".ctx-hit-area") as unknown as { title?: string })?.title).toContain(
      "100k / 200k",
    );
  });

  it("sets dynamic composer clearance from live bar height, clears on hide/corner/teardown, skips draft overlays, and causes no feedback loop", async () => {
    const env = setupFakeBrowserEnv("#/env-local/thread-1");
    cleanups.push(env.cleanup);

    const g = globalThis as Record<string, unknown>;
    const roInstances: Array<{
      cb: () => void;
      observed: Set<FakeElement>;
    }> = [];
    class FakeResizeObserver {
      readonly observed = new Set<FakeElement>();
      constructor(private readonly cb: () => void) {
        roInstances.push({ cb, observed: this.observed });
      }
      observe(el: FakeElement): void {
        this.observed.add(el);
      }
      unobserve(el: FakeElement): void {
        this.observed.delete(el);
      }
      disconnect(): void {
        this.observed.clear();
      }
    }
    g["ResizeObserver"] = FakeResizeObserver;

    const rafCallbacks: FrameRequestCallback[] = [];
    env.fakeWindow["requestAnimationFrame"] = (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    };
    const flushRaf = (): void => {
      const pending = rafCallbacks.splice(0);
      for (const cb of pending) cb(performance.now());
    };
    const windowListeners = new Map<string, Array<() => void>>();
    env.fakeWindow["addEventListener"] = (type: string, cb: () => void) => {
      const list = windowListeners.get(type) ?? [];
      list.push(cb);
      windowListeners.set(type, list);
    };

    // Build realistic T3 composer overlay -> stack -> main surface DOM hierarchy.
    const composer = env.body.querySelector('[data-chat-composer-main-surface="true"]')!;
    composer.remove();
    const overlay = new FakeElement("div");
    overlay.setAttribute("data-chat-composer-overlay", "true");
    overlay.className = "pointer-events-none absolute inset-x-0 bottom-0 z-20 pt-1.5 sm:pt-2";
    const stack = new FakeElement("div");
    stack.setAttribute("data-chat-composer-stack", "true");
    stack.appendChild(composer);
    overlay.appendChild(stack);
    env.body.appendChild(overlay);

    const makeRect = (top: number, bottom: number, left = 100, right = 780): DOMRect =>
      ({
        left,
        top,
        right,
        bottom,
        width: right - left,
        height: bottom - top,
        x: left,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;

    // Main composer and stack sit fixed at the bottom (660..780); overlay's outer top rises with padding-top.
    composer.getBoundingClientRect = () => makeRect(660, 780);
    stack.getBoundingClientRect = () => makeRect(660, 780);
    overlay.getBoundingClientRect = () => {
      const clearanceStr = env.documentElement.style.getPropertyValue("--contexthud-composer-clearance");
      const clearancePx = Number.parseFloat(clearanceStr) || 8;
      const top = overlay.getAttribute("data-contexthud-clearance") === "true" ? 660 - clearancePx : 652;
      return makeRect(top, 800, 0, 1280);
    };

    let currentSettings: OverlaySettings = { ...DEFAULT_OVERLAY_SETTINGS, corner: "composer-top" };
    const bridge: ContextHudBridge = {
      version: CONTEXTHUD_VERSION,
      getSnapshot: async () => null,
      listRecent: async () => [],
      subscribe: async () => makeTelemetrySnapshot("thread-1"),
      unsubscribe: async () => {},
      getSettings: async () => currentSettings,
      setSettings: async (patch) => {
        currentSettings = { ...currentSettings, ...patch };
        return currentSettings;
      },
      onSnapshotUpdate: () => () => {},
    };

    mountOverlay(bridge);
    await flushMicrotasks();

    const host = env.body.children.find((c) => c.id === "contexthud-overlay-host")!;
    const shadow = host.shadowRoot!;
    const root = shadow.querySelector(".root")!;
    const barSlot = root.children[1]!;

    // Simulate single-row bar height = 38px -> clearance = 38 + 16 = 54px.
    let measuredBarHeight = 38;
    barSlot.getBoundingClientRect = () => makeRect(600, 600 + measuredBarHeight);
    const barRo = roInstances.find((ro) => ro.observed.has(barSlot));
    expect(barRo).toBeDefined();
    barRo!.cb();

    const styleTag = env.head.querySelector('style[data-contexthud-clearance-style="true"]');
    expect(styleTag).not.toBeNull();
    expect(styleTag?.textContent).toContain("--contexthud-composer-clearance");
    expect(overlay.getAttribute("data-contexthud-clearance")).toBe("true");
    expect(env.documentElement.style.getPropertyValue("--contexthud-composer-clearance")).toBe("54px");
    expect(host.style.bottom).toBe("148px");

    // Feedback-loop check: overlay top expanded upward by 54px (606px), yet re-running anchor checks
    // keeps host.style.bottom anchored to inner composer/stack (148px) and clearance stable at 54px.
    expect(overlay.getBoundingClientRect().top).toBe(606);
    for (const fn of windowListeners.get("resize") ?? []) fn();
    flushRaf();
    expect(host.style.bottom).toBe("148px");
    expect(env.documentElement.style.getPropertyValue("--contexthud-composer-clearance")).toBe("54px");

    // Switching to 2-row cache bar (64px) updates clearance dynamically to 80px.
    measuredBarHeight = 64;
    barRo!.cb();
    expect(env.documentElement.style.getPropertyValue("--contexthud-composer-clearance")).toBe("80px");
    expect(host.style.bottom).toBe("148px");

    // Full-screen centered draft overlay (inset-0) must NOT get clearance.
    const draftOverlay = new FakeElement("div");
    draftOverlay.className = "pointer-events-none absolute inset-0 flex items-center";
    draftOverlay.getBoundingClientRect = () => makeRect(0, 800, 0, 1280);
    expect(isBottomDockedComposerOverlay(draftOverlay as unknown as HTMLElement)).toBe(false);
    expect(isBottomDockedComposerOverlay(overlay as unknown as HTMLElement)).toBe(true);

    // Hiding the HUD clears the attribute and resets clearance to 0px.
    root.dispatchEvent("click", { target: shadow.querySelector('[data-action="toggle-settings"]') });
    root.dispatchEvent("click", { target: shadow.querySelector('[data-action="hide-hud"]') });
    await flushMicrotasks();
    expect(overlay.getAttribute("data-contexthud-clearance")).toBeNull();
    expect(env.documentElement.style.getPropertyValue("--contexthud-composer-clearance")).toBe("0px");

    // Restoring HUD re-applies clearance.
    root.dispatchEvent("click", { target: shadow.querySelector('[data-action="show-hud"]') });
    await flushMicrotasks();
    expect(overlay.getAttribute("data-contexthud-clearance")).toBe("true");
    expect(env.documentElement.style.getPropertyValue("--contexthud-composer-clearance")).toBe("80px");

    // Switching to corner-pill mode clears the attribute and resets clearance to 0px.
    root.dispatchEvent("click", { target: shadow.querySelector('[data-action="toggle-settings"]') });
    root.dispatchEvent("click", { target: shadow.querySelector('[data-action="set-corner"][data-value="bottom-right"]') });
    await flushMicrotasks();
    expect(overlay.getAttribute("data-contexthud-clearance")).toBeNull();
    expect(env.documentElement.style.getPropertyValue("--contexthud-composer-clearance")).toBe("0px");

    // Teardown removes the injected <style> element cleanly.
    const teardown = env.fakeWindow["__contexthudTeardown"] as () => void;
    teardown();
    expect(env.head.querySelector('style[data-contexthud-clearance-style="true"]')).toBeNull();
  });

  it("anchors HUD bar above attached composer banners and shifts back down when banners disappear", async () => {
    const env = setupFakeBrowserEnv("#/env-local/thread-1");
    cleanups.push(env.cleanup);

    const g = globalThis as Record<string, unknown>;
    let mutationCb: (() => void) | null = null;
    class FakeMutationObserver {
      constructor(cb: () => void) {
        mutationCb = cb;
      }
      observe(): void {}
      disconnect(): void {}
    }
    g["MutationObserver"] = FakeMutationObserver;

    const rafCallbacks: FrameRequestCallback[] = [];
    env.fakeWindow["requestAnimationFrame"] = (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    };
    const flushRaf = (): void => {
      const pending = rafCallbacks.splice(0);
      for (const cb of pending) cb(performance.now());
    };

    const composer = env.body.querySelector('[data-chat-composer-main-surface="true"]')!;
    composer.remove();
    const overlay = new FakeElement("div");
    overlay.setAttribute("data-chat-composer-overlay", "true");
    const stack = new FakeElement("div");
    stack.setAttribute("data-chat-composer-stack", "true");
    const banner = new FakeElement("div");
    banner.setAttribute("data-composer-banner-surface", "attached");
    stack.append(banner, composer);
    overlay.appendChild(stack);
    env.body.appendChild(overlay);

    const makeRect = (top: number, bottom: number, left = 120, right = 800): DOMRect =>
      ({
        left,
        top,
        right,
        bottom,
        width: right - left,
        height: bottom - top,
        x: left,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;

    const composerRect = makeRect(660, 770, 120, 800);
    composer.getBoundingClientRect = () => composerRect;
    banner.getBoundingClientRect = () => makeRect(606, 654, 120, 800);
    stack.getBoundingClientRect = () => makeRect(606, 770, 120, 800);
    overlay.getBoundingClientRect = () => makeRect(540, 800, 0, 1280);

    // Pure helper check: picks topmost edge of attached banner (606), not composer (660) or overlay (540).
    expect(computeComposerAnchorTop(composer as unknown as HTMLElement, composerRect)).toBe(606);

    // Pure helper guard: ignores giant full-pane stack (>360px above composer) when no attached banner exists.
    banner.remove();
    stack.getBoundingClientRect = () => makeRect(100, 770, 120, 800);
    expect(computeComposerAnchorTop(composer as unknown as HTMLElement, composerRect)).toBe(660);

    // Restore banner and mount full overlay.
    stack.replaceChildren(banner, composer);
    stack.getBoundingClientRect = () => makeRect(606, 770, 120, 800);

    const bridge: ContextHudBridge = {
      version: CONTEXTHUD_VERSION,
      getSnapshot: async () => null,
      listRecent: async () => [],
      subscribe: async () => makeTelemetrySnapshot("thread-1"),
      unsubscribe: async () => {},
      getSettings: async () => ({ ...DEFAULT_OVERLAY_SETTINGS, corner: "composer-top" }),
      setSettings: async (patch) => ({ ...DEFAULT_OVERLAY_SETTINGS, ...patch }),
      onSnapshotUpdate: () => () => {},
    };

    mountOverlay(bridge);
    await flushMicrotasks();

    const host = env.body.children.find((c) => c.id === "contexthud-overlay-host")!;
    // bottom = innerHeight(800) - bannerTop(606) + 8 = 202px; left/width aligned to composer surface.
    expect(host.style.left).toBe("120px");
    expect(host.style.width).toBe("680px");
    expect(host.style.bottom).toBe("202px");

    // When the reconnecting banner disappears, mutation observer shifts the bar back down to 800 - 660 + 8 = 148px.
    banner.remove();
    stack.getBoundingClientRect = () => makeRect(660, 770, 120, 800);
    mutationCb?.();
    flushRaf();
    expect(host.style.bottom).toBe("148px");
  });

  it("hydrates idle linked threads from IndexedDB cache when local SQLite has no snapshot", async () => {
    const env = setupFakeBrowserEnv("#/env-pc/thread-idle-remote");
    cleanups.push(env.cleanup);

    const g = globalThis as Record<string, unknown>;
    const prevIdb = g["indexedDB"];
    cleanups.push(() => {
      if (prevIdb === undefined) delete g["indexedDB"];
      else g["indexedDB"] = prevIdb;
    });

    const cachedPayload = JSON.stringify({
      schemaVersion: 5,
      environmentId: "env-pc",
      threadId: "thread-idle-remote",
      snapshot: {
        snapshotSequence: 7,
        projection: {
          thread: {
            id: "thread-idle-remote",
            title: "Motion Graphics",
            providerInstanceId: "claudeAgent",
            activeProviderThreadId: "pt-idle",
          },
          providerThreads: [
            {
              id: "pt-idle",
              driver: "claudeAgent",
              appThreadId: "thread-idle-remote",
              status: "idle",
              contextUsage: { usedTokens: 100_000, maxTokens: 200_000 },
            },
          ],
          providerTurns: [],
          subagents: [],
          runs: [],
          messages: [],
        },
      },
    });

    const makeReq = <T,>(result: T) => {
      const listeners = new Map<string, Array<() => void>>();
      const req = {
        result,
        error: null,
        addEventListener(type: string, cb: () => void) {
          const list = listeners.get(type) ?? [];
          list.push(cb);
          listeners.set(type, list);
        },
      };
      queueMicrotask(() => {
        for (const cb of listeners.get("success") ?? []) cb();
      });
      return req;
    };

    const fakeDb = {
      objectStoreNames: { contains: (name: string) => name === "thread" },
      addEventListener() {},
      close() {},
      transaction: () => ({
        objectStore: () => ({
          get: (key: string) =>
            makeReq(key === "env-pc:thread-idle-remote" ? cachedPayload : undefined),
        }),
      }),
    };

    g["indexedDB"] = {
      databases: async () => [{ name: "t3code:connection-runtime", version: 5 }],
      open: () => makeReq(fakeDb),
    };

    const bridge: ContextHudBridge = {
      version: CONTEXTHUD_VERSION,
      getSnapshot: async () => null,
      listRecent: async () => [],
      subscribe: async () => null,
      unsubscribe: async () => {},
      getSettings: async () => ({ ...DEFAULT_OVERLAY_SETTINGS, corner: "composer-top" }),
      setSettings: async (patch) => ({ ...DEFAULT_OVERLAY_SETTINGS, ...patch }),
      onSnapshotUpdate: () => () => {},
    };

    mountOverlay(bridge);
    await flushMicrotasks();
    await new Promise((resolve) => setTimeout(resolve, 10));

    const host = env.body.children.find((c) => c.id === "contexthud-overlay-host")!;
    const shadow = host.shadowRoot!;
    expect(host.style.display).not.toBe("none");
    expect(shadow.querySelector("[data-lead-pct]")?.textContent).toBe("50%");
  });
});
