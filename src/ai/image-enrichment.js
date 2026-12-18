/**
 * YOY Image Enrichment Engine (P0)
 *
 * "回覆自動配圖" — selects ONE appropriate, beautiful image for suitable
 * chat replies. Six-layer gate: intent → search → hard-filter → score →
 * threshold → deliver with attribution. ANY layer fail = NO image.
 * 寧缺勿濫: a wrong image is worse than no image.
 *
 * Layers:
 *   1. Intent gate      — reply topic suitable? (travel/food/place ✅ code/private ❌)
 *   2. Query build      — extract EN search terms from reply
 *   3. Hard filter      — resolution ≥800px, dedup by pHash-ish signature
 *   4. Vision scoring   — relevance 0-5 + aesthetic 1-10 via user's vision LLM (optional)
 *   5. Score threshold  — best candidate < 0.62 → skip
 *   6. Deliver          — append ![caption](url) + attribution line
 *
 * Frequency guard: ≤1 img/reply, ≤1 img/5 replies (2026-11-06 Boss), cooldown after 2 consecutive,
 * user "唔使配圖"/"no more images" → permanent off (per session).
 */

const https = require("https");
const fs = require("fs");
const path = require("path");
const os = require("os");
// [2026-11-04] The document-image downloader below was lifted into
// ./image-enrichment/document-images.js, but its two prerequisites stayed behind
// with the extraction: this file still calls writeFileAtomicSync() and compares
// against MAX_DOWNLOAD_BYTES with nothing bound -> ReferenceError on the first
// real download. Bind them here (same value as the extracted module).
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");
const MAX_DOWNLOAD_BYTES = 15 * 1024 * 1024; // 15 MB (mirrors image-enrichment/document-images.js)
const DOC_IMG_TIMEOUT_MS = 8000; // same 8s ceiling as image-enrichment/document-images.js
// U2 (2026-11-06): zero-image telemetry — every suppressed image counts its reason.
const telemetry = require("./image-enrichment/telemetry");
// U3 (2026-11-06): cache hygiene — cap the persistent download cache
// (~/YOY/.img-cache): >200 files or >150MB evicts oldest-mtime first,
// today files are never touched, every eviction logged.
const cacheHygiene = require("./image-enrichment/cache-hygiene");

// ── Config ───────────────────────────────────────────────────────────────────

const CFG = {
  MIN_W: 800, // min image width px
  MIN_H: 500, // min height px
  CANDIDATES: 12, // fetch from Pixabay
  TOP_FOR_VISION: 4, // vision-score only top N (cost control)
  SCORE_MIN: 0.62, // composite threshold
  W_REL: 0.7, // weight: relevance
  W_AES: 0.3, // weight: aesthetics
  EVERY_N: 5, // 2026-11-06 Boss: 1 image per N replies max (3->5, cut auto-image noise)
  COOLDOWN_MS: 5 * 60 * 1000, // after 2 consecutive images
  MAX_TEXT_SCAN: 3000, // chars of reply to scan
  CACHE_TTL_MS: 48 * 3600 * 1000,
  TIMEOUT_MS: 8000,
};

// Intent: topics where an image ADDS value
const TOPIC_YES = [
  /(?:travel|trip|itinerary|vacation|holiday|flight|hotel|resort|onzen|onsen|温泉|旅|行程|酒店|滑雪|ski|snow|beach|island|hike|mountain|national park|景點|景色|景觀|寺廟|神社|城堡|教堂|節慶|紅葉|櫻花|溫泉|花火|夜景|庭園|瀑布|沙灘|海島|美食|行程)/i,
  /(?:food|dish|cuisine|recipe|restaurant|ramen|sushi|noodle|dessert|coffee|tea|美食|食物|菜式|菜單|菜品|餐廳|料理|小食|甜品)/i,
  /(?:city|country|village|town|landmark|attraction|view|scenery|sunset|sunrise|lake|river|forest|garden|城市|國家|村落|鄉村|地標|風景|景色|景點|美景|湖泊|湖畔|河流|河畔|花園)/i,
  /(?:animal|cat|dog|bird|flower|plant|tree|wildlife|動物|花卉|花朵|花海|樹木|大樹|樹林|雀鳥|鳥類)/i,
  /(?:architecture|building|bridge|tower|cathedral|church|建築|大橋|橋樑|吊橋|燈塔|高塔|鐵塔|教堂|寺廟)/i,
];

// 2026-11-06 Boss "就冇圖": structural work-content replies get NO decorative image.
// Work deliverables need data-charts/tables, not stock photos; casual travel/food talk still passes.
const WORK_NO = [
  /(?:git (?:log|status|diff|commit|push|pull)|pull request|\bPR\b|commit hash|\bHEAD\b|lint pass|syntax check|test (?:pass|suite|runner)|vitest|eslint|knip)/i,
  /(?:dashboard|heartbeat|orchestrator|runner v\d+|lane\b|milestone|sprint|deploy|rollback|regression|smoke test|boot smoke)/i,
  /(?:file_path|output_path|source_root|line \d+|L\d+[-–]\d+|stack trace|grep -|node --check)/i,
  /(?:report|audit|review|benchmark|experiment|session|報告|審計|簡報|匯報)[^.\n]{0,40}\.(docx|xlsx|pptx|pdf|md|png|csv)\b/i,
  /(?:mission ledger|heartbeat|watchtower|schedule task|cron)\b/i,
];

// Intent: replies where image is WRONG (privacy/code/personal/medical)
const TOPIC_NO = [
  /```[\s\S]*?```/, // code blocks
  /(?:password|api[_\s-]?key|token|secret|credential|私隱|密码|密碼|金鑰|金钥)/i,
  /(?:my (?:doctor|lawyer)|medical advice|diagnosis|病|醫生|医生|診斷|诊断)/i,
  /(?:invoice|receipt|billing|account number|發票|发票|帳單|账单|戶口|户口號碼|号码)/i,
  /(?:error|exception|traceback|stack trace|bug|crash|failed|失敗|失败|錯誤|错误)/i,
  // 2026-10-11 incident: reply about "搵唔到 key（key 喺我 workspace）" slipped through
  /(?:搵唔到|找不到|missing|leak(?:ed)?)\s*(?:個|条|條)?\s*key|\bkey\s*[（(]|\bkeys?\b.{0,24}(?:workspace|api[_\s-]?key|secret|config|github)|(?:api|secret|config|workspace).{0,24}\bkeys?\b/i,
];

// User opt-out phrases (checked against the USER's last message, not reply)
const OPT_OUT = [
  /(?:no more images?|stop (?:showing|sending) (?:images?|pictures?|pics?)|don'?t (?:show|send|add) (?:images?|pictures?|pics?))/i,
  /(?:唔使配圖|唔好出圖|唔使出圖|唔好配圖|不要再出圖|不要配图|不用配图|停止配图|停止出图)/,
];

const HINT_PAT =
  /(?:show me|picture (?:for|of)|image (?:for|of)|illustrat|俾.{0,8}(?:圖|图|相)|加.{0,6}(?:圖|图|相片)|(?:出|加)返?(?:圖|图)|insert.{0,12}image)/i;
// Meta-discussion about the feature itself (testing/asking how it works) is NOT a request.
// 2026-10-11 incident: "test 下嗰個插配圖係咪會自動配" fired a keys photo.
const HINT_META =
  /(?:配圖|配图|出圖|出图|加圖|加图|插圖|插图)(?:系統|系统|功能|engine|pipeline|係咪|系咪|嗰個|个|呢個)|(?:自動|自动)配|係咪.{0,12}(?:配圖|出圖|加圖)|test.{0,14}(?:配圖|配图|image|圖|图)/i;

// ── State (per relay instance) ───────────────────────────────────────────────

function createState() {
  return {
    replyCount: 0, // replies since last image
    consecutive: 0, // consecutive images
    cooldownUntil: 0,
    optedOut: false,
    cache: new Map(), // query → {url, ts}
    recentSigs: [], // image signature ring buffer (dedup across replies)
    lastPostAt: 0, // 2026-10-11: duplicate-delivery guard (failover re-fire → double image)
    lastQuery: "",
  };
}

// ── Layer 1: Intent gate ─────────────────────────────────────────────────────

function gateIntent(replyText, userText, st) {
  if (st.optedOut) return { ok: false, why: "opted-out" };
  if (userText && OPT_OUT.some((r) => r.test(userText))) {
    st.optedOut = true;
    return { ok: false, why: "user-opt-out" };
  }
  if (Date.now() < st.cooldownUntil) return { ok: false, why: "cooldown" };

  // Explicit user hint forces an image (bypasses frequency, not intent-hard-block)
  const hinted = !!(userText && HINT_PAT.test(userText) && !HINT_META.test(userText));

  // Hard blocks first — even a hint can't override privacy/code
  const scan = replyText.slice(0, CFG.MAX_TEXT_SCAN);
  // 2026-11-06 Boss "就冇圖": structural work content never gets a stock photo,
  // even when a hint overlaps — charts/tables belong in the deliverable itself.
  if (WORK_NO.some((r) => r.test(scan))) return { ok: false, why: "work-content" };
  if (TOPIC_NO.some((r) => r.test(scan))) return { ok: false, why: "topic-no" };

  const topicOk = TOPIC_YES.some((r) => r.test(scan));
  if (!topicOk && !hinted) return { ok: false, why: "topic-miss" };

  // Frequency guard (hint bypasses: user asked → give)
  if (!hinted) {
    if (st.replyCount < CFG.EVERY_N - 1) return { ok: false, why: "frequency" };
  }
  return { ok: true, hinted };
}

// ── Layer 2: Query build ─────────────────────────────────────────────────────
// Extract 1-3 concrete nouns from reply. We rely on the reply's own keywords:
// prefer quoted/place-like tokens, else fall back to strongest topic keyword.

function buildQuery(replyText) {
  const scan = replyText.slice(0, CFG.MAX_TEXT_SCAN);
  // Strip code blocks and URLs first
  const clean = scan.replace(/```[\s\S]*?```/g, " ").replace(/https?:\/\/\S+/g, " ");

  // Place names: Capitalized multi-word runs (Latin) — e.g. "Mount Fuji", "Kawaguchiko Lake"
  // SECURITY NOTE (T2-BC-b3, Grace debt beat 2026-11-16): BOUNDED, not exploitable.
  // security/detect-unsafe-regex reads {0,2} inside the repeated group as star height 2, but the
  // bound is a literal maximum of 2 -> a match is at most 3 capitalised segments, so backtracking
  // is constant per match, not a function of input length. Measured on adversarial input (runs of
  // capitalised words, all splits attempted): 0.02ms @4k, 0.06ms @16k, 0.23ms @64k, 1.03ms @256k
  // chars — 64x input for ~51x time = linear, no quadratic blowup. Input is additionally capped by
  // replyText.slice(0, CFG.MAX_TEXT_SCAN) above. Documented suppression per debt spec option (b)
  // (precedent #3109/#3112/#3114/#3126).
  // eslint-disable-next-line security/detect-unsafe-regex
  const latin = clean.match(/\b([A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,}){0,2})\b/g) || [];
  const stop = new Set([
    "The",
    "This",
    "That",
    "There",
    "Here",
    "What",
    "When",
    "Where",
    "Which",
    "Your",
    "You",
    "They",
    "Then",
    "Also",
    "Note",
    "Tips",
    "Best",
    "Good",
    "Great",
    "How",
    "Why",
    "And",
    "But",
    "For",
    "With",
    "From",
    "Will",
    "Can",
    "May",
    "One",
    "Two",
    "All",
    "New",
    "Day",
    "Night",
    "First",
    "Last",
    "Next",
    "Some",
    "Most",
    "More",
    "Very",
    "Just",
    "Like",
    "Want",
    "Need",
    "Make",
    "Take",
    "Get",
    "Has",
    "Have",
    "Its",
    "It's",
    "Our",
    "Their",
    "His",
    "Her",
  ]);
  // 2026-10-11 incident: "Boss Fay" (people) became the query → Pixabay keys photo.
  // People names + tech nouns must never be image queries.
  [
    "Key",
    "Keys",
    "Pixabay",
    "Unsplash",
    "Github",
    "Git",
    "Commit",
    "Commits",
    "Spec",
    "Doc",
    "Docs",
    "Mvp",
    "Env",
    "Cache",
    "Sandbox",
    "Provider",
    "Model",
    "Token",
    "Proxy",
    "Fallback",
    "Failover",
    "Telegram",
    "Chrome",
    "Electron",
    "Node",
    "Npm",
    "Test",
    "Suite",
    "Patch",
    "Deploy",
    "Runtime",
  ].forEach((x) => {
    stop.add(x);
  });
  const PEOPLE = new Set([
    "Boss",
    "Fay",
    "Grace",
    "David",
    "Brian",
    "Eric",
    "Hugo",
    "Jason",
    "Ivan",
    "Alex",
    "Andy",
    "Charles",
    "Sarah",
    "Caroline",
    "Melanie",
    "Steve",
    "John",
    "Mary",
    "Kate",
    "Sam",
  ]);
  const cands = latin
    .filter((w) => !stop.has(w.split(" ")[0]))
    .filter((w) => {
      const words = w.split(" ");
      const first = words[0],
        last = words[words.length - 1];
      return !PEOPLE.has(first) && !PEOPLE.has(last);
    })
    .slice(0, 3);

  // CJK fallback: known scenic nouns
  const cjk = [
    "富士山",
    "河口湖",
    "温泉",
    "溫泉",
    "雪猴",
    "滑雪",
    "寺",
    "神社",
    "庭園",
    "夜景",
    "花火",
    "紅葉",
    "樱花",
    "櫻花",
    "瀑布",
    "海灘",
    "島",
    "山",
    "湖",
  ];
  const cjkHit = cjk.filter((w) => clean.includes(w));

  if (cands.length) return cands.join(" ");
  // 2026-11-06: was `+ " japan"` on EVERY CJK scenic hit (溫泉 in Taiwan
  // became "溫泉 japan"). Keep the term neutral; the reply already supplies place.
  // 2026-11-06: a bare 1-char CJK term (寺/山/湖/島) is not a searchable
  // subject — it produced random Pixabay noise. Require >=2 chars.
  if (cjkHit.length && cjkHit[0].trim().length >= 2) return cjkHit[0];
  // Last resort: first topic keyword found
  // 2026-11-06: a 1-char CJK match (e.g. "菜") became a Pixabay query and
  // returned a random unrelated photo. Require a real term (>=2 chars, or a
  // Latin word) before trusting the fallback.
  // 2026-11-06 (Boss directive): generic topic-word fallback REMOVED.
  // A bare topic word ("餐廳", "restaurant", "food") is not a searchable
  // subject — it hit Pixabay and returned random stock photos completely
  // unrelated to the conversation (the "九唔搭八" report graphs). Rule:
  // concrete subject (place/noun >=2 chars) or NO image. 寧願唔好擺.
  return null;
}

// ── Layer 3: Pixabay search + hard filter ────────────────────────────────────

function pixabaySearch(key, query) {
  const url =
    "https://pixabay.com/api/?key=" +
    encodeURIComponent(key) +
    "&q=" +
    encodeURIComponent(query) +
    "&image_type=photo&editors_choice=true&safesearch=true" +
    "&per_page=" +
    CFG.CANDIDATES +
    "&orientation=horizontal";
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: CFG.TIMEOUT_MS }, (res) => {
      let buf = "";
      res.on("data", (c) => (buf += c));
      res.on("end", () => {
        // Malformed provider payload now REJECTS to the caller's owner
        // (telemetry "error" / doc-images resolveFailures) instead of
        // masquerading as zero-hits.
        try {
          resolve(JSON.parse(buf));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.on("error", () => resolve(null));
  });
}

function hardFilter(hit) {
  if (!hit?.webformatURL) return false;
  const w = parseInt(hit.imageWidth || 0, 10),
    h = parseInt(hit.imageHeight || 0, 10);
  if (w < CFG.MIN_W || h < CFG.MIN_H) return false;
  if ((hit.tags || "").match(/meme|logo|icon|screenshot|graph|chart|diagram/i)) return false;
  return true;
}

function sigOf(hit) {
  return (hit.previewURL || hit.webformatURL || "").split("/").pop().split("_")[0] + ":" + (hit.imageWidth || 0);
}

// ── Unsplash fallback provider (YOY official key, server-side only) ─────────

const unsplashProvider = require("./image-enrichment/unsplash-provider")({ https, fs, path, CFG });
const _resolveUnsplashKey = unsplashProvider.resolveUnsplashKey;
const unsplashSearch = unsplashProvider.search;
// U4 test seam: vitest stubs provider search without any real network.
let _pixabaySearchHook = null;
let _unsplashSearchHook = null;

// Unsplash API guideline: trigger download event when photo is used (fire-and-forget)
// U4: every download-trigger fire is recorded — Boss asked for provable attribution.
const _unsplashTrackLog = [];
function _unsplashTrack(hit) {
  try {
    if (hit?.dlLocation) {
      _unsplashTrackLog.push({ url: hit.dlLocation, at: Date.now() });
      // W53: https.get has NO default timeout. A stalled Unsplash endpoint left the
      // socket open forever (leak, never surfaced). 5s inactivity cap + destroy.
      const trackReq = https.get(hit.dlLocation, { timeout: 5000 }, (r) => r.resume());
      trackReq.on("error", () => {});
      trackReq.on("timeout", () => trackReq.destroy());
    }
  } catch (e) {
    // [LaneB 2026-11-09] attribution track events are a Boss hard requirement
    // (U4 provable attribution) — a throw here silently dropped the event.
    // Fail-open (delivery unaffected); count it so the gap is measurable.
    if (!globalThis.__yoyImgEnrichWarnedTrack) {
      globalThis.__yoyImgEnrichWarnedTrack = true;
      console.warn("[ImageUX] ⚠️ unsplash attribution track event failed:", e && e.message);
    }
  }
}

// ── Layer 4: Vision scoring (optional, best-effort) ──────────────────────────

let _visionClient = null;
function getVisionClient() {
  if (_visionClient === null) {
    try {
      _visionClient = require("../tools/vision-client.js");
    } catch (reqErr) {
      // [AME 2026-11-09] silent-catch sweep: vision-client.js ships with the
      // app — a failed require is an install/bundle anomaly, not a normal
      // "no vision" state. Every chat image then degrades to no-vision-proof
      // with zero trace why. Runs at most once per process (null-guard above).
      console.warn(
        "[ImageUX] ⚠️ vision-client require failed (chat images degrade to no-vision-proof):",
        reqErr && reqErr.message,
      );
      _visionClient = false;
    }
  }
  return _visionClient || null;
}

async function visionScore(query, hits, apiKeys, currentProvider) {
  const vc = getVisionClient();
  if (!vc) return null;
  const top = hits.slice(0, CFG.TOP_FOR_VISION);
  const list = top.map((h, i) => `${i + 1}. ${h.webformatURL}`).join("\n");
  const prompt =
    'You are an image curator. Query: "' +
    query +
    '".\n' +
    "For EACH image URL, reply ONE line: <n> <relevance 0-5> <aesthetic 1-10>.\n" +
    "Relevance: does it directly illustrate the query subject? Aesthetic: photo quality/beauty (deduct for watermarks, blur, clutter).\n" +
    "Example:\n1 5 9\n2 3 6\nImages:\n" +
    list;
  // No inner catch: a throw here floats to maybeEnrich's single owner
  // (_warnCaught("vision score")) instead of masquerading as "no vision".
  const r = (await vc.analyzeImageUrls)
    ? await vc.analyzeImageUrls(
        top.map((h) => h.webformatURL),
        prompt,
        { apiKeys, currentProvider },
      )
    : await vc.analyze(null, prompt, { apiKeys, currentProvider, textOnly: true });
  const txt = (r && (r.text || r.content || String(r))) || "";
  const scores = new Array(top.length).fill(null);
  txt.split("\n").forEach((line) => {
    const m = line.match(/^\s*(\d+)\s+(\d(?:\.\d)?)\s+(\d(?:\.\d)?)\s*$/);
    if (m) {
      const i = parseInt(m[1], 10) - 1;
      if (i >= 0 && i < top.length) scores[i] = { rel: parseFloat(m[2]), aes: parseFloat(m[3]) };
    }
  });
  return scores;
}

// ── Layer 5+6: Composite + threshold + deliver ───────────────────────────────

function composite(s) {
  if (!s) return null;
  return (s.rel / 5) * CFG.W_REL + ((s.aes - 1) / 9) * CFG.W_AES; // → 0..1
}

// ── Duty owners (2026-11-16 mechanical split of maybeEnrich; zero control-flow change) ──

// Rapid same-query re-fire guard: failover paths can deliver the SAME response
// twice within ~1s; cache would instantly re-emit → user sees the photo twice.
// Single owner — this expression was previously inlined twice below.
function _sameQueryRecently(st, query) {
  return Date.now() - st.lastPostAt < 2500 && st.lastQuery === query.toLowerCase();
}

// Single owner for the usable-hits projection (previously inlined twice).
function _usableHits(data) {
  return (data && Array.isArray(data.hits) ? data.hits : []).filter(hardFilter);
}

// Resolve key: explicit getter (relay config) → env → bundled file
function _resolveKeyChain(getKey) {
  let key = null;
  if (typeof getKey === "function") {
    try {
      key = getKey();
    } catch (e) {
      // [LaneB 2026-11-09] relay getKey() throwing previously looked
      // identical to "no key" — surface once, fall open to env/file chain.
      if (!globalThis.__yoyImgEnrichWarnedGetKey) {
        globalThis.__yoyImgEnrichWarnedGetKey = true;
        console.warn("[ImageUX] ⚠️ relay getKey() threw — falling back to env/file:", e && e.message);
      }
    }
  }
  if (!key && process.env.PIXABAY_API_KEY) key = process.env.PIXABAY_API_KEY;
  if (!key) {
    try {
      // Key-file fallback: a generic per-user location only. The app never
      // reads a key out of any other named home directory.
      const p = path.join(os.homedir(), ".config", "yoy", ".env.pixabay");
      if (fs.existsSync(p)) {
        key = (fs.readFileSync(p, "utf8").match(/PIXABAY_API_KEY=(\S+)/) || [])[1];
      }
    } catch (e) {
      // [LaneB 2026-11-09] unreadable .env.pixabay — warn once (fail-open to no-key unchanged).
      if (!globalThis.__yoyImgEnrichWarnedEnvPixabay) {
        globalThis.__yoyImgEnrichWarnedEnvPixabay = true;
        console.warn("[ImageUX] ⚠️ .env.pixabay unreadable:", e && e.message);
      }
    }
  }
  return key || null;
}

// Provider chain: Pixabay → Unsplash fallback (any fail = silent no-image)
async function _searchProviders(key, query) {
  let data = null;
  try {
    data = await (_pixabaySearchHook || pixabaySearch)(key, query);
  } catch (e) {
    // [LaneB 2026-11-09] provider throw previously looked identical to
    // "zero hits" in telemetry. Fail-open (Unsplash fallback, unchanged);
    // count the real failure so no-hits vs error stays distinguishable.
    telemetry.recordZeroImage("error", "chat", "pixabay: " + String(e && e.message).slice(0, 100));
  }
  let hits = _usableHits(data);
  if (!hits.length) {
    const ukey = _resolveUnsplashKey();
    if (ukey) {
      try {
        data = await (_unsplashSearchHook || unsplashSearch)(ukey, query);
      } catch (e) {
        // [LaneB 2026-11-09] same as pixabay: real failures now recorded
        // as "error" instead of masquerading as no-hits (fail-open unchanged).
        telemetry.recordZeroImage("error", "chat", "unsplash: " + String(e && e.message).slice(0, 100));
      }
      hits = _usableHits(data);
    }
  }
  return hits;
}

// Vision score → composite → best pick over the top-N pool.
async function _pickBestHit(query, pool, gate, apiKeys, currentProvider) {
  // Vision score (best-effort; on failure fall back to Pixabay curation signal).
  // Fallback math: editors-choice images are ALREADY human-curated, so base 0.66
  // (above 0.62 threshold) + favorites bonus up to +0.20 — popular curated pass,
  // obscure ones still need vision scores to prove themselves.
  let scores = null;
  try {
    scores = await visionScore(query, pool, apiKeys, currentProvider);
  } catch (e) {
    _warnCaught("vision score", e);
  }
  let best = null,
    bestScore = -1;
  for (let i = 0; i < Math.min(pool.length, CFG.TOP_FOR_VISION); i++) {
    // 2026-11-06 ROOT CAUSE: the fallback scored 0.66..0.86, ALWAYS above
    // SCORE_MIN (0.62) — so whenever the vision LLM was unavailable the
    // relevance gate silently vanished and an unvetted image shipped.
    // 寧缺勿濫: no vision proof + no explicit user request → no image.
    const comp = scores
      ? composite(scores[i])
      : gate.hinted && i === 0
        ? 0.7 // user explicitly asked for a picture: allow top curated hit
        : -1;
    if (comp !== null && comp > bestScore) {
      bestScore = comp;
      best = { hit: pool[i], comp };
    }
  }
  return { pick: best, scored: !!scores };
}

// Render deliverable markdown; download to persistent local cache when possible
// (2026-10-11 incident: /get/ hotlink hit Cloudflare challenge "Just a moment...").
// Remote URL kept only as fallback if download fails.
async function _deliverableMarkdown(query, h) {
  const isU = h._provider === "unsplash";
  if (isU) _unsplashTrack(h); // Unsplash guideline: trigger download event
  const user = (h.user || (isU ? "Unsplash" : "Pixabay")).replace(/[*_[\]()]/g, "");
  const page = h.pageURL || (isU ? "https://unsplash.com" : "https://pixabay.com");
  const alt = String(query).replace(/[[\]]/g, "");
  let finalUrl = h.webformatURL;
  try {
    const sig = (h.id || Date.now()).toString(36) + "-" + (h.webformatURL.split("/").pop() || "img.jpg");
    const cacheDir = path.join(process.env.HOME || "/tmp", "YOY", ".img-cache");
    const local = await _downloadToCache(h.webformatURL, cacheDir, sig);
    if (local) finalUrl = local;
  } catch (e) {
    _warnCaught("cache download", e);
  }
  // U4 (2026-11-06 Boss): every delivered photo MUST credit its author —
  // "Photo by <author> (Pixabay/Unsplash)". Pixabay used to ship anonymous.
  return `\n\n![${alt}](${finalUrl})\n📷 Photo by [${user}](${page}) via ${isU ? "Unsplash" : "Pixabay"}`;
}

// Delivery bookkeeping shared by the cache-hit and fresh-delivery paths
// (previously duplicated inline in both).
function _bumpDeliveryState(st, query) {
  st.replyCount = 0;
  st.consecutive++;
  if (st.consecutive >= 2) st.cooldownUntil = Date.now() + CFG.COOLDOWN_MS;
  st.lastPostAt = Date.now();
  st.lastQuery = query.toLowerCase();
  telemetry.recordImageDelivered("chat");
}

// ── Main entry ───────────────────────────────────────────────────────────────

async function maybeEnrich({ replyText, userText, apiKeys, currentProvider, getKey }) {
  const st = _state;
  st.replyCount++;

  const gate = gateIntent(replyText, userText, st);
  if (!gate.ok) {
    // U2: every suppressed image is counted with its reason — a week of these
    // numbers proves the "零圖合法" policy is actually working.
    telemetry.recordZeroImage(gate.why, "chat", String(replyText || "").slice(0, 60));
    st.consecutive = 0;
    return null;
  }

  const key = _resolveKeyChain(getKey);
  if (!key) {
    telemetry.recordZeroImage("no-key", "chat", "no pixabay key");
    return null;
  }

  const query = buildQuery(replyText);
  if (!query) {
    st.consecutive = 0;
    // U2: no concrete searchable subject in the reply — legitimate zero.
    telemetry.recordZeroImage("no-query", "chat", String(replyText || "").slice(0, 60));
    return null;
  }

  if (_sameQueryRecently(st, query)) {
    telemetry.recordZeroImage("dedup-requery", "chat", query.slice(0, 60));
    return null;
  }

  // Cache hit?
  const c = st.cache.get(query.toLowerCase());
  if (c && Date.now() - c.ts < CFG.CACHE_TTL_MS) {
    // still respect frequency accounting
    if (_sameQueryRecently(st, query)) return null;
    _bumpDeliveryState(st, query);
    return c.md;
  }

  const hits = await _searchProviders(key, query);
  if (!hits.length) {
    st.consecutive = 0;
    // U2: zero usable hits from Pixabay AND Unsplash — legitimate zero.
    telemetry.recordZeroImage("no-hits", "chat", query.slice(0, 60));
    return null;
  }

  // Dedup against recent
  const fresh = hits.filter((h) => !st.recentSigs.includes(sigOf(h)));
  const pool = fresh.length ? fresh : hits;

  const { pick, scored } = await _pickBestHit(query, pool, gate, apiKeys, currentProvider);
  if (!pick || pick.comp < CFG.SCORE_MIN) {
    st.consecutive = 0;
    // U2: distinguish "no vision proof at all" from "vision scored below threshold".
    telemetry.recordZeroImage(scored ? "score-below-threshold" : "no-vision-proof", "chat", query.slice(0, 60));
    return null;
  }

  const md = await _deliverableMarkdown(query, pick.hit);

  // Update state
  st.cache.set(query.toLowerCase(), { md, ts: Date.now() });
  st.recentSigs.push(sigOf(pick.hit));
  if (st.recentSigs.length > 20) st.recentSigs.shift();
  _bumpDeliveryState(st, query);

  return md;
}

// Module state (one per process; relay is singleton per instance)
let _state = createState();
function resetState() {
  _state = createState();
}

module.exports = {
  maybeEnrich,
  resolveDocImages,
  resetState,
  gateIntent,
  buildQuery,
  _setSearchHooksForTest: ({ pixabay, unsplash }) => {
    _pixabaySearchHook = pixabay || null;
    _unsplashSearchHook = unsplash || null;
  },
  _unsplashTrackLog,
  _CFG: CFG,
  _createState: createState,
  _setState: (s) => {
    _state = s;
  },
};

// P1 document-image family lives in ./image-enrichment/document-images.js.
// Keep these downloaders in the facade: d36 source guards pin their safety caps.
const documentImageFamily = require("./image-enrichment/document-images");

async function resolveDocImages(content) {
  return documentImageFamily
    .createDocumentImageResolver({
      fs,
      https,
      path,
      pixabaySearch,
      hardFilter,
      downloadToTemp: _downloadToTemp,
    })
    .resolveDocImages(content);
}
// U3: debounced hygiene sweep — at most one sweep per 10 min; a sweep is
// best-effort and must never delay or fail a delivery.
// One owner for best-effort image-pipeline failures. These three sites swallowed
// the error in an empty catch, so "vision scoring unavailable", "cache download
// broke" and "sweep threw" were indistinguishable from "nothing to do".
// Bounded to 200 chars: a pathological URL/stack must not flood the log.
function _warnCaught(label, e) {
  const msg = e && e.message ? String(e.message).slice(0, 200) : "non-error thrown";
  console.warn(`[ImageUX] ⚠️ ${label} failed, continuing: ${msg}`);
}

let _lastSweepAt = 0;
const SWEEP_MIN_INTERVAL_MS = 10 * 60 * 1000;
function _sweepCacheSoon(dir) {
  const t = Date.now();
  if (t - _lastSweepAt < SWEEP_MIN_INTERVAL_MS) return;
  _lastSweepAt = t;
  try {
    cacheHygiene.sweep(dir);
  } catch (e) {
    _warnCaught("cache sweep", e);
  }
}
function _downloadToCache(url, dir, name) {
  // No catch here: a sync setup throw inside the executor auto-rejects the
  // promise and floats to the caller's "cache download" owner.
  return new Promise((resolve) => {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const ext = /\.(png|webp|gif)\b/i.test(name) ? "." + (name.match(/\.(png|webp|gif)\b/i) || [])[1] : ".jpg";
    const file = path.join(dir, name.replace(/\.[^.]*$/, "") + ext);
    const finish = (u, depth) => {
      const req = https.get(
        u,
        {
          headers: {
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
            Accept: "image/*,*/*",
          },
          timeout: 8000,
        },
        (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && depth < 4) {
            res.resume();
            return finish(new URL(res.headers.location, u).toString(), depth + 1);
          }
          if (res.statusCode !== 200) {
            res.resume();
            return resolve(null);
          }
          const chunks = [];
          let _bytes = 0,
            _aborted = false;
          res.on("data", (c) => {
            if (_aborted) return;
            _bytes += c.length;
            if (_bytes > MAX_DOWNLOAD_BYTES) {
              _aborted = true;
              req.destroy();
              return resolve(null);
            }
            chunks.push(c);
          });
          res.on("end", () => {
            if (_aborted) return;
            const buf = Buffer.concat(chunks);
            if (buf.length < 1024) return resolve(null); // sanity: real photo ≥ 1KB
            try {
              writeFileAtomicSync(file, buf); /* atomic [ame port 2026-11-01] */
              _sweepCacheSoon(dir); // U3 (2026-11-06): debounced cache hygiene
              resolve(file);
            } catch (e) {
              _warnCaught("cache download write", e);
              resolve(null);
            }
          });
        },
      );
      req.on("timeout", () => {
        req.destroy();
        resolve(null);
      });
      req.on("error", () => resolve(null));
    };
    finish(url, 0);
  });
}

function _downloadToTemp(url, _depth) {
  const depth = _depth || 0;
  return new Promise((resolve) => {
    if (depth > 3) {
      resolve(null);
      return;
    } // redirect loop guard
    const tmp = path.join(os.tmpdir(), "yoy-img-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8) + ".jpg");
    const req = https.get(url, { timeout: DOC_IMG_TIMEOUT_MS, headers: { "User-Agent": "YOY/1.0" } }, (res) => {
      // Follow redirects (pixabay /get/* URLs 302 → cdn.pixabay.com)
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume(); // drain
        resolve(_downloadToTemp(res.headers.location, depth + 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        resolve(null);
        return;
      }
      const chunks = [];
      let _bytes = 0,
        _aborted = false;
      res.on("data", (c) => {
        if (_aborted) return;
        _bytes += c.length;
        if (_bytes > MAX_DOWNLOAD_BYTES) {
          _aborted = true;
          req.destroy();
          return resolve(null);
        }
        chunks.push(c);
      });
      res.on("end", () => {
        if (_aborted) return;
        const buf = Buffer.concat(chunks);
        if (buf.length < 1000) {
          resolve(null);
          return;
        } // sanity: real photos are >1KB
        try {
          writeFileAtomicSync(tmp, buf); /* atomic [ame port 2026-11-01] */
          resolve(tmp);
        } catch (e) {
          _warnCaught("temp download write", e);
          resolve(null);
        }
      });
    });
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.on("error", () => resolve(null));
  });
}

/**
 * Replace IMAGE_QUERY[query] placeholders in document content with local image markdown.
 * - Max DOC_IMG_MAX placeholders honored (rest silently dropped).
 * - Uses composite() fallback scoring (no vision LLM call — keeps doc gen fast).
 * - On any failure the placeholder is removed (never leaks into final document).
 */
