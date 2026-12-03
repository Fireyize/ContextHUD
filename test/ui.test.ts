import { describe, expect, it } from "vitest";

import { DEFAULT_OVERLAY_SETTINGS, type UpdateStatus } from "../src/shared/contract.js";
import type { ThreadSnapshot } from "../src/telemetry/types.js";
import { buildOverlayViewModel, buildSmartCacheViewModel, getContextSeverity } from "../src/ui/model.js";
import {
  isUpdateFeatured,
  renderUpdateSection,
  updatePhaseToStatusMark,
} from "../src/ui/overlay.js";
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

  it("renders clean Updates copy without redundant disclaimer and shows full-width CTA when available", () => {
    const idleHtml = renderUpdateSection(baseStatus, true);
    expect(idleHtml).toContain("Updates");
    expect(idleHtml).toContain("status-mark");
    expect(idleHtml).not.toContain("never auto-updates");

    const availableHtml = renderUpdateSection(
      {
        ...baseStatus,
        phase: "available",
        latestVersion: "0.1.2",
        releaseUrl: "https://github.com/Fireyize/ContextHUD/releases/tag/v0.1.2",
      },
      true,
    );
    expect(availableHtml).toContain('data-featured="true"');
    expect(availableHtml).toContain("update-cta-btn");
    expect(availableHtml).toContain("Update to v0.1.2");

    const mark = renderStatusMarkMarkup({ status: "running", size: 18 });
    expect(mark).toContain('data-status="running"');
    expect(mark).toContain('data-indeterminate=""');
  });
});
