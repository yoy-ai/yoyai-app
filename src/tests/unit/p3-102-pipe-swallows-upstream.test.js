/**
 * P3-102 — a pipeline reports only its LAST stage's status, so a dead producer
 * upstream is invisible and the parser's complaint is all the model ever sees.
 *
 * This closes the remainder P3-99 documented in its own header: "when curl sits
 * in a pipeline whose last stage returns 1, the wrapper reports that stage's
 * code, so refusal is not measurable and this module deliberately stays quiet
 * about the cause." It stayed quiet; nothing else spoke either.
 *
 * Fleet evidence (all six logs, byte-exact rows):
 *   GraceRoy     2026-10-28T11:39:27Z
 *     `curl -s http://localhost:9222/json 2>/dev/null | python3 -c "…json.load(sys.stdin)…"`
 *     → json.decoder.JSONDecodeError: Expecting value: line 1 column 1 (char 0)
 *     The port was CLOSED. `-s` and `2>/dev/null` deleted `curl: (7)`, and the
 *     pipeline hid exit 7, so neither curl's message nor P3-99's exit-7 rule
 *     could fire. The agent retried the same probe in new shapes.
 *   Brian        2026-10-27T12:08:13Z
 *     `cd ~/YOY/source && gh api repos/…/check-runs/… 2>&1 | python3 -c "…json.load(sys.stdin)…"`
 *     → same (char 0): `gh api` had failed, python got zero bytes.
 *   EvalInstance 2026-10-20T04:48:28Z `curl -s "https://api.openalex.org/…" | python3 -c "…"`
 *   EvalInstance 2026-10-19T14:16:36Z `curl -sL "https://en.wikipedia.org/w/api.php?…" | python3 -c "…"`
 *   Fay          2026-10-27T02:52:39Z `cat ~/YOY/Fay/tasks/scheduled.json 2>/dev/null | python3 -c "…"`
 *
 * Before this change the two answers the fleet produced for that shape were:
 *   - "Parsing failed — inspect the first bytes … the payload is not the format
 *     you assumed" (a payload that does not exist), and
 *   - "your inline script hit a syntax/runtime error — write it to a file first"
 *     (the script was correct; its INPUT never arrived).
 *
 * Contract (additive, hints only — execution untouched):
 *   - the EMPTY-payload class hint fires on the zero-byte measurement and must
 *     NOT claim a format problem, and must forbid try/except + `{}` defaults
 *   - the pipeline hint names the LEFT segment verbatim, says bash reports only
 *     the last stage's status, and tells the model to run that step alone
 *   - it quotes only the signature that is actually present (`char 0` for
 *     python, `Unexpected end of JSON input` for node/jq)
 *   - it names the silencing token when the left step had one
 *   - loopback: names host:port and, for 9222, the lane that starts Chrome
 *   - stays silent whenever the measurement is absent: no pipe, `|` only inside
 *     quotes, `||`, a non-interpreter last stage, a real payload error
 *     (KeyError), or a timeout
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const HINTS = path.join(__dirname, "..", "..", "runtime", "shell-hints.js");
const { attachShellHints, _topLevelPipes, _pipeSwallowedUpstream } = require(SRC);
const { shellHint } = require(HINTS);

const MAC = { platform: "darwin" };
const PIPE_CLAIM = /bash reports only the LAST stage's exit status for a pipeline/;

const PY_CHAR0 =
  "Traceback (most recent call last):\n" +
  '  File "<string>", line 3, in <module>\n' +
  "    tabs = json.load(sys.stdin)\n" +
  "json.decoder.JSONDecodeError: Expecting value: line 1 column 1 (char 0)";

/** The hint block the wrapper appended (empty string when it stayed quiet). */
function preflightFor(cmd, error) {
  const r = attachShellHints({ success: false, error }, cmd, MAC);
  const i = r.error.indexOf("\u{1F4A1} shell preflight:");
  return i === -1 ? "" : r.error.slice(i);
}

// ── Fleet rows, verbatim ────────────────────────────────────────────────────
const GRACE_9222 = [
  'curl -s http://localhost:9222/json 2>/dev/null | python3 -c "',
  "import sys, json",
  "tabs = json.load(sys.stdin)",
  "for t in tabs:",
  "    if t.get('type')=='page':",
  "        print(t.get('id'), '|', t.get('title'), '|', t.get('url'))",
  '"',
].join("\n");
const BRIAN_GH =
  "cd ~/YOY/source && gh api repos/mr173andy/sandbox/check-runs/122167816564 2>&1 | python3 -c \"import json,sys;d=json.load(sys.stdin);print('status:',d.get('status'))\"";
const EVAL_CURL =
  "cd /tmp && curl -sL \"https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=ASEAN&format=json&srlimit=10\" | python3 -c \"import json,sys; d=json.load(sys.stdin); print(d['query']['search'][0]['title'])\"";
const FAY_CAT = [
  'cat ~/YOY/Fay/tasks/scheduled.json 2>/dev/null | python3 -c "',
  "import json,sys",
  "d=json.load(sys.stdin)",
  "print('COUNT',len(d))",
  '"',
].join("\n");

describe("P3-102 pipeline exit status", () => {
  describe("the empty payload is named as EMPTY, not as a format problem", () => {
    it("class hint fires on char 0 and forbids swallowing the failure", () => {
      const h = shellHint(PY_CHAR0, "");
      assert.ok(h, "expected a class hint");
      assert.match(h, /EMPTY \(0 bytes\)/);
      assert.match(h, /not a format problem/);
      assert.match(h, /try\/except/); // must warn against the wrong fix
      assert.doesNotMatch(h, /the payload is not the format you assumed/);
    });

    it("node/jq truncated-input signature is also the empty-payload entry", () => {
      const h = shellHint("SyntaxError: Unexpected end of JSON input", "");
      assert.match(h, /EMPTY \(0 bytes\)/);
    });

    it("a REAL payload error still gets the format hint", () => {
      const h = shellHint("json.decoder.JSONDecodeError: Expecting ',' delimiter: line 1 column 42 (char 41)", "");
      assert.match(h, /inspect the first bytes/);
      assert.doesNotMatch(h, /EMPTY \(0 bytes\)/);
    });
  });

  describe("the pipeline hint names the left stage and the status rule", () => {
    it("GraceRoy 9222 row: curl refused, silenced twice, parser blamed", () => {
      const t = preflightFor(GRACE_9222, PY_CHAR0);
      assert.match(t, PIPE_CLAIM);
      assert.match(t, /received NOTHING/);
      // names the exact step to re-run, with its own status
      assert.match(t, /curl -s http:\/\/localhost:9222\/json 2>\/dev\/null; echo EXIT=\$\?/);
      // the silencing tokens are quoted, and `-sS` is the fix
      assert.match(t, /`-s` \+ `2>\/dev\/null`/);
      assert.match(t, /`-sS` prints the error line/);
      // the loopback fact, measured from the command
      assert.match(t, /localhost:9222/);
      assert.match(t, /nothing is listening on that port RIGHT NOW/);
      assert.match(t, /ensureChromeWithDebug/);
      // and the wrong fix is never suggested
      assert.doesNotMatch(t, /write it to a file first/);
    });

    it("Brian gh-api row: `2>&1` is preserved text, and `cd` travels with it", () => {
      const t = preflightFor(BRIAN_GH, PY_CHAR0);
      assert.match(t, PIPE_CLAIM);
      assert.match(t, /belongs to `python3`/);
      assert.match(t, /cd ~\/YOY\/source && gh api /);
      assert.doesNotMatch(t, /threw its own diagnostic away/); // 2>&1 keeps it
    });

    it("EvalInstance row: a remote URL is never claimed to be a local listener", () => {
      const t = preflightFor(EVAL_CURL, PY_CHAR0);
      assert.match(t, PIPE_CLAIM);
      assert.match(t, /en.wikipedia.org/);
      assert.doesNotMatch(t, /loopback request/);
    });

    it("Fay row: `cat … 2>/dev/null` — the redirect is named, the file is not invented", () => {
      const t = preflightFor(FAY_CAT, PY_CHAR0);
      assert.match(t, PIPE_CLAIM);
      assert.match(t, /tasks\/scheduled\.json 2>\/dev\/null; echo EXIT=\$\?/);
      assert.match(t, /`2>\/dev\/null`/);
    });

    it("node/jq proof uses its own signature, never `char 0`", () => {
      const t = preflightFor(
        "curl -s \"https://api.example.com/x\" | node -e \"let s='';process.stdin.on('data',d=>s+=d).on('end',()=>JSON.parse(s))\"",
        "SyntaxError: Unexpected end of JSON input",
      );
      assert.match(t, /belongs to `node`/);
      assert.match(t, /`Unexpected end of JSON input` means the stream ended/);
      assert.doesNotMatch(t, /char 0/);
    });
  });

  describe("stays silent when the measurement is absent", () => {
    it("no pipe at all", () => {
      assert.equal(
        _pipeSwallowedUpstream("python3 -c \"import json;print(json.load(open('/tmp/a.json')))\"", PY_CHAR0),
        null,
      );
    });

    it("a real payload error (KeyError) is not a producer failure", () => {
      const cmd =
        'curl -s "https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/Tween%2020/synonyms/JSON" | python3 -c "import sys,json;d=json.load(sys.stdin);print(d[\'InformationList\'])"';
      const err = "KeyError: 'InformationList'";
      assert.equal(_pipeSwallowedUpstream(cmd, err), null);
      assert.doesNotMatch(preflightFor(cmd, err), PIPE_CLAIM);
    });

    it("last stage is not an interpreter (`| head`, `| tee`)", () => {
      const cmd =
        'curl -s http://localhost:9222/json 2>/dev/null | python3 -c "import json,sys;json.load(sys.stdin)" | head -3';
      assert.equal(_pipeSwallowedUpstream(cmd, PY_CHAR0), null);
    });

    it("a `|` inside quotes is not a pipeline", () => {
      const cmd = 'echo "a | b" && python3 -c "import json,sys;json.load(sys.stdin)"';
      assert.equal(_pipeSwallowedUpstream(cmd, PY_CHAR0), null);
    });

    it("`||` is a boolean operator, not a pipe", () => {
      const cmd = "cat x.json || python3 -c \"import json;json.load(open('x.json'))\"";
      assert.deepEqual(_topLevelPipes(cmd), []);
      assert.equal(_pipeSwallowedUpstream(cmd, PY_CHAR0), null);
    });

    it("timeouts are not producer failures", () => {
      const cmd = 'curl -s http://localhost:9222/json | python3 -c "import json,sys;json.load(sys.stdin)"';
      assert.equal(_pipeSwallowedUpstream(cmd, "Command timed out after 120 seconds."), null);
    });

    it("a success result is returned untouched", () => {
      const r = { success: true, stdout: "ok" };
      assert.equal(attachShellHints(r, GRACE_9222, MAC), r);
    });
  });

  describe("_topLevelPipes", () => {
    it("finds real pipes and skips quoted/escaped ones", () => {
      assert.deepEqual(_topLevelPipes("a | b | c"), [2, 6]);
      assert.deepEqual(_topLevelPipes('grep "x|y" f | jq .'), [13]);
      assert.deepEqual(_topLevelPipes("a '|' | b"), [6]);
      assert.deepEqual(_topLevelPipes("a 2>&1 |& b"), [7]);
      assert.deepEqual(_topLevelPipes("a || b"), []);
      assert.deepEqual(_topLevelPipes("echo a\\|b"), []);
    });
  });
});
