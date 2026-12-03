/**
 * Generates the tiny fail-open `index.js` placed inside the replacement `resources/app.asar`.
 * It loads ContextHUD's runtime from `~/.t3/contexthud/runtime/main.cjs` inside a try/catch
 * and unconditionally boots the original `_app.asar` afterwards.
 */
export function generateShimSource(): string {
  return [
    "'use strict';",
    "const fs = require('node:fs');",
    "const os = require('node:os');",
    "const path = require('node:path');",
    "",
    "const t3Home = (process.env.T3_HOME || '').trim() || path.join(os.homedir(), '.t3');",
    "const home = (process.env.CONTEXTHUD_HOME || '').trim() || path.join(t3Home, 'contexthud');",
    "const disabled = process.env.CONTEXTHUD_DISABLE === '1' || fs.existsSync(path.join(home, 'disabled'));",
    "if (!disabled) {",
    "  const runtimeMain = path.join(home, 'runtime', 'main.cjs');",
    "  if (fs.existsSync(runtimeMain)) {",
    "    try {",
    "      require(runtimeMain);",
    "    } catch (err) {",
    "      try {",
    "        fs.mkdirSync(home, { recursive: true });",
    "        const msg = err && err.stack ? err.stack : String(err);",
    "        fs.appendFileSync(path.join(home, 'runtime.log'), `${new Date().toISOString()} [shim] ${msg}\\n`);",
    "      } catch {}",
    "    }",
    "  }",
    "}",
    "",
    "require(path.join(process.resourcesPath, '_app.asar'));",
    "",
  ].join("\n");
}
