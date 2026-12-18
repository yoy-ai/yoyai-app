/**
 * list-skills-corrupt-json-visible.test.js — [2026-11-24] OPS/code-review:success-after-catch
 *
 * WHY THIS EXISTS
 * `list-skills` (src/ipc/memory-skill-handlers.js:83) used to answer
 * `{ success: true, skills: [] }` from its catch block. A corrupt or
 * unreadable skills.json was therefore rendered to the user as "you have no
 * skills" — a READ FAILURE PRESENTED AS A ZERO. The same module's memory-load
 * handler answers `_ipcFail(e)` for the identical condition (line 74-76), so
 * the swallow was an asymmetry, not a design invariant.
 *
 * CONTRACT PINNED HERE
 *   • missing skills.json        → { success:true,  skills: [] }   (no skills yet — legit)
 *   • readable + valid JSON      → { success:true,  skills: [...] } (unchanged)
 *   • corrupt / unreadable JSON  → { success:false, error, skills: [] } (was: success:true)
 *
 * Pre-fix run: the corrupt-JSON case FAILS (success is true, error is absent).
 * Post-fix run: all three pass.
 *
 * Harness mirrors memory-skill-handlers-ipc-smoke.test.js: register the real
 * module against a sandbox data dir under os.tmpdir(), never the live app dir.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const SRC = path.resolve(__dirname, "../../..");
const MOD_PATH = path.join(SRC, "src/ipc/memory-skill-handlers.js");
const { getPath } = require(path.join(SRC, "src/runtime/paths.js"));

/** Always returns a Promise — converts a synchronous throw into a rejection. */
function call(fn, ...args) {
  return new Promise((resolve, reject) => {
    try {
      Promise.resolve(fn(...args)).then(resolve, reject);
    } catch (e) {
      reject(e);
    }
  });
}

function buildIpcMain() {
  const handlers = {};
  const ipcMain = {
    handle: (ch, fn) => {
      handlers[ch] = fn;
    },
    removeHandler: (ch) => {
      delete handlers[ch];
    },
    on: () => {},
    removeAllListeners: () => {},
  };
  return { handlers, ipcMain };
}

function registerWith(deps) {
  const mod = require(MOD_PATH);
  const { handlers, ipcMain } = buildIpcMain();
  mod.register(ipcMain, deps);
  return handlers;
}

function makeSandbox() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "c806-mskill-"));
}

function killSandbox(dir) {
  if (!dir) return;
  const real = fs.realpathSync(dir);
  const tmpRoot = fs.realpathSync(os.tmpdir());
  if (!real.startsWith(tmpRoot + path.sep)) {
    throw new Error(`refusing to delete outside os.tmpdir(): ${real}`);
  }
  if (!path.basename(real).startsWith("c806-mskill-")) {
    throw new Error(`refusing to delete non-sandbox dir: ${real}`);
  }
  fs.rmSync(real, { recursive: true, force: true });
}

const skillsFile = (dir) => getPath("skillsJson", dir);

describe("list-skills — a read failure is not a zero", () => {
  let dir;
  let H;

  beforeEach(() => {
    dir = makeSandbox();
    H = registerWith({ getDATA_DIR: () => dir });
  });

  afterEach(() => killSandbox(dir));

  it("missing skills.json → success:true + [] (no skills yet, legit zero)", async () => {
    const res = await call(H["list-skills"], {});
    expect(res).toEqual({ success: true, skills: [] });
  });

  it("valid skills.json → success:true with the stored array", async () => {
    const seeded = [{ name: "alpha", description: "a", handler: "h1" }];
    fs.writeFileSync(skillsFile(dir), JSON.stringify(seeded));
    const res = await call(H["list-skills"], {});
    expect(res).toEqual({ success: true, skills: seeded });
  });

  it("CORRUPT skills.json → success:false + error (must NOT look like an empty list)", async () => {
    fs.writeFileSync(skillsFile(dir), "%%%% not json");
    const res = await call(H["list-skills"], {});
    expect(res.success).toBe(false);
    expect(typeof res.error).toBe("string");
    expect(res.error.length).toBeGreaterThan(0);
    // Callers that read `.skills` must still get an array, never undefined.
    expect(Array.isArray(res.skills)).toBe(true);
  });
});
