/**
 * dna-tier-strong-guard.test.js — tier may never switch a strong recall off
 *
 * WHY (2026-12-05, PR #4935 merge-gate): the tier tie-break added by #4935 was
 *   score === bestScore && (e.tier||"A") < (best.tier||"A")
 * It did not compare `strong`. With a tier-B strong lesson and a tier-A
 * weak-only lesson at the same score, whichever came FIRST in the manifest won
 * the tier branch; when that was the weak lesson it overwrote bestStrong with 0,
 * the threshold check `sigFired && bestStrong === 0` returned null, and the whole
 * recall went dark for that failure.
 *
 * Measured on the merged bed before the guard, with a 2-entry fixture pack:
 *   strongFirst => NO-HINT(null)     <- recall off
 *   weakFirst   => zz-import-read     <- correct, only by manifest luck
 * Main (no tier logic) answered the strong lesson in both orders.
 *
 * Fixture rules learned the hard way (all five broke earlier probes):
 *   - dnaRecallHint reads <dnaDir>/manifest.json and <dnaDir>/<out> directly.
 *   - `out` is a STRING; the return value is a STRING hint (or null).
 *   - `path` is a STOP word and slugs only yield single words split on -/_ ,
 *     so topics used here are non-stop signature topics.
 *   - A 2-entry pack makes every token rare (weight 3): 6:6 is an exact tie.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");
const { dnaRecallHint, _resetIndex } = require(
  path.join(ROOT, "src/runtime/loop-engine/shell-preflight/dna-recall.js"),
);

const CMD = "verify path exists before import then fetch folder and read";
const OUT = "ENOENT: no such file or directory, open 'x.txt'";
const STRONG_B = { out: "zz-import-read.md", tier: "B", cats: ["c"] };
const STRONG_A = { out: "zz-import-read.md", tier: "A", cats: ["c"] };
const STRONG_A2 = { out: "zz-import-read-a.md", tier: "A", cats: ["c"] };
const WEAK_A = { out: "zz-verify-fetch.md", tier: "A", cats: ["c"] };

function pack(entries) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dna-tier-strong-"));
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ entries }));
  for (const e of entries) {
    fs.writeFileSync(
      path.join(dir, e.out),
      `---\nout: ${e.out}\ntier: ${e.tier}\n---\nRule: verify the path before use.\n`,
    );
  }
  return dir;
}

function recalled(entries) {
  const dir = pack(entries);
  try {
    const hint = dnaRecallHint(CMD, OUT, { dnaDir: dir });
    _resetIndex();
    if (typeof hint !== "string") return null;
    // The hint names the lesson without its .md suffix.
    const m = hint.match(/matches this failure: (\S+)/);
    return m ? m[1].replace(/\.md$/, "") : null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("dna-recall tier tie-break vs strong guard [TIER-STRONG-GUARD]", () => {
  afterEach(() => _resetIndex());

  it("a weak-only tier-A lesson never displaces a strong tier-B one (strong listed first)", () => {
    // Regression for the dark-recall case: 6:6 tie, tier branch used to hand
    // the win to the weak lesson and then null the whole hint.
    expect(recalled([STRONG_B, WEAK_A])).toBe("zz-import-read");
  });

  it("a weak-only tier-A lesson never displaces a strong tier-B one (weak listed first)", () => {
    expect(recalled([WEAK_A, STRONG_B])).toBe("zz-import-read");
  });

  it("the recall is never switched off by a tier decision", () => {
    const hint = dnaRecallHint(CMD, OUT, { dnaDir: pack([STRONG_B, WEAK_A]) });
    _resetIndex();
    expect(hint).toMatch(/^\[DNA recall\] A curated lesson matches this failure: zz-import-read(?![-\w])/);
  });

  it("same tier: strong beats weak even when the weak lesson is listed first (r217 guard intact)", () => {
    expect(recalled([WEAK_A, STRONG_A])).toBe("zz-import-read");
  });

  it("same strength: tier A beats tier B (the intended tier behaviour is preserved)", () => {
    expect(recalled([STRONG_B, STRONG_A2])).toBe("zz-import-read-a");
  });
});
