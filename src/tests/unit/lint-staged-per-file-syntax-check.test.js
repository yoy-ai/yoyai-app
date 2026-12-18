/**
 * lint-staged — per-file `node --check` guard (regression lock)
 *
 * WHY THIS EXISTS
 * ---------------
 * `lint-staged.config.js` runs the pre-commit syntax gate. Until the
 * 2026-11-09 02:20 tick it emitted:
 *
 *     node --check "a.js" "b.js" "c.js"
 *
 * MEASURED on node v24.20.0 (re-proved here in G1): `node --check good.js
 * bad.js` exits **0** — node checks ONLY the first file and treats the rest as
 * script arguments. So from the day that line was written, every staged file
 * after the first got no syntax check at all, and a syntactically broken file
 * could reach a commit while the gate reported success.
 *
 * The fix replaced it with a per-file shell for-loop. Nothing guarded the fix:
 * the only pre-existing lint-staged assertion (r154 G6) greps for PINNED
 * filename strings and never looks at the emitted command. So the silent no-op
 * could be reintroduced by a one-line "cleanup" and no test would notice.
 *
 * These tests pin the BEHAVIOUR, not the source text:
 *   G1  the node no-op premise is still true (if node changes, we hear about it)
 *   G2  the emitted command is per-file and FAILS on a bad 2nd file
 *   G3  good-only input still exits 0 (no false alarm on commits)
 *   G4  pinned files keep `node --check` (the gap disclosed in the 02:12 tick)
 *   G5  pinned files are still excluded from biome/eslint rewrites
 *   G6  paths containing a space survive the quoting
 */

const { describe, it, expect } = global;
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..", "..", "..");
const LS = path.join(ROOT, "lint-staged.config.js");
// [2026-11-09 04:49 tick] Key renamed by the 03:39 scope fix (c1b952f6e):
// "src/**/*.js" -> "**/*.js" so ALL 174 tracked .js outside src/ also get a
// pre-commit parse. These tests pin the handler's BEHAVIOUR, so they follow
// the key — re-anchored, not weakened: every G2-G7 assertion below is
// unchanged in intent (per-file check, pinned exclusion, space-quoting).
const GLOB = "**/*.js";

const GOOD_SRC = "const a = 1;\nmodule.exports = a;\n";
const BAD_SRC = "const a = ;;;\n";

const sh = (cmd) => spawnSync(cmd, { timeout: 120000, shell: "/bin/sh", cwd: ROOT, encoding: "utf8" });

const handler = () => {
  delete require.cache[require.resolve(LS)];
  const cfg = require(LS);
  return cfg[GLOB];
};

// Fixtures built at module load (no test hooks — this file must also load
// cleanly under a plain `node --check` / require, per the repo conventions).
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ls-perfile-"));
const spacedDir = path.join(tmp, "with space");
fs.mkdirSync(spacedDir, { recursive: true });
const good = path.join(tmp, "good.js");
const bad = path.join(tmp, "bad.js");
const goodSpaced = path.join(spacedDir, "good.js");
const badSpaced = path.join(spacedDir, "bad.js");
fs.writeFileSync(good, GOOD_SRC);
fs.writeFileSync(bad, BAD_SRC);
fs.writeFileSync(goodSpaced, GOOD_SRC);
fs.writeFileSync(badSpaced, BAD_SRC);
process.on("exit", () => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

describe("lint-staged per-file node --check", () => {
  it("G1: premise — plain multi-file node --check exits 0 despite a bad 2nd file", () => {
    const plain = sh(`${JSON.stringify(process.execPath)} --check ${JSON.stringify(good)} ${JSON.stringify(bad)}`);
    expect(plain.status).toBe(0);

    // ...and the same bad file alone DOES fail, which is what proves the no-op.
    const alone = sh(`${JSON.stringify(process.execPath)} --check ${JSON.stringify(bad)}`);
    expect(alone.status).not.toBe(0);
  });

  it("G2: emitted commands are per-file and fail on a bad 2nd file", () => {
    const cmds = handler()([good, bad]);
    const checks = cmds.filter((c) => c.startsWith("node --check"));

    // [2026-11-09 03:28 tick] This assertion used to require `/^for f in /`.
    // The 02:54 fix proved that shape can never run: lint-staged 16.4.0 parses
    // a STRING task with string-argv and spawns token[0] as the binary with no
    // shell, so `for f in …` was spawned as binary "for" and died with ENOENT —
    // blocking every commit that staged a src/**/*.js file. The shipped fix is
    // one `node --check "<file>"` per file. The INTENT is unchanged and still
    // pinned here: every staged file gets its own parse, so the bad 2nd file is
    // reached (that is what a multi-file `node --check a b` silently fails to
    // do — see G1) and failures are not swallowed.
    expect(checks.length).toBe(2);
    expect(checks[0]).toContain(good);
    expect(checks[1]).toContain(bad);

    // The bad file is the SECOND one: it must still be reached and must fail.
    const r = sh(checks[1]);
    expect(r.status).not.toBe(0);
  });

  it("G3: good-only input passes (no false alarm on a real commit)", () => {
    const cmds = handler()([good, path.join(tmp, "good2.js")]);
    fs.writeFileSync(path.join(tmp, "good2.js"), GOOD_SRC);
    expect(sh(cmds[0]).status).toBe(0);
  });

  it("G4: pinned files still receive node --check (02:12 gap stays closed)", () => {
    const pinned = "src/renderer/js/index-inline-families.js";
    const cmds = handler()([pinned]);

    expect(cmds.length).toBe(1); // no biome/eslint rewrite
    expect(cmds[0]).toContain("node --check");
    expect(cmds[0]).toContain(pinned);
  });

  it("G5: mixed set — check covers both, biome/eslint only the unpinned one", () => {
    const unpinned = "src/runtime/sdk/turn-settlement.js";
    const pinned = "src/renderer/js/connect-render.js"; // in the C99 pin batch
    const cmds = handler()([unpinned, pinned]);

    // [03:28 tick] 3 -> 4: the 02:54 per-file fix emits one `node --check`
    // per file (a single task with two paths would apply to only the first —
    // G1), so two files = 2 checks + biome + eslint.
    const checks = cmds.filter((c) => c.startsWith("node --check"));
    const rewrites = cmds.filter((c) => !c.startsWith("node --check"));

    expect(checks.length).toBe(2);
    expect(rewrites.length).toBe(2);

    // G4 for the mixed case: the syntax gate must cover EVERY staged file.
    expect(checks[0]).toContain(unpinned);
    expect(checks[1]).toContain(pinned);

    // Rewrites must never touch a pinned file (that is the whole point of PINNED).
    expect(rewrites[0]).toMatch(/^biome format --write /);
    expect(rewrites[1]).toMatch(/^eslint --fix /);
    for (const c of rewrites) {
      expect(c).toContain(unpinned);
      expect(c).not.toContain(pinned);
    }
  });

  it("G6: paths containing a space survive the quoting", () => {
    const cmds = handler()([goodSpaced, badSpaced]);
    const checks = cmds.filter((c) => c.startsWith("node --check"));

    // [03:28 tick] per-file: index 0 is the well-formed spaced path, index 1 is
    // the broken one. Both must be individually addressable (one command each),
    // otherwise quoting/spawn bugs hide behind the other file.
    expect(checks.length).toBe(2);
    expect(sh(checks[0]).status).toBe(0);
    expect(sh(checks[1]).status).not.toBe(0); // badSpaced is 2nd -> must be reached
  });

  it("G7: empty staged list emits nothing", () => {
    expect(handler()([])).toEqual([]);
  });
});
