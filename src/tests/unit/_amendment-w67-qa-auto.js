/**
 * _amendment-w67-qa-auto.js - declared lineage amendments for the qa-auto family
 *
 * Entries 1-3: W67 await-safety guard + DEBT1113 pace/pacing owners (qa-auto-packs-2
 * zone). Entries 4-15: DEBT1113 pass 2 on the qa-auto-packs-3 V10 zone (single-owner
 * trunc()/c()/BASE_PERSONA collapses + the packs-2->packs-3 warn-tag misnomer).
 * Generated from the real file bytes at patch time (no hand-typed escapes): `from`
 * is the pre-surgery lift (== pinned chain after earlier amendments, per r28 G4),
 * `to` is byte-identical to the shipped part file. Applied to the pinned Z2 slice in
 * r28 G4 only; G3's sha256 pin still hashes the pinned original, so any UNDECLARED
 * edit to the part still fails the guard.
 */
const AMENDMENTS = [
  {
    id: "W67-qa-setPersonality-guard",
    why: "W67 renderer-await-safety: setPersonality() awaited window.YOY.savePersonality(p) with no try/catch, so a rejected preset save aborted the entire 3-pass MIN/MID/MAX QA run at pass 1 with no message. Now guarded, written to the run log AND console.warn'd (a log-only catch counts as a swallowed catch and would push the silent-catch baseline 1314 -> 1315).",
    from: "async function setPersonality(cfg) {\n    const { label, color, ...p } = cfg;\n    await window.YOY.savePersonality(p);\n    await sleep(600);\n  }",
    to: 'async function setPersonality(cfg) {\n    const { label, color, ...p } = cfg;\n    try {\n      await window.YOY.savePersonality(p);\n    } catch (e) {\n      // Keep the run alive: a failed preset save must not abort all 3 passes.\n      console.warn("[renderer:qa-auto-packs-2:setPersonality]", e);\n      log += \'<br><span style="color:#ef4444">\\u26a0\\ufe0f savePersonality failed: \' + e.message + "</span>";\n      upd(log);\n    }\n    await sleep(600);\n  }',
  },
  {
    id: "DEBT1113-v10-pace-owner",
    why: "misnomer: post-reply API pacing, not a defensive cooldown; rationale consolidated at the PACE definition",
    from: "  // Per-pass cooldown: MIN fast, MAX slower (longer responses need more API time)\n  const COOLDOWNS = { MIN: 3000, MID: 4000, MAX: 8000 };",
    to: "  const PACE = { MIN: 3000, MID: 4000, MAX: 8000 }; // one owner: post-reply API pacing (MAX replies are longest)",
  },
  {
    id: "DEBT1113-v10-pacing-single-owner",
    why: "one owner for the V10 wait policy: the call site re-waited 1000ms for the SAME event setPersonality already waits 600ms for ('config save settle', duplicated comment), so total settle was 1600ms with two owners -- the call-site copy is deleted and setPersonality's W67-pinned 600ms stands as the sole owner; also carries the COOLDOWNS->PACE rename (misnomer: post-reply API pacing, not a defensive cooldown).",
    from: '    await setPersonality(preset);\n    await sleep(1000); // let config save settle\n\n    for (const { id, q, targets } of QUESTIONS) {\n      log += \'<br><span style="color:var(--gray);font-size:9px">→ \' + id + ": " + q.substring(0, 55) + "…</span>";\n      upd(log);\n\n      const resp = await askAI(q);\n      allResponses[id][passKey] = resp;\n\n      const short = resp.length > 120 ? resp.slice(0, 117) + "…" : resp;\n      log += \'<br><span style="color:\' + preset.color + \'">[\' + passKey + "] " + short + "</span>";\n      upd(log);\n      await sleep(COOLDOWNS[passKey]); // per-pass cooldown',
    to: '    await setPersonality(preset);\n\n    for (const { id, q, targets } of QUESTIONS) {\n      log += \'<br><span style="color:var(--gray);font-size:9px">→ \' + id + ": " + q.substring(0, 55) + "…</span>";\n      upd(log);\n\n      const resp = await askAI(q);\n      allResponses[id][passKey] = resp;\n\n      const short = resp.length > 120 ? resp.slice(0, 117) + "…" : resp;\n      log += \'<br><span style="color:\' + preset.color + \'">[\' + passKey + "] " + short + "</span>";\n      upd(log);\n      await sleep(PACE[passKey]);',
  },

  {
    id: "DEBT1113-p3-warn-tag",
    why: "copy-paste drift: the warn tag still named qa-auto-packs-2 though this code moved to packs-3 at the u252 split (#453); mis-tagged logs misroute debugging",
    from: '      console.warn("[renderer:qa-auto-packs-2:setPersonality]", e);',
    to: '      console.warn("[renderer:qa-auto-packs-3:setPersonality]", e);',
  },
  {
    id: "DEBT1113-p3-trunc-owner",
    why: "4 hand-copied ellipsis-truncation ternaries with drifted budgets (117 vs TRUNC-1 x3) collapsed into one trunc() owner beside PACE",
    from: "  const PACE = { MIN: 3000, MID: 4000, MAX: 8000 }; // one owner: post-reply API pacing (MAX replies are longest)",
    to: '  const PACE = { MIN: 3000, MID: 4000, MAX: 8000 }; // one owner: post-reply API pacing (MAX replies are longest)\n\n  // one owner: over-budget ellipsis truncation (was 4 drifted inline copies)\n  const trunc = (s, max) => (s.length > max ? s.slice(0, max - 1) + "\\u2026" : s);',
  },
  {
    id: "DEBT1113-p3-trunc-site-short",
    why: "live echo site now calls the trunc() owner (budget 118 preserves the old slice(0,117)+ellipsis output exactly)",
    from: '      const short = resp.length > 120 ? resp.slice(0, 117) + "…" : resp;',
    to: "      const short = trunc(resp, 118);",
  },
  {
    id: "DEBT1113-p3-copy-owner",
    why: "3 hand-rolled MIN/MID/MAX report lines in _qaV10Copy (same shape, preset name only difference) collapsed into one c(id, preset) owner",
    from: "  const allResponses = {}; // { Q1: { MIN: '...', MID: '...', MAX: '...' }, ... }",
    to: '  const allResponses = {}; // { Q1: { MIN: \'...\', MID: \'...\', MAX: \'...\' }, ... }\n\n  // one owner: copy-report line per preset (was 3 hand-rolled copies)\n  const c = (id, preset) =>\n    preset + " (" + (allResponses[id][preset] || "").length + " chars): " + (allResponses[id][preset] || "");',
  },
  {
    id: "DEBT1113-p3-presets-base",
    why: "11 static persona fields hand-copied verbatim into all 3 presets (33 lines, 3 drift sites) collapsed into one BASE_PERSONA spread owner",
    from: '  const PRESETS = {\n    MIN: {\n      label: "◀ MIN",\n      color: "#f87171",\n      name: "Andy",\n      userName: "Andy",\n      aiName: "YOY",\n      mode: "blunt",\n      formality: 1,\n      length: 1,\n      detail: 1,\n      proactive: 1,\n      humor: 1,\n      emoji: 0,\n      techLevel: 1,\n      confidence: "assertive",\n      langPrimary: "en",\n      alwaysDo: "",\n      neverDo: "",\n      customSystemPrompt: "",\n      userSuburb: "",\n      userCountry: "",\n      aiMission: "",\n      primaryUse: [],\n    },\n    MID: {\n      label: "■ MID",\n      color: "var(--warning)",\n      name: "Andy",\n      userName: "Andy",\n      aiName: "YOY",\n      mode: "normal",\n      formality: 3,\n      length: 3,\n      detail: 3,\n      proactive: 3,\n      humor: 2,\n      emoji: 2,\n      techLevel: 3,\n      confidence: "balanced",\n      langPrimary: "en",\n      alwaysDo: "",\n      neverDo: "",\n      customSystemPrompt: "",\n      userSuburb: "",\n      userCountry: "",\n      aiMission: "",\n      primaryUse: [],\n    },\n    MAX: {\n      label: "▶ MAX",\n      color: "#4ade80",\n      name: "Andy",\n      userName: "Andy",\n      aiName: "YOY",\n      mode: "cheerful",\n      formality: 5,\n      length: 5,\n      detail: 5,\n      proactive: 5,\n      humor: 5,\n      emoji: 5,\n      techLevel: 5,\n      confidence: "assertive",\n      langPrimary: "en",\n      alwaysDo: "",\n      neverDo: "",\n      customSystemPrompt: "",\n      userSuburb: "",\n      userCountry: "",\n      aiMission: "",\n      primaryUse: [],\n    },\n  };',
    to: '  // one owner: 11 static persona fields shared verbatim by all 3 presets\n  // (was 33 hand-copied lines, 3 drift sites waiting to happen)\n  const BASE_PERSONA = {\n    name: "Andy",\n    userName: "Andy",\n    aiName: "YOY",\n    langPrimary: "en",\n    alwaysDo: "",\n    neverDo: "",\n    customSystemPrompt: "",\n    userSuburb: "",\n    userCountry: "",\n    aiMission: "",\n    primaryUse: [],\n  };\n  const PRESETS = {\n    MIN: { ...BASE_PERSONA,\n      label: "◀ MIN",\n      color: "#f87171",\n      mode: "blunt",\n      formality: 1,\n      length: 1,\n      detail: 1,\n      proactive: 1,\n      humor: 1,\n      emoji: 0,\n      techLevel: 1,\n      confidence: "assertive",\n    },\n    MID: { ...BASE_PERSONA,\n      label: "■ MID",\n      color: "var(--warning)",\n      mode: "normal",\n      formality: 3,\n      length: 3,\n      detail: 3,\n      proactive: 3,\n      humor: 2,\n      emoji: 2,\n      techLevel: 3,\n      confidence: "balanced",\n    },\n    MAX: { ...BASE_PERSONA,\n      label: "▶ MAX",\n      color: "#4ade80",\n      mode: "cheerful",\n      formality: 5,\n      length: 5,\n      detail: 5,\n      proactive: 5,\n      humor: 5,\n      emoji: 5,\n      techLevel: 5,\n      confidence: "assertive",\n    },\n  };',
  },
  {
    id: "DEBT1113-p3-trunc-site-Min",
    why: "comparison rMin site now calls the trunc() owner (budget 200 preserves the old TRUNC-1+ellipsis output)",
    from: '      (rMin.length > TRUNC ? rMin.slice(0, TRUNC - 1) + "…" : rMin) +',
    to: "      trunc(rMin, 200) +",
  },
  {
    id: "DEBT1113-p3-trunc-site-Mid",
    why: "comparison rMid site now calls the trunc() owner (budget 200 preserves the old TRUNC-1+ellipsis output)",
    from: '      (rMid.length > TRUNC ? rMid.slice(0, TRUNC - 1) + "…" : rMid) +',
    to: "      trunc(rMid, 200) +",
  },
  {
    id: "DEBT1113-p3-trunc-site-Max",
    why: "comparison rMax site now calls the trunc() owner (budget 200 preserves the old TRUNC-1+ellipsis output)",
    from: '      (rMax.length > TRUNC ? rMax.slice(0, TRUNC - 1) + "…" : rMax) +',
    to: "      trunc(rMax, 200) +",
  },
  {
    id: "DEBT1113-p3-trunc-local-del",
    why: "the local TRUNC=200 budget is deleted: its three uses now pass 200 to trunc() explicitly, so a fourth drifted budget constant cannot reappear",
    from: "    const TRUNC = 200;\n\n    log +=",
    to: "    log +=",
  },
  {
    id: "DEBT1113-p3-copy-site-min",
    why: "_qaV10Copy MIN line now calls the c() owner",
    from: '      lines.push("MIN (" + (allResponses[id].MIN || "").length + " chars): " + (allResponses[id].MIN || ""));',
    to: '      lines.push(c(id, "MIN"));',
  },
  {
    id: "DEBT1113-p3-copy-site-mid",
    why: "_qaV10Copy MID line now calls the c() owner",
    from: '      lines.push("MID (" + (allResponses[id].MID || "").length + " chars): " + (allResponses[id].MID || ""));',
    to: '      lines.push(c(id, "MID"));',
  },
  {
    id: "DEBT1113-p3-copy-site-max",
    why: "_qaV10Copy MAX line now calls the c() owner",
    from: '      lines.push("MAX (" + (allResponses[id].MAX || "").length + " chars): " + (allResponses[id].MAX || ""));',
    to: '      lines.push(c(id, "MAX"));',
  },
  {
    id: "DEBT1114-askyoy-single-owner",
    why: "dup-owner: askYOY send+envelope hand-copied in the V6 and V7 zones; single owner at qa-auto-packs-1-mid.js top level (defer chain publishes it before packs-2 loads); V5 keeps its byte-frozen copy per verbatim pin",
    from: '  async function askYOY(message) {\n    if (!currentSessionId) return { success: false, response: "no session" };\n    try {\n      return await window.YOY.sendMessage({\n        sessionId: currentSessionId,\n        message,\n        attachments: [],\n      });\n    } catch (e) {\n      return { success: false, response: "error: " + e.message };\n    }\n  }\n\n',
    to: "",
  },
  {
    id: "DEBT1115-v7-sleep-deref",
    why: "dup-owner: local sleep hand-copy in the V7 zone; single owner hoisted to qa-auto-packs-1-mid.js top level by #2935 (defer chain publishes it before packs-2 loads); declared here because r28 G4 verbatim-compares the V7 host zone",
    from: "  const sectionScores = {};\n\n  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));\n",
    to: "  const sectionScores = {};\n",
  },
  {
    id: "DEBT1115-v10-sleep-deref",
    why: "dup-owner: local sleep hand-copy in the V10 zone; same #2935 single-owner hoist (V10 calls it from packs-3, loaded after packs-1-mid)",
    from: "  btn.disabled = true;\n\n  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));\n",
    to: "  btn.disabled = true;\n",
  },
  {
    id: "HYGIENE-QA-P3-PERSONA-NAME",
    why: "Boss order 2026-12-07: the shipped QA persona must not use the operator's given name; neutral name in the two persona fields (prompt/data only, no runner logic)",
    from: '  // (was 33 hand-copied lines, 3 drift sites waiting to happen)\n  const BASE_PERSONA = {\n    name: "Andy",\n    userName: "Andy",',
    to: '  // (was 33 hand-copied lines, 3 drift sites waiting to happen)\n  const BASE_PERSONA = {\n    name: "Casey",\n    userName: "Casey",',
  },
];

module.exports = { AMENDMENTS };
