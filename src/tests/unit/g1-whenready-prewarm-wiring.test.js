// [re-anchor 2026-12-21 — Charles, Rosetta guard] whenready-orchestrator.js touched (one delayed require('./rosetta-guard') call after createWindow); no assertion moved — suite re-run green.
// [re-anchor 2026-12-09 — Hugo, email IMAP credential bridge] src/main.js touched (loadImapCredentials ctx key only — one added hand-off line, no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
// g1-whenready-prewarm-wiring.test.js — G1 2026-10-24
//
// WHY THIS TEST EXISTS (real regression, not hypothetical):
//   AME C198 (commit e74afe7f, 2026-10-22 11:11) moved the boot pre-warm block
//   out of main.js into src/main/whenready-prewarm.js. The replacement in
//   main.js was a COMMENT ONLY — the require() call was never added. Result:
//   for two days every instance ran without modelProbe.warmupOracle() and
//   without the 45s Kokoro pre-warm, so the first 🔊 paid the full 20-30s
//   Python-spawn + 82MB model cold start that the original code existed to avoid.
//
//   Nothing caught it because no test asserted the *wiring*, only the module's
//   existence. This test closes that hole for every whenready-* extraction:
//   a module that exists but is never called is a dead feature, not dead code.

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const MAIN = fs.readFileSync(path.join(REPO, "src/main.js"), "utf8");
// AME C481 2026-10-31: whenReady body → src/main/whenready-orchestrator.js — the prewarm
// wiring is valid from EITHER file (C188 guard-extended main+module precedent).
const ORCH = fs.readFileSync(path.join(REPO, "src/main/whenready-orchestrator.js"), "utf8");
const bootWired = (needle) => MAIN.includes(needle) || ORCH.includes(needle);
const BOOT_SRC = MAIN.includes('require("./main/whenready-prewarm")') ? MAIN : ORCH;

describe("G1 — whenready prewarm is WIRED, not just extracted", () => {
  test("boot actually calls whenready-prewarm (main.js or orchestrator — C481 moved body)", () => {
    expect(bootWired('require("./main/whenready-prewarm")') || bootWired('require("./whenready-prewarm")')).toBe(true);
  });

  test("the call passes both documented deps (modelProbe + aw)", () => {
    const spell = MAIN.includes('require("./main/whenready-prewarm")')
      ? 'require("./main/whenready-prewarm")'
      : 'require("./whenready-prewarm")';
    const idx = BOOT_SRC.indexOf(spell);
    expect(idx).toBeGreaterThan(-1);
    const call = BOOT_SRC.slice(idx, idx + 120);
    expect(call).toMatch(/\{\s*modelProbe\s*,\s*aw\s*\}/);
  });

  test("prewarm module still performs BOTH halves of the original work", () => {
    const src = fs.readFileSync(path.join(REPO, "src/main/whenready-prewarm.js"), "utf8");
    expect(src).toMatch(/warmupOracle\s*\(/); // oracle metadata warmup
    expect(src).toMatch(/isKokoroAlive|startKokoroWorker/); // TTS worker pre-warm
  });

  test("no whenready-* module is orphaned (extracted but never required anywhere)", () => {
    const dir = path.join(REPO, "src");
    const mods = fs
      .readdirSync(path.join(dir, "main"))
      .filter((f) => f.startsWith("whenready-") && f.endsWith(".js"))
      .map((f) => f.replace(/\.js$/, ""));

    // A module is wired if ANY src file requires it — main.js directly, or a
    // sibling (whenready-comm.js requires whenready-comm-helpers, which is valid).
    const sources = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith(".js")) sources.push(fs.readFileSync(p, "utf8"));
      }
    };
    walk(dir);
    const all = sources.join("\n");

    const orphans = mods.filter((m) => !all.includes(`whenready-${m.replace(/^whenready-/, "")}"`));
    expect(orphans).toEqual([]);
  });
});
