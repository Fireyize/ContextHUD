import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runtimeDir = path.join(rootDir, "dist", "runtime");
const releaseDir = path.join(rootDir, "dist", "release");
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
const contractSrc = fs.readFileSync(path.join(rootDir, "src", "shared", "contract.ts"), "utf8");

const versionMatch = /CONTEXTHUD_VERSION\s*=\s*"([^"]+)"/.exec(contractSrc);
const shimMatch = /CONTEXTHUD_SHIM_VERSION\s*=\s*(\d+)/.exec(contractSrc);
const preloadMatch = /CONTEXTHUD_PRELOAD_VERSION\s*=\s*(\d+)/.exec(contractSrc);
const repoMatch = /CONTEXTHUD_REPO\s*=\s*"([^"]+)"/.exec(contractSrc);

const version = String(pkg.version || "").trim();
if (!version) {
  throw new Error("package.json is missing version.");
}
if (!versionMatch || versionMatch[1] !== version) {
  throw new Error(
    `Version mismatch: package.json has "${version}" but src/shared/contract.ts has "${versionMatch?.[1] ?? "missing"}".`,
  );
}

const minShimVersion = shimMatch ? Number(shimMatch[1]) : 1;
const minPreloadVersion = preloadMatch ? Number(preloadMatch[1]) : 1;
const repo = repoMatch ? repoMatch[1] : "Fireyize/ContextHUD";
const tag = `v${version}`;
const runtimeFiles = ["main.cjs", "preload.cjs", "ui.js"];

function extractChangelogNotes(targetVersion) {
  const changelogPath = path.join(rootDir, "CHANGELOG.md");
  if (!fs.existsSync(changelogPath)) return "";
  const lines = fs.readFileSync(changelogPath, "utf8").split(/\r?\n/);
  const headingPrefix = `## [${targetVersion}]`;
  const startIdx = lines.findIndex((line) => line.startsWith(headingPrefix));
  if (startIdx === -1) return "";
  const body = [];
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    if (lines[i].startsWith("## [")) break;
    body.push(lines[i]);
  }
  return body.join("\n").trim();
}

fs.rmSync(releaseDir, { recursive: true, force: true });
fs.mkdirSync(releaseDir, { recursive: true });

const files = {};
const checksumLines = [];

for (const name of runtimeFiles) {
  const srcPath = path.join(runtimeDir, name);
  if (!fs.existsSync(srcPath)) {
    throw new Error(`Missing runtime bundle ${srcPath}. Run \`pnpm build\` first.`);
  }
  const buf = fs.readFileSync(srcPath);
  const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
  fs.writeFileSync(path.join(releaseDir, name), buf);
  files[name] = {
    url: `https://github.com/${repo}/releases/download/${tag}/${name}`,
    sha256,
    size: buf.byteLength,
  };
  checksumLines.push(`${sha256}  ${name}`);
}

const cliBundlePath = path.join(rootDir, "dist", "contexthud.mjs");
if (!fs.existsSync(cliBundlePath)) {
  throw new Error(`Missing standalone CLI bundle ${cliBundlePath}. Run \`pnpm build\` first.`);
}
const cliBuf = fs.readFileSync(cliBundlePath);
const cliSha256 = crypto.createHash("sha256").update(cliBuf).digest("hex");
fs.writeFileSync(path.join(releaseDir, "contexthud.mjs"), cliBuf);
const cli = {
  url: `https://github.com/${repo}/releases/download/${tag}/contexthud.mjs`,
  sha256: cliSha256,
  size: cliBuf.byteLength,
};
checksumLines.push(`${cliSha256}  contexthud.mjs`);

const releaseNotes = extractChangelogNotes(version);

const manifest = {
  schemaVersion: 1,
  version,
  releasedAt: new Date().toISOString(),
  minShimVersion,
  minPreloadVersion,
  releaseUrl: `https://github.com/${repo}/releases/tag/${tag}`,
  notes: releaseNotes,
  files,
  cli,
};

fs.writeFileSync(path.join(releaseDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
fs.writeFileSync(path.join(releaseDir, "SHA256SUMS.txt"), `${checksumLines.join("\n")}\n`, "utf8");
fs.writeFileSync(
  path.join(releaseDir, "RELEASE_NOTES.md"),
  `${releaseNotes || `Release ${tag}.`}\n`,
  "utf8",
);

console.log(`Packed ContextHUD ${tag} release assets into ${releaseDir}`);
