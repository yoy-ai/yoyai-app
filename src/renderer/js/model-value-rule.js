// model-value-rule.js — shared best-value recommendation rule.
// Dispatch 2026-11-29 (Boss): the onboarding "recommended" tag was array
// position 0, which happened to be the $$$$ flagship — backwards for ordinary
// people starting with AI. This rule derives the pick from price tier +
// capability instead, and is the ONE rule both surfaces use.
//
// Load order: classic script, loaded after api-keys-models.js. Consumed at
// runtime (user interaction) by onboarding-wizard.js obwPopulateModels(); the
// registry bucket entries carry costTier / costOut / contextWindow / chatRole
// (see _loadRegistryModels in api-keys.js).
//
// RULE (one place, encoded once):
//   1. An explicit `recommended: true` flag is honoured — UNLESS it points at
//      a top-tier ($$$$+) model. The never-flagship rule is absolute.
//   2. Otherwise: cheapest price tier within the "strong enough for general
//      chat" class — context window >= 256K, chatRole not "specialized".
//   3. Ties break by output price, then larger context, then id (deterministic,
//      array-order-independent).
//   4. A list with no qualifying model gets NO recommendation (null) — the
//      flagship stays selectable but never becomes the default or the tag.

function _bvTierOf(m) {
  // Price tier as a number of "$" signs. costTier wins; label ("· $$") is the
  // fallback for DEFAULT_MODELS label-only entries. 0 = unknown.
  var t = m && m.costTier ? String(m.costTier) : "";
  var n = 0;
  for (var i = 0; i < t.length; i++) if (t.charAt(i) === "$") n++;
  if (n > 0) return n;
  var lm = /(?:·\s*)(\${1,6})/.exec(String((m && m.label) || ""));
  return lm ? lm[1].length : 0;
}

function _bvCtxKOf(m) {
  // Context window in K tokens. contextWindow (bytes of the registry entry)
  // wins; label ("(1024K ctx)") is the fallback. 0 = unknown.
  if (m && typeof m.contextWindow === "number" && m.contextWindow > 0) return m.contextWindow / 1024;
  // eslint-disable-next-line security/detect-unsafe-regex -- measured linear, 8.7 ms @ 80,000 digits (deep-audit-redos-bounded holds it < 200 ms @ 200 KB)
  var lm = /(\d{1,9}(?:\.\d{1,6})?)M ctx/i.exec(String((m && m.label) || ""));
  if (lm) return parseFloat(lm[1]) * 1024; // "1M ctx" = 1024K
  // eslint-disable-next-line security/detect-unsafe-regex -- measured linear, 2.5 ms @ 80,000 digits (deep-audit-redos-bounded holds it < 200 ms @ 200 KB)
  var mm = /(\d{1,9}(?:\.\d{1,6})?)K ctx/i.exec(String((m && m.label) || ""));
  return mm ? parseFloat(mm[1]) : 0;
}

function _bvOutCostOf(m) {
  // Output price per 1M tokens when known, else null (never guessed).
  return m && typeof m.costOut === "number" ? m.costOut : null;
}

function pickBestValueModel(list) {
  if (!Array.isArray(list) || list.length === 0) return null;
  var FLAGSHIP = 4; // $$$$ and above may never carry the tag or the default
  // 1. explicit recommendation honoured unless flagship
  for (var i = 0; i < list.length; i++) {
    if (list[i] && list[i].recommended && _bvTierOf(list[i]) < FLAGSHIP) return list[i].id;
  }
  // 2. cheapest strong-enough candidate
  var cands = [];
  for (var j = 0; j < list.length; j++) {
    var m = list[j];
    if (!m || !m.id) continue;
    if (_bvTierOf(m) >= FLAGSHIP) continue; // never the $$$$+ flagship
    if (m.chatRole === "specialized") continue; // specialists are not a beginner default
    if (_bvCtxKOf(m) < 256) continue; // strong-enough class: large context
    cands.push(m);
  }
  if (!cands.length) return null;
  // 3. deterministic ranking — array order is never an input
  cands.sort(function (a, b) {
    var ta = _bvTierOf(a) || 3,
      tb = _bvTierOf(b) || 3; // unknown tier ranks below known value tiers
    if (ta !== tb) return ta - tb;
    var oa = _bvOutCostOf(a),
      ob = _bvOutCostOf(b);
    if (oa !== null && ob !== null && oa !== ob) return oa - ob;
    var ca = _bvCtxKOf(a),
      cb = _bvCtxKOf(b);
    if (ca !== cb) return cb - ca;
    return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
  });
  return cands[0].id;
}
