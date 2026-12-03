export {
  AntigravityTranscriptIndex,
  extractAntigravityChildRefs,
  parseAntigravityTranscriptContent,
  readAntigravityTranscriptFile,
  type AntigravityChildRef,
  type AntigravityTranscriptMetrics,
} from "./antigravityTranscript.js";
export {
  applyAutoCompactToContext,
  detectAutoCompactLimit,
  parseCodexAutoCompactLimit,
  type AutoCompactDetection,
  type AutoCompactLookupOptions,
} from "./autoCompact.js";
export {
  ClaudeTranscriptIndex,
  extractClaudeCacheTtlFromUsage,
  parseClaudeTranscriptContent,
  readClaudeSessionCacheTtl,
  readClaudeTranscriptFile,
  type ClaudeCacheTtl,
  type ClaudeTranscriptMetrics,
} from "./claudeTranscript.js";
export {
  addCumulative,
  buildContextOccupancy,
  formatRatio,
  formatTokens,
  fromClaudeMessageUsage,
  fromT3TokenUsageFallback,
  fromT3TurnTokenUsage,
  sumCumulative,
} from "./math.js";
export { TelemetryMonitor } from "./monitor.js";
export {
  resolveAntigravityBrainDirs,
  resolveClaudeConfigDir,
  resolveClaudeProjectsDir,
  resolveClaudeSettingsPath,
  resolveCodexConfigPath,
  resolveT3SqlitePath,
  resolveT3UserdataDir,
} from "./paths.js";
export {
  buildSmartCacheInfo,
  extractTurnCacheSample,
  learnObservedCacheTtl,
  type ObservedCacheEstimate,
} from "./smartCache.js";
export { T3SqliteReader } from "./sqliteReader.js";
export type {
  AgentMetrics,
  AgentRole,
  AutoCompactSource,
  CacheTtlSource,
  ContextOccupancy,
  CumulativeUsage,
  SmartCacheInfo,
  TelemetryOptions,
  ThreadSnapshot,
  UsageSource,
} from "./types.js";
