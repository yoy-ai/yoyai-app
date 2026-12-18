/**
 * P3-119 — a NUMBER is not a record, and a LOCAL probe cannot read a REMOTE path.
 *
 * Fleet evidence: 6 rows, ONE agent (Eric, mini2), 2026-10-28T23:24 → 2026-10-30T11:17,
 * every one while reading `/root/OSWorld/results_*…/result.txt` over
 * `ssh … wsl -u root python3 -`:
 *   23:24  File "<stdin>", line 5    'float' object has no attribute 'get'
 *   06:48  File "<stdin>", line 10   'float' object has no attribute 'get'
 *   07:28  line 4 `.keys()` / line 3 'int' … 'get' / line 6 'float' … 'get'
 *   10:34  File "<stdin>", line 15   'float' object has no attribute 'get'
 *   11:17  File "<string>", line 7   'float' object has no attribute 'get'
 *
 * Both survived hints were wrong for that shape:
 *  (a) the generic P3-50 text offers exactly two remedies — "iterate d.items()"
 *      (a dict of dicts) and "use the string directly" (a string) — and neither
 *      can apply to a float, so the only actionable reading left was "try a
 *      different accessor", the very loop the hint forbids;
 *  (b) the probe it hands out is `python3 -c "…open('FILE')…"`, which runs
 *      LOCALLY. The data is on the Windows/WSL box under `/root/`, so that
 *      probe can only ever raise FileNotFoundError: a turn lost, not saved.
 */

const assert = require("node:assert");
const path = require("node:path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints, _runsRemoteBox } = require(SRC);

const MAC = { platform: "darwin" };

function hintFor(error, command) {
  const out = attachShellHints({ success: false, error }, command, MAC);
  const text = out.error || out.output || "";
  const marker = "💡 shell preflight: ";
  const i = text.indexOf(marker);
  assert.ok(i !== -1, `no preflight hint attached to: ${text}`);
  return text.slice(i + marker.length);
}

// ── Real fleet row 2026-10-30T11:17:42 (mini2 Eric) ────────────────────────
const ERIC_1117_CMD = [
  "cat <<'EOS' > /tmp/_b3.sh",
  'echo "=== META SHAPE DUMP ==="',
  "for m in /root/eval_np_s1_beat671.json /root/eval_np_s3b_beat674.json; do",
  "  python3 -c \"import json;d=json.load(open('$m'));print(sorted(d)[:5])\"",
  "done",
  "ssh -o ConnectTimeout=8 yoy_win_r1 'wsl -u root bash /tmp/_b3.sh'",
  "EOS",
].join("\n");
const ERIC_1117_ERR = [
  "Traceback (most recent call last):",
  '  File "<string>", line 7, in <module>',
  "AttributeError: 'float' object has no attribute 'get'",
  "[cmd] Command failed: cat <<'EOS' > /tmp/_b3.sh",
].join("\n");

// ── Real fleet row 2026-10-30T07:28 (mini2 Eric) — three types, one turn ───
const ERIC_0728_CMD =
  "cat <<'EOS' > /tmp/_b.sh\npython3 - <<PYEOF\nimport json,glob,os\np='/root/OSWorld/results_full_beat671_s1/vs_code/x/result.txt'\nd=json.load(open(p))\nprint(d.keys())\nPYEOF\nEOS";
const ERIC_0728_ERR = [
  "Traceback (most recent call last):",
  '  File "<stdin>", line 4, in <module>',
  "AttributeError: 'float' object has no attribute 'keys'",
  "Traceback (most recent call last):",
  '  File "<stdin>", line 3, in <module>',
  "AttributeError: 'int' object has no attribute 'get'",
  "[cmd] Command failed: cat <<'EOS' > /tmp/_b.sh",
].join("\n");

// ── Controls: shapes this fix must NOT touch ───────────────────────────────
const LIST_KEYS_CMD = "python3 -c \"import json;r=json.load(open('r.json'));print(r['checks'].keys())\"";
const LIST_KEYS_ERR = [
  "Traceback (most recent call last):",
  '  File "<string>", line 1, in <module>',
  "    print(r['checks'].keys())",
  "AttributeError: 'list' object has no attribute 'keys'",
  "[cmd] Command failed: python3 -c \"import json;r=json.load(open('r.json'))",
].join("\n");

// A str receiver on a LOCAL file: the local probe is still the right advice.
const STR_LOCAL_CMD = "python3 -c \"import json;r=json.load(open('report.json'));print(r['checks'].get('x'))\"";
const STR_LOCAL_ERR = [
  "Traceback (most recent call last):",
  '  File "<string>", line 1, in <module>',
  "    print(r['checks'].get('x'))",
  "AttributeError: 'str' object has no attribute 'get'",
  "[cmd] Command failed: python3 -c \"import json;r=json.load(open('report.json'))",
].join("\n");

// The same str receiver, but the data lives on the remote box.
const STR_REMOTE_CMD =
  "ssh yoy_win_r1 'wsl -u root python3 -' <<'EOF'\nimport json\nd=json.load(open('/root/out.json'))\nprint(d['checks'].get('x'))\nEOF";
const STR_REMOTE_ERR = [
  "Traceback (most recent call last):",
  '  File "<stdin>", line 3, in <module>',
  "AttributeError: 'str' object has no attribute 'get'",
  "[cmd] Command failed: ssh yoy_win_r1 'wsl -u root python3 -' <<'EOF'",
].join("\n");

// `ssh` merely MENTIONED (quoted) is not a transport.
const MENTION_CMD =
  "grep -rn \"ssh \" src/ && python3 -c \"import json;r=json.load(open('r.json'));print(r['checks'].get('x'))\"";
const MENTION_ERR = STR_LOCAL_ERR;

describe("P3-119 numeric scalar receiver + transport-aware probe", () => {
  it("names the number instead of offering dict/str remedies", () => {
    const h = hintFor(ERIC_1117_ERR, ERIC_1117_CMD);
    assert.ok(/NUMBER \(float\)/.test(h), "must name the scalar type");
    assert.ok(/no accessor/i.test(h), "must say no accessor can exist on a scalar");
    assert.ok(
      !/iterate `d\.items\(\)` for a dict of dicts, or use the string directly/.test(h),
      "the dict/str double remedy must not survive on a number",
    );
  });

  it("sends the model UP the path: the container is the id→score map", () => {
    const h = hintFor(ERIC_1117_ERR, ERIC_1117_CMD);
    assert.ok(/one level too DEEP/.test(h), "must name the direction of the fix");
    assert.ok(/id→score/.test(h), "must name what a number at that position is");
    assert.ok(/d\[id\]/.test(h), "must give the working accessor");
    assert.ok(
      /Do NOT resend the same script with a different method name/.test(h),
      "must block the accessor-swap loop",
    );
  });

  it("does not hand a LOCAL probe to a command that reads another machine", () => {
    const h = hintFor(ERIC_1117_ERR, ERIC_1117_CMD);
    assert.ok(!/open\('FILE'\)/.test(h), "a local open('FILE') probe cannot read /root/…");
    assert.ok(/ANOTHER machine/.test(h), "must name the transport problem");
    assert.ok(/SAME remote call/.test(h), "must tell where to put the probe");
  });

  it("covers the int and .keys() forms of the same scalar bug", () => {
    const h = hintFor(ERIC_0728_ERR, ERIC_0728_CMD);
    assert.ok(/NUMBER \(float\)|NUMBER \(int\)/.test(h));
    assert.ok(!/open\('FILE'\)/.test(h));
  });

  it("keeps the local probe when the data really is local", () => {
    const h = hintFor(STR_LOCAL_ERR, STR_LOCAL_CMD);
    assert.ok(/open\('report\.json'\)|open\('FILE'\)/.test(h), "a local str case still gets the local probe");
    assert.ok(!/ANOTHER machine/.test(h));
  });

  it("swaps in the remote probe for a str receiver on the remote box", () => {
    const h = hintFor(STR_REMOTE_ERR, STR_REMOTE_CMD);
    assert.ok(!/open\('FILE'\)/.test(h), "the FILE placeholder is unusable here");
    assert.ok(/ANOTHER machine/.test(h));
  });

  it("leaves a genuine list-vs-dict mismatch alone", () => {
    const h = hintFor(LIST_KEYS_ERR, LIST_KEYS_CMD);
    assert.ok(/that value is a LIST, not a dict/.test(h), "P3-50 text must be untouched");
    assert.ok(!/NUMBER \(/.test(h));
  });

  it("does not call a merely-mentioned ssh a remote transport", () => {
    assert.strictEqual(_runsRemoteBox(MENTION_CMD), false, "quoted `ssh ` is not a transport");
    const h = hintFor(MENTION_ERR, MENTION_CMD);
    assert.ok(!/ANOTHER machine/.test(h));
  });

  it("detects each real transport and the /root/ proof", () => {
    assert.strictEqual(_runsRemoteBox("ssh -o ConnectTimeout=8 yoy_win_r1 'ls'"), true);
    assert.strictEqual(_runsRemoteBox("wsl -u root python3 - <<'EOF'\nEOF"), true);
    assert.strictEqual(_runsRemoteBox("docker exec -i osworld python3 /tmp/x.py"), true);
    assert.strictEqual(_runsRemoteBox("python3 -c \"print(open('/root/out.json').read())\""), true);
    assert.strictEqual(_runsRemoteBox("python3 /tmp/local_probe.py"), false);
  });
});
