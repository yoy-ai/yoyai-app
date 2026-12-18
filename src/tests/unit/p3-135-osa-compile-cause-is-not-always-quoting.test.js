/**
 * P3-135 — the `(-2741)` hint asserted a cause it could not see.
 *
 * The catch-all branch (`osa-syntax-inline`) tells the agent: "This is a QUOTING
 * error in the source, not a shell error: the shell stripped or kept a quote the
 * AppleScript parser needed … write the body with `save_file`". Two fleet shapes
 * make that provably false, and both are guaranteed white turns because nothing
 * in the advice can fix what actually broke:
 *
 *  1. `osascript <<'TAG'` — a heredoc fed STRAIGHT to osascript. There is no
 *     quoting step: measured on this box (macOS 15, 2026-10-31),
 *     `osascript <<'EOF'` with a body holding `$HOME` and `it's` returns both
 *     VERBATIM, while `osascript <<EOF` expanded `$HOME`. So a quoted delimiter
 *     means the bytes reached the parser untouched and only a grammar error is
 *     left. Fleet: GraceRoy 2026-10-31T05:34:11.883Z sent `osascript << 'EOF' 2>&1`
 *     and got `552:558: Expected “if”, etc. but found “repeat”` — the old text
 *     blamed the shell, and `save_file` cannot change a construct.
 *
 *  2. `found end of script` — the parser walked off the END of the source while
 *     still expecting something, which is a missing `end` (or an unclosed
 *     string), never a transport problem. Measured, same box:
 *        unclosed `tell`   → `39:39: Expected “end” or “end tell” but found end of script.`
 *        unclosed string   → `14:14: Expected “"” but found end of script.`
 *     Fleet: Fay 2026-10-31T00:25:01.989Z (`repeat with w in windows` … two
 *     `end repeat`, no `end tell`) and GraceRoy 2026-10-29T10:04:09.632Z
 *     (`Expected “"” but found end of script`) both got the QUOTING text.
 *
 * Behaviour locks:
 *  1. a quoted-delimiter heredoc is diagnosed as a GRAMMAR error in the body,
 *     the `CHARACTER RANGE` semantics are stated, `save_file` is NOT pushed, and
 *     the word QUOTING never appears.
 *  2. an unquoted delimiter names the expansion the shell performed and offers
 *     `<<'TAG'` as the fix — a real transport cause keeps a transport hint.
 *  3. `found end of script` names the missing closer (block) or the unclosed
 *     string literal, and never claims a quoting or shell problem.
 *  4. an `osascript -e` body, an `osascript file.applescript`, and a wrapper
 *     `.sh` keep their previous diagnoses byte-for-byte.
 *  5. nothing outside osascript's own signature starts matching.
 */
const assert = require("assert");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { attachShellHints, _osaHint } = require(path.join(ROOT, "src/runtime/loop-engine/shell-preflight.js"));

const MAC = { platform: "darwin" };

function hints(err, cmd) {
  return _osaHint(cmd, err) || null;
}

// ── GraceRoy 2026-10-31T05:34:11.883Z — heredoc straight into osascript ─────
const HD_CMD =
  "osascript << 'EOF' 2>&1\n" +
  'tell application "Google Chrome"\n' +
  '  set tabInfo to ""\n' +
  "  set w to window 1\n" +
  "  set n to count of tabs of w\n" +
  "  repeat with i from 1 to n\n" +
  "    set tabInfo to tabInfo & i\n" +
  "  end repeat\n" +
  "  tabInfo\n";
const HD_ERR =
  "Exit code 1 with no stderr. Last output:\n" +
  "552:558: syntax error: Expected “if”, etc. but found “repeat”. (-2741)\n" +
  "[cmd] Command failed: osascript << 'EOF' 2>&1";

// ── Fay 2026-10-31T00:25:01.989Z — `tell` never closed ─────────────────────
const EOF_CMD =
  'osascript -e \'tell application "Google Chrome"\n' +
  'set tabInfo to ""\n' +
  "repeat with w in windows\n" +
  "  repeat with t in tabs of w\n" +
  '    set tabInfo to tabInfo & (URL of t) & " :: " & (title of t) & linefeed\n' +
  "  end repeat\n" +
  "end repeat\n" +
  "tabInfo' 2>&1";
const EOF_ERR =
  "Exit code 1 with no stderr. Last output:\n" +
  "211:211: syntax error: Expected end of line, etc. but found end of script. (-2741)\n" +
  '[cmd] Command failed: osascript -e \'tell application "Google Chrome"';

// ── GraceRoy 2026-10-29T10:04:09.632Z — string literal left open ───────────
const STR_ERR =
  "Exit code 1 with no stderr. Last output:\n" +
  '14:14: syntax error: Expected “"” but found end of script. (-2741)\n' +
  "[cmd] Command failed: osascript << 'EOF'";

describe("P3-135 an osascript compile failure is not always a quoting problem", () => {
  describe("(a) a quoted heredoc is delivered byte-for-byte", () => {
    it("calls it a grammar error and kills the QUOTING claim", () => {
      const hit = hints(HD_ERR, HD_CMD);
      assert.ok(hit, "a (-2741) heredoc row must still be diagnosed");
      assert.strictEqual(hit.kind, "osa-syntax-heredoc");
      assert.ok(
        !/This is a QUOTING error/.test(hit.text) && !/shell stripped or kept a quote/.test(hit.text),
        `must not repeat the false claim:\n${hit.text}`,
      );
      assert.ok(/BYTE FOR BYTE/.test(hit.text), "must say the bytes arrived untouched");
      assert.ok(/no quote could have been stripped/.test(hit.text), "must refute the stripping story");
      assert.ok(/GRAMMAR error in the body/.test(hit.text));
      assert.ok(/Expected “if”, etc\. but found “repeat”/.test(hit.text), "must quote the parser's own words");
    });

    it("states the character-range semantics and forbids the identical retry", () => {
      const hit = hints(HD_ERR, HD_CMD);
      assert.ok(/CHARACTER RANGE/.test(hit.text), "offset is a range, not a line:col");
      assert.ok(/first line AFTER the `osascript` line/.test(hit.text), "must say where counting starts");
      assert.ok(/reproduces the same error/.test(hit.text), "re-sending unchanged buys the same failure");
      assert.ok(!/save_file/.test(hit.text), "copying the body buys nothing when the body is the input");
    });

    it("carries the hint through attachShellHints and suppresses `this command DID run`", () => {
      const out = attachShellHints({ success: false, error: HD_ERR, stderr: "" }, HD_CMD, MAC).error || "";
      assert.ok(out.includes("💡 shell preflight:"), "must carry a hint block");
      assert.ok(!out.includes("this command DID run"), `nothing compiled, nothing ran:\n${out}`);
      assert.ok(/BYTE FOR BYTE/.test(out));
    });
  });

  describe("(b) an unquoted delimiter DID expand the body — that is a real cause", () => {
    it("names the expansion and offers the quoted form", () => {
      const cmd = HD_CMD.replace("<< 'EOF'", "<<EOF");
      const hit = hints(HD_ERR, cmd);
      assert.strictEqual(hit.kind, "osa-syntax-heredoc-unquoted");
      assert.ok(/UNQUOTED delimiter/.test(hit.text));
      assert.ok(/DID expand/.test(hit.text), "must say the shell rewrote the body");
      assert.ok(/<<'EOF'/.test(hit.text), "must offer the quoted form");
      assert.ok(!/BYTE FOR BYTE/.test(hit.text), "the body was NOT delivered verbatim here");
    });

    it("does not fire when the `<<` lives inside an -e body", () => {
      const cmd = `osascript -e 'tell application "Terminal" to do script "head <<EOF"'`;
      const hit = hints(HD_ERR, cmd);
      assert.notStrictEqual(hit.kind, "osa-syntax-heredoc");
      assert.notStrictEqual(hit.kind, "osa-syntax-heredoc-unquoted");
    });

    it("does not fire for a python heredoc that merely mentions osascript", () => {
      const cmd = `cd /tmp && python3 - <<'EOF'\nimport subprocess\nprint("osascript called below")\nEOF`;
      const hit = hints(HD_ERR, cmd);
      assert.notStrictEqual(hit.kind, "osa-syntax-heredoc");
    });
  });

  describe("(c) `found end of script` means the SOURCE ran out", () => {
    it("names the unclosed block (Fay: `tell` opened, two `end repeat`, no `end tell`)", () => {
      const hit = hints(EOF_ERR, EOF_CMD);
      assert.strictEqual(hit.kind, "osa-unclosed-source");
      assert.ok(
        !/This is a QUOTING error/.test(hit.text) && !/shell stripped or kept a quote/.test(hit.text),
        `must not repeat the false claim:\n${hit.text}`,
      );
      assert.ok(/ran out of SOURCE/.test(hit.text));
      assert.ok(/end repeat/.test(hit.text) && /end tell/.test(hit.text), "must name both halves of the pair");
      assert.ok(/missing `end`/.test(hit.text), "must prescribe the missing closer");
      assert.ok(/cannot produce a missing `end`/.test(hit.text), "must refuse the file/quote detour");
      assert.ok(!/save_file/.test(hit.text), "a missing `end` survives any copy");
    });

    it("names an unterminated string when the parser wanted a quote", () => {
      const hit = hints(STR_ERR, HD_CMD);
      assert.strictEqual(hit.kind, "osa-unclosed-source");
      assert.ok(/closing quote/.test(hit.text), "must say a string literal was left open");
      assert.ok(
        !/This is a QUOTING error/.test(hit.text) && !/shell stripped or kept a quote/.test(hit.text),
        `must not repeat the false claim:\n${hit.text}`,
      );
    });

    it("is transport-independent — the same answer for a file callback", () => {
      const err =
        "/tmp/t.applescript:39:39: script error: Expected “end” or “end tell” but found end of script. (-2741)";
      const hit = hints(err, 'osascript "/tmp/t.applescript"');
      assert.strictEqual(hit.kind, "osa-syntax-file", "the file form keeps naming the file");
    });
  });

  describe("(d) the shapes that were already right keep their exact answer", () => {
    it("keeps the -e / stdin catch-all, save_file included", () => {
      const cmd = 'osascript -e \'tell application "Google Chrome"\nreturn st & "x"\nend tell\'';
      const hit = hints("45:46: syntax error: Expected class name but found “&”. (-2741)", cmd);
      assert.strictEqual(hit.kind, "osa-syntax-inline");
      assert.ok(/QUOTING error/.test(hit.text), "an inline -e body keeps its quoting diagnosis");
      assert.ok(/save_file/.test(hit.text));
    });

    it("keeps the file form", () => {
      const hit = hints(
        "/tmp/p7.applescript:180:182: script error: Expected expression but found “st”. (-2741)",
        'osascript "/tmp/p7.applescript"',
      );
      assert.strictEqual(hit.kind, "osa-syntax-file");
      assert.ok(/CHARACTER 180/.test(hit.text));
    });

    it("keeps the wrapper .sh form", () => {
      const hit = hints(
        "39:41: syntax error: Expected expression but found “st”. (-2741)",
        "chmod +x /tmp/gsc_nav.sh && /tmp/gsc_nav.sh",
      );
      assert.strictEqual(hit.kind, "osa-syntax-wrapper");
      assert.ok(/heredoc BODY inside/.test(hit.text));
    });
  });

  describe("(e) precision — nothing else starts matching", () => {
    const NEG = [
      ["bash token error", "line 39: syntax error near unexpected token `;;'"],
      ["python syntax", '  File "/tmp/x.py", line 39, in <module>\nSyntaxError: invalid syntax'],
      ["node stack", "SyntaxError: Unexpected token '}'\n    at /tmp/x.js:12:34"],
      ["plain exit code", "Exit code 1 with no stderr. Last output:"],
    ];
    for (const [name, err] of NEG) {
      it(`stays silent for ${name}`, () => {
        assert.strictEqual(hints(err, "grep -q foo /tmp/x"), null);
      });
    }

    it("does not steal a -1700 coercion row", () => {
      const hit = hints(
        "/tmp/p12_verify_cells.js: execution error: Error: Error: Can't convert types. (-1700)",
        "osascript -l JavaScript /tmp/p12_verify_cells.js",
      );
      assert.strictEqual(hit.kind, "osa-type-coercion");
    });

    it("does not steal a -2700 mixed-language row", () => {
      const hit = hints(
        "1:1: syntax error: Return statements are only valid inside functions. (-2700)",
        "osascript -e 'return 1'",
      );
      assert.strictEqual(hit.kind, "osa-jxa-in-applescript");
    });
  });
});
