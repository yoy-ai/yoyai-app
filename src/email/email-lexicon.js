/**
 * YOY Email — multilingual business lexicon (query translation bridge)
 * ─────────────────────────────────────────────────────────────────────────────
 * Why this exists (measured, 2026-10-19):
 *   A mailbox is usually written in ONE language while the user searches in
 *   ANOTHER. BGE-M3 should bridge that gap, but on SHORT queries it doesn't:
 *   "ビザ" (visa) scored a best cosine far below the relevant English emails and
 *   returned meeting invites instead. No amount of fusion weight fixes a leg
 *   that never ranked the right document.
 *
 * Business email vocabulary is narrow and stable. Translating the query terms
 * before the lexical search (classic cross-lingual query translation) is
 * deterministic, offline, and cheap — so it is the right fix for the head of
 * the vocabulary distribution, while the embedder keeps handling the tail.
 *
 * Scope: 5 languages (en/zh/ja/ko/es), business/finance/legal/admin concepts.
 * Adding a concept = one line. No network, no model, no cost.
 */

// Each entry: one concept, its surface form per language.
const CONCEPTS = [
  {
    id: "invoice",
    en: ["invoice", "inv", "tax invoice"],
    zh: ["發票", "發票號"],
    ja: ["請求書"],
    ko: ["청구서", "인보이스"],
    es: ["factura"],
  },
  {
    id: "contract",
    en: ["contract", "agreement"],
    zh: ["合約", "合同", "契約"],
    ja: ["契約", "契約書"],
    ko: ["계약", "계약서"],
    es: ["contrato"],
  },
  {
    id: "quotation",
    en: ["quotation", "quote", "estimate"],
    zh: ["報價", "報價單"],
    ja: ["見積", "見積書"],
    ko: ["견적", "견적서"],
    es: ["cotizacion", "presupuesto"],
  },
  { id: "receipt", en: ["receipt"], zh: ["收據", "收条"], ja: ["領収書", "レシート"], ko: ["영수증"], es: ["recibo"] },
  {
    id: "payment",
    en: ["payment", "remit", "remittance"],
    zh: ["付款", "匯款", "支付"],
    ja: ["支払", "支払い", "振込", "送金"],
    ko: ["지불", "송금", "결제"],
    es: ["pago", "remesa", "transferencia"],
  },
  {
    id: "bank loan",
    en: ["loan", "mortgage", "finance facility"],
    zh: ["貸款", "按揭", "融資"],
    ja: ["融資", "ローン", "住宅ローン"],
    ko: ["대출", "융자"],
    es: ["prestamo", "hipoteca"],
  },
  {
    id: "insurance",
    en: ["insurance", "policy", "cover note"],
    zh: ["保險", "保單"],
    ja: ["保険", "保険証券"],
    ko: ["보험", "보험증권"],
    es: ["seguro", "poliza"],
  },
  {
    id: "tax",
    en: ["tax", "gst", "vat", "withholding"],
    zh: ["稅", "税金", "增值稅"],
    ja: ["税金", "消費税", "税"],
    ko: ["세금", "부가세"],
    es: ["impuesto", "iva"],
  },
  {
    id: "meeting",
    en: ["meeting", "invite", "calendar"],
    zh: ["會議", "開會"],
    ja: ["会議", "打合せ", "ミーティング"],
    ko: ["회의", "미팅"],
    es: ["reunion", "reunión", "junta"],
  },
  {
    id: "proposal",
    en: ["proposal", "submission"],
    zh: ["提案", "方案"],
    ja: ["提案", "提案書"],
    ko: ["제안", "제안서"],
    es: ["propuesta"],
  },
  {
    id: "purchase order",
    en: ["purchase order", "po number", "p.o."],
    zh: ["採購", "採購單", "訂單"],
    ja: ["注文", "注文書", "発注"],
    ko: ["발주", "발주서", "구매"],
    es: ["orden de compra", "pedido"],
  },
  {
    id: "delivery",
    en: ["delivery", "dispatch", "courier", "shipment"],
    zh: ["送貨", "配送", "交貨"],
    ja: ["配送", "納品", "出荷"],
    ko: ["배송", "납품"],
    es: ["entrega", "envio", "envío"],
  },
  {
    id: "warranty",
    en: ["warranty", "guarantee", "defect"],
    zh: ["保修", "保養", "保固"],
    ja: ["保証", "保証書", "修理"],
    ko: ["보증", "수리"],
    es: ["garantia", "garantía"],
  },
  {
    id: "rent",
    en: ["rent", "lease", "tenancy", "outgoings"],
    zh: ["租金", "租約", "租務"],
    ja: ["家賃", "賃料", "賃貸"],
    ko: ["임대료", "월세", "임대차"],
    es: ["alquiler", "arriendo", "renta"],
  },
  {
    id: "salary",
    en: ["salary", "payroll", "payslip", "wage"],
    zh: ["薪金", "薪水", "工資", "糧"],
    ja: ["給与", "給料", "賃金"],
    ko: ["급여", "월급", "임금"],
    es: ["salario", "nomina", "nómina"],
  },
  {
    id: "visa",
    en: ["visa", "subclass", "immigration"],
    zh: ["簽證", "移民"],
    ja: ["ビザ", "査証", "入管"],
    ko: ["비자", "사증"],
    es: ["visado", "visa"],
  },
  {
    id: "flight ticket",
    en: ["flight", "airfare", "boarding", "airline", "itinerary"],
    zh: ["機票", "航班"],
    ja: ["航空券", "搭乗券", "フライト"],
    ko: ["항공권", "비행기표"],
    es: ["billete de avion", "billete de avión", "vuelo", "pasaje"],
  },
  {
    id: "complaint",
    en: ["complaint", "complain", "grievance"],
    zh: ["投訴", "申訴"],
    ja: ["苦情", "クレーム"],
    ko: ["불만", "민원"],
    es: ["queja", "reclamo"],
  },
  {
    id: "certificate",
    en: ["certificate", "certified", "certification", "licence", "license"],
    zh: ["證書", "證明書", "牌照"],
    ja: ["証明書", "免許", "資格"],
    ko: ["증명서", "자격증", "면허"],
    es: ["certificado", "licencia"],
  },
  {
    id: "power of attorney",
    en: ["power of attorney", "attorney", "authorisation", "authorization"],
    zh: ["授權書", "委託書"],
    ja: ["委任状", "代理人"],
    ko: ["위임장", "대리인"],
    es: ["poder notarial", "apoderado"],
  },
  {
    id: "refund",
    en: ["refund", "credit note", "reversal"],
    zh: ["退款", "退貨"],
    ja: ["返金", "返品"],
    ko: ["환불", "반품"],
    es: ["reembolso", "devolucion", "devolución"],
  },
  {
    id: "supplier",
    en: ["supplier", "vendor", "subcontractor"],
    zh: ["供應商", "承辦商"],
    ja: ["仕入先", "業者", "ベンダー"],
    ko: ["공급업체", "업체"],
    es: ["proveedor", "contratista"],
  },
  {
    id: "deadline",
    en: ["deadline", "due date", "extension of time"],
    zh: ["截止", "期限"],
    ja: ["締切", "期限"],
    ko: ["마감", "기한"],
    es: ["plazo", "vencimiento", "fecha limite"],
  },
  {
    id: "approval",
    en: ["approval", "approve", "sign off"],
    zh: ["批准", "審批", "核准"],
    ja: ["承認", "決裁"],
    ko: ["승인", "결재"],
    es: ["aprobacion", "aprobación"],
  },
  {
    id: "resignation",
    en: ["resignation", "resign", "notice period"],
    zh: ["辭職", "離職"],
    ja: ["辞職", "退職"],
    ko: ["사직", "퇴사"],
    es: ["renuncia", "dimision", "dimisión"],
  },
  {
    id: "tender",
    en: ["tender", "bid", "rfp", "eoi"],
    zh: ["招標", "投標"],
    ja: ["入札", "公募"],
    ko: ["입찰", "공모"],
    es: ["licitacion", "licitación"],
  },
  {
    id: "maintenance",
    en: ["maintenance", "repair", "servicing"],
    zh: ["維修", "保養"],
    ja: ["保守", "メンテナンス", "修理"],
    ko: ["유지보수", "수리"],
    es: ["mantenimiento", "reparacion", "reparación"],
  },
  {
    id: "inspection",
    en: ["inspection", "defect report", "snag"],
    zh: ["驗收", "檢查"],
    ja: ["検査", "立会"],
    ko: ["검사", "점검"],
    es: ["inspeccion", "inspección"],
  },
  {
    id: "permit",
    en: ["permit", "consent", "development application"],
    zh: ["許可", "許可證"],
    ja: ["許可", "許可証"],
    ko: ["허가", "인허가"],
    es: ["permiso", "licencia"],
  },
  {
    id: "deposit",
    en: ["deposit", "bond", "security deposit"],
    zh: ["訂金", "按金", "押金"],
    ja: ["手付金", "敷金", "保証金"],
    ko: ["보증금", "계약금"],
    es: ["deposito", "depósito", "fianza"],
  },
  {
    id: "utility",
    en: ["electricity", "water bill", "utility"],
    zh: ["水電", "電費", "水費"],
    ja: ["光熱費", "電気代"],
    ko: ["공과금", "전기요금"],
    es: ["servicios", "factura de luz"],
  },
  {
    id: "budget",
    en: ["budget", "cost plan", "estimate of cost"],
    zh: ["預算", "造價"],
    ja: ["予算", "見積金額"],
    ko: ["예산", "공사비"],
    es: ["presupuesto", "partida"],
  },
  {
    id: "schedule",
    en: ["schedule", "programme", "timeline", "progress claim"],
    zh: ["進度", "工期"],
    ja: ["工程表", "進捗", "工程"],
    ko: ["일정", "공정"],
    es: ["cronograma", "avance"],
  },
  {
    id: "bank statement",
    en: ["bank statement", "account statement"],
    zh: ["月結單", "對帳單"],
    ja: ["通帳", "残高証明"],
    ko: ["거래내역", "잔고증명"],
    es: ["extracto", "estado de cuenta"],
  },
  {
    id: "notice",
    en: ["notice", "notification", "reminder"],
    zh: ["通知", "通告"],
    ja: ["通知", "案内"],
    ko: ["통지", "안내"],
    es: ["aviso", "notificacion", "notificación"],
  },
  {
    id: "employment",
    en: ["employment", "offer letter", "contract of employment"],
    zh: ["僱傭", "入職", "聘用"],
    ja: ["雇用", "採用", "入社"],
    ko: ["고용", "채용", "입사"],
    es: ["empleo", "contratacion", "contratación"],
  },
  {
    id: "handover",
    en: ["handover", "takeover", "defects liability"],
    zh: ["交收", "交接"],
    ja: ["引き渡し", "引渡"],
    ko: ["인수인계"],
    es: ["entrega de obra", "traspaso"],
  },
];

const LANGS = ["en", "zh", "ja", "ko", "es"];

/** Fold accents + case: cotización == cotizacion, FACTURA == factura. */
function fold(text) {
  return String(text == null ? "" : text)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

const isCJK = (s) => /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/.test(s);

// Pre-fold every surface form once, at load.
const INDEXED = CONCEPTS.map((c) => ({
  id: c.id,
  forms: LANGS.flatMap((lang) => (c[lang] || []).map((term) => ({ lang, term: fold(term) }))),
  byLang: LANGS.reduce((acc, lang) => {
    acc[lang] = (c[lang] || []).map(fold);
    return acc;
  }, {}),
}));

function containsTerm(hayFolded, term) {
  if (!term) return false;
  if (isCJK(term)) return hayFolded.includes(term);
  // Latin: require token boundaries so "inv" doesn't match "invisible".
  const re = new RegExp("(^|[^a-z0-9])" + term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "([^a-z0-9]|$)");
  return re.test(hayFolded);
}

/**
 * Translate a query across the lexicon.
 * @param {string} query
 * @param {object} opts { maxConcepts = 3, maxTerms = 24 }
 * @returns {{concepts: string[], terms: string[], matched: object[]}}
 */
function expandQuery(query, opts = {}) {
  const maxConcepts = opts.maxConcepts || 3;
  const maxTerms = opts.maxTerms || 24;
  const q = fold(query);
  if (!q) return { concepts: [], terms: [], matched: [] };

  const matched = [];
  for (const entry of INDEXED) {
    const hit = entry.forms.find((f) => containsTerm(q, f.term));
    if (hit) matched.push({ id: entry.id, via: hit.term, lang: hit.lang, entry });
  }
  matched.sort((a, b) => b.via.length - a.via.length); // most specific term wins
  const chosen = matched.slice(0, maxConcepts);

  const terms = [];
  const seen = new Set();
  for (const m of chosen) {
    for (const lang of LANGS) {
      for (const t of m.entry.byLang[lang]) {
        if (seen.has(t)) continue;
        if (t === m.via) continue; // already in the query
        seen.add(t);
        terms.push(t);
      }
    }
  }
  // Longest (most specific) terms first, so the BM25 OR-query is dominated by
  // multi-word concepts rather than generic single words.
  terms.sort((a, b) => b.length - a.length);
  return { concepts: chosen.map((c) => c.id), terms: terms.slice(0, maxTerms), matched: chosen };
}

module.exports = { expandQuery, fold, CONCEPTS, LANGS };
