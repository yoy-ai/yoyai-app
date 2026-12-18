/**
 * P1 document image family. Dependencies are explicit so the facade remains
 * the owner of its existing helpers and source-pinned downloaders.
 */
const telemetry = require("./telemetry");
const os = require("os"); // f324: HOME is undefined on Windows — homedir() fallback for key file lookup

// ═══════════════════════════════════════════════════════════════════════════
// P1: Document inline images — resolve IMAGE_QUERY[...] placeholders
// Placeholders are written by the LLM while composing document content.
// Each is replaced by ![caption](local_path) which the DOCX generator
// already knows how to embed (add_picture). PDF/PPTX NOT supported yet (P2).
// ═══════════════════════════════════════════════════════════════════════════
const DOC_IMG_MAX = 3; // hard cap per document

// ── 2026-11-06 RELEVANCE HELPERS (Boss "就冇圖") ────────────────────────────
// Query tokens we can actually verify against Pixabay tags. Latin/digit tokens
// only — a CJK-only query has no verifiable tag evidence, so it returns [] and
// the caller correctly ships ZERO images rather than a random one.
const _QUERY_STOP = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "photo",
  "image",
  "picture",
  "view",
  "shot",
  "背景",
  "圖片",
  "照片",
]);
function _queryTokens(q) {
  return String(q || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !_QUERY_STOP.has(t));
}
const _ABSTRACT_QUERY =
  /^(?:schedule|budget|overview|summary|report|audit|review|analysis|data|chart|graph|diagram|pipeline|workflow|process|system|project|task|mission|dashboard|benchmark|performance|results?)$/i;
function _hasConcreteSubject(q) {
  const raw = String(q || "").trim();
  if (!raw || /[<>\[\]{}]/.test(raw)) return false;
  const tokens = _queryTokens(raw).filter((t) => !_ABSTRACT_QUERY.test(t));
  // Fail closed: abstract report concepts are not stock-photo subjects.
  // CJK-only subjects remain blocked until provider evidence is available.
  return tokens.length > 0 && tokens.some((t) => !/^\d+$/.test(t));
}
function _tagOverlap(qTokens, hit) {
  if (!qTokens.length) return 0;
  const tags = String(hit.tags || "").toLowerCase();
  if (!tags) return 0;
  let n = 0;
  for (const t of qTokens) if (tags.includes(t)) n++;
  return n;
}

// First DOC_IMG_MAX placeholder query strings (2-80 chars, trimmed).
function _extractDocImageQueries(content) {
  const re = /IMAGE_QUERY\[([^\]]{2,80})\]/g;
  const queries = [];
  let m;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
  while ((m = re.exec(content)) !== null && queries.length < DOC_IMG_MAX) queries.push(m[1].trim());
  return queries;
}

// Fail-open placeholder stripping: an unresolvable IMAGE_QUERY placeholder
// must never survive into the rendered document.
function _stripPlaceholders(s) {
  return s.replace(/IMAGE_QUERY\[[^\]]*\]/g, "");
}

function createDocumentImageResolver({ fs, path, pixabaySearch, hardFilter, downloadToTemp }) {
  // Bible §5 (2026-11-09 silent-catch sweep): key-file read failures must
  // surface instead of silently disabling doc images. Names match COUNTER_NAME_RE.
  let keyResolveFailures = 0;
  let keyResolveWarned = false;
  // Per-query resolution failures (search/filter/download/replace pipeline).
  let resolveFailures = 0;
  let resolveWarned = false;

  function _resolveDocKey() {
    if (process.env.PIXABAY_API_KEY) return process.env.PIXABAY_API_KEY;
    try {
      // Key-file fallback: a generic per-user location only. The app never
      // reads a key out of any other named home directory.
      const p = path.join(os.homedir(), ".config", "yoy", ".env.pixabay");
      if (fs.existsSync(p)) {
        return (fs.readFileSync(p, "utf8").match(/PIXABAY_API_KEY=(\S+)/) || [])[1] || null;
      }
    } catch (e) {
      keyResolveFailures++;
      if (!keyResolveWarned) {
        keyResolveWarned = true;
        console.warn(
          "[doc-images] cannot read the key file ~/.config/yoy/.env.pixabay (failures: " +
            keyResolveFailures +
            ") — doc images disabled:",
          (e && e.message) || e,
        );
      }
    }
    return null;
  }

  // Per-query pipeline: search → hard-filter → relevance gate → rank → download.
  // Every zero-evidence path strips the placeholder (fail-open, zero image) and
  // returns the updated content for this query.
  async function _resolveQuery(out, q, key) {
    try {
      // retry once on transient network failure (search silently nulls on timeout)
      let data = await pixabaySearch(key, q);
      if (!data || !Array.isArray(data.hits) || !data.hits.length) {
        await new Promise((r) => setTimeout(r, 400));
        data = await pixabaySearch(key, q);
      }
      const hits = data?.hits || [];
      const good = hits.filter(hardFilter).filter((h) => !h._used);
      if (!_hasConcreteSubject(q) || !good.length) {
        // U2: abstract concept is not a stock-photo subject; else all hits died in hard-filter.
        telemetry.recordZeroImage(_hasConcreteSubject(q) ? "hard-filter" : "abstract-subject", "doc", q);
        return out.replace("IMAGE_QUERY[" + q + "]", "");
      }
      // ── 2026-11-06 Boss "就冇圖" RELEVANCE GATE ──────────────────────────
      // Root cause of irrelevant report photos: this path scored candidates by
      // `0.66 + favorites` only — NO relevance evidence whatsoever, so the most
      // popular unrelated photo shipped. Now a candidate must EVIDENCE its
      // relevance via Pixabay tag overlap with the query. No evidence -> no
      // image (寧缺勿濫: zero images beats a random photo).
      const qTokens = _queryTokens(q);
      const scored = good.map((h) => ({ h, ov: _tagOverlap(qTokens, h) }));
      const relevant = scored.filter((x) => x.ov > 0);
      if (!qTokens.length || !relevant.length) {
        // U2: CJK-only query has no verifiable tag evidence; else tokens existed but zero tag overlap.
        telemetry.recordZeroImage(qTokens.length ? "no-tag-evidence" : "cjk-unverifiable", "doc", q);
        return out.replace("IMAGE_QUERY[" + q + "]", "");
      }
      // Rank by relevance evidence first, then curation popularity.
      const ranked = relevant
        .map((x) => ({
          h: x.h,
          sc: x.ov * 1.0 + Math.min((x.h.favorites || 0) / 5000, 1) * 0.2,
        }))
        .sort((a, b) => b.sc - a.sc);
      const pick = ranked[0].h;
      pick._used = true;
      const local = await downloadToTemp(pick.webformatURL);
      if (!local) {
        telemetry.recordZeroImage("download-fail", "doc", q);
        return out.replace("IMAGE_QUERY[" + q + "]", "");
      }
      const credit = pick.user ? " — Photo by " + pick.user + " (Pixabay)" : " (Pixabay)";
      out = out.replace("IMAGE_QUERY[" + q + "]", "![" + q + credit + "](" + local + ")");
      telemetry.recordImageDelivered("doc");
      return out;
    } catch (e) {
      // Bible §5: per-query pipeline failure must count + surface (telemetry
      // alone is a method call the silent-catch auditor does not credit).
      resolveFailures++;
      telemetry.recordZeroImage("error", "doc", (e && e.message) || "unknown");
      if (!resolveWarned) {
        resolveWarned = true;
        console.warn(
          "[doc-images] query resolution failed (failures: " +
            resolveFailures +
            ") — placeholder stripped, zero image:",
          q,
        );
      }
      return out.replace("IMAGE_QUERY[" + q + "]", "");
    }
  }

  // Download image into persistent cache dir (survives restarts; history stays valid).
  async function resolveDocImages(content) {
    if (!content || content.indexOf("IMAGE_QUERY[") === -1) return content;
    const queries = _extractDocImageQueries(content);
    if (!queries.length) return _stripPlaceholders(content);

    const key = _resolveDocKey();
    if (!key) {
      telemetry.recordZeroImage("no-key", "doc", "no pixabay key for doc images");
      return _stripPlaceholders(content);
    }

    let out = content;
    for (const q of queries) {
      out = await _resolveQuery(out, q, key);
    }
    // safety: strip any leftovers (over-cap or failed)
    return _stripPlaceholders(out);
  }
  return { resolveDocImages };
}

module.exports = { createDocumentImageResolver };
