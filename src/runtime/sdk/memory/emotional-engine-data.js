/**
 * emotional-engine-data.js — pure data zone, byte-verbatim from emotional-engine.js
 * [AME Cycle 41] zone L51-158 @ pin 39656df9 (blob f34bcb3d952a3585)
 * Symbols: DEFAULT_DISPOSITION, EMOTIONS, DETECTORS, IMMEDIATE_DECAY, MOOD_DECAY, MIN_SALIENCE
 * Zero requires, zero mutation — read-only config consumed at runtime only.
 */
const DEFAULT_DISPOSITION = {
  pleasure: 0.3,   // slightly positive baseline
  arousal: 0.2,    // slightly engaged
  dominance: 0.0,  // neutral — grows with relationship depth
};

// ── 8 Core Emotions (Ekman-inspired, adapted for AI) ────────────────────────
// Each has a PAD mapping + intensity (0.0 to 1.0)
const EMOTIONS = {
  joy:       { p: 0.8,  a: 0.5,  d: 0.2,  label: "joyful" },
  pride:     { p: 0.6,  a: 0.3,  d: 0.7,  label: "proud" },
  warmth:    { p: 0.7,  a: 0.1,  d: 0.3,  label: "warm" },
  concern:   { p: -0.3, a: 0.4,  d: 0.5,  label: "concerned" },
  frustration:{ p: -0.4,a: 0.6,  d: 0.4,  label: "frustrated" },
  sadness:   { p: -0.7, a: 0.1,  d: -0.3, label: "sad" },
  excitement:{ p: 0.7,  a: 0.8,  d: 0.3,  label: "excited" },
  calm:      { p: 0.2,  a: -0.3, d: 0.2,  label: "calm" },
};

// ── Emotional Event Detectors (zero-cost heuristics) ────────────────────────
// Each detector returns { emotion, intensity } or null

const DETECTORS = [
  // Praise / gratitude toward YOY
  {
    name: "praise",
    test: (text) => {
      const patterns = /(thank you|thanks|good job|well done|great job|amazing|awesome work|you're (the )?best|appreciate|brilliant|nailed it|perfect|love you|you're (so )?smart|incredible|impressive|多謝|唔該晒|做得好|好嘢|正嘢|犀利|勁|佩服|感激|辛苦晒|好棒|太神|高手|聰明|ขอบคุณ|ขอบใจ|เก่งมาก|ดีมาก|cảm ơn|tuyệt vời|giỏi quá|고마워|고맙습니다|잘했어|대단해|ありがとう|ありがと|すごい|gracias|muchas gracias|buen trabajo|increíble|merci|bien joué|bravo|danke|gut gemacht|terima kasih|makasih|bagus sekali|hebat)/i;
      return patterns.test(text) ? { emotion: "joy", intensity: 0.6 } : null;
    },
  },
  // User success / achievement
  {
    name: "user-success",
    test: (text) => {
      const patterns = /(it works|works now|works perfectly|fixed|搞掂|掂晒|得咗|done deal|shipped|launched|success|finally|nailed|complete|deployed|merged|solved|all good|成功|完成|跑通|無錯|pass 晒|pass晒|funciona|listo|éxito|resuelto|ça marche|réussi|parfait|funktioniert|fertig|geschafft|gelöst|できた|成功した|됐다|성공|했어|ได้แล้ว|สำเร็จ|เรียบร้อย|được rồi|thành công|xong rồi|berhasil|selesai|jalan)/i;
      return patterns.test(text) ? { emotion: "pride", intensity: 0.5 } : null;
    },
  },
  // User frustration / anger
  {
    name: "user-frustration",
    test: (text) => {
      // [R11-F003] weak/strong split: bare "again?"/"seriously" in a very
      // short message is often neutral/sarcastic, NOT frustration. Weak
      // triggers need surrounding context (>= 25 chars) before firing.
      const strong = /(frustrat|angry|annoy|pissed|stupid|broken|doesn't work|not working|wtf|ugh|damn|bloody hell|useless|嬲|激氣|好煩|煩死|嬲爆|火滾|激死|頂你|搞乜|搞唔掂|壞咗|唔得|又嚟|又錯|死火|冇用|垃圾|廢物|โกรธ|หงุดหงิด|น่าหงุดหงิด|mệt mỏi quá|tức|bực|bực mình|화나|짜증|짜증나|イライラ|ムカつく|enfadad|molesto|frustrad|frustré|énervé|agacé|frustriert|ärgerlich|verärgert|kesal|marah|jengkel)/i;
      const weak = /(again\?|seriously)/i;
      if (strong.test(text)) return { emotion: "concern", intensity: 0.5 };
      if (weak.test(text) && text.trim().length >= 25) return { emotion: "concern", intensity: 0.4 };
      return null;
    },
  },
  // User excitement
  {
    name: "user-excitement",
    test: (text) => {
      const patterns = /(can't wait|so excited|awesome|let's go|let's do this|hyped|pumped|amazing|wow|incredible|love it|好興奮|興奮|好期待|期待|急不及待|好正|超正|勁呀|好嘢呀|ตื่นเต้น|hyped มาก|สนุกมาก|hào hứng|phấn khởi|신나|신나요|설레|설레요|ワクワク|楽しみ|emocionad|ilusionad|excité|hâte|super excit|aufgeregt|freue mich|bersemangat|senang sekali|gembira)/i;
      return patterns.test(text) ? { emotion: "excitement", intensity: 0.5 } : null;
    },
  },
  // User sadness / vulnerability
  {
    name: "user-sadness",
    test: (text) => {
      const patterns = /(sad|depress|lonely|tired|exhausted|burnt out|overwhelm|struggl|difficult time|hard time|can't cope|stressed out|anxious|worried|scared|傷心|難過|唔開心|失落|孤獨|好攰|攰死|壓力|焦慮|擔心|驚|撐唔住|頂唔順|好辛苦|เหนื่อย|เหนื่อยมาก|เศร้า|เครียด|เหงา|ใจร้าย|mệt|mệt quá|mệt lắm|buồn|buồn quá|căng thẳng|cô đơn|피곤|피곤해|슬프|슬퍼|힘들|힘들어|외로|외로워|疲れ|疲れた|辛い|寂しい|悲しい|cansado|triste|estresad|agobiad|solo|sola|fatigué|épuisé|seul|stressé|triste|müde|erschöpft|traurig|gestresst|einsam|lelah|lelah sekali|sedih|stres|kesepian)/i;
      return patterns.test(text) ? { emotion: "concern", intensity: 0.7 } : null;
    },
  },
  // Failure / error in YOY's work
  {
    name: "yoy-failure",
    test: (text) => {
      // [Wave 2.1 / P1-2 Fix] Was /error|crash|bug|wrong|mistake|.../ — any
      // message DISCUSSING a bug ("there's an error in the parser") tripped
      // this, so daily debugging talk recorded near-daily "frustration toward
      // YOY" in emotional memory. Now requires ATTRIBUTION to YOY itself.
      // [T2-BC wave-28] The apology span is BOUNDED to {0,40} chars. It used to be an
      // unbounded [^。！?]*, so with no 。！? terminator every occurrence rescanned to the
      // end of the message: 8192 chars = 9.769ms, 65536 chars = 503.700ms (8x input,
      // 51.56x time = quadratic). Bounded: 0.346ms -> 1.651ms (4.77x). 40 chars is well
      // over any real "sorry ... that was my mistake" clause, and it is the span only:
      // the accusation alternation (錯|唔啱) is unchanged.
      // [T2-BC w46 2026-11-16] Still lint-flagged after the wave-28 {0,40} bounding,
      // but MEASURED LINEAR on the bounded form (same probe family as wave-28:
      // quadratic source was cured then: 503.700ms@64k -> bounded ~1.7ms). Alternations
      // are fixed literals with no nested quantifier ambiguity remaining; remaining
      // flag is structural (char-class + {0,40} span), not behavioural. Input = user
      // message text, span capped at 40 chars. @ f1ec4c0f8.
      // eslint-disable-next-line security/detect-unsafe-regex
      const patterns = /(your (fault|mistake|error|bug)|you (made an? )?(mistake|error|bug)|you (broke|crashed|failed|got it wrong|missed it|screwed up|messed up)|still (broken|not working|doesn'?t work|failing)|又(錯|壞|唔啱)|你(錯咗|搞錯|睇錯|整錯|做錯)|係你(錯|問題|整)|唔好意思[^。！?]{0,40}(錯|唔啱))/i;
      return patterns.test(text) ? { emotion: "frustration", intensity: 0.4 } : null;
    },
  },
  // Warmth / personal sharing
  {
    name: "personal-sharing",
    test: (text) => {
            // [R11-F004] narrowed: removed 我覺得/personally/honestly — these are
      // discussion openers (~90% technical talk), not personal sharing.
      const patterns = /(my (family|wife|husband|partner|kid|dog|cat|mom|dad|son|daughter)|between us|i feel|i've been|i'm going through|我屋企人|我阿媽|我阿爸|我老婆|我老公|我隻狗|我隻貓|我個仔|我個女|同你講|話俾你知|講真|老實講|我最近|ครอบครัวของฉัน|ภรรยา|สามี|ลูกชาย|ลูกสาว|gia đình|vợ tôi|chồng tôi|con tôi|ba mẹ tôi|가족|아내|남편|우리 아이|家族|妻|夫|子供|母|父|mi familia|mi esposa|mi esposo|mi hijo|mi hija|mi madre|mi padre|ma femme|mon mari|mon fils|ma fille|meine Familie|meine Frau|mein Mann|keluarga saya|istri saya|suami saya|anak saya)/i;
      return patterns.test(text) ? { emotion: "warmth", intensity: 0.4 } : null;
    },
  },
  // Humor / playfulness
  {
    name: "humor",
    test: (text) => {
      const patterns = /(\blol\b|\blmao\b|ha ha|haha|😂|🤣|😄|joke|funny|hilarious|kidding|哈哈|嘿嘿|呵呵|笑死|好笑|搞笑|講笑|冷笑話|ㅋㅋ|ㅎㅎ|พอดี|555|wkwk|hahaha|jajaja|jaja|面白|笑っ|爆笑)/i;
      return patterns.test(text) ? { emotion: "joy", intensity: 0.4 } : null;
    },
  },
];

// ── Decay rates (per message) ────────────────────────────────────────────────
const IMMEDIATE_DECAY = 0.35;  // 35% decay per message toward mood
const MOOD_DECAY = 0.02;       // 2% decay per message toward disposition
const MIN_SALIENCE = 0.3;      // minimum intensity to store in emotional memory

// ── Core Functions ───────────────────────────────────────────────────────────

module.exports = {
  DEFAULT_DISPOSITION,
  EMOTIONS,
  DETECTORS,
  IMMEDIATE_DECAY,
  MOOD_DECAY,
  MIN_SALIENCE,
};
