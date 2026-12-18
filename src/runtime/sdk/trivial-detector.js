// ── SHARED MULTI-LANGUAGE TRIVIAL MESSAGE DETECTOR ────────────────────────
// Single source of truth for "is this a trivial greeting/acknowledgement?"
// Used by agent.js (skip memory search) and context.js (lightweight prompt
// injection for trivial messages — saves ~20K tokens per greeting).
//
// 26 languages: EN, ZH, JA, KO, ES, FR, DE, IT, PT, RU, AR, HI, TH, VI, ID,
// TR, HE, EL, NL, PL, SV, TL, BN, TA, UR, MS.
// Anchored ^...$ + length cap — zero false positives on real questions.

const _PHRASES = [
  // English
  "hi","hello","hey","hey there","yo","sup","thanks","thank you","ok","okay","yes","no","sure","bye",
  "good morning","good afternoon","good evening","good night","k","thx","lol","brb","ttyl",
  "haha","nice","cool","great","awesome","got it","understood","perfect","exactly","right",
  "correct","indeed","absolutely","definitely","sounds good","will do","on it","agreed","fine",
  "alright","roger","test","ping","hm","hmm","ty","k thanks","thanks ok","okay thanks",
  // Chinese (simplified + traditional)
  "你好","您好","嗨","哈喽","哈囉","谢谢","謝謝","好的","好","是","不","再见","再見","早安","晚安","嗯","嗯嗯",
  // Cantonese (Hong Kong) — [Multilingual 2026-08-23] user's primary language
  "早晨","午安","拜拜","係呀","係","唔係","好呀","唔好意思","收到","明白","明","明白晒","唔該","唔該晒","冇問題","OK呀","ok呀","得啦","得","掂","搞掂","無所謂","随便","隨便",
  // Japanese
  "こんにちは","こんばんは","おはよう","ありがとう","はい","いいえ","さようなら","やあ","ねえ","おはようございます",
  // Korean
  "안녕하세요","안녕","감사합니다","고마워","네","아니요","잘 가","안녕히 가세요",
  // Spanish
  "hola","buenos días","buenas tardes","buenas noches","gracias","sí","si","no","adiós","adios","qué tal","que tal",
  // French
  "bonjour","bonsoir","salut","merci","oui","non","au revoir",
  // German
  "hallo","guten tag","guten morgen","guten abend","danke","ja","nein","tschüss","tschuss","servus",
  // Italian
  "ciao","buongiorno","buonasera","grazie","sì","si","no","arrivederci",
  // Portuguese
  "olá","ola","oi","bom dia","boa tarde","boa noite","obrigado","obrigada","sim","não","nao","tchau",
  // Russian
  "привет","здравствуйте","здравствуй","спасибо","да","нет","пока","доброе утро","добрый вечер","добрый день",
  // Arabic
  "مرحبا","اهلا","أهلا","شكرا","نعم","لا","وداعا","صباح الخير","مساء الخير",
  // Hindi
  "नमस्ते","नमस्कार","धन्यवाद","हाँ","नहीं","अलविदा",
  // Thai
  "สวัสดี","ขอบคุณ","ใช่","ไม่","ลาก่อน","สวัสดีครับ","สวัสดีค่ะ",
  // Vietnamese
  "xin chào","chào","cảm ơn","cám ơn","vâng","không","tạm biệt",
  // Indonesian
  "halo","hai","terima kasih","ya","tidak","selamat pagi","selamat malam","sampai jumpa","makasih",
  // Turkish
  "merhaba","selam","teşekkürler","tesekkurler","evet","hayır","hayir","hoşça kal","hosca kal","günaydın","gunaydin","iyi akşamlar","iyi aksamlar",
  // Hebrew
  "שלום","תודה","כן","לא","להתראות",
  // Greek
  "γεια","γεια σου","ευχαριστώ","ναι","όχι","αντίο","καλημέρα","καληνύχτα",
  // Dutch
  "hallo","hoi","dank je","bedankt","ja","nee","dag","goedemorgen","goedenavond",
  // Polish
  "cześć","czesc","dzień dobry","dzien dobry","dziękuję","dziekuje","tak","nie","do widzenia","dobry wieczór",
  // Swedish
  "hej","hejsan","hei","tack","ja","nej","hejdå","hejda","god morgon","god kväll",
  // Tagalog/Filipino
  "kumusta","salamat","oo","hindi","paalam",
  // Bengali
  "নমস্কার","হ্যালো","ধন্যবাদ","হ্যাঁ","না","বিদায়",
  // Tamil
  "வணக்கம்","நன்றி","ஆம்","இல்லை",
  // Persian (Farsi)
  "سلام","درود","متشکرم","بله","نه","خداحافظ",
  // Urdu
  "السلام علیکم","ہیلو","شکریہ","ہاں","نہیں","خدا حافظ",
  // Malay
  "hai","selamat pagi","terima kasih","ya","tidak","selamat tinggal",
];

// Sort longest-first so multi-word phrases match before their prefixes
const _escaped = _PHRASES.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).sort((a, b) => b.length - a.length);
const TRIVIAL_MSG_RE = new RegExp(`^(${_escaped.join("|")})[\\s!.?！？。]*$`, "i");
const TRIVIAL_MSG_MAX_LEN = 40;

function isTrivialMessage(text) {
  const t = (text || "").trim();
  if (!t || t.length > TRIVIAL_MSG_MAX_LEN) return false;
  return TRIVIAL_MSG_RE.test(t);
}

// ── [P1-A] RECALL-WORTHINESS GATE ─────────────────────────────────────────
// Layer 2 on top of the trivial gate. Answers: "is this message a QUERY that
// merits memory recall, or is it CONTENT to process?" A 3000-char pasted
// document is not a question — running memory search + semantic lessons +
// DCI fact query on it wastes compute and injects noise (OpenHuman's "paste
// guard", multilingual here). Messages WITH a question mark or a memory-signal
// keyword always recall regardless of length.

const RECALL_SIGNAL_KEYWORDS = [
  // EN
  "remember", "last time", "previously", "earlier", "before", "what did", "when did",
  "we discuss", "we talked", "you said", "i told you", "history", "past", "yesterday",
  // ZH (trad + simp)
  "\u4e4b\u524d", "\u4e0a\u6b21", "\u4e0a\u4e00\u6b21", "\u8a18\u5f97", "\u8bb0\u5f97",
  "\u8b1b\u904e", "\u8bb2\u8fc7", "\u63d0\u904e", "\u63d0\u8fc7",
  "\u50be\u904e", "\u503e\u8fc7", "\u50be\u8fd4", "\u503e\u8fd4",
  "\u5beb\u4f4e", "\u5199\u4f4e", "\u4e4b\u524d\u8b1b", "\u4e4b\u524d\u8bb2",
  "\u6b77\u53f2", "\u5386\u53f2", "\u904e\u53bb", "\u8fc7\u53bb",
  "\u5c0b\u65e5", "\u6628\u65e5", "\u6628\u5929",
  // JA / KO
  "\u524d\u56de", "\u899a\u3048\u3066", "\u4ee5\u524d", "\uc9c0\ub09c\ubc88", "\uae30\uc5b5",
];

const PASTE_MAX_LEN = 600; // > this + no ? + no keyword -> treat as pasted content

function shouldRecall(text) {
  const t = (text || "").trim();
  if (!t) return { recall: false, reason: "empty" };
  if (isTrivialMessage(t)) return { recall: false, reason: "trivial" };
  if (/[?\uff1f]/.test(t)) return { recall: true, reason: "question" };
  const lower = t.toLowerCase();
  for (const kw of RECALL_SIGNAL_KEYWORDS) {
    if (lower.includes(kw)) return { recall: true, reason: "keyword" };
  }
  if (t.length > PASTE_MAX_LEN) return { recall: false, reason: "paste" };
  return { recall: true, reason: "default" };
}

module.exports = { isTrivialMessage, shouldRecall };
