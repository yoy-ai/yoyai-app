/**
 * P3-204 — the syntax guard must not blame a line of the caller's OWN script.
 *
 * Two live fleet rows (Brian, 2026-11-02) reached the generic tail:
 *   "FIX: one token in that line is in the wrong place … Fix THAT offset."
 * In both, the blamed line was a line of a `node -e` / `python3 -c` payload that
 * bash was reading as shell, because the payload had stopped being a payload:
 *   1. `node -e '<js>'` — the JS comment `the BROWSER's …` closed the single
 *      quoted string early; bash then complained about `page.evaluate()` on a
 *      later line of that same JavaScript.
 *   2. `python3 -c` at end of line — the flag never received its argument, so the
 *      Python was executed as shell and bash complained about `json.load(`.
 *
 * The guard now names both shapes and marks the blamed line as downstream noise.
 *
 * [2026-11-05 f249] Five replay() tests below run the REAL `bash -n` pre-flight,
 * which is a deliberate no-op on win32 (child-env.js returns { ok: true } — no
 * /bin/bash). They are skipped on Windows, not baselined red: the guard logic
 * itself is fully covered on macOS/Linux CI. Pure-function tests stay live on
 * all platforms.
 */

const assert = require("node:assert");

const { bashSyntaxCheck } = require("../../runtime/child-env");
const {
  inlinePayloadDiagnosis,
  flagWithoutArgument,
  payloadClosedEarly,
  parseTokenErrorLine,
} = require("../../runtime/loop-engine/shell-preflight/inline-payload");

// Brian 2026-11-02T05:25:30Z — same bytes at the break point: the apostrophe in
// `BROWSER's` closes the `node -e` payload, and the first thing bash then trips
// over is a `(` inside a LATER line of that same JavaScript.
const NODE_EARLY_CLOSE =
  "cd ~/YOY/source && node -e '\n" +
  'const fs=require("fs");\n' +
  'const a1=`const yoyRules = require("./eslint-rules/index.js");`;\n' +
  "/* [2026-11-02] Page-context callbacks — document/window are the BROWSER's ─────── */\n" +
  "// [2026-11-02] These modules pass closures to page.evaluate()/page.$$eval(),\n" +
  'if(!s.includes(a3)){console.error("MISS");process.exit(1);}\n' +
  "fs.writeFileSync(f,s);\n" +
  '\' && node --check eslint.config.js && echo "SYNTAX OK"';

// Brian 2026-11-02T07:51:52Z — same shape one level up: the flag is the last
// thing on line 1 and the script starts on line 2.
const PY_FLAG_NO_ARGUMENT =
  "ok=0; while read f; do python3 -c \n" +
  "import json\n" +
  "try:\n" +
  '    d=json.load(open("$f"))\n' +
  "except Exception:\n" +
  "    pass\n" +
  '" && ok=$((ok+1)); done < /tmp/sample.txt; echo "OK=$ok"';

function replay(cmd) {
  return bashSyntaxCheck(cmd);
}

// TODO(windows-variant): replay() runs the REAL `bash -n` pre-flight, which is a
// deliberate no-op on win32 (child-env.js returns { ok: true } — there is no
// /bin/bash). ONE owner for that predicate and its reason, so the five call
// sites below can never drift apart.
const NEEDS_REAL_BASH = process.platform === "win32";
const testBash = (name, fn) => test.skipIf(NEEDS_REAL_BASH)(name, fn);

describe("P3-204 the blamed line is downstream noise, and the guard says so", () => {
  describe("an inline script closed mid-word", () => {
    testBash("the real `node -e` row is diagnosed as an early close, not a stray token", () => {
      const r = replay(NODE_EARLY_CLOSE);
      assert.strictEqual(r.ok, false, "bash -n must still reject these bytes");
      assert.match(r.error, /^SHELL SYNTAX GUARD: NOTHING RAN/);
      assert.match(r.error, /closed EARLY/);
      // names the real defect: the apostrophe inside the script
      assert.match(r.error, /BROWSER/);
      assert.match(r.error, /MID-WORD/);
      // and says bash's own line is not the cause
      assert.match(r.error, /downstream noise, not the cause/);
      assert.match(r.error, /do not repair line \d+/);
      // the old lie is gone for this row
      assert.doesNotMatch(r.error, /one token in that line is in the wrong place/);
      // …and the shape that cannot go wrong is handed over
      assert.match(r.error, /save_file/);
    });

    testBash("the closing position it reports is measured, not guessed", () => {
      const r = replay(NODE_EARLY_CLOSE);
      const m = /closed by the one at line (\d+), column (\d+)/.exec(r.error);
      assert.ok(m, r.error);
      const lines = NODE_EARLY_CLOSE.split("\n");
      const line = Number(m[1]);
      const col = Number(m[2]);
      assert.strictEqual(lines[line - 1][col - 1], "'", "that offset is the apostrophe itself");
      assert.strictEqual(lines[line - 1][col], "s", "and it closed mid-word");
    });

    test("a quote that closes at a word boundary is a normal payload, never this lesson", () => {
      assert.strictEqual(replay("node -e 'console.log(1)' && echo done").ok, true);
      assert.strictEqual(payloadClosedEarly("node -e 'a\nb' ; echo hi", 5), null);
    });

    testBash("a quote inside a regex character class stays in the unpaired-quote family", () => {
      const cmd = "grep -oE 'relay\\.io[^\"']*|wss?://[^\"']*' /tmp/x.mjs | head -5";
      const r = replay(cmd);
      assert.strictEqual(r.ok, false);
      assert.doesNotMatch(r.error, /closed EARLY/);
      assert.match(r.error, /quote/);
    });
  });

  describe("a `-c`/`-e` flag that never received its script", () => {
    testBash("the real `python3 -c` row names the missing argument", () => {
      const r = replay(PY_FLAG_NO_ARGUMENT);
      assert.strictEqual(r.ok, false);
      assert.match(r.error, /`python3 -c` on line 1 never received its script/);
      assert.match(r.error, /takes its argument from the SAME line/);
      assert.match(r.error, /not the cause/);
      assert.doesNotMatch(r.error, /one token in that line is in the wrong place/);
      assert.match(r.error, /save_file/);
    });

    test("only interpreters, and only flags that require an argument, are diagnosed", () => {
      assert.strictEqual(flagWithoutArgument("docker run -e\nimport json\nd=json.load(", 3), null);
      assert.strictEqual(flagWithoutArgument("python3 -m\nimport json\nx=(1", 3), null);
      assert.notStrictEqual(flagWithoutArgument("python3 -c\nimport json\nx=(1", 3), null);
      // a flag with its argument on the same line is not this shape
      assert.strictEqual(flagWithoutArgument("python3 -c 'print(1)'\necho hi", 2), null);
    });
  });

  describe("nothing else changes", () => {
    testBash("the generic tail keeps its words for a genuinely misplaced token", () => {
      const r = replay("cat <<EOF\nbody\nEOF\necho )\n");
      assert.strictEqual(r.ok, false);
      assert.match(r.error, /in the wrong place/);
      // hedged, because bash's offset does not prove where the defect is
      assert.match(r.error, /closed EARLIER than you think/);
    });

    test("correct inline scripts still run", () => {
      assert.strictEqual(replay("python3 -c 'import sys;print(1)'").ok, true);
      const heredoc = "python3 - <<'EOF'\nimport json\nprint(json.dumps({}))\nEOF";
      assert.strictEqual(replay(heredoc).ok, true);
    });

    test("the diagnosis functions are pure and never throw", () => {
      for (const [cmd, err] of [
        [null, null],
        [undefined, undefined],
        [{}, 42],
        ["", ""],
        ["node -e 'x'", "nonsense"],
        ["\n\n\n", "line 2: syntax error near unexpected token `('"],
      ]) {
        assert.doesNotThrow(() => inlinePayloadDiagnosis(cmd, err));
        assert.strictEqual(inlinePayloadDiagnosis(cmd, err), null);
      }
      assert.strictEqual(parseTokenErrorLine("no line here"), 0);
      assert.strictEqual(parseTokenErrorLine("line 32: syntax error near unexpected token `('"), 32);
    });
  });
});
