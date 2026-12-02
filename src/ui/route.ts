export interface ParsedThreadRoute {
  readonly environmentId: string;
  readonly threadId: string;
}

const RESERVED_FIRST_SEGMENTS = new Set([
  "settings",
  "draft",
  "welcome",
  "connect",
  "pair",
  "projects",
  "threads",
]);

function parseTwoSegmentPath(rawPath: string): ParsedThreadRoute | null {
  const clean = rawPath.split("?")[0]?.replace(/\/+$/, "") ?? "";
  const parts = clean.split("/").filter((segment) => segment.length > 0);
  if (parts.length !== 2) return null;

  try {
    const environmentId = decodeURIComponent(parts[0]!);
    const threadId = decodeURIComponent(parts[1]!);
    if (!environmentId || !threadId) return null;
    if (RESERVED_FIRST_SEGMENTS.has(environmentId)) return null;
    return { environmentId, threadId };
  } catch {
    return null;
  }
}

/**
 * Extracts the active thread ID from T3 Code's location (`#/<environmentId>/<threadId>`
 * with a pathname fallback). Returns null on non-thread routes such as Settings.
 */
export function parseActiveThreadRoute(loc: {
  readonly hash: string;
  readonly pathname: string;
}): ParsedThreadRoute | null {
  if (loc.hash.startsWith("#/")) {
    return parseTwoSegmentPath(loc.hash.slice(1));
  }
  if (loc.pathname.startsWith("/")) {
    return parseTwoSegmentPath(loc.pathname);
  }
  return null;
}
