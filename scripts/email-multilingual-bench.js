#!/usr/bin/env node
/**
 * YOY Email — multilingual search benchmark (read-only, no network writes).
 * 20 concepts x 5 languages (zh/en/ja/ko/es) = 100 queries.
 * Metric per language: hit rate (n>=1), p50 latency. Writes JSON + summary.
 */
const path = require("path");
const fs = require("fs");
const SRC = process.env.HOME + "/YOY/source";
const DATA_DIR = process.env.HOME + "/YOY/Brian";
const OUT = path.join(DATA_DIR, "workspace", "projects", "scripts", "ame-bench-results.json");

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const t0 = Date.now();
  await intel.init({ dataDir: DATA_DIR, config: {} });
  const entries = intel._loadArchiveEmails(5000);
  console.log(`ARCHIVE loaded: ${entries.length} emails | roots: ${intel._archiveRoots().length}`);

  const sem = new EmailSemantic({ intelligence: intel, log: { info(){}, warn(){}, error(){} } });
  sem.setEmbedder(embedder);
  sem.setCacheDir(path.join(DATA_DIR, "system", "email-semantic"));
  intel.setSemanticSearchFn(async (q, o) => sem.search(q, o));
  const tIdx = Date.now();
  const ok = await (sem._ensureIndex ? sem._ensureIndex() : true);
  console.log(`INDEX ready=${ok} in ${Date.now() - tIdx}ms`);

  const rows = [];
  for (const c of CONCEPTS) {
    for (const lang of LANGS) {
      const q = c[lang];
      const t = Date.now();
      let n = 0, top = "";
      try {
        const r = await intel.searchEmails(q, { limit: 5 });
        const list = r?.emails || r?.results || (Array.isArray(r) ? r : []);
        n = list.length;
        top = String(list[0]?.subject || "").slice(0, 60);
      } catch (e) { top = "ERR:" + e.message.slice(0, 40); }
      rows.push({ concept: c.en, lang, query: q, n, top, ms: Date.now() - t });
      await sleep(5);
    }
  }

  const p50 = (a) => a.length ? a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)] : 0;
  const summary = {};
  for (const lang of LANGS) {
    const rs = rows.filter((r) => r.lang === lang);
    const hits = rs.filter((r) => r.n >= 1).length;
    summary[lang] = { queries: rs.length, hits, hitRate: +(hits / rs.length * 100).toFixed(1), p50ms: p50(rs.map((r) => r.ms)) };
  }
  const totalHits = rows.filter((r) => r.n >= 1).length;
  const payload = { at: new Date().toISOString(), archiveEmails: entries.length, indexReady: ok, summary, total: { queries: rows.length, hits: totalHits, hitRate: +(totalHits / rows.length * 100).toFixed(1) }, rows };
  fs.writeFileSync(OUT, JSON.stringify(payload, null, 2));

  console.log("\n=== MULTILINGUAL HIT RATE ===");
  for (const lang of LANGS) {
    const s = summary[lang];
    console.log(`${lang}  ${String(s.hits).padStart(2)}/${s.queries}  ${String(s.hitRate).padStart(5)}%  p50=${s.p50ms}ms`);
  }
  console.log(`TOTAL ${totalHits}/${rows.length} = ${payload.total.hitRate}%  (${Date.now() - t0}ms)`);
  console.log("ZERO_HIT queries:", rows.filter((r) => r.n === 0).map((r) => `${r.lang}:${r.query}`).join(", ") || "none");
  console.log("RESULT_FILE=" + OUT);
  process.exit(0);
})().catch((e) => { console.log("BENCH_ERR: " + e.message); process.exit(1); });
