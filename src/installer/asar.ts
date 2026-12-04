import crypto from "node:crypto";
import fs from "./realFs.js";

interface AsarFileEntry {
  readonly size: number;
  readonly offset: string;
  readonly unpacked?: boolean;
}

interface AsarDirEntry {
  readonly files: Record<string, AsarEntry>;
}

type AsarEntry = AsarFileEntry | AsarDirEntry;

function isDirEntry(entry: AsarEntry): entry is AsarDirEntry {
  return "files" in entry && typeof entry.files === "object" && entry.files !== null;
}

interface ParsedAsarHeader {
  readonly root: AsarDirEntry;
  readonly baseOffset: number;
}

function parseAsarHeader(fd: number): ParsedAsarHeader {
  const prefix = Buffer.alloc(16);
  const bytesRead = fs.readSync(fd, prefix, 0, 16, 0);
  if (bytesRead < 16) {
    throw new Error("Invalid ASAR archive: header truncated");
  }

  const headerPickleTotalSize = prefix.readUInt32LE(4);
  const jsonByteLength = prefix.readUInt32LE(12);
  if (jsonByteLength === 0 || jsonByteLength > headerPickleTotalSize) {
    throw new Error("Invalid ASAR archive: corrupt pickle header");
  }

  const jsonBuf = Buffer.alloc(jsonByteLength);
  const readJson = fs.readSync(fd, jsonBuf, 0, jsonByteLength, 16);
  if (readJson < jsonByteLength) {
    throw new Error("Invalid ASAR archive: JSON header truncated");
  }

  const root = JSON.parse(jsonBuf.toString("utf8")) as AsarDirEntry;
  if (!root || !isDirEntry(root)) {
    throw new Error("Invalid ASAR archive: missing root files map");
  }

  return { root, baseOffset: 8 + headerPickleTotalSize };
}

export function readAsarFile(asarPath: string, relativePath: string): Buffer | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(asarPath, "r");
    const { root, baseOffset } = parseAsarHeader(fd);
    const parts = relativePath.replace(/^[\\/]+/, "").split(/[\\/]+/);
    let current: AsarEntry = root;
    for (const part of parts) {
      if (!isDirEntry(current)) return null;
      const next: AsarEntry | undefined = current.files[part];
      if (!next) return null;
      current = next;
    }
    if (isDirEntry(current) || current.unpacked) return null;

    const out = Buffer.alloc(current.size);
    const offset = baseOffset + Number(current.offset);
    fs.readSync(fd, out, 0, current.size, offset);
    return out;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

export function listAsarFiles(asarPath: string): readonly string[] {
  const fd = fs.openSync(asarPath, "r");
  try {
    const { root } = parseAsarHeader(fd);
    const out: string[] = [];
    const walk = (dir: AsarDirEntry, prefix: string): void => {
      for (const [name, entry] of Object.entries(dir.files)) {
        const full = prefix ? `${prefix}/${name}` : name;
        if (isDirEntry(entry)) walk(entry, full);
        else out.push(full);
      }
    };
    walk(root, "");
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

export function readAsarPackageJson(asarPath: string): Record<string, unknown> | null {
  const buf = readAsarFile(asarPath, "package.json");
  if (!buf) return null;
  try {
    const parsed: unknown = JSON.parse(buf.toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function isContextHudShimAsar(asarPath: string): boolean {
  const pkg = readAsarPackageJson(asarPath);
  return pkg !== null && pkg["main"] === "index.js" && pkg["contexthudShim"] === true;
}

/**
 * Packs a flat map of relative filenames to Buffers into a valid Electron ASAR archive
 * using Chromium's 4-byte-aligned Pickle header format (zero external dependencies).
 */
export function packAsar(files: ReadonlyMap<string, Buffer>, destPath: string): void {
  const rootFiles: Record<string, AsarFileEntry> = {};
  const chunks: Buffer[] = [];
  let offset = 0;

  for (const [name, data] of files) {
    if (name.includes("/") || name.includes("\\")) {
      throw new Error(`Nested ASAR paths are not supported in shim packer: ${name}`);
    }
    rootFiles[name] = { size: data.length, offset: String(offset) };
    chunks.push(data);
    offset += data.length;
  }

  const jsonBuf = Buffer.from(JSON.stringify({ files: rootFiles }), "utf8");
  const paddedJsonLen = Math.ceil(jsonBuf.length / 4) * 4;
  const headerPicklePayloadSize = paddedJsonLen + 4;
  const headerPickleTotalSize = headerPicklePayloadSize + 4;

  const headerBuf = Buffer.alloc(16 + paddedJsonLen);
  headerBuf.writeUInt32LE(4, 0);
  headerBuf.writeUInt32LE(headerPickleTotalSize, 4);
  headerBuf.writeUInt32LE(headerPicklePayloadSize, 8);
  headerBuf.writeUInt32LE(jsonBuf.length, 12);
  jsonBuf.copy(headerBuf, 16);

  const archive = Buffer.concat([headerBuf, ...chunks]);
  fs.writeFileSync(destPath, archive);
}

export function sha256File(filePath: string): string {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

export function buildShimAsar(
  sourceAsarPath: string,
  destAsarPath: string,
  shimSource: string,
): Record<string, unknown> {
  const originalPkg = readAsarPackageJson(sourceAsarPath);
  if (!originalPkg) {
    throw new Error(`Cannot read package.json from ${sourceAsarPath}`);
  }

  const shimPkg: Record<string, unknown> = {
    ...originalPkg,
    main: "index.js",
    contexthudShim: true,
  };

  const files = new Map<string, Buffer>([
    ["package.json", Buffer.from(`${JSON.stringify(shimPkg, null, 2)}\n`, "utf8")],
    ["index.js", Buffer.from(shimSource, "utf8")],
  ]);

  packAsar(files, destAsarPath);

  const verifiedEntries = listAsarFiles(destAsarPath);
  if (!verifiedEntries.includes("package.json") || !verifiedEntries.includes("index.js")) {
    throw new Error(`Built shim ASAR at ${destAsarPath} failed verification`);
  }

  return shimPkg;
}
