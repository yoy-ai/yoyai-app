/**
 * [P3-153 2026-11-01 fleet audit] The `bash -n` guard is a pre-execution
 * refusal, and it was the last one still dressed as a shell-shape failure.
 *
 * P3-144 stood the shape hints down for PROTECTED ZONE refusals and P3-151 did
 * the same for the executor's own pre-spawn gates (M2 `timeout` prefix, M5 python
 * heredoc, abort, declined approval). `bashSyntaxCheck` in runtime/child-env.js —
 * which writes the command to a temp copy and runs `/bin/bash -n` before anything
 * is spawned — was not on that list. Replaying EVERY SHELL SYNTAX GUARD row in the
 * fleet failure logs (6 agents, 5 days, 18 rows) through attachShellHints() added
 * a hint to 18 of 18:
 *
 *   • 6 rows got "`;` multi-statement lines are unreliable in this shell wrapper"
 *     — a claim about a transport that was never exercised, on a line bash
 *     refused at parse time. DavidParker 2026-10-28T23:01:35Z, Eric
 *     2026-10-29T02:30:48Z, Fay 2026-10-31T17:12:07Z, GraceRoy 17:17:29Z and
 *     18:00:28Z, HugoDay 23:16:00Z.
 *   • 9 rows got "unbalanced quote/heredoc — prefer writing the script to a file
 *     (save_file) and executing it instead": the one remedy that cannot work
 *     here, because the guard had just run that exact check on a byte-identical
 *     copy. Brian 2026-10-31T04:25:08Z, Eric ×6 on 2026-10-27, GraceRoy
 *     20:29:09Z, HugoDay 08:26:53Z.
 *
 * Separately, the guard's own text wasted a turn on the most decidable cause in
 * the fleet. HugoDay 2026-10-31T23:15:52Z sent
 *
 *   python3 - <<'EOF'\nimport json,time\nlock=json.load(open('…'))\n…\nEOF
 *
 * as ONE line — every intended line break arrived as the two characters `\` + `n`
 * — so `<<'EOF'` was followed by the word `EOFnimport`, no heredoc body opened,
 * and the Python was parsed as shell: bash died at `(` in `json.load(open(...))`.
 * The guard repeated bash's blame on the `(`, the model "fixed" the paren, and 8
 * seconds later re-sent a 33 KB command mangled with `\\\\"` escapes.
 *
 * Contract now:
 *   • the guard opens with NOTHING RAN, states which lines bash counted and whose
 *     copy it read, and names a cause it can prove from the bytes;
 *   • an escaped-newline collapse is named as such, and the fix is NOT "repair the
 *     parenthesis";
 *   • an unpaired quote names the quote and says outright that saving the same
 *     bytes to a file cannot help;
 *   • no shape hint is ever appended to a guard refusal.
 */
const assert = require("node:assert");
const path = require("path");

const { bashSyntaxCheck } = require("../../runtime/child-env.js");
const preflight = require("../../runtime/loop-engine/shell-preflight.js");
const { isPolicyBlockText } = require("../../runtime/loop-engine/shell-preflight/policy-block.js");

const { attachShellHints } = preflight;
const { MAC, hintsFor } = require("../helpers/shell-hint-harness.js");

// The exact HugoDay 2026-10-31T23:15:52Z payload: one line, literal backslash-n.
const COLLAPSED_HEREDOC =
  "python3 - <<'EOF'\\nimport json,time\\nlock=json.load(open('/Users/macmini1/YOY/HugoDay/AME/.cycle-lock.json'))\\n" +
  "now=time.time()\\nprint('lock:',json.dumps(lock))\\nprint('beat_age:',round(now-lock.get('beat',0),1))\\nEOF";

// The same script the way it was meant to arrive.
const REAL_HEREDOC =
  "python3 - <<'EOF'\n" +
  "import json,time\n" +
  "lock=json.load(open('/Users/macmini1/YOY/HugoDay/AME/.cycle-lock.json'))\n" +
  "print('lock:',json.dumps(lock))\n" +
  "EOF";

// Fay 2026-10-31T17:12:07Z — a `'` inside `[^"']` closes the string early.
const FAY_QUOTE =
  "curl -s 'https://shopfitter.com.au/salon-fit-out/nsw/' --max-time 10 | grep -c 'photoband'; " +
  "curl -s 'https://shopfitter.com.au/salon-fit-out/nsw/' --max-time 10 | grep -o 'riah-hair[^\"']*' | head -2";

// GraceRoy 2026-10-31T17:17:29Z — same shape, on a local html dump.
const GRACE_QUOTE =
  "grep -o 'https://[a-z0-9-]*\\.myshopify\\.com' /tmp/pm_home_mobile.html | sort -u | head -3; " +
  "grep -o 'cdn/shop/files[^\"']*' /tmp/pm_home_mobile.html | head -2";

// TODO(windows-variant): bash -n syntax guard — needs unix shell (Ivan/Jason lane)
describe.skipIf(process.platform === "win32")("P3-153 the syntax guard owns its own failure", () => {
  describe("the escaped-newline collapse is named, not bash's offset", () => {
    test("the real HugoDay row is diagnosed as literal backslash-n", () => {
      const r = bashSyntaxCheck(COLLAPSED_HEREDOC);
      assert.strictEqual(r.ok, false);
      assert.match(r.error, /CAUSE FOUND/);
      assert.match(r.error, /ONE line/);
      assert.match(r.error, /backslash \+ n/);
      // The old text sent the model to the parenthesis; the paren is Python.
      assert.match(r.error, /do not repair the parenthesis/);
      // …and it hands over the shape that cannot collapse.
      assert.match(r.error, /save_file/);
    });

    test("the correct multi-line script is untouched (guard must not block it)", () => {
      assert.strictEqual(bashSyntaxCheck(REAL_HEREDOC).ok, true);
    });

    test("literal \\n without a heredoc is a normal command, never this lesson", () => {
      // printf writes a literal backslash-n on purpose — one line, no heredoc.
      assert.strictEqual(bashSyntaxCheck("printf 'a\\nb' | od -c").ok, true);
    });

    test("real newlines plus an unclosed heredoc does not get the collapse lesson", () => {
      // bash -n only WARNS on an unterminated heredoc and still exits 0, so this
      // command is never refused — measured, not assumed. The previous
      // `if (r.ok === false)` wrapper was dead (r.ok is true), so this test had
      // been passing with zero assertions since 4f2a081a0.
      const r = bashSyntaxCheck("cat <<EOF\nbody\n");
      assert.strictEqual(r.ok, true, "unterminated heredoc is a bash warning, not a parse refusal");
      assert.doesNotMatch(String(r.error || ""), /backslash \+ n/);
    });
  });

  describe("an unpaired quote: name it, and do not send the same bytes to a file", () => {
    test("Fay's real row names the single quote", () => {
      const r = bashSyntaxCheck(FAY_QUOTE);
      assert.strictEqual(r.ok, false);
      assert.match(r.error, /single quote \('\)/);
    });

    test("GraceRoy's real row does too", () => {
      const r = bashSyntaxCheck(GRACE_QUOTE);
      assert.strictEqual(r.ok, false);
      assert.match(r.error, /single quote \('\)/);
    });

    test("the quote fix never promises save_file, and says why not", () => {
      const r = bashSyntaxCheck("echo 'oops");
      assert.match(r.error, /pair or escape THAT quote/);
      assert.match(r.error, /will NOT help/);
      assert.match(r.error, /byte-identical copy/);
      assert.doesNotMatch(r.error, /save_file to a \.sh/);
    });
  });

  describe("the message never claims more than bash proved", () => {
    test("opens with NOTHING RAN and says no step needs re-running", () => {
      const r = bashSyntaxCheck(FAY_QUOTE);
      assert.match(r.error, /^SHELL SYNTAX GUARD: NOTHING RAN/);
      assert.match(r.error, /no step of it needs re-running/);
    });

    test("the temp path is explained instead of left as a dead end", () => {
      const r = bashSyntaxCheck("echo 'oops");
      assert.match(r.error, /copy of your command/);
      assert.match(r.error, /already deleted/);
      assert.doesNotMatch(r.error, /yoy-bashn-/, "the model is not sent to a temp file it never made");
    });

    test("a token error on a real multi-line command is not called 'ran out of input'", () => {
      const r = bashSyntaxCheck("cat <<EOF\nbody\nEOF\necho )\n");
      assert.strictEqual(r.ok, false);
      assert.doesNotMatch(r.error, /ran out of input/);
      assert.match(r.error, /in the wrong place/);
    });
  });

  describe("no shape hint is appended to a guard refusal (P3-144/151 rule)", () => {
    for (const [name, cmd] of [
      ["Fay unpaired quote", FAY_QUOTE],
      ["GraceRoy unpaired quote", GRACE_QUOTE],
      ["HugoDay collapsed heredoc", COLLAPSED_HEREDOC],
      [
        "GraceRoy `;` chain with an unclosed double quote",
        'echo "== SITEMAP BLOG =="; curl -s -L https://puremarble.com.au/sitemap.xml | grep -o \'<loc>[^<]*</loc>\' | grep -i blog | head -5; echo; echo "== BLOG ARTICLES sitemap ==',
      ],
      ["Eric nested ssh/wsl quoting", 'ssh host \'wsl -d Ubuntu-24.04 bash -lc "ls -la /mnt/c"'],
    ]) {
      test(name, () => {
        const r = bashSyntaxCheck(cmd);
        assert.strictEqual(r.ok, false);
        assert.strictEqual(hintsFor(r.error, cmd), "", "a refusal must carry no shell-shape advice");
      });
    }

    test("the first-line rule still lets a real failure keep its hints", () => {
      // A command that REALLY failed can quote our marker further down; only a
      // refusal that OPENS with it is treated as one.
      const real = "ls /nope\nbash: line 1: something\nSHELL SYNTAX GUARD: quoted in a log";
      assert.strictEqual(isPolicyBlockText(real), false);
      assert.notStrictEqual(
        hintsFor("ls: /nope: No such file or directory\nSHELL SYNTAX GUARD: quoted in a log", "ls /nope ; true"),
        "",
      );
    });
  });
});
