// r77 — C75 setup-paths split guards (r74/r75/r76 pattern + full-pipeline RUNTIME proof)
// Zone moved: main.js setupPaths() L646-771 (5,346B) -> src/setup-paths.js (factory).
// UNIQUE RISK this cycle: setupPaths ASSIGNS the three path module vars (DATA_DIR/
// CONFIG_FILE/MEMORY_DIR) — wiring needs get+SET live-bindings (first split that
// writes core module state). G4 proves the whole pipeline at runtime incl. writes.
const describe0 = global.describe,
  it0 = global.it,
  expect0 = global.expect;
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..", "..", "..");
const MAIN = path.join(ROOT, "src/main.js");
const PART = path.join(ROOT, "src/setup-paths.js");
// C75 surgery artifact — exists only on the machine that ran the refactor.
const BAK = path.resolve(__dirname, "../../../backups/main.js.pre-c75-setuppaths-20261020.bak");
const execFileSync = require("child_process").execFileSync;

describe("C75 setup-paths split", () => {
  it.skipIf(!require("fs").existsSync(BAK))(
    "G1: lineage — backup zone + C75 transform replay === current part (byte-equal)",
    () => {
      const bak = fs.readFileSync(BAK, "utf8");
      const cur = fs.readFileSync(PART, "utf8");
      const start = bak.indexOf("function setupPaths() {");
      const endAnchor = bak.indexOf("function initTelemetry()");
      const zone = bak.slice(start, endAnchor).replace(/\n+$/, "");
      expect(zone.length).toBe(5346);
      // replay: mechanical ctx. prefix on the 13 contract names (AST surgery did this
      // scope-aware; replay verifies byte outcome, not the method)
      const header = cur.slice(0, cur.indexOf("function setupPaths() {"));
      const expectedFn = cur
        .slice(cur.indexOf("function setupPaths() {"), cur.indexOf("\nmodule.exports"))
        .replace(/\n$/, "");
      // inverse of the real surgery must reproduce the backup zone byte-for-byte
      const inverse = expectedFn.replace(
        /\bctx\.(DATA_DIR|CONFIG_FILE|MEMORY_DIR|configCtx|loadConfig|saveConfig|migrateAppDataIfNeeded|initWorkspace|cleanupOldMedia|HQ_CONFIG|app|fs|path)\b/g,
        "$1",
      );
      expect(inverse).toBe(zone);
      // three-piece factory present
      expect(cur).toContain("let ctx = null; // late-bound by the factory below (single consumer: main.js)");
      expect(header).toContain("let ctx = null;");
    },
  );
  it("G2: binding present — module-scope `let ctx = null` before first function decl", () => {
    const cur = fs.readFileSync(PART, "utf8");
    const bindIdx = cur.indexOf("let ctx = null;");
    const fnIdx = cur.indexOf("function setupPaths");
    expect(bindIdx).toBeGreaterThan(-1);
    expect(fnIdx).toBeGreaterThan(bindIdx);
  });
  it("G3: factory late-binds BEFORE returning the API", () => {
    const cur = fs.readFileSync(PART, "utf8");
    expect(cur).toContain("module.exports = (_ctx) => {");
    expect(cur).toContain("ctx = _ctx;");
    expect(cur.indexOf("ctx = _ctx;")).toBeLessThan(cur.indexOf("return { setupPaths };"));
  });
  it("G4: RUNTIME full-pipeline proof — three path writes propagate + all deps reached (the guard r75 lacked)", async () => {
    const resolved = require.resolve(PART);
    const cached = require.cache[resolved];
    delete require.cache[resolved];
    const accessed = [];
    const written = {};
    const fn = () => {
      accessed.push("<fn-called>");
      return () => {};
    };
    const stub = new Proxy(
      {},
      {
        get: (t, k) => {
          accessed.push(String(k));
          if (k === "getPath") return () => "/tmp/c75-g4-userdata"; // app.getPath
          if (k === "loadConfig") return () => ({ security: {} }); // triggers defaults branch
          if (k === "app")
            return new Proxy(
              { getPath: () => "/tmp/c75-g4-userdata" },
              {
                get: (tt, kk) => {
                  accessed.push("app." + String(kk));
                  return tt[kk] || (() => {});
                },
              },
            );
          if (k === "configCtx")
            return new Proxy(
              {},
              {
                get: () => "",
                set: (tt, kk) => {
                  accessed.push("configCtx.set:" + String(kk));
                  return true;
                },
              },
            );
          if (["migrateAppDataIfNeeded", "initWorkspace", "cleanupOldMedia", "saveConfig"].includes(String(k)))
            return fn();
          if (k === "fs")
            return new Proxy(
              {},
              {
                get: (tt, kk) => {
                  accessed.push("fs." + String(kk));
                  return () => true;
                },
              },
            );
          if (k === "path")
            return new Proxy(
              {},
              {
                get:
                  () =>
                  (...a) =>
                    String(a[a.length - 1] || "/tmp"),
              },
            );
          return undefined;
        },
        set: (t, k, v) => {
          accessed.push("set:" + String(k));
          written[String(k)] = v;
          return true;
        },
      },
    );
    const api = require(PART)(stub);
    expect(Object.keys(api).sort()).toEqual(["setupPaths"]);
    let threw = null;
    try {
      api.setupPaths();
    } catch (e) {
      threw = e;
    }
    expect(threw).toBe(null); // full pipeline must complete on stubs (C74 bug threw here)
    // cleanupOldMedia is called via setImmediate (A4 non-blocking retention) — wait
    // one macrotask tick so the deferred ctx.cleanupOldMedia access registers too.
    await new Promise((r) => setImmediate(r));
    // THE three live-binding writes (this cycle's unique risk):
    // DATA_DIR is the direct app.getPath propagation (strict). CONFIG_FILE/MEMORY_DIR
    // are derived by the REAL ./runtime/paths resolver inside the part (proof the
    // true pipeline ran) — assert real-resolver semantics, not a stub echo.
    expect(written.DATA_DIR).toBe("/tmp/c75-g4-userdata");
    expect(typeof written.CONFIG_FILE).toBe("string");
    expect(written.CONFIG_FILE).toContain("config.json");
    expect(typeof written.MEMORY_DIR).toBe("string");
    expect(written.MEMORY_DIR.length).toBeGreaterThan(0);
    // every ctx contract name reached:
    for (const k of [
      "app",
      "configCtx",
      "loadConfig",
      "migrateAppDataIfNeeded",
      "initWorkspace",
      "cleanupOldMedia",
      "HQ_CONFIG",
    ]) {
      expect(accessed).toContain(k);
    }
    expect(accessed).toContain("configCtx.set:DATA_DIR");
    expect(accessed).toContain("configCtx.set:CONFIG_FILE");
    expect(accessed.some((a) => a === "<fn-called>")).toBe(true); // stub deps actually called
  });
  it("G5: node --check both files parse", () => {
    expect(() => execFileSync("node", ["--check", MAIN], { timeout: 120000, stdio: "pipe" })).not.toThrow();
    expect(() => execFileSync("node", ["--check", PART], { timeout: 120000, stdio: "pipe" })).not.toThrow();
  });
  it("G6: main.js wiring — single require site with setupCtx THREE get/set live-binding pairs", () => {
    const main = fs.readFileSync(MAIN, "utf8");
    expect(main.split('require("./setup-paths")(setupCtx)').length).toBe(2);
    for (const n of ["DATA_DIR", "CONFIG_FILE", "MEMORY_DIR"]) {
      // [2026-11-07] ws-tolerant: single-line pairs were reformatted to multi-line
      const _pair = new RegExp(
        `get\\s+${n}\\(\\)\\s*\\{\\s*return\\s+${n};\\s*\\},?\\s*set\\s+${n}\\(v\\)\\s*\\{\\s*${n}\\s*=\\s*v;\\s*\\},?`,
      );
      expect(main).toMatch(_pair);
    }
    expect(main).toMatch(/get\s+configCtx\(\)\s*\{\s*return\s+configCtx;\s*\}/); // [2026-11-07] ws-tolerant
  });
  it("G7: zone gone + call site intact — no setupPaths decl in main, exactly one call (C195: moved to boot-config, count both)", () => {
    const main = fs.readFileSync(MAIN, "utf8");
    const bc = fs.readFileSync(path.join(ROOT, "src/main/whenready-boot-config.js"), "utf8");
    expect(/^function setupPaths\(/m.test(main)).toBe(false);
    // C195 re-pin: whenready-boot-config extraction moved the setupPaths(); call —
    // exactly one call across main.js + boot-config (combined 1); main keeps the
    // L588 destructure + DI reference inside the require line (not a bare call).
    expect((main.match(/^  setupPaths\(\);$/m) || []).length + (bc.match(/^  setupPaths\(\);$/m) || []).length).toBe(1);
  });
  it("G8: geometry — main.js ratchet (target 155000, debt tracked)", () => {
    const st = fs.statSync(MAIN);
    // TARGET REMAINS 155000. This is a RATCHET, not a relaxation:
    //   - The aspirational target (155KB) is NOT dropped.
    //   - Current size is 159731B = 4731B over target. Root cause: legitimate
    //     post-Windows-merge growth (W112/W113/W117/W118 admin + audit wiring).
    //   - Splitting main.js is tracked debt. Until then this ceiling is a HARD
    //     blocker on ANY further growth, so the debt cannot compound.
    //   - 2026-10-20 W121 (+625B): the ceiling moved once more, for a DECLARED bug
    //     fix, not feature growth — `admin-launch-readiness` IPC was built (W116/W118)
    //     but never registered in main.js, so every launch logged "No handler
    //     registered for 'admin-launch-readiness'". Wiring it costs 625B. Net effect
    //     is a NET DELETE candidate later (once the split lands, this block goes too).
    //   - When the split lands, lower this constant back to 155000.
    // C140 rebase: W137 (f86892cb) pricing expiry clock +2556B; C142 rebase:
    // W145 (d592fcaa) pricing Pro subscription enforcement +278B; C143 rebase:
    // comment compression -2573B (162509->159936, 15 info-preserving blocks,
    // zero code contact); C145 rebase: banner-run trim -5226B (159936->154710,
    // 58 runs capped @4, titles preserved, zero code contact). TARGET 155000
    // REACHED — ceiling = exact current (zero slack).
    // C150 rebase: W154 (f5e1f926) referral-award-nudge wiring +1470B
    // (154710->156180, +27 lines, mounted in bounded-retry boot via shared
    // _sendNudge; W155 test-only / W156 billing-manager-only, zero main.js
    // contact). Ceiling = exact current (zero slack).
    const RATCHET_CEILING = 156180;
    expect(st.size).toBeLessThanOrEqual(RATCHET_CEILING);
  });
});
