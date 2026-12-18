/**
 * P3-94 — "the key is missing (or spelled differently)" was a WRONG diagnosis,
 * and it cost one agent an afternoon of accessor-swapping.
 *
 * 14h fleet audit (2026-10-30 08:00, 145 rows / 6 agents): 5 of the 26
 * `shell_exec | script-error` rows are ONE agent (GraceRoy, mini1) hammering the
 * Shopify Admin GraphQL API from 09:56 to 11:47:
 *   11:30:46  nodes = d.get("data", {}).get("themes", {}).get("nodes", [])
 *   11:37:44  errs  = r.get('data',{}).get('menuDelete',{}).get('userErrors',[])
 *   11:40:38  locales = r.get('data',{}).get('shopLocales')
 *   11:47:57  nodes = d.get("data",{}).get("themes",{}).get("nodes",[])
 * Every one is `AttributeError: 'NoneType' object has no attribute 'get'`, and
 * every one got the P3-50 text: "the key is missing (or spelled differently),
 * so the lookup returned nothing" — which is IMPOSSIBLE in that shape.
 * `dict.get(k, default)` returns the default only when `k` is ABSENT, so a None
 * that survives a supplied default proves `k` is PRESENT and its value is null.
 * The API had answered `{"data": null, "errors": [...]}` (the query asked for a
 * field that does not exist, e.g. `isoCode` on shopLocales) — the accessor was
 * never the bug, the QUERY was. The hint sent the model to swap accessors.
 */

const assert = require("node:assert");
const path = require("node:path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints } = require(SRC);

const MAC = { platform: "darwin" };

function hintFor(error, command) {
  const out = attachShellHints({ success: false, error }, command, MAC);
  const text = out.error || out.output || "";
  const marker = "💡 shell preflight: ";
  const i = text.indexOf(marker);
  assert.ok(i !== -1, `no preflight hint attached to: ${text}`);
  return text.slice(i + marker.length);
}

// ── Real fleet rows (GraceRoy / mini1, 2026-10-29) ─────────────────────────
const GR_11_47_CMD =
  "export TOK=$(cat /tmp/pm_tok_2910n.txt | tr -d '\\n')\ncat > /tmp/pm_probe3.py << 'PYEOF'\nimport json, urllib.request, os\nTOK = os.environ['TOK']\nnodes = d.get(\"data\",{}).get(\"themes\",{}).get(\"nodes\",[])\nPYEOF\npython3 /tmp/pm_probe3.py";
const GR_11_47_ERR = [
  "Traceback (most recent call last):",
  '  File "/tmp/pm_probe3.py", line 13, in <module>',
  '    nodes = d.get("data",{}).get("themes",{}).get("nodes",[])',
  "            ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^",
  "AttributeError: 'NoneType' object has no attribute 'get'",
  "[cmd] Command failed: export TOK=$(cat /tmp/pm_tok_2910n.txt | tr -d '\\n')",
].join("\n");

const GR_11_30_CMD =
  "cd ~/YOY/GraceRoy/workspace/projects/puremarble-fix-2910 && TOK=$(cat /tmp/pm_tok_2910.txt) python3 pm_theme_probe.py";
const GR_11_30_ERR = [
  "Traceback (most recent call last):",
  '  File "/Users/macmini1/YOY/GraceRoy/workspace/projects/puremarble-fix-2910/pm_theme_probe.py", line 14, in <module>',
  '    nodes = d.get("data", {}).get("themes", {}).get("nodes", [])',
  "            ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^",
  "AttributeError: 'NoneType' object has no attribute 'get'",
  "[cmd] Command failed: cd ~/YOY/GraceRoy/workspace/projects/puremarble-fix-2910 && TOK=$(cat /tmp/pm_tok_2910.txt) python3 pm_t",
].join("\n");

// Same null, indexed instead of `.get()`-ed.
const GR_INDEX_CMD = "python3 /tmp/pm_locales_2910.py";
const GR_INDEX_ERR = [
  "Traceback (most recent call last):",
  '  File "/tmp/pm_locales_2910.py", line 8, in <module>',
  "    locales = r.get('data', {})['shopLocales']",
  "              ~~~~~~~~~~~~~~~~~^^^^^^^^^^^^^^^",
  "TypeError: 'NoneType' object is not subscriptable",
  "[cmd] Command failed: python3 /tmp/pm_locales_2910.py",
].join("\n");

// ── Controls: shapes this fix must NOT touch ───────────────────────────────
// (a) a real wrong-shape accessor — no default supplied, so "missing key" is
//     still a legitimate reading and P3-50's text must stay as it was.
const LIST_KEYS_CMD = "python3 -c \"import json;r=json.load(open('r.json'));print(r['checks'].keys())\"";
const LIST_KEYS_ERR = [
  "Traceback (most recent call last):",
  '  File "<string>", line 1, in <module>',
  "    print(r['checks'].keys())",
  "          ~~~~~~~~~~~~~~~~~^^^^^^",
  "AttributeError: 'list' object has no attribute 'keys'",
  "[cmd] Command failed: python3 -c \"import json;r=json.load(open('r.json'))",
].join("\n");
// (b) a str receiver — nothing to do with nulls.
const STR_GET_CMD = "python3 -c \"import json;r=json.load(open('r.json'));print(r['checks'].get('x'))\"";
const STR_GET_ERR = [
  "Traceback (most recent call last):",
  '  File "<string>", line 1, in <module>',
  "    print(r['checks'].get('x'))",
  "          ~~~~~~~~~~~~~^^^^^^",
  "AttributeError: 'str' object has no attribute 'get'",
  "[cmd] Command failed: python3 -c \"import json;r=json.load(open('r.json'))",
].join("\n");

// ── P3-94b: same proof, two shapes the first cut missed (mini2 Eric, 2026-10-27) ──
// Both supply a default, so the key exists and reads null — but the first
// predicate demanded a `.get(`/`[` right after the default, and neither of these
// error texts was in the NoneType list, so these rows got NO shape hint at all.
const CF_ITER_CMD =
  'curl -s "https://api.cloudflare.com/client/v4/accounts/e8e49705/pages/projects/shopfitter-com-au/domains" -H "Authorization: Bearer $TOKEN" | python3 -c "import json,sys; d=json.load(sys.stdin); [print(r[\'type\']) for r in d.get(\'result\',[])]"';
const CF_ITER_ERR = [
  "Traceback (most recent call last):",
  '  File "<string>", line 1, in <module>',
  "    import json,sys; d=json.load(sys.stdin); [print(r['type'],r['name'],'->',r['content'],'proxied:',r['proxied']) for r in d.get('result',[])]",
  "                                                                                                                            ~~~~~^^^^^^^^^^^^^",
  "TypeError: 'NoneType' object is not iterable",
  "[cmd] Command failed: TOKEN=$(grep oauth_token /Users/macmini1/Library/Preferences/.wrangler/config/default.toml | head -1 | s",
].join("\n");

const DNS_LEN_CMD = "python3 /tmp/s14c80_status.py";
const DNS_LEN_ERR = [
  "Traceback (most recent call last):",
  '  File "/tmp/s14c80_status.py", line 33, in <module>',
  "    print(f\"\\n== DNS records ({len(recs.get('result', []))}) ==\")",
  "                               ~~~^^^^^^^^^^^^^^^^^^^^^^^^",
  "TypeError: object of type 'NoneType' has no len()",
  "[cmd] Command failed: python3 /tmp/s14c80_status.py",
].join("\n");

// Control: `d.get(k, None)` supplies no real default, so a None proves NOTHING.
const NONE_DEFAULT_CMD =
  "python3 -c \"import json,sys; d=json.load(sys.stdin); print([r for r in d.get('result', None)])\"";
const NONE_DEFAULT_ERR = [
  "Traceback (most recent call last):",
  '  File "<string>", line 1, in <module>',
  "    import json,sys; d=json.load(sys.stdin); print([r for r in d.get('result', None)])",
  "                                                        ~~~~~^^^^^^^^^^^^^",
  "TypeError: 'NoneType' object is not iterable",
  '[cmd] Command failed: python3 -c "import json,sys; d=json.load(sys.stdin)',
].join("\n");

describe("P3-94 null that survives a default — diagnose the payload, not the accessor", () => {
  it("real row 11:47 stops claiming the key is missing", () => {
    const h = hintFor(GR_11_47_ERR, GR_11_47_CMD);
    assert.ok(!/the key is missing/.test(h), "the impossible 'key is missing' claim survived a supplied default");
    assert.ok(/literal null|value is null/.test(h), "must name the value as null");
    assert.ok(/errors/.test(h), "must point at the GraphQL errors array");
  });

  it("real row 11:30 stops claiming the key is missing", () => {
    const h = hintFor(GR_11_30_ERR, GR_11_30_CMD);
    assert.ok(!/the key is missing/.test(h));
    assert.ok(/returns the default only when the key is absent/i.test(h));
  });

  it("explains the rule and forbids another accessor probe", () => {
    const h = hintFor(GR_11_47_ERR, GR_11_47_CMD);
    assert.ok(/Do NOT send another probe with a different accessor/.test(h), "must still block the accessor-swap loop");
    assert.ok(/fix the QUERY|fix the query/i.test(h), "must name the real fix");
  });

  it("covers the indexed form of the same null", () => {
    const h = hintFor(GR_INDEX_ERR, GR_INDEX_CMD);
    assert.ok(!/the key is missing/.test(h));
    assert.ok(/literal null|value is null/.test(h));
  });

  it("leaves a genuine list-vs-dict mismatch alone", () => {
    const h = hintFor(LIST_KEYS_ERR, LIST_KEYS_CMD);
    assert.ok(/that value is a LIST, not a dict/.test(h), "P3-50 text must be untouched");
    assert.ok(!/literal null/.test(h), "no null claim on a non-null mismatch");
  });

  it("leaves a str receiver alone", () => {
    const h = hintFor(STR_GET_ERR, STR_GET_CMD);
    assert.ok(/ELEMENTS are strings|the failing value is a str/.test(h));
    assert.ok(!/literal null/.test(h));
  });

  it("covers the iterable form (mini2 real row 07:24)", () => {
    const h = hintFor(CF_ITER_ERR, CF_ITER_CMD);
    assert.ok(/literal null, not a missing key/.test(h), "a default was supplied, so the null is the payload");
    assert.ok(!/the key is missing/.test(h));
  });

  it("covers the len() form (mini2 real row 07:35)", () => {
    const h = hintFor(DNS_LEN_ERR, DNS_LEN_CMD);
    assert.ok(/literal null, not a missing key/.test(h));
    assert.ok(/payload/i.test(h), "must send the model to the payload, not to another accessor");
  });

  it("does not claim a null when the default was None", () => {
    const h = hintFor(NONE_DEFAULT_ERR, NONE_DEFAULT_CMD);
    assert.ok(!/literal null/.test(h), "`.get(k, None)` proves nothing about the key");
  });
});
