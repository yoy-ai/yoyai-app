/**
 * D32-F001 — "open-file" is an unguarded arbitrary-launch primitive.
 *
 * Observed (not inferred):
 *  1. ipc/file-operation-handlers.js:13  "open-file" receives a renderer-supplied
 *     path and hands it straight to shell.openPath(filePath). On macOS
 *     shell.openPath LAUNCHES .app / .command / .scpt bundles → program execution.
 *  2. Every sibling sensitive handler in the same codebase gates on
 *     checkSecurity(...) — read-file, file-read, file-write, run-command,
 *     open-url, native-open-url. "open-file" has NO such gate.
 *  3. Its only guard is model-handlers.js _isSafePath(p), which computes
 *     `const resolved = require("path").resolve(p)` and then DISCARDS it —
 *     the only effective test is `p.includes("..")`. Absolute paths such as
 *     /etc/passwd or /Applications/Calculator.app therefore return true.
 *
 * Card acceptance (D32): 敏感操作未授權必拒 / 路徑穿越 / 任意命令.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, mkdtempSync, symlinkSync, realpathSync } from "fs";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import { dirname, join } from "path";
import { tmpdir, homedir } from "os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MODEL = join(__dirname, "../../ipc/model-handlers.js");
const FILEOPS = join(__dirname, "../../ipc/file-operation-handlers.js");

/** Extract the REAL _isSafePath implementation (plus its scope) and run it. */
function loadIsSafePath() {
  const code = readFileSync(MODEL, "utf8");
  const cStart = code.indexOf("const _LAUNCHABLE_EXT");
  expect(cStart, "_LAUNCHABLE_EXT must exist").toBeGreaterThan(-1);
  const fnStart = code.indexOf("function _isSafePath", cStart);
  expect(fnStart, "_isSafePath must exist in model-handlers.js").toBeGreaterThan(-1);
  const open = code.indexOf("{", fnStart);
  let depth = 0;
  let i = open;
  for (; i < code.length; i++) {
    if (code[i] === "{") depth++;
    else if (code[i] === "}") {
      depth--;
      if (depth === 0) break;
    }
  }
  const src = code.slice(cStart, i + 1);
  const req = createRequire(MODEL); // resolve _isSafePath's requires from ITS home (src/ipc), not the test dir — L351: boundary owner is required there
  // eslint-disable-next-line no-new-func
  return new Function("require", `${src}; return _isSafePath;`)(req);
}

function openFileBody() {
  const code = readFileSync(FILEOPS, "utf8");
  const start = code.indexOf('"open-file"');
  expect(start, "open-file handler must exist").toBeGreaterThan(-1);
  return code.slice(start, start + 600);
}

describe("D32-F001 — _isSafePath must be a real containment guard", () => {
  it("rejects absolute paths outside the user's own roots", () => {
    const g = loadIsSafePath();
    expect(g("/etc/passwd"), "/etc/passwd must be rejected").toBe(false);
    expect(g("/bin/sh"), "/bin/sh must be rejected").toBe(false);
    expect(g("/usr/bin/osascript"), "/usr/bin/osascript must be rejected").toBe(false);
  });

  it("rejects directly-launchable bundles/scripts even under the home dir", () => {
    const g = loadIsSafePath();
    expect(g(join(homedir(), "Downloads", "pwn.app")), ".app under Downloads must be rejected").toBe(false);
    expect(g(join(homedir(), "Downloads", "pwn.command")), ".command must be rejected").toBe(false);
    expect(g(join(homedir(), "Downloads", "pwn.scpt")), ".scpt must be rejected").toBe(false);
  });

  it("rejects a symlink that escapes to a system path", (ctx) => {
    const g = loadIsSafePath();
    const dir = mkdtempSync(join(tmpdir(), "d32-"));
    const link = join(dir, "innocent.txt");
    // Platform-correct system target: /etc/passwd is POSIX-only and dangles
    // on Windows, which made the containment assertion meaningless there.
    const sysTarget =
      process.platform === "win32"
        ? join(process.env.SystemRoot || "C:\\Windows", "System32", "drivers", "etc", "hosts")
        : "/etc/passwd";
    try {
      symlinkSync(sysTarget, link);
    } catch (e) {
      // Windows without Developer Mode / elevation refuses symlink creation
      // (EPERM/EACCES). That is a host limitation, not a guard defect — skip
      // loudly so the suite cannot report either a false red or a vacuous pass.
      if (["EPERM", "EACCES", "ENOSYS", "EUNKNOWN"].includes(e.code)) {
        ctx.skip(`symlink creation not permitted on this host (${e.code})`);
        return;
      }
      throw e;
    }
    // realpath() would return /etc/passwd — containment must see through it.
    expect(g(link), "symlink escape must be rejected").toBe(false);
    // /etc is a symlink to /private/etc on macOS — assert it really escapes, not the literal.
    expect(realpathSync(link).toLowerCase()).not.toContain(dir.toLowerCase());
  });

  it("still accepts ordinary user files (zero-regression)", () => {
    const g = loadIsSafePath();
    expect(g(join(homedir(), "YOY", "workspace", "out", "report.pdf"))).toBe(true);
    expect(g(join(homedir(), "Downloads", "deck.pptx"))).toBe(true);
    expect(g(join(tmpdir(), "screenshot.png"))).toBe(true);
    expect(g("report.pdf")).toBe(true);
  });
});

describe("D32-F001 — download-and-open must route the file through the launch guard", () => {
  // preload.js:35 exposes downloadAndOpen(url, filename) to the renderer.
  // The handler writes the fetched bytes to ~/Downloads/<filename> and then
  // calls shell.openPath(destPath) WITHOUT ever consulting _isSafePath — so an
  // attacker-chosen filename like "x.command" is written and then LAUNCHED.
  it("validates destPath with _isSafePath before shell.openPath", () => {
    const code = readFileSync(FILEOPS, "utf8");
    const start = code.indexOf('"download-and-open"');
    expect(start, "download-and-open handler must exist").toBeGreaterThan(-1);
    const end = code.indexOf('ipcMain.handle("save-data-uri"', start);
    const body = code.slice(start, end > start ? end : start + 900);
    expect(
      /_isSafePath\s*\(/.test(body),
      "download-and-open must run destPath through _isSafePath before shell.openPath()",
    ).toBe(true);
  });
});
