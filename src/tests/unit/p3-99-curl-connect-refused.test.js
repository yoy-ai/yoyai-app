/**
 * P3-99 — `curl -s` on a closed loopback port: exit 7 with NO diagnostic.
 *
 * (Known remainder: when curl sits in a pipeline whose last stage returns 1, the
 * wrapper reports that stage's code, so refusal is not measurable and this
 * module deliberately stays quiet about the cause.)
 *
 * Fleet evidence (14h window, Brian + GraceRoy, 2026-10-28T11:39Z →
 * 2026-10-29T09:48Z): 11 rows whose command was a hand-rolled probe of Chrome's
 * DevTools port, every one returning `Exit code 7 with no stderr. No output.`
 * or `Exit code 7 with no stderr. Last output: http_code=000`.
 *
 * Two separate defects made that a white turn each time:
 *   1. `-s` is a suppressor exactly like `2>/dev/null` (P3-86), but
 *      `_SELF_SILENCE_TOKENS` only knew shell redirections — so the sentence
 *      curl prints for exit 7 (`curl: (7) Failed to connect … Couldn't connect
 *      to server`) was deleted by the caller and never replaced.
 *   2. Nothing in the hint set knew that exit 7 on loopback means "nothing is
 *      listening". The P3-63 catch-all filed it as "the exit code is simply the
 *      last command's own status … read the output above" — advice to read
 *      output that does not exist — so the model re-probed the same port in
 *      five different shapes instead of starting the thing that owns it.
 *
 * Contract (additive, hints only — execution untouched):
 *   - fires ONLY on curl + exit 7 (or curl's own `(7)` sentence)
 *   - fires ONLY when the URL host is loopback; a remote host is NOT a
 *     local-listener fact and must stay silent
 *   - names the real port, and for 9222 names the lane that actually starts
 *     Chrome (`web_navigate` → CDP lane → `ensureChromeWithDebug()`)
 *   - `-sS` / `--silent --show-error` / `-v` keep the error line → no
 *     "you deleted your diagnostic" claim (the message is already there)
 *   - never fires on timeouts, on non-curl commands, or when the result succeeded
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints, _connectRefusedHint, _curlSilenceToken } = require(SRC);

const MAC = { platform: "darwin" };
const REFUSED = /TCP connect was REFUSED/;

/** The hint text the wrapper appended (empty string when it stayed quiet). */
function hintsFor(cmd, error) {
  const r = attachShellHints({ success: false, error }, cmd, MAC);
  return r.error.startsWith(error) ? r.error.slice(error.length) : "";
}

// ── Fleet rows, verbatim ────────────────────────────────────────────────────
const VERBOSE_PROBE = "curl -s --max-time 5 http://127.0.0.1:9222/json/version";
const VERBOSE_PROBE_ERR = "Exit code 7 with no stderr. No output.";

const MIXED_CHAIN =
  'lsof -i :9222 -P -n 2>/dev/null | head -5; echo "---exit: $?"; ' +
  'curl -s --max-time 4 -o /dev/null -w "http_code=%{http_code}\\n" http://127.0.0.1:9222/json/version';
const MIXED_CHAIN_ERR = "Exit code 7 with no stderr. Last output:\n---exit: 0\nhttp_code=000";

const GRACE_PIPE =
  'curl -s http://localhost:9222/json 2>/dev/null | python3 -c "\nimport sys, json\nprint(len(json.load(sys.stdin)))\n"';
const GRACE_PIPE_ERR = "Exit code 1 with no stderr. Last output:\n";

describe("P3-99 — curl exit 7 on loopback", () => {
  it("measures the refusal and names the lane that starts Chrome", () => {
    const got = hintsFor(VERBOSE_PROBE, VERBOSE_PROBE_ERR);
    assert.match(got, REFUSED, "must state that the connect was refused");
    assert.match(got, /127\.0\.0\.1 port 9222/, "must name the measured host and port");
    assert.match(got, /nothing is listening/, "must state the fact the model needs");
    assert.match(got, /web_navigate/, "must point at the lane that launches Chrome");
    assert.match(got, /ensureChromeWithDebug/, "must name the launch seam it relies on");
    assert.match(got, /-sS/, "must give the zero-cost fix for the deleted line");
    assert.match(got, /cannot change the answer/, "must say retrying is useless");
  });

  it("withdraws the P3-63 catch-all (there is no output to read)", () => {
    const got = hintsFor(VERBOSE_PROBE, VERBOSE_PROBE_ERR);
    assert.doesNotMatch(got, /read the output above/);
    assert.doesNotMatch(got, /by design/);
  });

  it("fires on the second real shape (`-o /dev/null -w http_code`)", () => {
    const got = hintsFor(MIXED_CHAIN, MIXED_CHAIN_ERR);
    assert.match(got, REFUSED);
    assert.match(got, /port 9222/);
  });

  it("withdraws the `;`-chain shape claim on that row (it printed `---exit: 0`)", () => {
    const got = hintsFor(MIXED_CHAIN, MIXED_CHAIN_ERR);
    assert.doesNotMatch(got, /multi-statement lines are unreliable/, "one diagnosis only");
  });

  it("stays quiet about the cause when curl is piped (exit code is the last stage's)", () => {
    const got = hintsFor(GRACE_PIPE, GRACE_PIPE_ERR);
    assert.doesNotMatch(got, REFUSED, "exit 1 here is the pipeline's — not a measured refusal");
    assert.doesNotMatch(got, /nothing is listening/);
    assert.match(got, /your OWN command threw it away/, "the suppressor is still named");
  });

  it("does not accuse `-sS` (the error line is already visible)", () => {
    const cmd = "curl -sS --max-time 5 http://127.0.0.1:9222/json/version";
    const err =
      "Exit code 7 with no stderr. Last output:\ncurl: (7) Failed to connect to 127.0.0.1 port 9222 after 0 ms: Couldn't connect to server";
    const got = hintsFor(cmd, err);
    assert.match(got, REFUSED);
    assert.doesNotMatch(got, /also deleted curl's own/);
    assert.match(got, /web_navigate/);
  });

  it("does not accuse `--silent --show-error` either", () => {
    const cmd = "curl --silent --show-error http://127.0.0.1:9222/json/version";
    const got = hintsFor(cmd, "Exit code 7 with no stderr. No output.");
    assert.match(got, REFUSED);
    assert.doesNotMatch(got, /also deleted curl's own/);
  });

  it("still states the fact on a non-9222 loopback port, without inventing a tool", () => {
    const got = hintsFor("curl -s http://127.0.0.1:4000/health", "Exit code 7 with no stderr. No output.");
    assert.match(got, /port 4000/);
    assert.match(got, /nothing is listening/);
    assert.doesNotMatch(got, /web_navigate/);
    assert.doesNotMatch(got, /9222/);
  });
});

describe("P3-99 — negative controls (one-way, no invented causes)", () => {
  it("stays silent for a remote host", () => {
    const cmd = "curl -s https://api.example.com/v1/x";
    const err = "Exit code 7 with no stderr. No output.";
    assert.strictEqual(_connectRefusedHint(cmd, err), null);
    assert.doesNotMatch(hintsFor(cmd, err), REFUSED);
  });

  it("does not treat a timeout as a refusal", () => {
    const cmd = "curl -s http://127.0.0.1:9222/json";
    assert.strictEqual(_connectRefusedHint(cmd, "Command timed out after 30000ms"), null);
    assert.doesNotMatch(hintsFor(cmd, "Command timed out after 30000ms"), REFUSED);
  });

  it("does not treat other curl exit codes as a refusal", () => {
    const cmd = "curl -s http://127.0.0.1:9222/json";
    assert.strictEqual(_connectRefusedHint(cmd, "Exit code 22 with no stderr. No output."), null);
    assert.strictEqual(_connectRefusedHint(cmd, "Exit code 28 with no stderr. No output."), null);
  });

  it("never applies curl doctrine to non-curl commands", () => {
    assert.strictEqual(_connectRefusedHint("nc -z 127.0.0.1 9222", "Exit code 7 with no stderr. No output."), null);
    assert.strictEqual(_connectRefusedHint("python3 -c 'import socket'", "Connection refused"), null);
  });

  it("returns a successful result byte-for-byte", () => {
    const ok = { success: true, output: '{"Browser":"Chrome/140"}' };
    const r = attachShellHints(ok, VERBOSE_PROBE, MAC);
    assert.strictEqual(r.output, ok.output);
    assert.strictEqual(r.error, undefined);
  });

  it("keeps the P3-86 shell-redirect path unchanged", () => {
    const cmd = "tesseract /tmp/a.png /tmp/a --psm 11 2>/dev/null && cat /tmp/a.txt";
    const got = hintsFor(cmd, "Exit code 1 with no stderr. No output.");
    assert.match(got, /your OWN command threw it away/);
    assert.doesNotMatch(got, REFUSED);
  });

  it("routes a silenced remote curl to P3-86, not to Chrome doctrine", () => {
    const got = hintsFor("curl -s https://api.example.com/x", "Exit code 7 with no stderr. No output.");
    assert.match(got, /your OWN command threw it away/, "curl -s is a suppressor here too");
    assert.doesNotMatch(got, REFUSED);
    assert.doesNotMatch(got, /web_navigate/);
  });
});

describe("P3-99 — _curlSilenceToken precision", () => {
  it("reads short and long silent flags", () => {
    assert.strictEqual(_curlSilenceToken("curl -s http://127.0.0.1:9222/json"), "-s");
    assert.strictEqual(_curlSilenceToken("curl --silent http://x/y"), "--silent");
    assert.strictEqual(_curlSilenceToken("curl --quiet http://x/y"), "--quiet");
  });

  it("does not flag a command that keeps its error output", () => {
    assert.strictEqual(_curlSilenceToken("curl -sS http://x/y"), null, "-sS restores errors");
    assert.strictEqual(_curlSilenceToken("curl -sv http://x/y"), null, "-v prints them anyway");
    assert.strictEqual(_curlSilenceToken("curl --silent --show-error http://x/y"), null);
    assert.strictEqual(_curlSilenceToken("curl -X POST http://x/y"), null, "no -s at all");
  });

  it("does not mistake an option VALUE for a flag", () => {
    // `-o -s` writes the body to a FILE named `-s`
    assert.strictEqual(_curlSilenceToken("curl -o -s http://x/y"), null);
    assert.strictEqual(_curlSilenceToken("curl -w '%{http_code}' http://x/y"), null);
  });
});
