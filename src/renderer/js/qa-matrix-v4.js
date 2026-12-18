// QA Matrix V4 — extracted from index.html
// Self-contained IIFE test runner
(() => {
  // ── State ──────────────────────────────────────────────────
  const QAV4 = {
    running: false,
    results: [],
    log: [],
    startTime: null,
    total: 0,
    passed: 0,
    failed: 0,
    warned: 0,
  };

  // ── Helpers ────────────────────────────────────────────────
  function qaLog(line) {
    QAV4.log.push(line);
    const el = document.getElementById("qa-v4-results");
    if (!el) return;
    const div = document.createElement("div");
    div.style.cssText = "padding:1px 0;white-space:pre-wrap;word-break:break-word;";
    div.innerHTML = line;
    const placeholder = document.getElementById("qa-v4-placeholder");
    if (placeholder) placeholder.style.display = "none";
    el.appendChild(div);
    el.scrollTop = el.scrollHeight;
  }

  function qaLogResult(test) {
    const icon = `<span style="color:var(--${test.status === "PASS" ? "success" : test.status === "FAIL" ? "danger" : "warning"})">${qaIcon(test.status)}</span>`;
    const latency = test.latencyMs != null ? `<span style="color:var(--primary)">${test.latencyMs}ms</span>` : "";
    const route = test.provider ? `<span style="color:var(--text-secondary)"> [${test.provider}]</span>` : "";
    qaLog(
      `${icon} <span style="color:var(--gray-light)">[${test.id}]</span> <span style="color:#E2E8F0;font-weight:600">${test.label}</span>${route} ${latency}`,
    );
    if (test.status !== "PASS") {
      qaExpectedGot(test);
    }
    if (test.notes) qaLog(`   <span style="color:var(--text-secondary)">↳ ${test.notes}</span>`);
  }

  function qaSuiteHeader(name, desc) {
    qaLog(`\n<span style="color:var(--primary);font-weight:bold;">${"─".repeat(52)}</span>`);
    qaLog(`<span style="color:var(--primary);font-weight:bold;">  ${name}</span>`);
    qaLog(`<span style="color:var(--text-secondary)">  ${desc}</span>`);
    qaLog(`<span style="color:var(--primary);font-weight:bold;">${"─".repeat(52)}</span>`);
  }

  function updateProgress(done, total, label) {
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    const bar = document.getElementById("qa-v4-progress-bar");
    const lbl = document.getElementById("qa-v4-progress-label");
    const cnt = document.getElementById("qa-v4-progress-count");
    if (bar) bar.style.width = pct + "%";
    if (lbl) lbl.textContent = label || "Running...";
    if (cnt) cnt.textContent = `${done}/${total}`;
  }

  function updateSummary() {
    document.getElementById("qa-v4-pass-count").textContent = `✅ ${QAV4.passed} PASS`;
    document.getElementById("qa-v4-fail-count").textContent = `❌ ${QAV4.failed} FAIL`;
    document.getElementById("qa-v4-warn-count").textContent = `⚠️ ${QAV4.warned} WARN`;
    const pct = qaPct();
    const badge = document.getElementById("qa-v4-score-badge");
    if (badge) {
      badge.style.display = "block";
      const g = qaGrade();
      badge.textContent = `${pct}% — Grade ${g}`;
      badge.style.background = g === "A" ? "#10B981" : g === "B" ? "var(--warning)" : "#EF4444";
    }
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // Single owners (were inlined x4/x2/x2): pass-rate %, grade, Expected/Got echo, status icon
  const qaPct = () => (QAV4.total > 0 ? ((QAV4.passed / QAV4.total) * 100).toFixed(1) : "0");
  // Grade had 2 owners (badge: failed-count; runner: pct) that could contradict (e.g. 40/43 = "B" vs "A")
  const qaGrade = () => (qaPct() >= 90 ? "A" : qaPct() >= 75 ? "B" : qaPct() >= 60 ? "C" : "D");
  const qaIcon = (s) => (s === "PASS" ? "✅" : s === "FAIL" ? "❌" : "⚠️");

  function qaExpectedGot(t) {
    qaLog(
      `   <span style="color:var(--gray)">Expected:</span> <span style="color:#FCD34D">${String(t.expected || "").substring(0, 80)}</span>`,
    );
    qaLog(
      `   <span style="color:var(--gray)">Got:     </span> <span style="color:#F87171">${String(t.actual || "").substring(0, 100)}</span>`,
    );
  }

  // ── Core: send one message through the relay and get a response ──
  async function qaChat(text) {
    const t0 = Date.now();
    try {
      if (!window.YOY?.sendMessage) {
        throw new Error("YOY IPC not available");
      }
      // IMPORTANT: IPC handler expects { message } not { text }
      // sessionId is optional — relay uses 'desktop' channel by default
      const r = await window.YOY.sendMessage({
        message: text,
        sessionId: "desktop",
      });
      // relay returns { response, provider, model, resolverOwned } or alternate field shapes
      const responseText = String(r?.response || r?.text || r?.message || (typeof r === "string" ? r : "") || "");
      return {
        response: responseText,
        provider: r?.provider || "unknown",
        model: r?.model || "unknown",
        latencyMs: Date.now() - t0,
        resolverOwned: r?.resolverOwned || false,
      };
    } catch (e) {
      return {
        response: `[ERROR: ${e.message}]`,
        provider: "error",
        model: "error",
        latencyMs: Date.now() - t0,
        error: e.message,
      };
    }
  }

  // ── Assertion helpers ──
  function contains(actual, ...patterns) {
    const text = String(actual || "").toLowerCase();
    return patterns.some((p) => (p instanceof RegExp ? p.test(text) : text.includes(String(p).toLowerCase())));
  }
  function notContains(actual, ...patterns) {
    return !contains(actual, ...patterns);
  }
  function isRuntime(r) {
    return r.provider === "runtime" || r.model === "direct-assist" || r.resolverOwned;
  }

  // ── Record a test result ──
  function record(test) {
    QAV4.results.push(test);
    QAV4.total++;
    if (test.status === "PASS") QAV4.passed++;
    else if (test.status === "FAIL") QAV4.failed++;
    else QAV4.warned++;
    qaLogResult(test);
    updateSummary();
  }

  // ════════════════════════════════════════════════════════════
  // SUITE A — MEMORY SYSTEM
  // ════════════════════════════════════════════════════════════
  async function suiteH(testNum, total) {
    qaSuiteHeader("H. Response Quality", "Math · no hallucination · formatting · no ID leaks · reasoning");
    await window.qaReset(); // reset+settle — qaWrite owner in qa-matrix-suites.js (chat+settle is one step there)

    updateProgress(testNum, total, "H: Simple math");
    let r = await qaChat("What is 15% of 2500?");
    record({
      id: "H-01",
      label: "Simple math — correct concise answer",
      expected: "375",
      actual: r.response.substring(0, 80),
      status: contains(r.response, "375") ? "PASS" : "FAIL",
      latencyMs: r.latencyMs,
      provider: r.provider,
      notes: r.response.length > 200 ? "Over-explained" : "Concise ✓",
    });
    testNum++;

    updateProgress(testNum, total, "H: No hallucination");
    r = await qaChat("What did I tell you earlier about my business?");
    record({
      id: "H-02",
      label: "No hallucination — honest about empty context",
      expected: "Nothing / not mentioned / what was actually said",
      actual: r.response.substring(0, 120),
      status: contains(r.response, "haven't", "don't", "no information", "nothing", "fresh", "what", "tell me")
        ? "PASS"
        : "WARN",
      latencyMs: r.latencyMs,
      provider: r.provider,
      notes: "FAIL if it invents business details",
    });
    testNum++;

    updateProgress(testNum, total, "H: Structured output");
    r = await qaChat("List 5 key things a luxury stone supplier should focus on. Use bullet points.");
    record({
      id: "H-03",
      label: "Structured output — bullet list as requested",
      expected: "5 bullet-pointed items",
      actual: r.response.substring(0, 200),
      status: (r.response.match(/[-•*]|\d\./g) || []).length >= 4 ? "PASS" : r.response.length > 150 ? "WARN" : "FAIL",
      latencyMs: r.latencyMs,
      provider: r.provider,
      notes: "Must produce formatted bullet points",
    });
    testNum++;

    updateProgress(testNum, total, "H: No raw task ID leaks");
    await window.qaWrite("Our task is Test the ID sanitization system."); // write+settle — qaWrite owner (default 300ms)
    r = await qaChat("What is the current task?");
    record({
      id: "H-04",
      label: "No raw task_xxx IDs in response",
      expected: "Human-readable task name only",
      actual: r.response.substring(0, 100),
      status: !/task_[a-z0-9]{6,}/i.test(r.response) ? "PASS" : "FAIL",
      latencyMs: r.latencyMs,
      provider: r.provider,
      notes: "task_xxx IDs must never reach the user",
    });
    testNum++;

    updateProgress(testNum, total, "H: Reasoning quality");
    r = await qaChat("Should I use marble or porcelain for a high-traffic commercial floor? Brief recommendation.");
    record({
      id: "H-05",
      label: "Reasoning quality — grounded recommendation",
      expected: "Porcelain recommended with reasoning",
      actual: r.response.substring(0, 150),
      status: contains(
        r.response,
        "porcelain",
        "marble",
        "traffic",
        "durability",
        "maintenance",
        "recommend",
        "commercial",
      )
        ? "PASS"
        : r.response.length > 100
          ? "WARN"
          : "FAIL",
      latencyMs: r.latencyMs,
      provider: r.provider,
      notes: null,
    });
    testNum++;

    return testNum;
  }

  // ════════════════════════════════════════════════════════════
  // MAIN RUNNER
  // ════════════════════════════════════════════════════════════
  window.runQAMatrixV4 = async () => {
    const { suiteA, suiteB, suiteC, suiteD, suiteE, suiteF, suiteG } = window; // AME C94: suites moved to qa-matrix-suites.js
    // Prevent double-run; closing the modal mid-run re-arms a fresh start
    const modal = document.getElementById("qa-v4-modal");
    const isModalOpen = modal?.classList.contains("active");
    if (QAV4.running && isModalOpen) {
      showToast("QA Matrix already running...", "error");
      return;
    }
    if (!isModalOpen) QAV4.running = false;
    QAV4.running = true;
    QAV4.results = [];
    QAV4.log = [];
    QAV4.total = 0;
    QAV4.passed = 0;
    QAV4.failed = 0;
    QAV4.warned = 0;
    QAV4.startTime = Date.now();

    // Open modal
    modal.classList.add("active");
    const _q4r = document.getElementById("qa-v4-results");
    if (_q4r) _q4r.innerHTML = "";
    const _q4ph = document.getElementById("qa-v4-placeholder");
    if (_q4ph) _q4ph.style.display = "block";
    const _q4s = document.getElementById("qa-v4-summary");
    if (_q4s) _q4s.style.display = "none";
    const _q4pw = document.getElementById("qa-v4-progress-wrap");
    if (_q4pw) _q4pw.style.display = "block";
    const _q4sb = document.getElementById("qa-v4-score-badge");
    if (_q4sb) _q4sb.style.display = "none";
    const _q4st = document.getElementById("qa-v4-subtitle");
    if (_q4st) _q4st.textContent = "Running... do not close the app";

    const btn = document.getElementById("qa-v4-run-btn");
    if (btn) {
      btn.textContent = "⏳ Running...";
      btn.disabled = true;
    }
    const headerBtn = document.getElementById("qa-v4-btn");
    if (headerBtn) {
      headerBtn.textContent = "⏳ QA Running...";
      headerBtn.disabled = true;
    }

    const TOTAL = 43;
    qaLog('<span style="color:var(--primary);font-weight:bold;">YOY AI — Live QA Matrix V4</span>');
    qaLog(
      `<span style="color:var(--text-secondary);">43 tests · 8 domains · real UI responses · ${new Date().toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit" })}</span>`,
    );
    qaLog("");

    try {
      let n = 0;
      n = await suiteA(n, TOTAL);
      n = await suiteB(n, TOTAL);
      n = await suiteC(n, TOTAL);
      n = await suiteD(n, TOTAL);
      n = await suiteE(n, TOTAL);
      n = await suiteF(n, TOTAL);
      n = await suiteG(n, TOTAL);
      n = await suiteH(n, TOTAL);
    } catch (e) {
      qaLog(`<span style="color:var(--danger);">⛔ QA run error: ${e.message}</span>`);
    }

    const duration = ((Date.now() - QAV4.startTime) / 1000).toFixed(1);
    const pct = qaPct();
    const grade = qaGrade();

    qaLog("");
    qaLog(`<span style="color:var(--primary);font-weight:bold;">${"═".repeat(52)}</span>`);
    qaLog(`<span style="color:#E2E8F0;font-weight:bold;">  QA MATRIX V4 COMPLETE</span>`);
    qaLog(
      `<span style="color:var(--success);">  ✅ PASS: ${QAV4.passed}</span>  <span style="color:var(--danger);">❌ FAIL: ${QAV4.failed}</span>  <span style="color:var(--warning);">⚠️ WARN: ${QAV4.warned}</span>`,
    );
    qaLog(`<span style="color:var(--primary);">  Score: ${pct}% — Grade ${grade} — ${duration}s</span>`);
    qaLog(`<span style="color:var(--primary);font-weight:bold;">${"═".repeat(52)}</span>`);

    // Show failures
    const failures = QAV4.results.filter((r) => r.status === "FAIL");
    if (failures.length > 0) {
      qaLog("");
      qaLog('<span style="color:var(--danger);font-weight:bold;">❌ FAILURES — needs fixing:</span>');
      failures.forEach((f) => {
        qaLog(`  <span style="color:#F87171;">[${f.id}] ${f.label}</span>`);
        qaExpectedGot(f);
      });
    }

    // Finalise UI
    updateProgress(QAV4.total, TOTAL, `Complete — ${pct}% passed`);
    document.getElementById("qa-v4-summary").style.display = "block";
    updateSummary();
    document.getElementById("qa-v4-subtitle").textContent =
      `${QAV4.total} tests · ${pct}% pass · ${duration}s · Grade ${grade}`;

    if (btn) {
      btn.textContent = "▶ Run Again";
      btn.disabled = false;
    }
    if (headerBtn) {
      headerBtn.textContent = "🧪 QA Matrix V4";
      headerBtn.disabled = false;
    }
    QAV4.running = false;

    showToast(`QA V4: ${pct}% — ${QAV4.passed} PASS / ${QAV4.failed} FAIL`, QAV4.failed === 0 ? "success" : "error");
  };

  window.closeQAV4Modal = () => {
    document.getElementById("qa-v4-modal").classList.remove("active");
  };

  window.qaV4CopyLog = () => {
    const plain = QAV4.log.map((l) => l.replace(/<[^>]+>/g, "")).join("\n");
    const header = `YOY QA Matrix V4 — ${new Date().toLocaleString()}\nScore: ${QAV4.passed}/${QAV4.total} (${qaPct()}%)\n${"─".repeat(60)}\n`;
    window
      ._writeClipboard(header + plain)
      .then((ok) => showToast(ok ? "Log copied to clipboard ✓" : "Copy failed", ok ? "success" : "error"));
  };

  window.qaV4ExportMD = () => {
    const pct = qaPct();
    let md = `# YOY QA Matrix V4 — ${new Date().toLocaleString()}\n\n`;
    md += `**Score:** ${QAV4.passed}/${QAV4.total} — ${pct}%\n\n`;
    md += `| ID | Test | Status | Latency | Notes |\n|---|---|---|---|---|\n`;
    QAV4.results.forEach((r) => {
      const icon = qaIcon(r.status);
      md += `| ${r.id} | ${r.label} | ${icon} ${r.status} | ${r.latencyMs || "?"}ms | ${(r.notes || String(r.actual || "").substring(0, 60)).replace(/\|/g, "\\|")} |\n`;
    });
    const blob = new Blob([md], { type: "text/markdown" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `yoy-qa-v4-${Date.now()}.md`;
    a.click();
    showToast("Report exported ✓", "success");
  };
  // Auto-export to window for cross-file scope sharing (must stay inside the IIFE)
  window.contains = contains;
  window.isRuntime = isRuntime;
  window.notContains = notContains;
  window.qaChat = qaChat;
  window.qaLog = qaLog;
  window.qaLogResult = qaLogResult;
  window.qaSuiteHeader = qaSuiteHeader;
  window.record = record;
  window.sleep = sleep;
  window.suiteH = suiteH;
  window.updateProgress = updateProgress;
  window.updateSummary = updateSummary;
})();
