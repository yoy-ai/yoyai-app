/**
 * Shared concept table for email search optimisation (m-mvf4iq6c P5).
 * Byte-identical to the table frozen in scripts/email-hybrid-bench.js on
 * 2026-10-19. Extracted so email-optim-loop.js can require it without
 * executing the bench harness. If you edit one copy, edit the other —
 * the tests assert parity of shape, humans assert parity of content.
 */
"use strict";

module.exports = [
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
