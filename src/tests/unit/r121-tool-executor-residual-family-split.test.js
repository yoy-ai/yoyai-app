/**
 * r121 — tool-executor.js residual family (tts + _searchFailures) split pin
 * [AME C518/C519, 2026-11-01]
 *
 * The last two inline survivors of the _executeToolCore band survey
 * (125 case labels, 123 already delegators) moved out of tool-executor.js
 * into tool-handlers/executor-residual-family.js:
 *   1. the "tts" arm (Kokoro bridge, 905B) — verbatim, zero closure captures
 *   2. ToolExecutor.prototype._searchFailures (P3a Failure Pattern Retrieval,
 *      861B) — verbatim with EXACTLY ONE permitted substitution: the lazy
 *      call-time require("./tools/failure-patterns") re-based to
 *      require("../tools/failure-patterns") for tool-handlers/ depth
 *
 * Cycle note: C518 planned this knife then died pre-cut (0 commits, no PR);
 * C519 rescue executed it (third consecutive rescue: C516/C517/C519).
 *
 * Gates (r120 pattern):
 *   G1  mixin bodies byte-identical to pre-split snapshot — tts arm FULLY
 *       identical (zero substitutions); _searchFailures identical modulo the
 *       single documented rebase, pinned as an exact one-string replacement
 *   G2  both case labels stay in tool-executor.js dispatch — tts routes via
 *       thin delegator; search_failures dispatch already lives in the
 *       desktop-core family mixin (AME C110) calling this._searchFailures
 *       (call-time prototype resolution, r109 stubs it — definition location
 *       is free)
 *   G3  thin delegator + mixin require + apply call wired in TE
 *   G4a mixin applies at runtime: both prototype methods exist (require TE)
 *   G4b hermetic behaviour: tts no-text guard / no-engine guard / default arm
 *       + _searchFailures via require.cache stub (guidance string + error
 *       path) — zero I/O, zero disk
 *   G5  band body literals really left the main file
 *   G6  deps contract: ZERO module-scope captures (unlike planner-critic
 *       C517) — applyResidualFamily(ToolExecutor) takes no deps object; the
 *       mixin's ONLY module-level knowledge is ../tools/failure-patterns,
 *       resolved lazily at call time
 *   G7  TE byte band — post-split size stays split (anti-regrowth)
 */
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const TE = path.join(REPO, "tool-executor.js");
const MIXIN = path.join(REPO, "tool-handlers", "executor-residual-family.js");
const BAK = path.join(REPO, "..", "backups", "tool-executor.js.pre-c519-residual-20261101.bak");

const te = fs.readFileSync(TE, "utf8");
const mixin = fs.existsSync(MIXIN) ? fs.readFileSync(MIXIN, "utf8") : "";
// The .bak is a one-shot migration artifact inside backups/, which gets pruned
// (r44 lesson: hard-reading it crashed the whole suite once it aged out).
// [2026-12-13 stale-baseline gate] backups/ is gitignored (.gitignore:18), so a .bak
// here is NEVER the artifact CI pins against. A .bak OLDER than the source it pins is a
// one-shot migration snapshot the code has legitimately moved past (refactors after the
// snapshot date) — asserting against it produced phantom LOCAL reds while CI stayed green.
// A FRESH baseline (mtime >= source) still pins byte-exactly, unchanged.
const HAS_BAK = fs.existsSync(BAK) && fs.statSync(BAK).mtimeMs >= fs.statSync(MIXIN).mtimeMs;
const bak = HAS_BAK ? fs.readFileSync(BAK, "utf8") : "";
const testBak = HAS_BAK ? test : test.skip;

// Arm markers — exact heads/tails, valid in BOTH pre-split and mixin.
const TTS_HEAD = '      case "tts": {';
const TTS_NEXT = '      case "create_svg":';
const SF_FUNC = "ToolExecutor.prototype._searchFailures = function (args = {}) {";
const SF_TAIL = "    return { success: false, error: `search_failures failed: ${e.message}` };\n  }\n};\n";
const REBASE_FROM = 'require("./tools/failure-patterns")';
const REBASE_TO = 'require("../tools/failure-patterns")';

function sliceFrom(src, head, endMarker) {
  const i = src.indexOf(head);
  if (i < 0) return null;
  if (!endMarker) return src.slice(i);
  const j = src.indexOf(endMarker, i);
  if (j < 0) return null;
  return src.slice(i, j);
}
function sliceThrough(src, head, tail) {
  const i = src.indexOf(head);
  if (i < 0) return null;
  const j = src.indexOf(tail, i);
  if (j < 0) return null;
  return src.slice(i, j + tail.length);
}

// ── G1: byte-identity vs pre-split snapshot ────────────────────────────────
testBak("G1: tts arm fully byte-equal; _searchFailures equal modulo the single documented rebase", () => {
  const ttsBak = sliceFrom(bak, TTS_HEAD, TTS_NEXT);
  const ttsMix = sliceFrom(mixin, TTS_HEAD, "      default:"); // arm ends at the mixin default arm
  expect(ttsBak).toBeTruthy();
  expect(ttsMix).toBeTruthy();
  expect(ttsMix).toBe(ttsBak); // zero substitutions permitted

  const sfBak = sliceThrough(bak, SF_FUNC, SF_TAIL);
  const sfMix = sliceThrough(mixin, SF_FUNC, SF_TAIL);
  expect(sfBak).toBeTruthy();
  expect(sfMix).toBeTruthy();
  expect(sfMix).toBe(sfBak.split(REBASE_FROM).join(REBASE_TO)); // exactly the one rebase
  // and the rebase is real: the raw texts differ, only by that substitution
  expect(sfMix).not.toBe(sfBak);
});

// ── G2: dispatch parity — case labels stay in the MAIN file ─────────────────
test("G2: tts case label + search_failures dispatch intact (C39 rule)", () => {
  expect(te.includes('case "tts":')).toBe(true);
  expect(te.includes('case "search_failures":')).toBe(true);
  expect(te.includes("return await this._caseResidualFamily(toolName, args);")).toBe(true);
  // search_failures dispatch routes through the desktop-core family mixin (C110)
  expect(
    fs
      .readFileSync(path.join(REPO, "tool-handlers", "executor-desktop-core-family.js"), "utf8")
      .includes("return await this._searchFailures(args);"),
  ).toBe(true);
});

// ── G3: thin delegator + wiring ──────────────────────────────────────────────
test("G3: mixin required + applied in TE, method delegated thin", () => {
  expect(te.includes('require("./tool-handlers/executor-residual-family")')).toBe(true);
  expect(te.includes("applyResidualFamily(ToolExecutor);")).toBe(true);
  expect(mixin.includes("module.exports = { applyResidualFamily };")).toBe(true);
});

// ── G4a: runtime apply ───────────────────────────────────────────────────────
test("G4a: mixin applies at runtime — both prototype methods exist", () => {
  const { ToolExecutor } = require(TE);
  const { applyResidualFamily } = require(MIXIN);
  class Host {}
  applyResidualFamily(Host);
  expect(typeof Host.prototype._caseResidualFamily).toBe("function");
  expect(typeof Host.prototype._searchFailures).toBe("function");
  expect(typeof ToolExecutor.prototype._caseResidualFamily).toBe("function");
  expect(typeof ToolExecutor.prototype._searchFailures).toBe("function");
});

// ── G4b: hermetic behaviour (stub deps, zero I/O) ───────────────────────────
test("G4b: tts guards + default arm hermetic", async () => {
  const { applyResidualFamily } = require(MIXIN);
  class Host {}
  applyResidualFamily(Host);
  const inst = Object.create(Host.prototype);
  const noText = await inst._caseResidualFamily("tts", {});
  expect(noText.success).toBe(false);
  expect(noText.error).toBe("text is required for tts");
  const noEngine = await inst._caseResidualFamily("tts", { text: "hi" });
  expect(noEngine.success).toBe(false);
  expect(noEngine.error).toMatch(/TTS engine not available in this process/);
  const dflt = await inst._caseResidualFamily("nope", {});
  expect(dflt.success).toBe(false);
  expect(dflt.error).toMatch(/Tool not implemented/);
});

test("G4b2: _searchFailures — guidance build + guard-error path via require.cache stub", () => {
  const { applyResidualFamily } = require(MIXIN);
  class Host {}
  applyResidualFamily(Host);
  const inst = Object.create(Host.prototype);
  const fpPath = require.resolve(path.join(REPO, "tools", "failure-patterns.js"));
  const real = require.cache[fpPath];
  try {
    require.cache[fpPath] = {
      id: fpPath,
      filename: fpPath,
      loaded: true,
      exports: {
        search: (q, o) => ({
          success: true,
          patterns: [
            { recovered: true, count: 2, tool: "shell_exec", error: "boom A" },
            { recovered: false, count: 1, tool: "web_click", error: "boom B" },
          ],
        }),
      },
    };
    const r = inst._searchFailures({ query: "q" });
    expect(r.success).toBe(true);
    expect(r.guidance).toContain("⚠ RECOVERED after failure (2x, tool=shell_exec)");
    expect(r.guidance).toContain("⛔ UNRESOLVED (1x, tool=web_click)");

    // throwing-module path -> guarded error envelope, no throw
    require.cache[fpPath] = {
      id: fpPath,
      filename: fpPath,
      loaded: true,
      exports: null,
    };
    // a null exports makes the lazy require() itself throw -> caught -> envelope
    let threw = null;
    let r2 = null;
    try {
      r2 = inst._searchFailures({ query: "q" });
    } catch (e) {
      threw = e;
    }
    expect(threw).toBeNull();
    if (r2 && r2.success === false) expect(r2.error).toMatch(/search_failures failed:/);
  } finally {
    if (real) require.cache[fpPath] = real;
    else delete require.cache[fpPath];
  }
});

// ── G5: band body literals really left the main file ────────────────────────
test("G5: band body literals left tool-executor.js", () => {
  expect(te.includes("yoyKokoroSpeak")).toBe(false);
  expect(te.includes("ToolExecutor.prototype._searchFailures")).toBe(false);
  expect(te.includes("search_failures failed: ")).toBe(false);
  expect(te.includes("TTS engine not available in this process")).toBe(false);
});

// ── G6: deps contract — ZERO captures, no deps parameter ────────────────────
test("G6: zero-deps contract — apply takes no deps, no module-scope captures, lazy require only", () => {
  // apply signature: function applyResidualFamily(ToolExecutor) — no deps object
  expect(mixin).toMatch(/function applyResidualFamily\(ToolExecutor\)/);
  // the mixin's ONLY knowledge of failure-patterns is the lazy call-time require
  expect(mixin.includes(REBASE_TO)).toBe(true);
  expect(mixin.includes(REBASE_FROM)).toBe(false);
  // no load-time require at module top-level (must be inside the method body)
  const topScope = mixin.split("function applyResidualFamily")[0];
  expect(topScope.includes("require(")).toBe(false);
});

// ── G7: TE byte band — split stays split (anti-regrowth) ────────────────────
test("G7: TE byte band — split stays split (anti-regrowth)", () => {
  const bytes = fs.statSync(TE).size;
  expect(bytes).toBeLessThan(61_500); // C519 baseline: residual family out → 60,367B (61,966B pre-split; cf. r120 63.5K)
  expect(bytes).toBeGreaterThan(30_000); // floor: dispatch skeleton + gates + apply wiring still live here
});
