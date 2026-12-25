"use strict";
/**
 * card-labels.js — localise inline-keyboard button labels for the user's language.
 *
 * WHY [i18n gap, 2026-12-24]: every Telegram action card shipped English-only
 * buttons ("Reply" / "Always reply" / "Approve" / "Allow once" …). A user whose
 * personality.langPrimary is zh-HK / ja / es got a reply in their language but a
 * card whose BUTTONS they had to read in English — the one place they must
 * understand to act. This module is the single label table for card keyboards.
 *
 * LANGUAGE SOURCE: config.personality.langPrimary (same single source of truth
 * as partLanguage() in src/chatroom/personality-prompt.js and the rest of the
 * runtime). Falls back to English when config is unreadable or the code is
 * unknown, so every existing English assertion keeps passing unchanged.
 *
 * Codes follow the 23 shipped UI packs (src/renderer/i18n/packs): ar, de, en,
 * es, fil, fr, hi, id, it, ja, ko, ms, nl, pl, pt, ru, th, tr, uk, vi, zh-CN,
 * zh-HK, zh-TW. A regional variant falls back to its base language
 * (e.g. "en-AU" → en, "pt-BR" → pt).
 */

const { readConfig } = require("./runtime-config-reader");

/** Canonical button labels per language. Emoji are part of the label. */
const LABELS = {
  en: {
    reply: "✍️ Reply",
    alwaysReply: "🔁 Always reply",
    notNeeded: "🚫 Not needed",
    send: "✅ Send",
    discard: "🗑 Discard",
    approve: "✅ Approve",
    deny: "❌ Deny",
    alwaysAllow: "✅ Always allow",
    allowOnce: "☑️ Allow once",
    notNow: "❌ Not now",
    approved: "✅ Approved",
    denied: "❌ Denied",
  },
  "zh-HK": {
    reply: "✍️ 回覆",
    alwaysReply: "🔁 以後自動回覆",
    notNeeded: "🚫 唔需要回覆",
    send: "✅ 發送",
    discard: "🗑 丟棄",
    approve: "✅ 批准",
    deny: "❌ 拒絕",
    alwaysAllow: "✅ 永遠允許",
    allowOnce: "☑️ 只允許一次",
    notNow: "❌ 暫時唔好",
    approved: "✅ 已批准",
    denied: "❌ 已拒絕",
  },
  "zh-TW": {
    reply: "✍️ 回覆",
    alwaysReply: "🔁 一律回覆",
    notNeeded: "🚫 不需要",
    send: "✅ 傳送",
    discard: "🗑 捨棄",
    approve: "✅ 核准",
    deny: "❌ 拒絕",
    alwaysAllow: "✅ 永遠允許",
    allowOnce: "☑️ 只允許一次",
    notNow: "❌ 先不要",
    approved: "✅ 已核准",
    denied: "❌ 已拒絕",
  },
  "zh-CN": {
    reply: "✍️ 回复",
    alwaysReply: "🔁 总是回复",
    notNeeded: "🚫 不需要",
    send: "✅ 发送",
    discard: "🗑 丢弃",
    approve: "✅ 批准",
    deny: "❌ 拒绝",
    alwaysAllow: "✅ 始终允许",
    allowOnce: "☑️ 仅允许一次",
    notNow: "❌ 暂不",
    approved: "✅ 已批准",
    denied: "❌ 已拒绝",
  },
  ja: {
    reply: "✍️ 返信",
    alwaysReply: "🔁 常に返信",
    notNeeded: "🚫 不要",
    send: "✅ 送信",
    discard: "🗑 破棄",
    approve: "✅ 承認",
    deny: "❌ 拒否",
    alwaysAllow: "✅ 常に許可",
    allowOnce: "☑️ 今回のみ許可",
    notNow: "❌ 今はしない",
    approved: "✅ 承認済み",
    denied: "❌ 拒否済み",
  },
  ko: {
    reply: "✍️ 답장",
    alwaysReply: "🔁 항상 답장",
    notNeeded: "🚫 필요 없음",
    send: "✅ 보내기",
    discard: "🗑 삭제",
    approve: "✅ 승인",
    deny: "❌ 거부",
    alwaysAllow: "✅ 항상 허용",
    allowOnce: "☑️ 한 번만 허용",
    notNow: "❌ 나중에",
    approved: "✅ 승인됨",
    denied: "❌ 거부됨",
  },
  es: {
    reply: "✍️ Responder",
    alwaysReply: "🔁 Responder siempre",
    notNeeded: "🚫 No hace falta",
    send: "✅ Enviar",
    discard: "🗑 Descartar",
    approve: "✅ Aprobar",
    deny: "❌ Denegar",
    alwaysAllow: "✅ Permitir siempre",
    allowOnce: "☑️ Permitir una vez",
    notNow: "❌ Ahora no",
    approved: "✅ Aprobado",
    denied: "❌ Denegado",
  },
  fr: {
    reply: "✍️ Répondre",
    alwaysReply: "🔁 Toujours répondre",
    notNeeded: "🚫 Pas nécessaire",
    send: "✅ Envoyer",
    discard: "🗑 Supprimer",
    approve: "✅ Approuver",
    deny: "❌ Refuser",
    alwaysAllow: "✅ Toujours autoriser",
    allowOnce: "☑️ Autoriser une fois",
    notNow: "❌ Pas maintenant",
    approved: "✅ Approuvé",
    denied: "❌ Refusé",
  },
  de: {
    reply: "✍️ Antworten",
    alwaysReply: "🔁 Immer antworten",
    notNeeded: "🚫 Nicht nötig",
    send: "✅ Senden",
    discard: "🗑 Verwerfen",
    approve: "✅ Zustimmen",
    deny: "❌ Ablehnen",
    alwaysAllow: "✅ Immer erlauben",
    allowOnce: "☑️ Einmal erlauben",
    notNow: "❌ Jetzt nicht",
    approved: "✅ Zugestimmt",
    denied: "❌ Abgelehnt",
  },
  it: {
    reply: "✍️ Rispondi",
    alwaysReply: "🔁 Rispondi sempre",
    notNeeded: "🚫 Non serve",
    send: "✅ Invia",
    discard: "🗑 Elimina",
    approve: "✅ Approva",
    deny: "❌ Nega",
    alwaysAllow: "✅ Consenti sempre",
    allowOnce: "☑️ Consenti una volta",
    notNow: "❌ Non ora",
    approved: "✅ Approvato",
    denied: "❌ Negato",
  },
  pt: {
    reply: "✍️ Responder",
    alwaysReply: "🔁 Responder sempre",
    notNeeded: "🚫 Não é necessário",
    send: "✅ Enviar",
    discard: "🗑 Descartar",
    approve: "✅ Aprovar",
    deny: "❌ Recusar",
    alwaysAllow: "✅ Permitir sempre",
    allowOnce: "☑️ Permitir uma vez",
    notNow: "❌ Agora não",
    approved: "✅ Aprovado",
    denied: "❌ Recusado",
  },
  nl: {
    reply: "✍️ Antwoorden",
    alwaysReply: "🔁 Altijd antwoorden",
    notNeeded: "🚫 Niet nodig",
    send: "✅ Verzenden",
    discard: "🗑 Verwijderen",
    approve: "✅ Goedkeuren",
    deny: "❌ Weigeren",
    alwaysAllow: "✅ Altijd toestaan",
    allowOnce: "☑️ Eenmalig toestaan",
    notNow: "❌ Niet nu",
    approved: "✅ Goedgekeurd",
    denied: "❌ Geweigerd",
  },
  pl: {
    reply: "✍️ Odpowiedz",
    alwaysReply: "🔁 Zawsze odpowiadaj",
    notNeeded: "🚫 Niepotrzebne",
    send: "✅ Wyślij",
    discard: "🗑 Odrzuć",
    approve: "✅ Zatwierdź",
    deny: "❌ Odmów",
    alwaysAllow: "✅ Zawsze zezwalaj",
    allowOnce: "☑️ Zezwól raz",
    notNow: "❌ Nie teraz",
    approved: "✅ Zatwierdzono",
    denied: "❌ Odmówiono",
  },
  ru: {
    reply: "✍️ Ответить",
    alwaysReply: "🔁 Всегда отвечать",
    notNeeded: "🚫 Не нужно",
    send: "✅ Отправить",
    discard: "🗑 Удалить",
    approve: "✅ Разрешить",
    deny: "❌ Отклонить",
    alwaysAllow: "✅ Всегда разрешать",
    allowOnce: "☑️ Разрешить один раз",
    notNow: "❌ Не сейчас",
    approved: "✅ Разрешено",
    denied: "❌ Отклонено",
  },
  uk: {
    reply: "✍️ Відповісти",
    alwaysReply: "🔁 Завжди відповідати",
    notNeeded: "🚫 Не потрібно",
    send: "✅ Надіслати",
    discard: "🗑 Відкинути",
    approve: "✅ Підтвердити",
    deny: "❌ Відхилити",
    alwaysAllow: "✅ Завжди дозволяти",
    allowOnce: "☑️ Дозволити один раз",
    notNow: "❌ Не зараз",
    approved: "✅ Підтверджено",
    denied: "❌ Відхилено",
  },
  tr: {
    reply: "✍️ Yanıtla",
    alwaysReply: "🔁 Her zaman yanıtla",
    notNeeded: "🚫 Gerekmez",
    send: "✅ Gönder",
    discard: "🗑 Sil",
    approve: "✅ Onayla",
    deny: "❌ Reddet",
    alwaysAllow: "✅ Her zaman izin ver",
    allowOnce: "☑️ Bir kez izin ver",
    notNow: "❌ Şimdi değil",
    approved: "✅ Onaylandı",
    denied: "❌ Reddedildi",
  },
  ar: {
    reply: "✍️ رد",
    alwaysReply: "🔁 الرد دائمًا",
    notNeeded: "🚫 غير مطلوب",
    send: "✅ إرسال",
    discard: "🗑 تجاهل",
    approve: "✅ موافقة",
    deny: "❌ رفض",
    alwaysAllow: "✅ السماح دائمًا",
    allowOnce: "☑️ السماح مرة واحدة",
    notNow: "❌ ليس الآن",
    approved: "✅ تمت الموافقة",
    denied: "❌ تم الرفض",
  },
  hi: {
    reply: "✍️ जवाब दें",
    alwaysReply: "🔁 हमेशा जवाब दें",
    notNeeded: "🚫 ज़रूरत नहीं",
    send: "✅ भेजें",
    discard: "🗑 हटाएँ",
    approve: "✅ स्वीकृत करें",
    deny: "❌ अस्वीकार करें",
    alwaysAllow: "✅ हमेशा अनुमति दें",
    allowOnce: "☑️ एक बार अनुमति दें",
    notNow: "❌ अभी नहीं",
    approved: "✅ स्वीकृत",
    denied: "❌ अस्वीकृत",
  },
  th: {
    reply: "✍️ ตอบกลับ",
    alwaysReply: "🔁 ตอบกลับเสมอ",
    notNeeded: "🚫 ไม่จำเป็น",
    send: "✅ ส่ง",
    discard: "🗑 ทิ้ง",
    approve: "✅ อนุมัติ",
    deny: "❌ ปฏิเสธ",
    alwaysAllow: "✅ อนุญาตเสมอ",
    allowOnce: "☑️ อนุญาตครั้งเดียว",
    notNow: "❌ ยังไม่ใช่ตอนนี้",
    approved: "✅ อนุมัติแล้ว",
    denied: "❌ ปฏิเสธแล้ว",
  },
  vi: {
    reply: "✍️ Trả lời",
    alwaysReply: "🔁 Luôn trả lời",
    notNeeded: "🚫 Không cần",
    send: "✅ Gửi",
    discard: "🗑 Bỏ",
    approve: "✅ Duyệt",
    deny: "❌ Từ chối",
    alwaysAllow: "✅ Luôn cho phép",
    allowOnce: "☑️ Cho phép một lần",
    notNow: "❌ Chưa phải lúc",
    approved: "✅ Đã duyệt",
    denied: "❌ Đã từ chối",
  },
  id: {
    reply: "✍️ Balas",
    alwaysReply: "🔁 Selalu balas",
    notNeeded: "🚫 Tidak perlu",
    send: "✅ Kirim",
    discard: "🗑 Buang",
    approve: "✅ Setujui",
    deny: "❌ Tolak",
    alwaysAllow: "✅ Selalu izinkan",
    allowOnce: "☑️ Izinkan sekali",
    notNow: "❌ Jangan sekarang",
    approved: "✅ Disetujui",
    denied: "❌ Ditolak",
  },
  ms: {
    reply: "✍️ Balas",
    alwaysReply: "🔁 Sentiasa balas",
    notNeeded: "🚫 Tidak perlu",
    send: "✅ Hantar",
    discard: "🗑 Buang",
    approve: "✅ Luluskan",
    deny: "❌ Tolak",
    alwaysAllow: "✅ Sentiasa benarkan",
    allowOnce: "☑️ Benarkan sekali",
    notNow: "❌ Bukan sekarang",
    approved: "✅ Diluluskan",
    denied: "❌ Ditolak",
  },
  fil: {
    reply: "✍️ Tumugon",
    alwaysReply: "🔁 Laging tumugon",
    notNeeded: "🚫 Hindi kailangan",
    send: "✅ Ipadala",
    discard: "🗑 Itapon",
    approve: "✅ Aprubahan",
    deny: "❌ Tanggihan",
    alwaysAllow: "✅ Laging payagan",
    allowOnce: "☑️ Payagan nang isang beses",
    notNow: "❌ Hindi muna",
    approved: "✅ Aprubado",
    denied: "❌ Tinanggihan",
  },
};

/**
 * [Boss 2026-12-24] Draft cards are handled ONE AT A TIME:
 *    ✅ Send  /  🚫 Not now  /  ✏️ Edit  /  ⏭ Next
 * edit + next live here (existing keys win) so every shipped language has them.
 */
const EXTRA_LABELS = {
  en: { edit: "✏️ Edit", next: "⏭ Next" },
  "zh-HK": { edit: "✏️ 改", next: "⏭ 下一個" },
  "zh-TW": { edit: "✏️ 改", next: "⏭ 下一個" },
  "zh-CN": { edit: "✏️ 改", next: "⏭ 下一个" },
  ja: { edit: "✏️ 修正", next: "⏭ 次へ" },
  ko: { edit: "✏️ 수정", next: "⏭ 다음" },
  es: { edit: "✏️ Editar", next: "⏭ Siguiente" },
  fr: { edit: "✏️ Modifier", next: "⏭ Suivant" },
  de: { edit: "✏️ Bearbeiten", next: "⏭ Weiter" },
  it: { edit: "✏️ Modifica", next: "⏭ Avanti" },
  pt: { edit: "✏️ Editar", next: "⏭ Seguinte" },
  nl: { edit: "✏️ Bewerken", next: "⏭ Volgende" },
  pl: { edit: "✏️ Edytuj", next: "⏭ Dalej" },
  ru: { edit: "✏️ Изменить", next: "⏭ Далее" },
  uk: { edit: "✏️ Змінити", next: "⏭ Далі" },
  tr: { edit: "✏️ Düzenle", next: "⏭ Sonraki" },
  ar: { edit: "✏️ تعديل", next: "⏭ التالي" },
  hi: { edit: "✏️ संपादित करें", next: "⏭ अगला" },
  th: { edit: "✏️ แก้ไข", next: "⏭ ถัดไป" },
  vi: { edit: "✏️ Sửa", next: "⏭ Tiếp" },
  id: { edit: "✏️ Ubah", next: "⏭ Berikutnya" },
  ms: { edit: "✏️ Ubah", next: "⏭ Seterusnya" },
  fil: { edit: "✏️ I-edit", next: "⏭ Susunod" },
};
for (const _code of Object.keys(LABELS)) {
  LABELS[_code] = { ...(EXTRA_LABELS[_code] || EXTRA_LABELS.en), ...LABELS[_code] };
}

/** Languages that need a region to disambiguate the script/variant. */
const REGION_SPECIFIC = new Set(["zh-HK", "zh-TW", "zh-CN"]);

/**
 * Resolve a raw language code to a key in LABELS.
 * Exact match → base language (pt-BR → pt) → English.
 * @param {string} code
 * @returns {string}
 */
function resolveLang(code) {
  const raw = String(code || "").trim();
  if (!raw) return "en";
  // Exact, case-insensitive (zh-hk → zh-HK).
  const hit = Object.keys(LABELS).find((k) => k.toLowerCase() === raw.toLowerCase());
  if (hit) return hit;
  // Base language: strip region subtag ("en-AU" → "en", "zh-Hans" → "zh").
  const base = raw.split(/[-_]/)[0].toLowerCase();
  if (REGION_SPECIFIC.has(base)) return "en"; // bare "zh" is ambiguous → English is safe
  const baseHit = Object.keys(LABELS).find((k) => k.toLowerCase() === base);
  if (baseHit) return baseHit;
  return "en";
}

/**
 * The user's configured language (personality.langPrimary). Read live from
 * config; never throws — English when unreadable.
 * @returns {string}
 */
function getCardLang() {
  try {
    const cfg = readConfig();
    const p = (cfg && cfg.personality) || {};
    return p.langPrimary || p.responseLang || "en";
  } catch (_) {
    return "en";
  }
}

/**
 * Labels for a language code (defaults to the configured user language).
 * Always returns a complete label set — unknown languages get English.
 * @param {string} [lang]
 * @returns {typeof LABELS.en}
 */
function cardLabels(lang) {
  const code = lang ? resolveLang(lang) : resolveLang(getCardLang());
  return { ...LABELS.en, ...(LABELS[code] || {}) };
}

module.exports = { cardLabels, getCardLang, resolveLang, LABELS };
