import fs from "node:fs";
import path from "node:path";

import {
  DEFAULT_OVERLAY_SETTINGS,
  type BarSize,
  type OverlayCorner,
  type OverlaySettings,
  type SmartCacheStyle,
} from "../shared/contract.js";
import { resolveSettingsPath } from "../shared/paths.js";

const VALID_CORNERS = new Set<OverlayCorner>([
  "composer-top",
  "composer-bar",
  "bottom-right",
  "bottom-left",
  "top-right",
  "top-left",
]);

const VALID_BAR_SIZES = new Set<BarSize>(["sm", "md", "lg"]);
const VALID_CACHE_STYLES = new Set<SmartCacheStyle>(["pill", "bar"]);

function clampRatio(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.round(Math.min(0.99, Math.max(0.1, value)) * 100) / 100;
}

function normalizeCustomTokens(value: unknown, fallback: number | null): number | null {
  if (value === null) return null;
  if (typeof value === "number" && Number.isFinite(value) && value >= 10_000) {
    return Math.min(10_000_000, Math.trunc(value));
  }
  return fallback;
}

export function normalizeSettings(
  raw: Partial<Record<keyof OverlaySettings, unknown>> | null | undefined,
  base: OverlaySettings = DEFAULT_OVERLAY_SETTINGS,
): OverlaySettings {
  if (!raw || typeof raw !== "object") return base;

  const warnThreshold = clampRatio(raw.warnThreshold, base.warnThreshold);
  const rawCrit = clampRatio(raw.criticalThreshold, base.criticalThreshold);
  const minCrit = Math.round(Math.min(0.99, warnThreshold + 0.05) * 100) / 100;
  const criticalThreshold = Math.max(rawCrit, minCrit);
  const corner =
    typeof raw.corner === "string" && VALID_CORNERS.has(raw.corner as OverlayCorner)
      ? (raw.corner as OverlayCorner)
      : base.corner;
  const barSize =
    typeof raw.barSize === "string" && VALID_BAR_SIZES.has(raw.barSize as BarSize)
      ? (raw.barSize as BarSize)
      : base.barSize;
  const smartCacheStyle =
    typeof raw.smartCacheStyle === "string" &&
    VALID_CACHE_STYLES.has(raw.smartCacheStyle as SmartCacheStyle)
      ? (raw.smartCacheStyle as SmartCacheStyle)
      : base.smartCacheStyle;

  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : base.enabled,
    hidden: typeof raw.hidden === "boolean" ? raw.hidden : base.hidden,
    expanded: typeof raw.expanded === "boolean" ? raw.expanded : base.expanded,
    corner,
    barSize,
    showTokenCount:
      typeof raw.showTokenCount === "boolean" ? raw.showTokenCount : base.showTokenCount,
    showPercent: typeof raw.showPercent === "boolean" ? raw.showPercent : base.showPercent,
    showProviderIcon:
      typeof raw.showProviderIcon === "boolean" ? raw.showProviderIcon : base.showProviderIcon,
    showBarBreakdown:
      typeof raw.showBarBreakdown === "boolean" ? raw.showBarBreakdown : base.showBarBreakdown,
    roundedBarEnd:
      typeof raw.roundedBarEnd === "boolean" ? raw.roundedBarEnd : base.roundedBarEnd,
    roundedBarEndColorCoded:
      typeof raw.roundedBarEndColorCoded === "boolean"
        ? raw.roundedBarEndColorCoded
        : base.roundedBarEndColorCoded,
    showSmartCache:
      typeof raw.showSmartCache === "boolean" ? raw.showSmartCache : base.showSmartCache,
    smartCacheStyle,
    showCompactButton:
      typeof raw.showCompactButton === "boolean"
        ? raw.showCompactButton
        : base.showCompactButton,
    showSubagentSideDock:
      typeof raw.showSubagentSideDock === "boolean"
        ? raw.showSubagentSideDock
        : base.showSubagentSideDock,
    warnThreshold,
    criticalThreshold,
    showCacheBreakdown:
      typeof raw.showCacheBreakdown === "boolean"
        ? raw.showCacheBreakdown
        : base.showCacheBreakdown,
    useAutoCompactWindow:
      typeof raw.useAutoCompactWindow === "boolean"
        ? raw.useAutoCompactWindow
        : base.useAutoCompactWindow,
    customAutoCompactTokens:
      "customAutoCompactTokens" in raw
        ? normalizeCustomTokens(raw.customAutoCompactTokens, base.customAutoCompactTokens)
        : base.customAutoCompactTokens,
  };
}

export class SettingsStore {
  private readonly filePath: string;
  private current: OverlaySettings;

  constructor(filePath: string = resolveSettingsPath()) {
    this.filePath = filePath;
    this.current = this.loadFromDisk();
  }

  get(): OverlaySettings {
    return this.current;
  }

  update(patch: Partial<OverlaySettings>): OverlaySettings {
    this.current = normalizeSettings(patch, this.current);
    this.saveToDisk(this.current);
    return this.current;
  }

  private loadFromDisk(): OverlaySettings {
    try {
      const text = fs.readFileSync(this.filePath, "utf8");
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return normalizeSettings(parsed as Partial<Record<keyof OverlaySettings, unknown>>);
      }
    } catch {
      // Missing or invalid settings file falls back cleanly to defaults.
    }
    return DEFAULT_OVERLAY_SETTINGS;
  }

  private saveToDisk(settings: OverlaySettings): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
    } catch {
      // Never throw into Electron main on disk errors.
    }
  }
}
