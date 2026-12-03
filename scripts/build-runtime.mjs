import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(rootDir, "dist", "runtime");
fs.mkdirSync(outDir, { recursive: true });

await Promise.all([
  build({
    entryPoints: [path.join(rootDir, "src", "runtime", "main.ts")],
    outfile: path.join(outDir, "main.cjs"),
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "node22",
    external: ["electron", "node:*"],
    sourcemap: false,
    minify: false,
  }),
  build({
    entryPoints: [path.join(rootDir, "src", "runtime", "preload.ts")],
    outfile: path.join(outDir, "preload.cjs"),
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "node22",
    external: ["electron"],
    sourcemap: false,
    minify: false,
  }),
  build({
    entryPoints: [path.join(rootDir, "src", "ui", "overlay.ts")],
    outfile: path.join(outDir, "ui.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2023",
    sourcemap: false,
    minify: false,
  }),
  build({
    entryPoints: [path.join(rootDir, "src", "cli", "index.ts")],
    outfile: path.join(rootDir, "dist", "contexthud.mjs"),
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    external: ["node:*"],
    sourcemap: false,
    minify: false,
  }),
]);
