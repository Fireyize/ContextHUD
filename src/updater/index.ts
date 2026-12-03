export {
  checkForUpdate,
  downloadAndStageUpdate,
  downloadReleaseRuntimeToTemp,
  downloadVerifiedRuntimeFiles,
  fetchReleaseManifest,
  type DownloadRuntimeToTempResult,
  type FetchLike,
  type FetchManifestOptions,
  type StageUpdateOptions,
  type StageUpdateResult,
  type UpdateCheckOptions,
  type UpdateCheckResult,
} from "./client.js";
export {
  buildReleaseManifest,
  isTrustedReleaseUrl,
  RELEASE_RUNTIME_FILES,
  sha256Buffer,
  validateReleaseManifest,
  type ReleaseFileEntry,
  type ReleaseManifest,
  type ReleaseRuntimeFile,
} from "./manifest.js";
export { compareSemver, isNewerVersion, parseSemver, type SemverVersion } from "./semver.js";
