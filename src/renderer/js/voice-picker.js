      // _NOVELTY_VOICES is defined in tts-data-constants.js (global const + window._NOVELTY_VOICES).
      // Do NOT redeclare it here — a second global const declaration throws
      // SyntaxError: Identifier '_NOVELTY_VOICES' has already been declared,
      // which aborts this entire script and leaves populateVoicePicker undefined.

      // ── OS voice setup guide ─────────────────────────────────────────────────
      function openVoiceSetupGuide(e) {
        e?.preventDefault();
        const isMac = navigator.userAgent.includes("Mac");
        const url = isMac
          ? "x-apple.systempreferences:com.apple.preference.universalaccess?Hearing"
          : "ms-settings:speech";
        try {
          // [POPUP-GUARD 2026-11-09] open-url allows http/https only, so the
          // Hearing deep link was dropped -> guarded IPC instead.
          const _sc = window.YOY?.softwareControl;
          if (isMac && _sc?.openVoiceSetup) _sc.openVoiceSetup();
          else window.YOY?.invoke("open-url", url);
        } catch (e) { console.warn("[voice-picker] voice setup guide unavailable:", (e && e.message) || e); }
      }

      // ── Auto-save voice selection (debounced, user-initiated only) ────────
      var _voiceSaveTimer = null;
      function _onVoicePickerChange(val) {
        clearTimeout(_voiceSaveTimer);
        _voiceSaveTimer = setTimeout(() => {
          if (typeof savePersonality === "function")
            savePersonality().catch((e) => console.warn("[voice-picker] voice save failed:", (e && e.message) || e));
        }, 400);
      }

      // ── Test the selected AI voice ───────────────────────────────────────────
      // ── TTS test scripts — "Hello! I'm your AI assistant, do you like my voice?"
      // Each language written in its OWN language/script.
      // "A、I" for CJK (enum comma keeps letters separate). "A I" for all other scripts.
      const _TTS_TEST_SCRIPTS = {
        // ── English ──────────────────────────────────────────────────────────
        en: "Hello! I'm your Artificial Intelligence assistant. Do you like my voice?",
        "en-us":
          "Hello! I'm your Artificial Intelligence assistant. Do you like my voice?",
        "en-au":
          "Hello! I'm your Artificial Intelligence assistant. Do you like my voice?",
        "en-gb":
          "Hello! I'm your Artificial Intelligence assistant. Do you like my voice?",
        "en-ca":
          "Hello! I'm your Artificial Intelligence assistant. Do you like my voice?",
        "en-in":
          "Hello! I'm your Artificial Intelligence assistant. Do you like my voice?",
        // ── Chinese — 人工智能 / 人工智慧 ───────────────────────────────────
        "zh-cn": "你好！我是你的人工智能助手，你喜欢我的声音吗？",
        "zh-tw": "你好！我是你的人工智慧助手，你喜歡我的聲音嗎？",
        "zh-hk": "你好！我係你嘅人工智能助手，你鍾唔鍾意我嘅聲音？",
        zh: "你好！我是你的人工智能助手，你喜欢我的声音吗？",
        yue: "你好！我係你嘅人工智能助手，你鍾唔鍾意我嘅聲音？",
        // ── East Asian ────────────────────────────────────────────────────────
        ja: "こんにちは！私はあなたの人工知能アシスタントです。私の声はいかがですか？",
        ko: "안녕하세요! 저는 당신의 인공지능 어시스턴트입니다. 제 목소리가 마음에 드시나요?",
        // ── South Asian (native scripts — required for correct TTS pronunciation) ──
        hi: "नमस्ते! मैं आपका कृत्रिम बुद्धिमत्ता सहायक हूँ। क्या आपको मेरी आवाज़ पसंद है?",
        bn: "হ্যালো! আমি আপনার কৃত্রিম বুদ্ধিমত্তা সহায়ক। আমার কণ্ঠস্বর কেমন লাগল?",
        ur: "ہیلو! میں آپ کا مصنوعی ذہانت معاون ہوں۔ میری آواز کیسی لگی؟",
        ta: "வணக்கம்! நான் உங்கள் செயற்கை நுண்ணறிவு உதவியாளர். என் குரல் பிடித்ததா?",
        te: "నమస్కారం! నేను మీ కృత్రిమ మేధస్సు సహాయకుడిని. నా గొంతు నచ్చిందా?",
        ml: "ഹലോ! ഞാൻ നിങ്ങളുടെ കൃത്രിമ ബുദ്ധി അസിസ്റ്റന്റ് ആണ്. എന്റെ ശബ്ദം ഇഷ്ടമായോ?",
        kn: "ಹಲೋ! ನಾನು ನಿಮ್ಮ ಕೃತ್ರಿಮ ಬುದ್ಧಿಮತ್ತೆಯ ಸಹಾಯಕ. ನನ್ನ ಧ್ವನಿ ಇಷ್ಟವಾಯಿತೇ?",
        mr: "नमस्कार! मी तुमचा कृत्रिम बुद्धिमत्ता सहाय्यक आहे. माझा आवाज आवडला का?",
        gu: "નમસ્તે! હું તમારો કૃત્રિમ બુદ્ધિ સહાયક છું. મારો અવાજ ગમ્યો?",
        pa: "ਸਤ ਸ੍ਰੀ ਅਕਾਲ! ਮੈਂ ਤੁਹਾਡਾ ਨਕਲੀ ਬੁੱਧੀ ਸਹਾਇਕ ਹਾਂ। ਮੇਰੀ ਆਵਾਜ਼ ਪਸੰਦ ਆਈ?",
        si: "ආයුබෝවන්! මම ඔබේ කෘතිම බුද්ධිය සහකාරකයා. මගේ හඬ ඔබට කැමතිද?",
        ne: "नमस्ते! म तपाईंको कृत्रिम बुद्धिमत्ता सहायक हुँ। तपाईंलाई मेरो आवाज मन पर्यो?",
        // ── Southeast Asian ───────────────────────────────────────────────────
        vi: "Xin chào! Tôi là trợ lý trí tuệ nhân tạo của bạn. Bạn có thích giọng nói của tôi không?",
        my: "မင်္ဂလာပါ! ကျွန်တော်က သင့်ရဲ့ ဉာဏ်ရည်တု အကူအညီပေးသူပါ။ ကျွန်တော့်အသံ ကြိုက်ပါသလား?",
        km: "ជំរាបសួរ! ខ្ញុំជាជំនួយការ បញ្ញាសិប្បនិម្មិត របស់អ្នក។ តើអ្នកចូលចិត្តសំឡេងខ្ញុំទេ?",
        // ── Middle East / Central Asia ────────────────────────────────────────
        ar: "مرحباً! أنا مساعدك للذكاء الاصطناعي. هل تعجبك طريقة حديثي؟",
        fa: "سلام! من دستیار هوش مصنوعی شما هستم. آیا صدای من را دوست دارید؟",
        tr: "Merhaba! Ben senin yapay zeka asistanınım. Sesimi beğendin mi?",
        es: "¡Hola! Soy tu asistente de inteligencia artificial. ¿Te gusta mi voz?",
        "es-es":
          "¡Hola! Soy tu asistente de inteligencia artificial. ¿Te gusta mi voz?",
        "es-mx":
          "¡Hola! Soy tu asistente de inteligencia artificial. ¿Te gusta mi voz?",
        fr: "Bonjour ! Je suis votre assistant en intelligence artificielle. Est-ce que vous aimez ma voix ?",
        "fr-fr":
          "Bonjour ! Je suis votre assistant en intelligence artificielle. Est-ce que vous aimez ma voix ?",
        "fr-ca":
          "Bonjour ! Je suis votre assistant en intelligence artificielle. Est-ce que vous aimez ma voix ?",
        it: "Ciao! Sono il tuo assistente di intelligenza artificiale. Ti piace la mia voce?",
        "it-it":
          "Ciao! Sono il tuo assistente di intelligenza artificiale. Ti piace la mia voce?",
        pt: "Olá! Sou o seu assistente de inteligência artificial. Gosta da minha voz?",
        "pt-pt":
          "Olá! Sou o seu assistente de inteligência artificial. Gosta da minha voz?",
        "pt-br":
          "Olá! Sou o seu assistente de inteligência artificial. Você gosta da minha voz?",
        ro: "Bună! Sunt asistentul tău de inteligență artificială. Îți place vocea mea?",
        ca: "Hola! Soc el teu assistent d'intel·ligència artificial. T'agrada la meva veu?",
        // ── European — Germanic / Nordic ──────────────────────────────────────
        de: "Hallo! Ich bin Ihr Assistent für künstliche Intelligenz. Gefällt Ihnen meine Stimme?",
        nl: "Hallo! Ik ben uw assistent voor kunstmatige intelligentie. Vindt u mijn stem prettig?",
        sv: "Hej! Jag är din assistent för artificiell intelligens. Tycker du om min röst?",
        da: "Hej! Jeg er din assistent for kunstig intelligens. Kan du lide min stemme?",
        no: "Hei! Jeg er din assistent for kunstig intelligens. Liker du stemmen min?",
        nb: "Hei! Jeg er din assistent for kunstig intelligens. Liker du stemmen min?",
        fi: "Hei! Olen tekoälyavustajasi. Pidätkö äänestäni?",
        is: "Halló! Ég er gervigreind aðstoðarmaðurinn þinn. Líkar þér við röddina mína?",
        // ── European — Slavic ─────────────────────────────────────────────────
        ru: "Привет! Я ваш ассистент искусственного интеллекта. Вам нравится мой голос?",
        uk: "Привіт! Я ваш асистент штучного інтелекту. Вам подобається мій голос?",
        pl: "Cześć! Jestem Twoim asystentem sztucznej inteligencji. Czy podoba Ci się mój głos?",
        cs: "Ahoj! Jsem váš asistent umělé inteligence. Líbí se vám můj hlas?",
        sk: "Ahoj! Som váš asistent umelej inteligencie. Páči sa vám môj hlas?",
        hr: "Bok! Ja sam tvoj asistent umjetne inteligencije. Sviđa li ti se moj glas?",
        sl: "Zdravo! Jaz sem vaš asistent umetne inteligence. Vam je všeč moj glas?",
        sr: "Здраво! Ја сам ваш асистент вештачке интелигенције. Да ли вам се свиђа мој глас?",
        bg: "Здравей! Аз съм вашият асистент на изкуствен интелект. Харесва ли ти гласът ми?",
        // ── European — Other ──────────────────────────────────────────────────
        hu: "Szia! Én vagyok a mesterséges intelligencia asszisztensed. Tetszik a hangom?",
        el: "Γεια σου! Είμαι ο βοηθός τεχνητής νοημοσύνης σου. Σου αρέσει η φωνή μου;",
        cy: "Helo! Fi yw eich cynorthwyydd deallusrwydd artiffisial. Ydych chi'n hoffi fy llais?",
        // ── Africa ────────────────────────────────────────────────────────────
        af: "Hallo! Ek is jou kunsmatige intelligensie assistent. Hou jy van my stem?",
        sw: "Habari! Mimi ni msaidizi wako wa akili bandia. Je, unapenda sauti yangu?",
        // ── Caucasus (extra fallback entries) ────────────────────────────────
        ka: "გამარჯობა! მე ვარ თქვენი ხელოვნური ინტელექტის ასისტენტი. მოგეწონათ ჩემი ხმა?",
        hy: "Բարև! Ես ձեր արհեստական բանականության օգնականն եմ: Ձեզ դուր գալիս է իմ ձայնը?",
        // ── Gap languages (Cloud TTS) — test scripts in native script ─────────
        ms: "Helo! Saya pembantu kecerdasan buatan anda. Adakah anda menyukai suara saya?",
        "ms-my": "Helo! Saya pembantu kecerdasan buatan anda. Adakah anda menyukai suara saya?",
        th: "สวัสดี! ฉันเป็นผู้ช่วยปัญญาประดิษฐ์ของคุณ คุณชอบเสียงของฉันไหม?",
        "th-th": "สวัสดี! ฉันเป็นผู้ช่วยปัญญาประดิษฐ์ของคุณ คุณชอบเสียงของฉันไหม?",
        fil: "Kumusta! Ako ay ang iyong artipisyal na inteligensyang asistente. Gusto mo ba ang aking boses?",
        tl: "Kumusta! Ako ay ang iyong artipisyal na inteligensyang asistente. Gusto mo ba ang aking boses?",
        he: "שלום! אני העוזר שלך לבינה מלאכותית. האם אתה אוהב את הקול שלי?",
        "he-il": "שלום! אני העוזר שלך לבינה מלאכותית. האם אתה אוהב את הקול שלי?",
        lt: "Sveiki! Aš esu jūsų dirbtinio intelekto asistentas. Ar patinka mano balsas?",
        "lt-lt": "Sveiki! Aš esu jūsų dirbtinio intelekto asistentas. Ar patinka mano balsas?",
        et: "Tere! Ma olen teie tehisintellekti assistent. Kas teile meeldiv minu hääl?",
        "et-et": "Tere! Ma olen teie tehisintellekti assistent. Kas teile meeldiv minu hääl?",
        az: "Salam! Mən sizin süni intellekt köməkçisinəm. Səsimi bəyənirsiniz?",
        "az-az": "Salam! Mən sizin süni intellekt köməkçisinəm. Səsimi bəyənirsiniz?",
        uz: "Salom! Men sizning sun'iy intellekt yordamchingizman. Ovozim yoqdimi?",
        "uz-uz": "Salom! Men sizning sun'iy intellekt yordamchingizman. Ovozim yoqdimi?",
      };



      // Standard sign up

// ── Window exports for HTML onclick access ──

// ── Auto-export to window (for cross-file scope sharing) ──
window._onVoicePickerChange = _onVoicePickerChange;
// _tryWebSpeechFallback removed — undefined function was crashing window exports
window.openVoiceSetupGuide = openVoiceSetupGuide;
