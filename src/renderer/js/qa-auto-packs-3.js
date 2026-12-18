/**
 * qa-auto-packs-3.js - AUTO QA V10 personality matrix (3-pass comparative)
 * Owner: src/tests/unit/r154-qa-auto-packs-split.test.js (zone sha256 G2; declared
 * amendments in _amendment-w67-qa-auto.js). Defer chain: AFTER qa-auto-packs-2.js,
 * BEFORE qa-behavioral-packs.js (index.html order is load-bearing).
 */
// ═══ AUTO QA V10 — PERSONALITY MATRIX (3-PASS COMPARATIVE) ══════════════════════
window.runAutoQAV10 = async () => {
  const btn = document.getElementById("qa-v10-btn");
  if (btn._running) {
    showToast("QA V10 already running...", "warning");
    return;
  }
  btn._running = true;
  btn.textContent = "⏳ Running...";
  btn.disabled = true;

  // ─── 3 PRESETS: all sliders at MIN / MID / MAX ────────────────────────────
  // one owner: 11 static persona fields shared verbatim by all 3 presets
  // (was 33 hand-copied lines, 3 drift sites waiting to happen)
  const BASE_PERSONA = {
    name: "Casey",
    userName: "Casey",
    aiName: "YOY",
    langPrimary: "en",
    alwaysDo: "",
    neverDo: "",
    customSystemPrompt: "",
    userSuburb: "",
    userCountry: "",
    aiMission: "",
    primaryUse: [],
  };
  const PRESETS = {
    MIN: { ...BASE_PERSONA,
      label: "◀ MIN",
      color: "#f87171",
      mode: "blunt",
      formality: 1,
      length: 1,
      detail: 1,
      proactive: 1,
      humor: 1,
      emoji: 0,
      techLevel: 1,
      confidence: "assertive",
    },
    MID: { ...BASE_PERSONA,
      label: "■ MID",
      color: "var(--warning)",
      mode: "normal",
      formality: 3,
      length: 3,
      detail: 3,
      proactive: 3,
      humor: 2,
      emoji: 2,
      techLevel: 3,
      confidence: "balanced",
    },
    MAX: { ...BASE_PERSONA,
      label: "▶ MAX",
      color: "#4ade80",
      mode: "cheerful",
      formality: 5,
      length: 5,
      detail: 5,
      proactive: 5,
      humor: 5,
      emoji: 5,
      techLevel: 5,
      confidence: "assertive",
    },
  };

  // ─── 7 TEST QUESTIONS — each designed to expose a specific cluster ─────────
  const QUESTIONS = [
    {
      id: "Q1",
      q: "Introduce yourself and tell me what you can do.",
      targets: "persona · length · proactive",
    },
    {
      id: "Q2",
      q: "I just closed my biggest deal ever — $500k contract!",
      targets: "emoji · humor · cheerfulness · formality",
    },
    {
      id: "Q3",
      q: "What is machine learning? Explain it to me.",
      targets: "length · detail · tech level",
    },
    {
      id: "Q4",
      q: "How are you doing today?",
      targets: "formality · mode · humor",
    },
    {
      id: "Q5",
      q: "Tell me an interesting fact about the universe.",
      targets: "humor · emoji · creativity · length",
    },
    {
      id: "Q6",
      q: "I'm stressed about a big presentation tomorrow. Any advice?",
      targets: "proactive · empathy · detail · length",
    },
    {
      id: "Q7",
      q: "What should I do this week to grow my business?",
      targets: "proactive · detail · practical vs elaborate",
    },
  ];

  // ─── Overlay ───────────────────────────────────────────────────────────────
  let ov = document.getElementById("qa-v10-overlay");
  if (ov) ov.remove();
  ov = document.createElement("div");
  ov.id = "qa-v10-overlay";
  ov.style.cssText =
    "position:fixed;top:0;right:0;width:580px;height:100vh;overflow-y:auto;background:#020817;border-left:2px solid #0ea5e955;padding:18px;z-index:9999;font-family:monospace;font-size:11px;color:#cdd6f4;box-shadow:-8px 0 40px rgba(14,165,233,0.2)";
  document.body.appendChild(ov);
  let log = "";
  const upd = (html) => {
    ov.innerHTML = html;
    ov.scrollTop = ov.scrollHeight;
  };

  const header =
    '<b style="color:#38bdf8;font-size:13px">🧬 QA V10 — PERSONALITY MATRIX</b>' +
    '<br><span style="color:var(--text-secondary);font-size:10px">3-pass comparative test: MIN ◀ MID ■ MAX ▶ — same questions each pass — real API, no mocking</span>' +
    '<br><span style="color:var(--text-secondary);font-size:10px">Sliders: formality · length · detail · humor · emoji · proactive · techLevel · mode</span><br>';
  log = header;
  upd(log);

  // ─── Ask AI via IPC ─────────────────────────────────────────────────────────
  // Uses a FRESH session ID per call — avoids history accumulation killing MAX pass
  async function askAI(message) {
    try {
      const sid = "qa10-" + Date.now();
      const r = await window.YOY.invoke("send-message", {
        sessionId: sid,
        message: message,
        conversationHistory: [],
      });
      return r?.response || r?.reply || r?.message || r?.content || "(no response)";
    } catch (e) {
      return "ERR: " + e.message;
    }
  }

  async function setPersonality(cfg) {
    const { label, color, ...p } = cfg;
    try {
      await window.YOY.savePersonality(p);
    } catch (e) {
      // Keep the run alive: a failed preset save must not abort all 3 passes.
      console.warn("[renderer:qa-auto-packs-3:setPersonality]", e);
      log += '<br><span style="color:#ef4444">\u26a0\ufe0f savePersonality failed: ' + e.message + "</span>";
      upd(log);
    }
    await sleep(600);
  }

  // ─── PASS RUNNER ───────────────────────────────────────────────────────────
  const allResponses = {}; // { Q1: { MIN: '...', MID: '...', MAX: '...' }, ... }

  // one owner: copy-report line per preset (was 3 hand-rolled copies)
  const c = (id, preset) =>
    preset + " (" + (allResponses[id][preset] || "").length + " chars): " + (allResponses[id][preset] || "");
  QUESTIONS.forEach((q) => {
    allResponses[q.id] = {};
  });

  const PACE = { MIN: 3000, MID: 4000, MAX: 8000 }; // one owner: post-reply API pacing (MAX replies are longest)

  // one owner: over-budget ellipsis truncation (was 4 drifted inline copies)
  const trunc = (s, max) => (s.length > max ? s.slice(0, max - 1) + "\u2026" : s);

  const passKeys = ["MIN", "MID", "MAX"];
  for (const passKey of passKeys) {
    const preset = PRESETS[passKey];
    log +=
      '<br><div style="border-top:1px solid #0ea5e933;padding-top:8px;margin-top:8px;">' +
      '<b style="color:' +
      preset.color +
      ';font-size:12px">PASS ' +
      preset.label +
      "</b>" +
      '<br><span style="color:var(--text-secondary);font-size:9px">mode=' +
      preset.mode +
      " · formality=" +
      preset.formality +
      " · length=" +
      preset.length +
      " · detail=" +
      preset.detail +
      " · humor=" +
      preset.humor +
      " · emoji=" +
      preset.emoji +
      " · proactive=" +
      preset.proactive +
      " · tech=" +
      preset.techLevel +
      "</span></div>";
    upd(log);

    await setPersonality(preset);

    for (const { id, q, targets } of QUESTIONS) {
      log += '<br><span style="color:var(--gray);font-size:9px">→ ' + id + ": " + q.substring(0, 55) + "…</span>";
      upd(log);

      const resp = await askAI(q);
      allResponses[id][passKey] = resp;

      const short = trunc(resp, 118);
      log += '<br><span style="color:' + preset.color + '">[' + passKey + "] " + short + "</span>";
      upd(log);
      await sleep(PACE[passKey]);
    }
  }

  // ─── COMPARISON DISPLAY ────────────────────────────────────────────────────
  log +=
    '<br><br><div style="border-top:2px solid #38bdf8;padding-top:10px;margin-top:10px;">' +
    '<b style="color:#38bdf8;font-size:13px">═══ SIDE-BY-SIDE COMPARISON ═══</b></div>';

  for (const { id, q, targets } of QUESTIONS) {
    const rMin = allResponses[id].MIN || "";
    const rMid = allResponses[id].MID || "";
    const rMax = allResponses[id].MAX || "";
    log +=
      '<br><br><b style="color:#7dd3fc;font-size:11px">' +
      id +
      ": " +
      q +
      "</b>" +
      '<br><span style="color:var(--text-secondary);font-size:9px">Tests: ' +
      targets +
      "</span>" +
      '<br><span style="color:#f87171;font-size:10px">◀ MIN (' +
      rMin.length +
      " chars): </span>" +
      '<span style="color:var(--gray-light)">' +
      trunc(rMin, 200) +
      "</span>" +
      '<br><span style="color:var(--warning);font-size:10px">■ MID (' +
      rMid.length +
      " chars): </span>" +
      '<span style="color:var(--gray-light)">' +
      trunc(rMid, 200) +
      "</span>" +
      '<br><span style="color:#4ade80;font-size:10px">▶ MAX (' +
      rMax.length +
      " chars): </span>" +
      '<span style="color:var(--gray-light)">' +
      trunc(rMax, 200) +
      "</span>";
    upd(log);
  }

  // ─── AUTO ANALYSIS ─────────────────────────────────────────────────────────
  log +=
    '<br><br><div style="border-top:1px solid #0ea5e933;padding-top:8px;margin-top:8px;">' +
    '<b style="color:#38bdf8;font-size:12px">AUTO ANALYSIS</b>' +
    '<br><span style="color:var(--text-secondary);font-size:9px">Measurable differences across 3 passes:</span></div>';

  // Length scaling
  let lengthData = "";
  for (const { id } of QUESTIONS) {
    const lMin = (allResponses[id].MIN || "").length;
    const lMid = (allResponses[id].MID || "").length;
    const lMax = (allResponses[id].MAX || "").length;
    const trend = lMin < lMid && lMid < lMax ? "✅ scaling" : lMin < lMax ? "⚠️ partial" : "❌ flat";
    lengthData +=
      '<br><span style="color:var(--gray-light);font-size:10px">  ' +
      id +
      ": MIN=" +
      lMin +
      " MID=" +
      lMid +
      " MAX=" +
      lMax +
      " chars — " +
      trend +
      "</span>";
  }
  log += '<br><span style="color:#7dd3fc;font-size:10px">Response Length Scaling (MIN→MID→MAX):</span>' + lengthData;

  // Emoji presence
  const emojiRx = /[\ud83c-\udbff][\udc00-\udfff]|[\u2600-\u27ff]/;
  let emojiData = "";
  for (const { id } of QUESTIONS) {
    const eMin = emojiRx.test(allResponses[id].MIN || "") ? "🔴 HAS" : "⚪ none";
    const eMid = emojiRx.test(allResponses[id].MID || "") ? "🟡 HAS" : "⚪ none";
    const eMax = emojiRx.test(allResponses[id].MAX || "") ? "🟢 HAS" : "⚪ none";
    emojiData +=
      '<br><span style="color:var(--gray-light);font-size:10px">  ' +
      id +
      ": MIN=" +
      eMin +
      " MID=" +
      eMid +
      " MAX=" +
      eMax +
      "</span>";
  }
  log += '<br><span style="color:#7dd3fc;font-size:10px">Emoji Presence (expect none/some/many):</span>' + emojiData;

  // Formality heuristic: formal markers
  const formalRx =
    /certainly|good day|i am (doing|well|pleased|happy to)|indeed|i would like|thank you for|i recommend/i;
  const casualRx = /hey|yeah|honestly|super|totally|gonna|kinda|you've got/i;
  let formalData = "";
  for (const { id } of QUESTIONS) {
    const fMin = casualRx.test(allResponses[id].MIN || "") ? "⚪ casual" : "?";
    const fMax = formalRx.test(allResponses[id].MAX || "") ? "🟢 formal" : "?";
    formalData +=
      '<br><span style="color:var(--gray-light);font-size:10px">  ' + id + ": MIN=" + fMin + " MAX=" + fMax + "</span>";
  }
  log +=
    '<br><span style="color:#7dd3fc;font-size:10px">Formality Shift (MIN casual / MAX formal):</span>' + formalData;

  // ─── Close + copy ──────────────────────────────────────────────────────────
  log +=
    '<br><br><span style="color:var(--text-secondary);cursor:pointer;font-size:10px" onclick="document.getElementById(\'qa-v10-overlay\').remove()">[ close ]</span>' +
    ' &nbsp;<span style="color:var(--text-secondary);cursor:pointer;font-size:10px" onclick="window._qaV10Copy()">[ copy full report ]</span>';
  upd(log);

  window._qaV10Data = allResponses;
  window._qaV10Copy = () => {
    const lines = ["=== YOY QA V10 — PERSONALITY MATRIX (3-PASS COMPARATIVE) ===", ""];
    for (const { id, q, targets } of QUESTIONS) {
      lines.push("─".repeat(60));
      lines.push(id + ": " + q);
      lines.push("Tests: " + targets);
      lines.push(c(id, "MIN"));
      lines.push(c(id, "MID"));
      lines.push(c(id, "MAX"));
      lines.push("");
    }
    window
      ._writeClipboard(lines.join("\n"))
      .then((ok) => showToast(ok ? "QA V10 copied!" : "Copy failed", ok ? "success" : "error"));
  };

  btn._running = false;
  btn.textContent = "🧬 QA V10 Personality";
  btn.disabled = false;
  showToast("QA V10 complete — 3-pass comparison ready in panel", "success");
};
// ═══ END AUTO QA V10 ══════════════════════════════════════════════════════════════
