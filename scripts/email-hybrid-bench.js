#!/usr/bin/env node
/**
 * YOY Email — hybrid vs legacy ranking benchmark (read-only).
 * 20 concepts x 5 languages = 100 queries.
 *
 * Unlike the P0 bench (hit rate n>=1, which is trivially high), this measures
 * RANKING QUALITY: MRR@10 and precision@3 against cross-language ground truth.
 * A query for 發票 should rank an English "invoice" email highly — that is the
 * whole point of a multilingual assistant.
 *
 * Ground truth: an email is relevant to concept C if its subject/body/attachment
 * text contains C in ANY of the five languages.
 */
const path = require("path");
const fs = require("fs");
const SRC = process.env.HOME + "/YOY/source";
const DATA_DIR = process.env.HOME + "/YOY/Brian";
const OUT = path.join(DATA_DIR, "workspace/projects/scripts/email-hybrid-bench.json");

const intel = require(SRC + "/src/email/email-intelligence.js");
const { EmailSemantic } = require(SRC + "/src/email/email-semantic.js");
const embedder = require(SRC + "/src/memory/local-embedder");

const CONCEPTS = [
  { en: "invoice",     zh: "發票",     ja: "請求書",   ko: "청구서",   es: "factura" },
  { en: "contract",    zh: "合約",     ja: "契約",     ko: "계약",     es: "contrato" },
  { en: "quotation",   zh: "報價",     ja: "見積",     ko: "견적",     es: "cotización" },
  { en: "receipt",     zh: "收據",     ja: "領収書",   ko: "영수증",   es: "recibo" },
  { en: "payment",     zh: "付款",     ja: "支払い",   ko: "지불",     es: "pago" },
  { en: "bank loan",   zh: "銀行貸款", ja: "銀行融資", ko: "은행대출", es: "préstamo bancario" },
  { en: "insurance",   zh: "保險",     ja: "保険",     ko: "보험",     es: "seguro" },
  { en: "tax",         zh: "稅",       ja: "税金",     ko: "세금",     es: "impuesto" },
  { en: "meeting",     zh: "會議",     ja: "会議",     ko: "회의",     es: "reunión" },
  { en: "proposal",    zh: "提案",     ja: "提案書",   ko: "제안서",   es: "propuesta" },
  { en: "purchase order", zh: "採購單", ja: "注文書",  ko: "발주서",   es: "orden de compra" },
  { en: "delivery",    zh: "送貨",     ja: "配送",     ko: "배송",     es: "entrega" },
  { en: "warranty",    zh: "保養",     ja: "保証",     ko: "보증",     es: "garantía" },
  { en: "rent",        zh: "租金",     ja: "家賃",     ko: "임대료",   es: "alquiler" },
  { en: "salary",      zh: "薪金",     ja: "給与",     ko: "급여",     es: "salario" },
  { en: "visa",        zh: "簽證",     ja: "ビザ",     ko: "비자",     es: "visado" },
  { en: "flight ticket", zh: "機票",   ja: "航空券",   ko: "항공권",   es: "billete de avión" },
  { en: "complaint",   zh: "投訴",     ja: "苦情",     ko: "불만",     es: "queja" },
  { en: "certificate", zh: "證書",     ja: "証明書",   ko: "증명서",   es: "certificado" },
  { en: "power of attorney", zh: "授權書", ja: "委任状", ko: "위임장", es: "poder notarial" },
];
const LANGS = ["en", "zh", "ja", "ko", "es"];
const TOPK = 10;

function emailText(e) {
  const to = Array.isArray(e.to) ? e.to.join(" ") : (e.to || "");
  const atts = Array.isArray(e.attachments) ? e.attachments.map((a) => (a && a.filename) || "").join(" ") : "";
  return [e.subject, e.from, to, atts, e.textBody || e.snippet || ""].filter(Boolean).join("\n").toLowerCase();
}

/** Legacy (pre-P1) vector-only ranking, copied verbatim for an honest A/B. */
function legacySearch(sem, qv, query, limit) {
  const queryLower = query.toLowerCase();
  const scored = [];
  for (const [id, vec] of sem._vectors) {
    const m = sem._meta.get(id);
    if (!m) continue;
    let score = sem._cosine(qv, vec);
    const hay = ((m.subject || "") + " " + (m.from || "") + " " + (m.snippet || "") + " " + ((m.attachments || []).join(" "))).toLowerCase();
    if (hay.includes(queryLower)) score += 0.15;
    const qtoks = queryLower.split(/\s+/).filter((t) => t.length > 1);
    if (qtoks.length > 1) {
      const hit = qtoks.filter((t) => hay.includes(t)).length;
      if (hit) score += 0.1 * (hit / qtoks.length);
    }
    const ts = Date.parse(m.date || 0);
    if (ts > 0) score += 0.05 * Math.exp(-((Date.now() - ts) / 86400000) / 365);
    scored.push({ id, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.id);
}

(async () => {
  const t0 = Date.now();
  await intel.init({ dataDir: DATA_DIR, config: {} });
  const entries = intel._loadArchiveEmails(5000);
  console.log("ARCHIVE: " + entries.length + " emails");

  // id -> searchable text (same id convention as EmailSemantic)
  const textById = new Map();
  for (const { file, email, accountId } of entries) {
    const id = (email.gmailId || email.messageId || email.id || path.basename(file)) + (accountId ? "@" + accountId : "");
    textById.set(id, emailText(email));
  }
  const gt = CONCEPTS.map((c) => {
    const terms = LANGS.map((l) => String(c[l]).toLowerCase());
    const ids = [];
    for (const [id, txt] of textById) if (terms.some((t) => txt.includes(t))) ids.push(id);
    return { concept: c, terms, ids: new Set(ids) };
  });
  console.log("GROUND TRUTH: " + gt.map((g) => g.ids.size).join(","));
  console.log("CONCEPTS WITH >=1 RELEVANT EMAIL: " + gt.filter((g) => g.ids.size > 0).length + "/" + gt.length);

  const sem = new EmailSemantic({ intelligence: intel, log: { info() {}, warn() {}, error() {} } });
  sem.setEmbedder(embedder);
  sem.setCacheDir(path.join(DATA_DIR, "system", "email-semantic"));
  const tIdx = Date.now();
  const ok = await sem._ensureIndex();
  console.log("INDEX ready=" + ok + " vectors=" + sem._vectors.size + " lexical=" + (sem._bm25 ? sem._bm25.size : 0) + " in " + (Date.now() - tIdx) + "ms");

  const rows = [];
  for (const g of gt) {
    for (const lang of LANGS) {
      const q = String(g.concept[lang]);
      const qvecs = await embedder.embedBatch([q]);
      if (!qvecs || !qvecs[0]) continue;
      const qv = Float32Array.from(qvecs[0]);

      const tA = Date.now();
      const legacy = legacySearch(sem, qv, q, TOPK);
      const msLegacy = Date.now() - tA;

      const tB = Date.now();
      const hybridRes = await sem.search(q, { limit: TOPK });
      const hybrid = (hybridRes && hybridRes.emails ? hybridRes.emails : []).map((e) => e.id);
      const msHybrid = Date.now() - tB;

      const rel = g.ids;
      // MRR@TOPK — a hit at rank 24 is not a retrieval success for a UI that
      // shows 10 results. Capping keeps legacy and hybrid comparable.
      const evalOne = (list) => {
        let rr = 0, p = 0;
        const top = list.slice(0, TOPK);
        for (let i = 0; i < top.length; i++) {
          if (rel.has(top[i])) { if (rr === 0) rr = 1 / (i + 1); if (i < 3) p++; }
        }
        return { rr, p3: p / 3 };
      };
      const a = evalOne(legacy), b = evalOne(hybrid);
      rows.push({
        concept: g.concept.en, lang, query: q, relevant: rel.size,
        legacy: { ...a, ms: msLegacy, top1: !!rel.has(legacy[0]) },
        hybrid: { ...b, ms: msHybrid, top1: !!rel.has(hybrid[0]), source: hybridRes && hybridRes.source },
      });
    }
  }

  const summarise = (key) => {
    const rs = rows.filter((r) => r.relevant > 0);
    const mrr = rs.reduce((s, r) => s + r[key].rr, 0) / (rs.length || 1);
    const p3 = rs.reduce((s, r) => s + r[key].p3, 0) / (rs.length || 1);
    const top1 = rs.filter((r) => r[key].top1).length;
    const ms = rs.map((r) => r[key].ms).sort((x, y) => x - y);
    return {
      queries: rs.length,
      mrr: +mrr.toFixed(4),
      p3: +p3.toFixed(4),
      top1Rate: +(top1 / (rs.length || 1) * 100).toFixed(1),
      p50ms: ms[Math.floor(ms.length / 2)] || 0,
    };
  };
  const byLang = {};
  for (const lang of LANGS) {
    const rs = rows.filter((r) => r.lang === lang && r.relevant > 0);
    if (!rs.length) continue;
    byLang[lang] = {
      n: rs.length,
      legacyMRR: +(rs.reduce((s, r) => s + r.legacy.rr, 0) / rs.length).toFixed(4),
      hybridMRR: +(rs.reduce((s, r) => s + r.hybrid.rr, 0) / rs.length).toFixed(4),
      legacyTop1: +(rs.filter((r) => r.legacy.top1).length / rs.length * 100).toFixed(1),
      hybridTop1: +(rs.filter((r) => r.hybrid.top1).length / rs.length * 100).toFixed(1),
    };
  }
  const payload = {
    at: new Date().toISOString(),
    archiveEmails: entries.length,
    indexReady: ok,
    vectors: sem._vectors.size,
    lexicalDocs: sem._bm25 ? sem._bm25.size : 0,
    legacy: summarise("legacy"),
    hybrid: summarise("hybrid"),
    byLang,
    rows,
  };
  fs.writeFileSync(OUT, JSON.stringify(payload, null, 2));

  console.log("\n=== RANKING QUALITY (concepts with relevant mail) ===");
  console.log("mode    MRR@10   P@3    Top1%   p50ms");
  for (const mode of ["legacy", "hybrid"]) {
    const s = payload[mode];
    console.log(mode.padEnd(7) + String(s.mrr).padEnd(9) + String(s.p3).padEnd(7) + String(s.top1Rate).padEnd(8) + s.p50ms);
  }
  console.log("\n=== BY LANGUAGE (MRR) ===");
  for (const lang of LANGS) {
    const s = byLang[lang];
    if (s) console.log(lang + "  n=" + s.n + "  legacy=" + s.legacyMRR + "  hybrid=" + s.hybridMRR + "  top1: " + s.legacyTop1 + "% -> " + s.hybridTop1 + "%");
  }
  console.log("\nRESULT_FILE=" + OUT);
  console.log("TOTAL_MS=" + (Date.now() - t0));
  process.exit(0);
})().catch((e) => { console.log("BENCH_ERR: " + e.message); console.log(e.stack); process.exit(1); });
