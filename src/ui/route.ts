export interface ParsedThreadRoute {
  readonly environmentId: string;
  readonly threadId: string;
  readonly viaEnvironmentId?: string;
}

const RESERVED_SEGMENTS = new Set([
  "settings",
  "draft",
  "new",
  "welcome",
  "start",
  "onboarding",
  "connect",
  "pair",
  "projects",
  "threads",
  "issues",
  "pull-requests",
  "usage",
  "workflows",
  "linked",
]);

function isReservedSegment(segment: string): boolean {
  return RESERVED_SEGMENTS.has(segment.toLowerCase());
}

function parseThreadPath(rawPath: string): ParsedThreadRoute | null {
  const clean = rawPath.split("?")[0]?.replace(/\/+$/, "") ?? "";
  const parts = clean.split("/").filter((segment) => segment.length > 0);

  if (parts.length === 4 && parts[0]?.toLowerCase() === "linked") {
    try {
      const viaEnvironmentId = decodeURIComponent(parts[1]!);
      const environmentId = decodeURIComponent(parts[2]!);
      const threadId = decodeURIComponent(parts[3]!);
      if (!viaEnvironmentId || !environmentId || !threadId) return null;
      if (
        isReservedSegment(viaEnvironmentId) ||
        isReservedSegment(environmentId) ||
        isReservedSegment(threadId)
      ) {
        return null;
      }
      return { environmentId, threadId, viaEnvironmentId };
    } catch {
      return null;
    }
  }

  if (parts.length !== 2) return null;

  try {
    const environmentId = decodeURIComponent(parts[0]!);
    const threadId = decodeURIComponent(parts[1]!);
    if (!environmentId || !threadId) return null;
    if (isReservedSegment(environmentId) || isReservedSegment(threadId)) {
      return null;
    }
    return { environmentId, threadId };
  } catch {
    return null;
  }
}

/**
 * Extracts the active thread ID from T3 Code's location (`#/<environmentId>/<threadId>`
 * or `#/linked/<viaEnvironmentId>/<environmentId>/<threadId>`, with a pathname fallback).
 * Returns null on non-thread routes such as Settings, Issues, Usage, or start screens.
 */
export function parseActiveThreadRoute(loc: {
  readonly hash: string;
  readonly pathname: string;
}): ParsedThreadRoute | null {
  if (loc.hash.startsWith("#/")) {
    return parseThreadPath(loc.hash.slice(1));
  }
  if (loc.pathname.startsWith("/")) {
    return parseThreadPath(loc.pathname);
  }
  return null;
}
