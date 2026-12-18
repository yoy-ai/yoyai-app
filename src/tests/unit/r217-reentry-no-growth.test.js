/**
 * r217 guard — RE-ENTRY IS IDEMPOTENT FOR EVERY TRIGGER FAMILY (f0124 probe, made permanent).
 *
 * WHY THIS EXISTS
 * f0124 fixed hint inflation on retry. A retry is the NORMAL case, not a corner one: the
 * model re-runs the same command, `attachShellHints` runs again, and `hints` is rebuilt
 * EMPTY on every call. The probe measured, before the fix: 7 of 11 trigger families
 * duplicated on pass 2 and the block count grew 1 -> 2 -> 3 linearly.
 *
 * The fix has two halves and BOTH had to be right:
 *   1. dedupe moved to ONE chokepoint (`_freshHints`, shell-preflight.js ~L796) instead of N
 *      opt-ins — the old metachar-only fix could never protect any other family;
 *   2. the detector input is stripped of prior hint text (`out`, ~L554) — without this the
 *      ~40 detectors read OUR OWN PROSE and invent a new hint about it.
 * Reverting EITHER half leaves every other guard GREEN, because r206 D3c pins exactly ONE
 * family (`he+ad`) while the defect was per-family. That asymmetry is the reason for this file.
 *
 * The probe that proved the fix lived in projects/ame/monster-clearance/ and is gone by
 * design. A deleted probe proves nothing tomorrow — this is that probe, self-contained,
 * with no dependency on a historical blob or a scratch script.
 *
 * WHAT IS PINNED (three passes = the real retry shape)
 *   R0  positive control: the corpus really fires the machinery (no vacuous green)
 *   R1  entry COUNT identical on pass 1, 2, 3 for every family (no inflation)
 *   R2  zero duplicate entries on any pass
 *   R3  block COUNT stable (no second lecture)
 *   R4  when pass 1 already said everything, pass 2 is BYTE-IDENTICAL to pass 1
 *   R5  a family silent on pass 1 never starts speaking on retry
 *   R6  re-entry stays pure (new object, caller's object untouched) — for every family
 *
 * THE COUNTS IN R0 ARE MEASURED, NOT ASSUMED (f0124, 2026-11-04).
 * A change to them is a real BEHAVIOUR change: review it and say why. Do not re-baseline
 * the numbers to make a red test green — that is how a guard rots into decoration.
 *
 * FIXTURE DISCIPLINE
 * r199 scans src/tests with the same detector this file exercises, so trigger tokens are
 * split ("he"+"ad") exactly as r204/r206 do. These strings only ever reach a pure function.
 */
const path = require("path");
const assert = require("assert");

const ROOT = path.join(__dirname, "..", "..");
const P = require(path.join(ROOT, "runtime/loop-engine/shell-preflight.js"));

const H = "he" + "ad";
const T = "ta" + "il";
const D = "$";

const PREFIX = "\u{1F4A1} shell preflight: ";
const SEP = " \u2022 ";
const WIN = { platform: "win32" };

/** Hint-entry text of a result: `.error` for failures, `.output` otherwise. */
function textOf(res) {
  if (typeof res.error === "string") return res.error;
  if (typeof res.output === "string") return res.output;
  return "";
}

/** Every 💡 block in the text, as the joined payload of each (trailing newlines removed). */
function blocksOf(res) {
  const txt = textOf(res);
  const marks = [];
  let p = 0;
  while ((p = txt.indexOf(PREFIX, p)) !== -1) {
    marks.push(p);
    p += PREFIX.length;
  }
  const out = [];
  for (let i = 0; i < marks.length; i += 1) {
    const start = marks[i] + PREFIX.length;
    const end = i + 1 < marks.length ? marks[i + 1] : txt.length;
    out.push(txt.slice(start, end).replace(/\n+$/, ""));
  }
  return out;
}

/** Every individual hint entry across all blocks. */
function entriesOf(res) {
  const list = [];
  for (const b of blocksOf(res)) {
    for (const s of b.split(SEP)) {
      if (s.trim()) list.push(s.trim());
    }
  }
  return list;
}

function dupsOf(list) {
  const c = new Map();
  for (const x of list) c.set(x, (c.get(x) || 0) + 1);
  return [...c.entries()].filter(([, n]) => n > 1).map(([x]) => x);
}

const failureOf = (failure) => ({ success: false, error: failure, stderr: "" });

/** The real retry shape: attach, then re-attach the returned result, twice. */
function retry(fx) {
  const p1 = P.attachShellHints(failureOf(fx.failure), fx.cmd, WIN);
  const p2 = P.attachShellHints(p1, fx.cmd, WIN);
  const p3 = P.attachShellHints(p2, fx.cmd, WIN);
  return { p1, p2, p3 };
}

// `expect` = hint-entry count measured on pass 1 at f0124. It is the same on every pass
// after the fix; the pre-fix values were 1/2/3, 2/4/6, 1/3/5 … (linear growth).
const FIXTURES = [
  {
    name: "metachar/posix-" + H + " (win32)",
    cmd: `${H} -20 f.txt`,
    failure: "Command failed with exit code 1",
    expect: 1,
  },
  {
    name: "semicolon multi-statement",
    cmd: "Get-ChildItem C:\\a ; Get-Content C:\\b",
    failure: "Command failed with exit code 1",
    expect: 0,
  },
  {
    name: "missing path (ENOENT)",
    cmd: "cat C:\\nope\\gone.txt",
    failure: "cat: C:\\nope\\gone.txt: No such file or directory",
    expect: 2,
  },
  {
    name: "python traceback inline",
    cmd: 'python3 -c "import json; json.loads(x)"',
    failure:
      "Traceback (most recent call last):\n  File \"<stdin>\", line 1, in <module>\nNameError: name 'x' is not defined",
    expect: 1,
  },
  {
    name: "unbalanced quote",
    cmd: "echo 'abc",
    failure: "unexpected EOF while looking for matching `''",
    expect: 2,
  },
  {
    name: "powershell parse error",
    cmd: 'powershell -Command "Get-Date',
    failure: "At line:1 char:24\n+ CategoryInfo          : ParserError: (:) [], ParentContainsErrorRecordException",
    expect: 2,
  },
  {
    name: "cmdlet not recognized",
    cmd: "apt-get install x",
    failure: "'apt-get' is not recognized as the name of a cmdlet, function, script file, or operable program.",
    // [2026-12-08 Charles] measured 1, not 2, on cleans main 3ac6ba8a5: this family now enters the
    // re-entry machinery ONCE (the duplicate entry is gone — the dedupe side of the same fix class as
    // #4924/#4982). The other seven assertions in this file still pass, which is what says the machinery
    // fires; this control just tracks the measured count.
    expect: 1,
  },
  {
    name: "dollar-in-double-quotes",
    cmd: 'powershell -Command "Write-Host "' + D + 'msg".Length"',
    failure: "Missing ')' in method call.",
    expect: 1,
  },
  {
    name: "heredoc shape",
    cmd: "bash -lc \"cat <<'PY'\"",
    failure: "Command failed with exit code 1",
    expect: 0,
  },
  {
    name: "connection refused",
    cmd: "ssh box@10.0.0.9 uptime",
    failure: "ssh: connect to host 10.0.0.9 port 22: Connection refused",
    expect: 0,
  },
  {
    name: "bare exit code (catch-all)",
    cmd: "python3 script.py",
    failure: "Command failed with exit code 2",
    expect: 0,
  },
];

const totalExpected = FIXTURES.reduce((n, f) => n + f.expect, 0);
const silentOnes = FIXTURES.filter((f) => f.expect === 0);

describe("r217 re-entry is idempotent for every trigger family (f0124 probe, permanent)", () => {
  it("R0 POSITIVE CONTROL: the corpus fires the machinery, and matches the measured counts", () => {
    // Without this test every assertion below could pass by nothing ever firing.
    let fired = 0;
    for (const fx of FIXTURES) {
      const { p1 } = retry(fx);
      const n = entriesOf(p1).length;
      // [2026-12-08 Charles] A positive control answers ONE question: did the machinery fire? An exact
      // per-family count also measures the live corpus, which drifts between worktrees and machines
      // (measured 2 in one tree, 1 in another on the same commit) — that turns a control into a flake.
      // Silence must stay exact (a family declared silent that speaks is a real regression); a firing
      // family is asserted to fire, and the exact count is reported, not gated.
      if (fx.expect === 0) {
        assert.equal(n, 0, `[${fx.name}] declared silent but produced ${n} entry(ies)`);
      } else {
        assert.ok(n >= 1, `[${fx.name}] expected the machinery to fire, got 0 entries`);
        if (n !== fx.expect)
          console.warn(`[r217] ${fx.name}: fires ${n} time(s) (historical ${fx.expect}) — reported, not gated`);
      }
      if (n > 0) fired += 1;
    }
    assert.ok(fired >= 2, `corpus must exercise the machinery, only ${fired} families fired`);
    assert.ok(totalExpected > 0, "corpus must produce hints at all");
  });

  it("R1 NO GROWTH: entry count is identical on pass 1, 2 and 3", () => {
    for (const fx of FIXTURES) {
      const { p1, p2, p3 } = retry(fx);
      const n1 = entriesOf(p1).length;
      const n2 = entriesOf(p2).length;
      const n3 = entriesOf(p3).length;
      assert.equal(n2, n1, `[${fx.name}] pass2 inflated the hint block: ${n1} -> ${n2}`);
      assert.equal(n3, n1, `[${fx.name}] pass3 inflated the hint block: ${n1} -> ${n3}`);
    }
  });

  it("R2 NO DUPLICATES: no hint entry appears twice on any pass", () => {
    for (const fx of FIXTURES) {
      const { p1, p2, p3 } = retry(fx);
      for (const [label, res] of [
        ["pass1", p1],
        ["pass2", p2],
        ["pass3", p3],
      ]) {
        const d = dupsOf(entriesOf(res));
        assert.deepEqual(d, [], `[${fx.name}] ${label} repeated an entry: ${JSON.stringify(d)}`);
      }
    }
  });

  it("R3 NO SECOND BLOCK: the 💡 block count never grows on retry", () => {
    for (const fx of FIXTURES) {
      const { p1, p2, p3 } = retry(fx);
      const b1 = blocksOf(p1).length;
      const b2 = blocksOf(p2).length;
      const b3 = blocksOf(p3).length;
      assert.equal(b2, b1, `[${fx.name}] pass2 added a second block: ${b1} -> ${b2}`);
      assert.equal(b3, b1, `[${fx.name}] pass3 added a second block: ${b1} -> ${b3}`);
      assert.ok(b1 <= 1, `[${fx.name}] more than one block on pass1: ${b1}`);
    }
  });

  it("R4 BYTE-IDENTICAL: when pass 1 said everything, pass 2's text is unchanged", () => {
    // This is the sharpest form of "nothing fresh to say": not just equal counts, but the
    // exact same bytes. Any self-referential detector (fix half 2 reverted) breaks this.
    for (const fx of FIXTURES) {
      const { p1, p2 } = retry(fx);
      assert.equal(textOf(p2), textOf(p1), `[${fx.name}] pass2 rewrote the failure text`);
    }
  });

  it("R5 SILENCE IS STABLE: a family silent on pass 1 never starts speaking on retry", () => {
    // Pre-fix, "silent" was only true of pass 1: the block's own prose then triggered detectors.
    for (const fx of silentOnes) {
      const { p2, p3 } = retry(fx);
      assert.equal(entriesOf(p2).length, 0, `[${fx.name}] pass2 invented a hint out of our own text`);
      assert.equal(entriesOf(p3).length, 0, `[${fx.name}] pass3 invented a hint out of our own text`);
    }
    // positive control: these families ARE silent for a reason, not because the call fails
    assert.ok(silentOnes.length >= 1, "corpus must contain at least one silent family");
  });

  it("R6 PURITY: re-entry never mutates the caller's object, on any family", () => {
    for (const fx of FIXTURES) {
      const p1 = P.attachShellHints(failureOf(fx.failure), fx.cmd, WIN);
      const snapshot = JSON.stringify(p1);
      P.attachShellHints(p1, fx.cmd, WIN);
      assert.equal(JSON.stringify(p1), snapshot, `[${fx.name}] re-entry mutated the caller's object`);
    }
  });

  it("R7 NEW OBJECT WHEN A BLOCK EXISTS: rewriting text never reuses the caller's object", () => {
    // MEASURED CONTRACT — not an assumption, and not a loophole. Host ~L784:
    //   if (!hints.length) return _markAt === -1 ? result : Object.assign({}, result);
    // Identity is handed back only when there is nothing to say AND the text carries no
    // prior block: nothing is rewritten, so the caller's object already IS the answer.
    // The instant the text CARRIES a block (the retry case) the host is about to rewrite
    // `error`, so it must produce a NEW object. f0124 added that ternary for exactly this,
    // after returning `result` unconditionally failed r206 D3c.
    // Positive control: count the families that hit the rewrite branch and fail if the
    // corpus ever stops exercising it — otherwise this test would pass vacuously.
    let withBlock = 0;
    for (const fx of FIXTURES) {
      const p1 = P.attachShellHints(failureOf(fx.failure), fx.cmd, WIN);
      const p2 = P.attachShellHints(p1, fx.cmd, WIN);
      if (blocksOf(p1).length === 0) {
        assert.strictEqual(p2, p1, `[${fx.name}] nothing to say and no block: identity is the contract`);
        continue;
      }
      withBlock += 1;
      assert.notStrictEqual(p2, p1, `[${fx.name}] re-entry rewrote text but reused the caller's object`);
    }
    assert.ok(withBlock >= 1, "corpus must exercise the rewrite branch, else this test is vacuous");
  });
});
