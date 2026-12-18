/**
 * P3-68 — a ".pdf" that is really an HTML page.
 *
 * 14h fleet audit (2026-10-29 12:01) — ONE agent (Fay, ame3 shopfitter), FOUR
 * snapshots, FOUR separate turns, all the same shape:
 *
 *   2026-10-27T20:51:35Z  20:51   python3 << 'EOF'  … PdfReader(p)
 *   2026-10-28T12:06:24Z  12:06   python3 - <<'EOF' … PdfReader(p)
 *   2026-10-28T12:40:22Z  12:40   python3 -c "…"    … PdfReader(p)
 *   2026-10-28T14:46:40Z  14:46   python3 -c "…"    … PdfReader(p)
 *
 * Every one failed on pypdf's very first line:
 *
 *   invalid pdf header: b'<!DOC'
 *   EOF marker not found
 *
 * `<!DOC` is `<!DOCTYPE html>` — the downloaded "PDF" is a web page (consent
 * wall / error page) saved under a .pdf name. pypdf refuses such a file by
 * design, so the only useful next move is to STOP feeding it pypdf. Instead the
 * rows collected shell-shape advice — "write it to a file first", "`;`
 * multi-statement lines are unreliable", "the heredoc body DID reach the
 * interpreter" — each of which sends the model to reshape a command whose
 * transport was fine, one turn per filename.
 *
 * Gate is pypdf's own header line, so nothing fires without it. Purely
 * additive: no command is modified, rejected, or re-run.
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints, _pdfHeaderHint } = require(SRC);

// hintsFor/MAC live in the single owner since C420 (5 byte-copies folded there);
// this 6th identical copy pre-dated that census — same slice, same output.
const { MAC, hintsFor } = require("../helpers/shell-hint-harness.js");

function contains(hay, needle) {
  return hay.indexOf(needle) !== -1;
}

// ── real fleet rows (byte-exact heads, from ~/YOY/Fay/system/failure-log.jsonl)
const HEREDOC_CMD =
  "cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && python3 - <<'EOF'\n" +
  "from pypdf import PdfReader\nimport re\ndef txt(p):\n    r=PdfReader(p); return re.sub(r'\\s+',' ', ' '.join([pg.extract_text() or '' for pg in r.pages]))\nEOF";
const HEREDOC_ERR =
  "invalid pdf header: b'<!DOC'\nEOF marker not found\nTraceback (most recent call last):\n" +
  '  File "<stdin>", line 6, in <module>\n  File "<stdin>", line 4, in txt\n' +
  '  File "/opt/homebrew/lib/python3.14/site-packages/pypdf/_reader.py", line 154, in __init__\n' +
  "    self._initialize_stream(stream)\n" +
  "[cmd] Command failed: cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && python3 - <<'EOF'";

const INLINE_CMD =
  'cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && python3 -c "\n' +
  "import re\nfrom pypdf import PdfReader\n" +
  "r2 = PdfReader('data/sources/nt-health-hairdressing-guidelines.pdf')\n" +
  'print(r2.pages)"';
const INLINE_ERR =
  "invalid pdf header: b'<!DOC'\nEOF marker not found\nTraceback (most recent call last):\n" +
  '  File "<string>", line 13, in <module>\n' +
  "    r2 = PdfReader('data/sources/nt-health-hairdressing-guidelines.pdf')\n" +
  '  File "/opt/homebrew/lib/python3.14/site-packages/pypdf/_reader.py", line 154, in __init__\n' +
  "    self._initialize_stream(stream)\n" +
  '[cmd] Command failed: cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && python3 -c "';

// ── 1. the two real rows ───────────────────────────────────────────────────

test("P3-68: the hint reads the first bytes and says the file is NOT a PDF", () => {
  for (const [err, cmd] of [
    [HEREDOC_ERR, HEREDOC_CMD],
    [INLINE_ERR, INLINE_CMD],
  ]) {
    const h = hintsFor(err, cmd);
    assert.match(h, /FILE IS NOT A PDF/, "must say the file is not a PDF");
    assert.match(h, /<!DOC/, "must quote the bytes pypdf refused");
    assert.match(h, /HTML\/XML page/, "must name what those bytes are");
  }
});

test("P3-68: it forbids the one move the agent kept making (another filename)", () => {
  const h = hintsFor(HEREDOC_ERR, HEREDOC_CMD);
  assert.match(h, /do NOT retry PdfReader with other filenames/);
  assert.match(h, /do not reshape the shell/, "shell shape is not the problem here");
});

test("P3-68: the triage probe covers every faked .pdf in one turn", () => {
  const h = hintsFor(INLINE_ERR, INLINE_CMD);
  assert.match(h, /head -c 60/, "must print the magic bytes of each candidate");
  assert.match(h, /grep -vi 'PDF document'/, "or filter `file` output to the impostors");
  assert.match(h, /curl -L -A/, "and how to download it for real");
  assert.match(h, /browser tool/, "a login/consent page needs a session");
});

test("P3-68: the wrong-lead shell hints are suppressed", () => {
  // The generic "write it to a file first" line would contradict the diagnosis.
  const heredocHints = hintsFor(HEREDOC_ERR, HEREDOC_CMD);
  assert.ok(
    !contains(heredocHints, "write it to a file first"),
    "a fully-explained failure must not also get the generic re-save line",
  );
  // The `;` line fired on the `;` INSIDE a quoted python body (row 14:46).
  const inlineHints = hintsFor(INLINE_ERR, INLINE_CMD);
  assert.ok(
    !contains(inlineHints, "multi-statement lines are unreliable"),
    "no `;` advice when the header line already explains the failure",
  );
});

// ── 2. other magic bytes ───────────────────────────────────────────────────

test("P3-68: a zip renamed to .pdf is named as a zip, not as HTML", () => {
  const err = "invalid pdf header: b'PK\\x03\\x04\\x14\\x00'\nEOF marker not found\n";
  assert.match(hintsFor(err, "python3 -c \"from pypdf import PdfReader; PdfReader('a.pdf')\""), /ZIP container/);
});

test("P3-68: a zero-byte file says the download never wrote anything", () => {
  const hit = _pdfHeaderHint("invalid pdf header: b''\nEOF marker not found\n");
  assert.strictEqual(hit.kind, "notpdf");
  assert.match(hit.looks, /EMPTY file/);
});

test("P3-68: an unknown prefix quotes the bytes instead of guessing", () => {
  const hit = _pdfHeaderHint("invalid pdf header: b'\\x00\\x01GARBAGE-xyz'\n");
  assert.strictEqual(hit.kind, "notpdf");
  assert.match(hit.looks, /not a PDF/);
  assert.match(hit.looks, /GARBAGE/);
});

// ── 3. the truncated-transfer branch ───────────────────────────────────────

test("P3-68: `EOF marker not found` alone means a truncated transfer", () => {
  const err = 'EOF marker not found\nTraceback (most recent call last):\n  File "<stdin>", line 3, in <module>\n';
  const hit = _pdfHeaderHint(err);
  assert.strictEqual(hit.kind, "truncated", "valid header + no trailer ⇒ cut short, not HTML");
  const h = hintsFor(err, "python3 -c \"from pypdf import PdfReader; PdfReader('x.pdf')\"");
  assert.match(h, /TRUNCATED/);
  assert.match(h, /content-length/, "must compare sizes before re-reading");
  assert.ok(!contains(h, "FILE IS NOT A PDF"), "must not claim HTML when the header was valid");
});

// ── 4. negative controls: silence when the evidence is absent ──────────────

test("P3-68: unrelated failures get no pdf advice", () => {
  assert.strictEqual(_pdfHeaderHint(""), null);
  assert.strictEqual(_pdfHeaderHint("ls: /tmp/x.pdf: No such file or directory"), null);
  assert.ok(!contains(hintsFor("ls: /tmp/x.pdf: No such file or directory", "ls /tmp/x.pdf"), "NOT A PDF"));
  assert.ok(
    !contains(hintsFor("Exit code 1 with no stderr. Last output:\nfoo", "python3 probe.py"), "invalid pdf header"),
  );
});

test("P3-68: a successful call stays byte-identical", () => {
  const r = { success: true, output: "invalid pdf header: b'<!DOC'" };
  assert.strictEqual(attachShellHints(r, HEREDOC_CMD, MAC), r);
});
