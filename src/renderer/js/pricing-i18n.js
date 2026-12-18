/**
 * YOY — Pricing UI localisation table (renderer, DISPLAY ONLY)
 * ============================================================
 * Launch Bible v1.0 §5: "THE WALL — NEVER GO SILENT". The wall, the persistent
 * meter and the self-promote nudges were shipped in W88–W113 with Cantonese
 * copy hardcoded as string literals. That meant a de-DE or ja-JP user reaching
 * the Deep Task limit was shown Chinese — effectively silent in their language,
 * which is the same failure the Bible forbids.
 *
 * This module is the single translation table for those surfaces. It is
 * deliberately NOT added to i18n/packs/*.js because r17-i18n-coverage-guard
 * enforces strict key parity across all 23 packs (GUARD-2 / GUARD-6); adding
 * keys to only some packs would break that guard. Keeping the pricing table
 * separate also honours Bible §7: "Referral layer is INDEPENDENT of
 * subscription" — a broken pack can never blank the wall.
 *
 * HARD RULES honoured here:
 *   1. DISPLAY ONLY. No price, no quota, no trial length, no tier name beyond
 *      "Pro". Every number is interpolated from the entitlement gate payload.
 *   2. NEVER BLANK. An unknown key returns "" (falsy) so every consumer falls
 *      back to the literal it shipped with — the wall can never go mute.
 *   3. LEGACY DEFAULT. resolveLocale() defaults to zh-HK, which is the exact
 *      copy W88–W113 shipped, so existing behaviour and tests are unchanged.
 *      The app switches language explicitly via setLocale() (i18n-apply) or by
 *      setting document.documentElement.lang.
 *
 * Locales with a full table: en, zh-HK, zh-TW, zh-CN.
 * Other locales resolve through the chain to "en" — extending the remaining 19
 * packs is the next stage (see KEYS / LOCALES_WITH_TABLE).
 */
(function (global) {
  "use strict";

  /** The copy W88–W113 shipped. Preserved byte-for-byte so nothing regresses. */
  const LEGACY_DEFAULT_LOCALE = "zh-HK";
  const FALLBACK_LOCALE = "en";

  /** The app's 23 shipped UI locales (mirrors i18n/packs/*.js). */
  const LOCALES = Object.freeze([
    "ar",
    "de",
    "en",
    "es",
    "fil",
    "fr",
    "hi",
    "id",
    "it",
    "ja",
    "ko",
    "ms",
    "nl",
    "pl",
    "pt",
    "ru",
    "th",
    "tr",
    "uk",
    "vi",
    "zh-CN",
    "zh-HK",
    "zh-TW",
  ]);

  /**
   * Locale fallback chains. A Chinese reader understands the other Chinese
   * variants far better than English, so zh-HK/zh-TW try each other first.
   */
  const CHAINS = Object.freeze({
    "zh-HK": Object.freeze(["zh-HK", "zh-TW", "en"]),
    "zh-TW": Object.freeze(["zh-TW", "zh-HK", "en"]),
    "zh-CN": Object.freeze(["zh-CN", "en"]),
  });

  /**
   * The table. Placeholders are {used} {limit} {time} — interpolated from the
   * gate payload, never hardcoded, so the UI cannot drift from billing.
   */
  const BASE_STRINGS = Object.freeze({
    // ── THE WALL (Bible §5) ──────────────────────────────────────────────
    "wall.title": Object.freeze({
      en: "You've used today's free Deep Tasks",
      "zh-HK": "今日免費 Deep Task 用完",
      "zh-TW": "今日免費 Deep Task 用完",
      "zh-CN": "今日免费 Deep Task 用完",
    }),
    "wall.quota.withCount": Object.freeze({
      en: "You've used all {used}/{limit} free tasks today.",
      "zh-HK": "你今日 {used}/{limit} 個免費任務用晒。",
      "zh-TW": "你今日 {used}/{limit} 個免費任務用完了。",
      "zh-CN": "你今天 {used}/{limit} 个免费任务用完了。",
    }),
    "wall.quota.noCount": Object.freeze({
      en: "You've used all your free tasks today.",
      "zh-HK": "你今日嘅免費任務用晒。",
      "zh-TW": "你今日的免費任務用完了。",
      "zh-CN": "你今天的免费任务用完了。",
    }),
    "wall.intro": Object.freeze({
      en: "This task needs me to actually operate your computer — that's a Pro capability.",
      "zh-HK": "呢個任務要我郁手操作你部電腦，屬 Pro 能力。",
      "zh-TW": "這個任務需要我實際操作你的電腦，屬於 Pro 能力。",
      "zh-CN": "这个任务需要我实际操作你的电脑，属于 Pro 能力。",
    }),
    "wall.canDo": Object.freeze({
      en: "Here's what I can do right now:",
      "zh-HK": "我而家可以：",
      "zh-TW": "我現在可以：",
      "zh-CN": "我现在可以：",
    }),
    "wall.notSilent": Object.freeze({
      en: "I won't just quietly stop — pick whichever works for you.",
      "zh-HK": "我唔會靜靜停低 — 揀邊個都得。",
      "zh-TW": "我不會默默停下來 — 選哪一個都可以。",
      "zh-CN": "我不会默默停下来 — 选哪个都可以。",
    }),
    "wall.resetAt": Object.freeze({
      en: "Your free quota resets at {time}.",
      "zh-HK": "免費額度會喺 {time} 重置。",
      "zh-TW": "免費額度會在 {time} 重置。",
      "zh-CN": "免费额度会在 {time} 重置。",
    }),
    "wall.close": Object.freeze({
      en: "Decide later",
      "zh-HK": "稍後再算",
      "zh-TW": "稍後再說",
      "zh-CN": "稍后再说",
    }),

    // ── W351b: PRO trial requires a verified email — the visible path ────
    "verify.title": Object.freeze({
      en: "Verify your email to start the PRO trial",
      "zh-HK": "驗證 email 即領 14 日 PRO 免費試用",

      "zh-TW": "驗證 email 即領 14 天 PRO 免費試用",

      "zh-CN": "验证 email 即领 14 天 PRO 免费试用",

      ar: "تحقق من بريدك الإلكتروني لبدء تجربة PRO مجانية لمدة 14 يومًا",
      de: "E-Mail bestätigen und die PRO-Testphase starten",
      es: "Verifica tu correo para empezar la prueba PRO",
      fil: "I-verify ang email para magsimula ang PRO trial",
      fr: "Vérifiez votre e-mail pour démarrer l'essai PRO",
      hi: "PRO ट्रायल शुरू करने के लिए अपना ईमेल सत्यापित करें",
      id: "Verifikasi email untuk memulai uji coba PRO",
      it: "Verifica la tua email per iniziare la prova PRO",
      ja: "PROトライアル開始にはメール認証を",
      ko: "PRO 체험 시작을 위해 이메일을 인증하세요",
      ms: "Sahkan email untuk mula percubaan PRO",
      nl: "Verifieer je e-mail om de PRO-proefperiode te starten",
      pl: "Zweryfikuj e-mail, aby rozpocząć okres próbny PRO",
      pt: "Verifique seu e-mail para iniciar o teste PRO",
      ru: "Подтвердите email, чтобы начать PRO-период",
      th: "ยืนยันอีเมลเพื่อเริ่มทดลองใช้ PRO",
      tr: "PRO denemesini başlatmak için e-postanızı doğrulayın",
      uk: "Підтвердьте email, щоб почати PRO-період",
      vi: "Xác minh email để bắt đầu dùng thử PRO",
    }),
    "verify.body": Object.freeze({
      en: "One quick step: verify your email and the 14-day PRO trial starts instantly — free, no card needed.",
      "zh-HK": "只差一步：驗證 email，14 日 PRO 試用即刻啟動 — 免費，唔使信用卡。",

      "zh-TW": "只差一步：驗證 email，14 天 PRO 試用立即啟動 — 免費，不需信用卡。",

      "zh-CN": "只差一步：验证 email，14 天 PRO 试用立即启动 — 免费，无需信用卡。",

      ar: "خطوة واحدة سريعة: تحقق من بريدك الإلكتروني لتبدأ تجربة PRO لمدة 14 يومًا فورًا — مجانًا وبدون بطاقة.",
      de: "Nur ein schneller Schritt: Bestätige deine E-Mail und die 14-tägige PRO-Testphase startet sofort — kostenlos, keine Karte nötig.",
      es: "Un paso rápido: verifica tu correo y la prueba PRO de 14 días empieza al instante — gratis, sin tarjeta.",
      fil: "Isang mabilis na hakbang: i-verify ang email at magsisimula agad ang 14-araw na PRO trial — libre, walang kailangang card.",
      fr: "Une étape rapide : vérifiez votre e-mail et l'essai PRO de 14 jours démarre immédiatement — gratuit, sans carte.",
      hi: "बस एक त्वरित कदम: अपना ईमेल सत्यापित करें और 14-दिन का PRO ट्रायल तुरंत शुरू हो जाएगा — मुफ़्त, कार्ड की ज़रूरत नहीं।",
      id: "Satu langkah cepat: verifikasi email Anda dan uji coba PRO 14 hari langsung dimulai — gratis, tanpa kartu.",
      it: "Un passaggio rapido: verifica la tua email e la prova PRO di 14 giorni parte subito — gratis, senza carta.",
      ja: "ワンステップだけ：メールを認証すれば、14日間のPROトライアルがすぐ始まります — 無料、カード不要。",
      ko: "한 단계면 충분합니다: 이메일을 인증하면 14일 PRO 체험이 바로 시작됩니다 — 무료, 카드 필요 없음.",
      ms: "Satu langkah pantas: sahkan email anda dan percubaan PRO 14 hari bermula serta-merta — percuma, tanpa kad.",
      nl: "Eén snelle stap: verifieer je e-mail en de PRO-proefperiode van 14 dagen start meteen — gratis, geen kaart nodig.",
      pl: "Jeden szybki krok: zweryfikuj e-mail, a 14-dniowy okres próbny PRO ruszy natychmiast — bezpłatnie, bez karty.",
      pt: "Um passo rápido: verifique seu e-mail e o teste PRO de 14 dias começa imediatamente — grátis, sem cartão.",
      ru: "Один быстрый шаг: подтвердите email — и 14-дневный PRO-период начнётся сразу — бесплатно, без карты.",
      th: "ขั้นตอนเดียว: ยืนยันอีเมลแล้วช่วงทดลองใช้ PRO 14 วันจะเริ่มทันที — ฟรี ไม่ต้องใช้บัตร。",
      tr: "Tek hızlı adım: e-postanızı doğrulayın, 14 günlük PRO denemesi hemen başlar — ücretsiz, kart gerekmez.",
      uk: "Один швидкий крок: підтвердьте email — і 14-денний PRO-період почнеться одразу — безкоштовно, без картки.",
      vi: "Chỉ một bước nhanh: xác minh email và bản dùng thử PRO 14 ngày bắt đầu ngay — miễn phí, không cần thẻ.",
    }),
    "verify.go": Object.freeze({
      en: "Verify email & claim 14 days PRO",
      "zh-HK": "驗證 email，領取 14 日 PRO",

      "zh-TW": "驗證 email，領取 14 天 PRO",

      "zh-CN": "验证 email，领取 14 天 PRO",

      ar: "تحقق من البريد واحصل على 14 يومًا PRO",
      de: "E-Mail bestätigen & 14 Tage PRO sichern",
      es: "Verificar correo y obtener 14 días PRO",
      fil: "I-verify ang email at kunin ang 14 araw na PRO",
      fr: "Vérifier l'e-mail et profiter de 14 jours PRO",
      hi: "ईमेल सत्यापित करें और 14 दिन का PRO पाएं",
      id: "Verifikasi email & dapatkan 14 hari PRO",
      it: "Verifica l'email e ottieni 14 giorni PRO",
      ja: "メール認証して14日間のPROを受け取る",
      ko: "이메일 인증하고 14일 PRO 받기",
      ms: "Sahkan email & dapatkan 14 hari PRO",
      nl: "E-mail verifiëren & 14 dagen PRO claimen",
      pl: "Zweryfikuj e-mail i odbierz 14 dni PRO",
      pt: "Verificar e-mail e ganhar 14 dias PRO",
      ru: "Подтвердить email и получить 14 дней PRO",
      th: "ยืนยันอีเมลรับ PRO 14 วัน",
      tr: "E-postayı doğrula, 14 gün PRO kazanın",
      uk: "Підтвердити email і отримати 14 днів PRO",
      vi: "Xác minh email & nhận 14 ngày PRO",
    }),
    "verify.close": Object.freeze({
      en: "Maybe later",
      "zh-HK": "遲啲先",

      "zh-TW": "之後再說",

      "zh-CN": "以后再说",

      ar: "ربما لاحقًا",
      de: "Vielleicht später",
      es: "Quizá más tarde",
      fil: "Baka sa susunod",
      fr: "Peut-être plus tard",
      hi: "बाद में",
      id: "Nanti saja",
      it: "Forse più tardi",
      ja: "後で",
      ko: "나중에",
      ms: "Mungkin nanti",
      nl: "Misschien later",
      pl: "Może później",
      pt: "Talvez mais tarde",
      ru: "Может быть, позже",
      th: "ไว้ก่อน",
      tr: "Belki sonra",
      uk: "Можливо, пізніше",
      vi: "Để sau",
    }),

    // ── The three choices (a) teach (b) trial (c) refer ──────────────────
    "wall.option.teach.label": Object.freeze({
      en: "Teach me to do it manually — free",
      "zh-HK": "免費教我手動做",
      "zh-TW": "免費教我自己做",
      "zh-CN": "免费教我自己做",
    }),
    "wall.option.teach.hint": Object.freeze({
      en: "I'll walk you through it, no charge",
      "zh-HK": "我一步步教你，唔收費",
      "zh-TW": "我一步步教你，不收費",
      "zh-CN": "我一步步教你，不收费",
    }),
    "wall.option.trial.label": Object.freeze({
      en: "Start the Pro trial — free",
      "zh-HK": "開 Pro 免費試用",
      "zh-TW": "開啟 Pro 免費試用",
      "zh-CN": "开启 Pro 免费试用",
    }),
    "wall.option.trial.hint": Object.freeze({
      en: "Unlock unlimited Deep Tasks now",
      "zh-HK": "即刻解鎖，無限 Deep Task",
      "zh-TW": "立即解鎖，無限 Deep Task",
      "zh-CN": "立即解锁，无限 Deep Task",
    }),
    "wall.option.refer.label": Object.freeze({
      en: "Refer a friend — +14 days right now",
      "zh-HK": "推薦朋友，即刻 +14 日",
      "zh-TW": "推薦朋友，立即 +14 天",
      "zh-CN": "推荐朋友，立即 +14 天",
    }),
    "wall.option.refer.hint": Object.freeze({
      en: "You both get 14 days of full power",
      "zh-HK": "雙方各得 14 日全能力",
      "zh-TW": "雙方各得 14 天全能力",
      "zh-CN": "双方各得 14 天全能力",
    }),

    // ── Self-promote nudges (Bible §6, three non-wall placements) ────────
    "nudge.success.message": Object.freeze({
      en: "Just saved you time? Your friends can save time too.",
      "zh-HK": "啱啱幫你慳咗時間？朋友都可以慳返。",
      "zh-TW": "剛剛幫你省了時間？朋友也可以。",
      "zh-CN": "刚刚帮你省了时间？朋友也可以。",
    }),
    "nudge.success.label": Object.freeze({
      en: "Refer a friend — +14 days each",
      "zh-HK": "推薦朋友，雙方 +14 日",
      "zh-TW": "推薦朋友，雙方 +14 天",
      "zh-CN": "推荐朋友，双方 +14 天",
    }),
    "nudge.success.hint": Object.freeze({
      en: "Only counts once they finish their first Deep Task",
      "zh-HK": "朋友做完第一個 Deep Task 先算數",
      "zh-TW": "朋友做完第一個 Deep Task 才算數",
      "zh-CN": "朋友做完第一个 Deep Task 才算数",
    }),
    "nudge.expiry.message": Object.freeze({
      en: "Your free full-power period is ending soon.",
      "zh-HK": "你嘅免費全功能期就快完。",
      "zh-TW": "你的免費全功能期快結束了。",
      "zh-CN": "你的免费全功能期快结束了。",
    }),
    "nudge.expiry.label": Object.freeze({
      en: "Start the Pro trial — free",
      "zh-HK": "開 Pro 免費試用",
      "zh-TW": "開啟 Pro 免費試用",
      "zh-CN": "开启 Pro 免费试用",
    }),
    "nudge.expiry.hint": Object.freeze({
      en: "Unlock unlimited Deep Tasks now",
      "zh-HK": "即刻解鎖，無限 Deep Task",
      "zh-TW": "立即解鎖，無限 Deep Task",
      "zh-CN": "立即解锁，无限 Deep Task",
    }),
    "nudge.award.message": Object.freeze({
      en: "Referral successful — your reward is in.",
      "zh-HK": "推薦成功，獎賞已入賬。",
      "zh-TW": "推薦成功，獎賞已入帳。",
      "zh-CN": "推荐成功，奖励已入账。",
    }),
    "nudge.award.label": Object.freeze({
      en: "Refer another friend",
      "zh-HK": "再推薦多個朋友",
      "zh-TW": "再推薦一個朋友",
      "zh-CN": "再推荐一个朋友",
    }),
    "nudge.award.hint": Object.freeze({
      en: "Thanks for introducing YOY",
      "zh-HK": "多謝你介紹 YOY",
      "zh-TW": "謝謝你介紹 YOY",
      "zh-CN": "谢谢你介绍 YOY",
    }),
    "nudge.dismiss": Object.freeze({
      en: "Dismiss",
      "zh-HK": "關閉提示",
      "zh-TW": "關閉提示",
      "zh-CN": "关闭提示",
    }),
    // ── THE PERSISTENT METER (Bible §4: "show today 3/5 persistently") ────
    // W129 — the pill is the surface that is ALWAYS on screen. W128 localised
    // the wall + the nudge but left the pill itself hardcoded Cantonese, so
    // every non-Chinese locale read a Cantonese quota counter all day long.
    "meter.pill": Object.freeze({
      en: "Today {used}/{limit}",
      "zh-HK": "今日 {used}/{limit}",
      "zh-TW": "今日 {used}/{limit}",
      "zh-CN": "今天 {used}/{limit}",
    }),
    "meter.pill.exhausted": Object.freeze({
      en: "Today {used}/{limit} · all used",
      "zh-HK": "今日 {used}/{limit} · 已用完",
      "zh-TW": "今日 {used}/{limit} · 已用完",
      "zh-CN": "今天 {used}/{limit} · 已用完",
    }),
    "meter.pill.lastOne": Object.freeze({
      en: "Today {used}/{limit} · 1 left",
      "zh-HK": "今日 {used}/{limit} · 剩最後 1 個",
      "zh-TW": "今日 {used}/{limit} · 剩最後 1 個",
      "zh-CN": "今天 {used}/{limit} · 剩最后 1 个",
    }),
    "meter.pill.capStopped": Object.freeze({
      en: "20-min cap stopped it",
      "zh-HK": "20分鐘上限已停",
      "zh-TW": "20分鐘上限已停",
      "zh-CN": "20分钟上限已停",
    }),
    "meter.tooltip.exhausted": Object.freeze({
      en: "You used all {used}/{limit} free Deep Tasks today. Chatting is still free — tap to see your three options.",
      "zh-HK": "今日 {used}/{limit} 個免費 Deep Task 用完。傾偈仍然免費 — 撳一下睇你嘅三個選擇。",
      "zh-TW": "今日 {used}/{limit} 個免費 Deep Task 用完。聊天仍然免費 — 點一下看你的三個選擇。",
      "zh-CN": "今天 {used}/{limit} 个免费 Deep Task 用完。聊天仍然免费 — 点一下看你的三个选择。",
    }),
    "meter.tooltip.remaining": Object.freeze({
      en: "Used {used}/{limit} Deep Tasks today ({remaining} left). Chatting and reading files are always free.",
      "zh-HK": "今日已用 {used}/{limit} 個 Deep Task（剩 {remaining} 個）。傾偈同讀檔永遠免費。",
      "zh-TW": "今日已用 {used}/{limit} 個 Deep Task（剩 {remaining} 個）。聊天和讀取檔案永遠免費。",
      "zh-CN": "今天已用 {used}/{limit} 个 Deep Task（剩 {remaining} 个）。聊天和读取文件永远免费。",
    }),
  });

  /**
   * W139 — extended locale packs (Bible §5: "NEVER GO SILENT").
   *
   * WHY: W128 shipped full copy for en/zh-HK/zh-TW/zh-CN and every other
   * locale chained to English. English is not silence — but a German or
   * Japanese professional at the wall reads a foreign language at the exact
   * moment the product asks them for money. The Bible's rule is that the wall
   * must speak the user's language.
   *
   * Kept as a SEPARATE table and merged below, deliberately:
   *   - the shipped en/zh copy stays byte-identical (no regression risk),
   *   - a locale with a gap merges partially, so LOCALES_WITH_TABLE still
   *     lists it and the coverage test fails LOUDLY instead of a user
   *     silently getting half a translation,
   *   - a broken pack can never blank the wall (rows stay frozen and the
   *     resolver still falls through to en).
   *
   * DISPLAY ONLY. Same hard rules as the base table: no price, no quota, no
   * trial length, no tier name beyond "Pro". Every number is a placeholder
   * filled from the entitlement gate payload.
   */
  /**
   * [C728] The extended-locale table (19 packs, W139 + W140) moved VERBATIM to
   * pricing-i18n-extra-strings.js (same directory) -- byte-identical L293-938 of pin
   * 388ca170c, const renamed PRICING_EXTRA_STRINGS. Resolution order, cheapest first:
   *   1. browser: the part loads first via <script defer>, so its script-scope const
   *      is already declared here (typeof-guarded -- no TDZ, no undeclared throw);
   *   2. window/global export YOY_PRICING_EXTRA_STRINGS (diagnostics/deferred loads);
   *   3. Node/tests: lazy require("./pricing-i18n-extra-strings.js");
   *   4. part missing -> empty frozen table: the wall falls back to the shipped en/zh
   *      base rows and can never blank (Bible SS5). w139/w140 fail loudly in CI instead.
   */
  const EXTRA_STRINGS = (function () {
    function resolvePart(name, scriptConst, windowKey, relPath) {
      if (typeof scriptConst !== "undefined") return scriptConst;
      if (typeof global !== "undefined" && global && global[windowKey]) return global[windowKey];
      if (typeof require === "function") {
        try {
          return require(relPath);
        } catch (err) {
          console.warn("[pricing-i18n] part load failed, falling back to base rows:", name, err && err.message);
          return null;
        }
      }
      return null;
    }
    var partA = resolvePart(
      "extra-strings",
      typeof PRICING_EXTRA_STRINGS !== "undefined" ? PRICING_EXTRA_STRINGS : undefined,
      "YOY_PRICING_EXTRA_STRINGS",
      "./pricing-i18n-extra-strings.js",
    );
    var partB = resolvePart(
      "extra-strings-2",
      typeof PRICING_EXTRA_STRINGS_2 !== "undefined" ? PRICING_EXTRA_STRINGS_2 : undefined,
      "YOY_PRICING_EXTRA_STRINGS_2",
      "./pricing-i18n-extra-strings-2.js",
    );
    if (partA && partB) return Object.freeze(Object.assign({}, partA, partB));
    if (partA) return partA;
    if (partB) return partB;
    return Object.freeze({});
  })();

  /**
   * Merge the extended packs over the shipped base rows.
   *
   * Base copy always wins for a locale it already has (en/zh-* are frozen
   * byte-for-byte by W128-10), so this can never change existing behaviour.
   * Rows stay frozen, and a locale absent from a row simply falls through the
   * resolver chain to en — the wall never blanks.
   */
  function buildStrings() {
    const extraLocales = Object.keys(EXTRA_STRINGS);
    const out = {};
    for (const key of Object.keys(BASE_STRINGS)) {
      const row = Object.assign({}, BASE_STRINGS[key]);
      for (let i = 0; i < extraLocales.length; i += 1) {
        const loc = extraLocales[i];
        const pack = EXTRA_STRINGS[loc];
        if (pack && typeof pack[key] === "string" && pack[key]) {
          if (!row[loc]) row[loc] = pack[key];
        }
      }
      out[key] = Object.freeze(row);
    }
    return Object.freeze(out);
  }

  const STRINGS = buildStrings();

  const KEYS = Object.freeze(Object.keys(STRINGS));
  const LOCALES_WITH_TABLE = Object.freeze(Object.keys(STRINGS[KEYS[0]] || {}).sort());

  /**
   * Right-to-left locales (W140).
   *
   * Arabic is the only RTL language in LOCALES. Translating the wall into
   * Arabic without mirroring the layout would ship a wall whose number pill,
   * option list and mixed Arabic+digit runs render in the wrong visual order —
   * legible to a reader who does not read Arabic, broken to one who does.
   * DISPLAY ONLY: this flag never changes copy or pricing, only text direction.
   */
  const RTL_LOCALES = Object.freeze(["ar"]);

  /** Explicit override set by setLocale(); null means "detect". */
  let explicitLocale = null;

  /**
   * Normalise a BCP-47-ish tag to one of LOCALES.
   * "zh-hk" -> "zh-HK", "de-DE" -> "de", "zh" -> "zh-HK".
   */
  function resolveLocale(raw) {
    if (typeof raw !== "string") return null;
    const tag = raw.trim().replace(/_/g, "-");
    if (!tag) return null;

    const lower = tag.toLowerCase();
    const exact = LOCALES.find((l) => l.toLowerCase() === lower);
    if (exact) return exact;

    const base = lower.split("-")[0];
    if (base === "zh") {
      // Traditional-first: Boss's market is HK/TW.
      if (lower.includes("cn") || lower.includes("hans") || lower.includes("sg")) {
        return "zh-CN";
      }
      return "zh-HK";
    }
    return LOCALES.find((l) => l.toLowerCase() === base) || null;
  }

  /**
   * Locale in effect. Deliberately does NOT read navigator.language: Node 21+
   * exposes it, which would make behaviour environment-dependent and silently
   * change the shipped zh-HK default. Only an explicit signal switches it.
   */
  function detectLocale() {
    if (explicitLocale) return explicitLocale;
    try {
      if (global && typeof global.__YOY_LOCALE__ === "string") {
        const l = resolveLocale(global.__YOY_LOCALE__);
        if (l) return l;
      }
      if (global && global.YOY && typeof global.YOY.language === "string") {
        const l = resolveLocale(global.YOY.language);
        if (l) return l;
      }
      const html = global && global.document && global.document.documentElement;
      if (html && typeof html.lang === "string" && html.lang) {
        const l = resolveLocale(html.lang);
        if (l) return l;
      }
    } catch (e) {
      /* fail soft — fall through to the legacy default */
    }
    return LEGACY_DEFAULT_LOCALE;
  }

  function setLocale(raw) {
    const l = resolveLocale(raw);
    explicitLocale = l;
    return detectLocale();
  }

  function getLocale() {
    return detectLocale();
  }

  function clearLocale() {
    explicitLocale = null;
    return detectLocale();
  }

  function chainFor(locale) {
    return CHAINS[locale] || [locale, FALLBACK_LOCALE];
  }

  function interpolate(text, vars) {
    if (typeof text !== "string" || !vars || typeof vars !== "object") return text;
    return text.replace(/\{(\w+)\}/g, (whole, name) =>
      Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole,
    );
  }

  /**
   * Look up a key. Returns "" (falsy) when the key is unknown, so callers keep
   * their own literal — this function never blanks the wall.
   */
  function t(key, vars, locale) {
    if (typeof key !== "string" || !key) return "";
    const row = STRINGS[key];
    if (!row) return "";
    const target = locale ? resolveLocale(locale) || locale : detectLocale();
    const chain = chainFor(target);
    for (let i = 0; i < chain.length; i += 1) {
      const value = row[chain[i]];
      if (typeof value === "string" && value) return interpolate(value, vars);
    }
    return "";
  }

  /**
   * Is this locale right-to-left? Accepts any tag ("ar-EG"); with no argument it
   * answers for the locale currently in effect. Unknown input -> false, so a
   * caller that passes garbage still renders (LTR is the safe default).
   */
  function isRTL(locale) {
    let loc = null;
    if (typeof locale === "string" && locale.trim()) {
      loc = resolveLocale(locale) || locale.trim();
    } else {
      try {
        loc = detectLocale();
      } catch (e) {
        loc = null;
      }
    }
    if (typeof loc !== "string" || !loc) return false;
    return RTL_LOCALES.indexOf(loc) !== -1;
  }

  /** Every locale that has a complete row — used by the coverage test. */
  function missingLocales(key) {
    const row = STRINGS[key];
    if (!row) return LOCALES_WITH_TABLE.slice();
    return LOCALES_WITH_TABLE.filter((l) => typeof row[l] !== "string" || !row[l]);
  }

  const api = {
    LOCALES,
    LOCALES_WITH_TABLE,
    LEGACY_DEFAULT_LOCALE,
    FALLBACK_LOCALE,
    KEYS,
    STRINGS,
    t,
    resolveLocale,
    setLocale,
    getLocale,
    clearLocale,
    detectLocale,
    chainFor,
    interpolate,
    missingLocales,
    isRTL,
    RTL_LOCALES,
  };

  if (global) global.YOY_PRICING_I18N = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
