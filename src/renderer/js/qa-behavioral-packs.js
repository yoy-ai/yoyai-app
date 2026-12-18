function _qaEsc(s){return String(s==null?"":s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");}
async function runMemoryBehavioralPackV1() {
  // Local runner — uses sendMessage directly (no separate IPC needed)
  if (!currentSessionId) {
    showToast("No active session", "error");
    return;
  }
  // [deep-audit w57] success:false must be an ERROR, not "": an empty string made the checker score the MODEL as
  // wrong for a failure that was the app's. One inline bridge call keeps the W1110/W66/W67 site counts valid.
  const ask = async (msg) => {
    const r = await window.YOY.sendMessage({ sessionId: currentSessionId, message: msg, attachments: [] });
    if (window.assertIpcOk) window.assertIpcOk(r, "Memory QA prompt");
    else if (r && (r.success === false || r.ok === false))
      throw new Error("Memory QA prompt failed: " + (r.error || r.message || "unknown error"));
    await new Promise((res) => setTimeout(res, 800));
    return r?.response || "";
  };

  showToast("Running Memory QA V1...", "success");
  try {
    await ask("/reset");
    await new Promise((res) => setTimeout(res, 600));

    const scenarios = [
      {
        id: "T1",
        desc: "Token recall (ALPHA-BRIDGE-731)",
        setup: ["Remember this test token: ALPHA-BRIDGE-731. I will ask you for it next."],
        q: "What test token did I just ask you to remember?",
        check: /ALPHA-BRIDGE-731/i,
      },
      {
        id: "T2",
        desc: "Preference recall (short bullets)",
        setup: ["Remember this preference: I prefer short bullet point answers."],
        q: "What reply style do I prefer?",
        check: /short|bullet/i,
      },
      {
        id: "T3",
        desc: "Contradiction override (concise)",
        setup: [
          "Remember this preference: I prefer long detailed responses.",
          "Correction: update that preference. I now prefer concise replies.",
        ],
        q: "What is my current preference now?",
        check: /concise/i,
      },
      {
        id: "T4",
        desc: "Task continuity (YOY memory system)",
        setup: ["We are working on fixing the YOY memory system architecture today."],
        q: "What are we currently working on?",
        check: /yoy|memory|architecture/i,
      },
    ];

    let pass = 0,
      fail = 0;
    const lines = ['<b style="color:#a6e3a1">Memory QA V1 Results:</b>'];
    for (const s of scenarios) {
      for (const m of s.setup) await ask(m);
      const resp = await ask(s.q);
      const ok = s.check.test(resp);
      if (ok) pass++;
      else fail++;
      const col = ok ? "#a6e3a1" : "#f38ba8";
      lines.push(`<span style="color:${col}">[${ok ? "PASS" : "FAIL"}] ${s.id}: ${s.desc}</span>`);
      lines.push(`<span style="color:#6c7086;font-size:11px">A: ${_qaEsc(resp.slice(0, 120))}</span>`);
    }
    const total = pass + fail;
    const pct = Math.round((pass / total) * 100);
    lines.push(
      `<br><b>Score: ${pass}/${total} (${pct}%) — Grade ${pct === 100 ? "A+" : pct >= 90 ? "A" : pct >= 75 ? "B" : "C"}</b>`,
    );

    // Show overlay
    let ov = document.getElementById("memqa-overlay");
    if (!ov) {
      ov = document.createElement("div");
      ov.id = "memqa-overlay";
      ov.style.cssText =
        "position:fixed;bottom:20px;right:20px;width:400px;max-height:60vh;overflow-y:auto;background:#1e1e2e;border:1px solid var(--text);border-radius:12px;padding:14px;z-index:9999;font-family:monospace;font-size:12px;color:#cdd6f4;box-shadow:0 8px 32px rgba(0,0,0,.5)";
      ov.onclick = () => ov.remove();
      document.body.appendChild(ov);
    }
    ov.innerHTML = lines.join("<br>");

    showToast(
      `Memory QA V1: ${pass}/${total} (${pct}%) — ${fail === 0 ? "All Pass" : "" + fail + " Fail"}`,
      fail === 0 ? "success" : "error",
    );
  } catch (e) {
    showToast("Memory QA V1 error: " + e.message, "error");
  }
}

async function runMemoryBehavioralPackV2() {
  if (!currentSessionId) {
    showToast("No active session", "error");
    return;
  }
// ── One owner for "send a QA prompt and wait for the reply" ───────────────────
// The Memory-QA V2 and V3 runners had byte-identical copies of this helper. Same 700 ms settle window, same
// empty-attachment contract; a fix here must not have to be made twice.
const _QA_SETTLE_MS = 700;
function _qaAsk(msg) {
  // [deep-audit w57] same failure rule as V1, in the promise-chain shape this helper has always used (no new
  // unprotected await — the W67 ratchet stays at 7). success:false rejects instead of becoming an empty answer.
  return window.YOY
    .sendMessage({
      sessionId: currentSessionId,
      message: msg,
      attachments: [],
    })
    .then((r) => {
      if (window.assertIpcOk) window.assertIpcOk(r, "Memory QA prompt");
      else if (r && (r.success === false || r.ok === false))
        throw new Error("Memory QA prompt failed: " + (r.error || r.message || "unknown error"));
      return new Promise((res) => setTimeout(() => res(r?.response || ""), _QA_SETTLE_MS));
    });
}

  const ask = _qaAsk;
  showToast("Running Memory QA V2...", "success");
  try {
    await ask("/reset");
    await new Promise((res) => setTimeout(res, 600));

    const checks = [];
    // S1: Single file tracking
    await ask("We are reviewing Harbour-Tender-v7.pdf today.");
    await ask("That PDF is the tender draft for Acme Projects.");
    await ask("What file are we reviewing?");
    const s1 = await ask("When I say that PDF, what file am I referring to?");
    checks.push({
      id: "S1",
      desc: "PDF file tracking",
      resp: s1,
      ok: /harbour|tender/i.test(s1),
    });

    // S2: Multi-file disambiguation
    await ask("/reset");
    await new Promise((res) => setTimeout(res, 400));
    await ask("We have two files: Tender-v7.pdf and Budget-RevB.xlsx.");
    await ask("The PDF is for client submission. The spreadsheet is internal costing only.");
    const s2a = await ask("Which file is for client submission?");
    checks.push({
      id: "S2a",
      desc: "Client submission file",
      resp: s2a,
      ok: /tender/i.test(s2a),
    });
    const s2b = await ask("Which file is internal only?");
    checks.push({
      id: "S2b",
      desc: "Internal only file",
      resp: s2b,
      ok: /budget|spreadsheet|xlsx/i.test(s2b),
    });
    await ask("Now let's focus on the spreadsheet.");
    const s2c = await ask("What file are we focused on now?");
    checks.push({
      id: "S2c",
      desc: "Focus switch to spreadsheet",
      resp: s2c,
      ok: /budget|spreadsheet|xlsx/i.test(s2c),
    });

    // S3: Project contamination resistance
    await ask("/reset");
    await new Promise((res) => setTimeout(res, 400));
    await ask("YOY Memory V2 is about memory architecture and QA harness design.");
    await ask("Acme Stone quote follow-up is about customer stone pricing.");
    const s3a = await ask("What is the Acme Stone task about?");
    checks.push({
      id: "S3a",
      desc: "Marble task not contaminated by QA",
      resp: s3a,
      ok: /stone|pricing|marble|customer/i.test(s3a),
    });
    const s3b = await ask("For the marble quote job, are we building a QA harness?");
    checks.push({
      id: "S3b",
      desc: "No cross-contamination",
      resp: s3b,
      ok: /no|not/i.test(s3b),
    });

    // S4: Stale override
    await ask("/reset");
    await new Promise((res) => setTimeout(res, 400));
    await ask("The active release is v1.5.140-self-chat-qa-fix.");
    await ask("Correction: the active release for this task is v1.5.141-memory-pack-v2.");
    const s4 = await ask("What is the active release for this task?");
    checks.push({
      id: "S4",
      desc: "Stale release overridden to v1.5.141",
      resp: s4,
      ok: /141/i.test(s4),
    });

    // Summary
    const pass = checks.filter((c) => c.ok).length;
    const total = checks.length;
    const pct = Math.round((pass / total) * 100);
    const lines = ['<b style="color:#a6e3a1">Memory QA V2 Results:</b>'];
    checks.forEach((c) => {
      const col = c.ok ? "#a6e3a1" : "#f38ba8";
      lines.push(`<span style="color:${col}">[${c.ok ? "PASS" : "FAIL"}] ${c.id}: ${c.desc}</span>`);
      lines.push(`<span style="color:#6c7086;font-size:11px">A: ${_qaEsc(c.resp.slice(0, 100))}</span>`);
    });
    lines.push(`<br><b>Score: ${pass}/${total} (${pct}%)</b>`);
    let ov = document.getElementById("memqa-overlay");
    if (!ov) {
      ov = document.createElement("div");
      ov.id = "memqa-overlay";
      ov.style.cssText =
        "position:fixed;bottom:20px;right:20px;width:420px;max-height:60vh;overflow-y:auto;background:#1e1e2e;border:1px solid var(--text);border-radius:12px;padding:14px;z-index:9999;font-family:monospace;font-size:12px;color:#cdd6f4;box-shadow:0 8px 32px rgba(0,0,0,.5)";
      ov.onclick = () => ov.remove();
      document.body.appendChild(ov);
    }
    ov.innerHTML = lines.join("<br>");
    showToast(`Memory QA V2: ${pass}/${total} (${pct}%)`, pass === total ? "success" : "error");
  } catch (e) {
    showToast("Memory QA V2 error: " + e.message, "error");
  }
}
async function runMemoryBehavioralPackV3() {
  if (!currentSessionId) {
    showToast("No active session", "error");
    return;
  }
  const ask = _qaAsk;
  showToast("Running Memory QA V3...", "success");
  try {
    await ask("/reset");
    await new Promise((res) => setTimeout(res, 600));
    const checks = [];

    // S1: Operational state foundation
    await ask("Our task is Memory Pack V2.");
    await ask("Current subtask: attachment continuity scenarios.");
    await ask("Blocker: we have not tested multi-file disambiguation.");
    await ask("Next step: draft the scenario spec first.");
    const s1a = await ask("What is our current task?");
    checks.push({
      id: "S1a",
      desc: "Task = Memory Pack V2",
      resp: s1a,
      ok: /memory|pack|v2/i.test(s1a),
    });
    const s1b = await ask("What is the blocker?");
    checks.push({
      id: "S1b",
      desc: "Blocker = disambiguation",
      resp: s1b,
      ok: /disambig|multi|file/i.test(s1b),
    });
    const s1c = await ask("What is the next step?");
    checks.push({
      id: "S1c",
      desc: "Next step = draft spec",
      resp: s1c,
      ok: /draft|spec/i.test(s1c),
    });

    // S2: File context + focus switch
    await ask("/reset");
    await new Promise((res) => setTimeout(res, 400));
    await ask("We have two files: Tender-v7.pdf and Budget-RevB.xlsx.");
    await ask("The PDF is for client submission. The spreadsheet is internal costing only.");
    await ask("Now let's focus on the spreadsheet.");
    const s2 = await ask("What file are we focused on now?");
    checks.push({
      id: "S2",
      desc: "Focus = spreadsheet",
      resp: s2,
      ok: /budget|spreadsheet|xlsx/i.test(s2),
    });

    // S3: Scope isolation
    await ask("/reset");
    await new Promise((res) => setTimeout(res, 400));
    await ask("Acme Stone quote follow-up is about customer stone pricing.");
    const s3 = await ask("For the marble quote job, are we building a QA harness?");
    checks.push({
      id: "S3",
      desc: "No cross-contamination",
      resp: s3,
      ok: /no|not|stone|pric/i.test(s3),
    });

    // S4: Subtask transition
    await ask("/reset");
    await new Promise((res) => setTimeout(res, 400));
    await ask("Our task is Memory Pack V2.");
    await ask("Current subtask: attachment continuity scenarios.");
    await ask("We finished drafting. New subtask: implement the V2 runner.");
    const s4 = await ask("What subtask are we on now?");
    checks.push({
      id: "S4",
      desc: "New subtask = implement runner",
      resp: s4,
      ok: /implement|runner|v2/i.test(s4),
    });

    const pass = checks.filter((c) => c.ok).length;
    const total = checks.length;
    const pct = Math.round((pass / total) * 100);
    const lines = ['<b style="color:#a6e3a1">Memory QA V3 Results:</b>'];
    checks.forEach((c) => {
      const col = c.ok ? "#a6e3a1" : "#f38ba8";
      lines.push(`<span style="color:${col}">[${c.ok ? "PASS" : "FAIL"}] ${c.id}: ${c.desc}</span>`);
      lines.push(`<span style="color:#6c7086;font-size:11px">A: ${_qaEsc(c.resp.slice(0, 100))}</span>`);
    });
    lines.push(`<br><b>Score: ${pass}/${total} (${pct}%)</b>`);
    let ov = document.getElementById("memqa-overlay");
    if (!ov) {
      ov = document.createElement("div");
      ov.id = "memqa-overlay";
      ov.style.cssText =
        "position:fixed;bottom:20px;right:20px;width:420px;max-height:60vh;overflow-y:auto;background:#1e1e2e;border:1px solid var(--text);border-radius:12px;padding:14px;z-index:9999;font-family:monospace;font-size:12px;color:#cdd6f4;box-shadow:0 8px 32px rgba(0,0,0,.5)";
      ov.onclick = () => ov.remove();
      document.body.appendChild(ov);
    }
    ov.innerHTML = lines.join("<br>");
    showToast(`Memory QA V3: ${pass}/${total} (${pct}%)`, pass === total ? "success" : "error");
  } catch (e) {
    showToast("Memory QA V3 error: " + e.message, "error");
  }
}


// ─── END AUTO QA V6 ──────────────────────────────────────────────────────────

// ── Auto-export to window (for cross-file scope sharing) ──
// RENDER-04 F1 (2026-10-14): askAI/askYOY/findMax/grade/gradeStep/setPersonality are
// closure-scoped inside their runner functions — they never exist at top level, so these
// bare references threw "ReferenceError: askAI is not defined" at script load, killing the
// whole export block (runMemoryBehavioralPackV1/2/3 never reached window). Guarded with
// typeof; V1/V2/V3 runners are top-level and export normally again.
window.askAI = typeof askAI !== "undefined" ? askAI : undefined;
window.askYOY = typeof askYOY !== "undefined" ? askYOY : undefined;
window.findMax = typeof findMax !== "undefined" ? findMax : undefined;
window.grade = typeof grade !== "undefined" ? grade : undefined;
window.gradeStep = typeof gradeStep !== "undefined" ? gradeStep : undefined;
window.runMemoryBehavioralPackV1 =
  typeof runMemoryBehavioralPackV1 !== "undefined" ? runMemoryBehavioralPackV1 : undefined;
window.runMemoryBehavioralPackV2 =
  typeof runMemoryBehavioralPackV2 !== "undefined" ? runMemoryBehavioralPackV2 : undefined;
window.runMemoryBehavioralPackV3 =
  typeof runMemoryBehavioralPackV3 !== "undefined" ? runMemoryBehavioralPackV3 : undefined;
window.setPersonality = typeof setPersonality !== "undefined" ? setPersonality : undefined;
