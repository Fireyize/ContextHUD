import nodeFs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/**
 * Inside Electron, `node:fs` is patched so `.asar` archives look like directories.
 * The installer must see `app.asar` and `_app.asar` as the plain files they are,
 * so it uses Electron's unpatched `original-fs` whenever it runs inside Electron.
 * If that module is ever unavailable, the installer's own checks refuse to touch
 * an archive it cannot read, so the fallback can fail but never delete T3's app.
 */
function loadRealFs(): typeof nodeFs {
  if (!process.versions["electron"]) return nodeFs;
  try {
    const req = createRequire(path.join(process.cwd(), "contexthud-real-fs.cjs"));
    return req("original-fs") as typeof nodeFs;
  } catch {
    return nodeFs;
  }
}

const fs: typeof nodeFs = loadRealFs();

export default fs;
