// [re-anchor 2026-12-09 — Hugo, email IMAP credential bridge] src/main.js touched (loadImapCredentials ctx key only — one added hand-off line, no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
// r76 — C74 init-subsystems closure-fix guards (r75 pattern + RUNTIME closure proof)
// The C73 split shipped a C72-class bug: module-top-level functions referenced a
// factory param `ctx` that was never in their scope. Static guards (r75) missed it;
// this file pins the fix AND adds the runtime proof that would have caught it.
const describe0 = global.describe,
  it0 = global.it,
  expect0 = global.expect;
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..", "..", "..");
const PART = path.join(ROOT, "src/init-subsystems.js");
// C74 surgery artifact — exists only on the machine that ran the refactor.
const BAK = path.resolve(__dirname, "../../../backups/init-subsystems.js.pre-c74-closure-fix-20261019.bak");
const execFileSync = require("child_process").execFileSync;

describe("C74 init-subsystems closure fix", () => {
  it.skipIf(!require("fs").existsSync(BAK))(
    "G1: lineage — backup + C74 transform replay === current part (byte-equal)",
    () => {
      const bak = fs.readFileSync(BAK, "utf8");
      const cur = fs.readFileSync(PART, "utf8");
      const anchorLine = "//                ipcMain, app, dialog } — late-bound getters in main.js initCtx";
      const insertBlock = [
        "",
        "// 2026-10-19 C74 (Hugo Day) — CLOSURE FIX (C72-class, found in C73 split):",
        "// initMemorySystem/initToolExecutor are MODULE-TOP-LEVEL, so the factory param",
        '// `ctx` was never in their scope — every call threw "ctx is not defined" (caught',
        "// by initMemorySystem try/catch → memory system silently dead on restart). Same",
        "// bug+fix as config-store C72: module-scope `let ctx` assigned by the factory.",
        "let ctx = null; // late-bound by the factory below (single consumer: main.js)",
      ].join("\n");
      const oldExport = "module.exports = (ctx) => ({ initMemorySystem, initToolExecutor });";
      const newExport = [
        "module.exports = (_ctx) => {",
        "  ctx = _ctx; // late-bind module scope BEFORE any call (C72 closure-fix pattern)",
        "  return { initMemorySystem, initToolExecutor };",
        "};",
      ].join("\n");
      const replayed = bak.replace(anchorLine, anchorLine + "\n" + insertBlock).replace(oldExport, newExport);
      expect(replayed).toBe(cur);
    },
  );
  it("G2: binding present — module-scope `let ctx = null` before first function decl", () => {
    const cur = fs.readFileSync(PART, "utf8");
    const bindIdx = cur.indexOf("let ctx = null;");
    const fnIdx = cur.indexOf("async function initMemorySystem");
    expect(bindIdx).toBeGreaterThan(-1);
    expect(fnIdx).toBeGreaterThan(bindIdx);
  });
  it("G3: factory late-binds BEFORE returning the API", () => {
    const cur = fs.readFileSync(PART, "utf8");
    expect(cur).toContain("module.exports = (_ctx) => {");
    expect(cur).toContain("ctx = _ctx;");
    // C149 declared amendment (W152 ab02c9c2): export block gained read-only getDeepTaskCapWatch.
    expect(cur.indexOf("ctx = _ctx;")).toBeLessThan(cur.indexOf("getDeepTaskCapWatch"));
  });
  it("G4: RUNTIME closure proof — factory ctx reaches module-top-level functions (the guard r75 lacked)", () => {
    const resolved = require.resolve(PART);
    const cached = require.cache[resolved];
    delete require.cache[resolved];
    const accessed = [];
    const stub = new Proxy(
      {},
      {
        get: (t, k) => {
          accessed.push(String(k));
          return undefined;
        },
        set: (t, k, v) => {
          accessed.push("set:" + String(k));
          return true;
        },
      },
    );
    const api = require(PART)(stub);
    // C149 declared amendment (W152 ab02c9c2): +getDeepTaskCapWatch key (sorted first).
    // C149 declared amendment #2 (W1110-A16, 2026-11-10): the consolidation scheduler is
    // now a real lifecycle — +stopConsolidationScheduler (idempotent release of the hourly
    // poll + 5s warm-up) and +getConsolidationSchedulerState (read-only armed/probe).
    // Both are factory keys by design: the runtime quit path and tests must be able to
    // release the timers, which was impossible while the handles were function-local.
    expect(Object.keys(api).sort()).toEqual([
      "getConsolidationSchedulerState",
      "getDeepTaskCapWatch",
      "initMemorySystem",
      "initToolExecutor",
      "stopConsolidationScheduler",
    ]);
    return api
      .initMemorySystem()
      .then(() => {
        // BEFORE the fix this was [] and the catch logged "ctx is not defined".
        expect(accessed).toContain("DATA_DIR");
        expect(accessed).toContain("RESOURCE_TIER");
        expect(accessed).toContain("set:memorySystem");
        expect(accessed).toContain("loadConfig");
      })
      .finally(() => {
        if (cached) require.cache[resolved] = cached;
      });
  });
  it("G5: node --check parses", () => {
    expect(() => execFileSync("node", ["--check", PART], { timeout: 120000, stdio: "pipe" })).not.toThrow();
  });
  it("G6: main.js wiring unchanged — single require site with initCtx", () => {
    const main = fs.readFileSync(path.join(ROOT, "src/main.js"), "utf8");
    expect((main.match(/require\("\.\/init-subsystems"\)\(initCtx\)/g) || []).length).toBe(1);
  });
  it("G7: guards-follow-code sweep — every factory split with module-top-level ctx refs declares the binding", () => {
    const srcDir = path.join(ROOT, "src");
    const offenders = [];
    for (const f of fs.readdirSync(srcDir)) {
      if (!f.endsWith(".js")) continue;
      const s = fs.readFileSync(path.join(srcDir, f), "utf8");
      if (!/module\.exports\s*=\s*\(_?ctx\)\s*=>/.test(s)) continue;
      const hasBinding = /(let|var|const)\s+ctx\s*=/.test(s);
      const ctxRefs = (s.match(/\bctx\./g) || []).length;
      if (!hasBinding && ctxRefs > 0) offenders.push(f + " (" + ctxRefs + " refs, no binding)");
    }
    expect(offenders).toEqual([]);
  });
});
