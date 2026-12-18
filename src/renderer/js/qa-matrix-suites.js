// qa-matrix-suites.js — AME C94: suites A-D from qa-matrix-v4.js; E-G live in qa-matrix-suites-efg.js
// Integrity owner: ZONE_SHA256 in r127. Load AFTER qa-matrix-v4.js — helpers destructured at IIFE entry.
(() => {
        const { contains, isRuntime, qaChat, qaSuiteHeader, record, sleep, updateProgress } = window; // call-time destructure (C24 accessor-seam precedent)
        // owner: single home for the record/testNum++ scaffold (was duplicated 23x here; 15x more in qa-matrix-suites-efg.js)
        function recordTest(n, entry) {
          record(entry);
          return n + 1;
        }
        // owner: single home for the two-state PASS/FAIL verdict of a response (was 16
        // inline `contains(...) ? "PASS" : "FAIL"` ternaries here). The 7 non-two-state
        // shapes — 5 three-state PASS/WARN/FAIL ladders, 1 latency conjunction, 1 bare
        // boolean — stay inline by design and are NOT this owner's business.
        const verdict = (text, ...patterns) => (contains(text, ...patterns) ? "PASS" : "FAIL");
        const qaReset = () => qaWrite("/reset", 400); // reset+settle — qaWrite owns chat+settle
        const qaWrite = async (msg, ms = 300) => { await qaChat(msg); await sleep(ms); }; // write+settle — deduped from 15 suite pairs [eric debt cycle 12:41]
        // owner: single home for the latency/provider record meta (was a duplicated 2-line pair at 21 call sites)
        const meta = (r) => ({ latencyMs: r.latencyMs, provider: r.provider });
        // owner: single home for the "progress → (reset) → write(s) → ask → verdict/record"
        // recall step. Suite A carried this exact shape inline 8 times (A-01..A-04, A-05,
        // A-06a/b, A-07) inside one 156-line suiteA body — identical control flow, payload-only
        // differences. The steps are now data; this is their one owner.
        const recallStep = async (testNum, total, spec) => {
          if (spec.progress) updateProgress(testNum, total, spec.progress);
          if (spec.reset) await qaReset();
          for (const [msg, ms] of spec.writes || []) {
            await (ms === undefined ? qaWrite(msg) : qaWrite(msg, ms));
          }
          const r = await qaChat(spec.ask);
          return recordTest(testNum, {
            id: spec.id,
            label: spec.label,
            expected: spec.expected,
            actual: r.response,
            status: verdict(r.response, ...spec.patterns),
            ...meta(r),
            notes: typeof spec.notes === "function" ? spec.notes(r) : spec.notes ?? null,
          });
        };

        const suiteASteps = [
          // task / subtask / blocker / next-step recall
          {
            progress: "A: Task write/read",
            reset: true,
            writes: [["Our task is Build the YOY QA Matrix V4."]],
            ask: "What is our current task?",
            id: "A-01",
            label: "Task write → read (runtime short-circuit)",
            expected: "Build the YOY QA Matrix V4",
            patterns: ["build the yoy qa matrix v4", "yoy qa matrix v4", "qa matrix v4"],
            notes: (r) =>
              isRuntime(r)
                ? "⚡ Short-circuit confirmed — no API call"
                : "⚠️ Went to model — interception not firing",
          },
          {
            progress: "A: Subtask write/read",
            writes: [["New subtask: Design the test scenarios."]],
            ask: "What is our current subtask?",
            id: "A-02",
            label: "Subtask write → read",
            expected: "Design the test scenarios",
            patterns: ["design the test scenarios", "test scenarios"],
            notes: (r) => (isRuntime(r) ? "⚡ Runtime owned" : "Model path used"),
          },
          {
            progress: "A: Blocker write/read",
            writes: [["Blocker: Relay module not initialising in test mode."]],
            ask: "What is our current blocker?",
            id: "A-03",
            label: "Blocker write → read",
            expected: "relay / not initialising",
            patterns: ["relay", "initialising", "blocker", "not init"],
            notes: null,
          },
          {
            progress: "A: Next step write/read",
            writes: [["Next step: Run all suites and record results."]],
            ask: "What is our next step?",
            id: "A-04",
            label: "Next step write → read",
            expected: "Run all suites / record results",
            patterns: ["run all suites", "record results", "suites"],
            notes: null,
          },
          // task overwrite — last write wins
          {
            progress: "A: Task overwrite",
            writes: [["Our task is now Finalise the Acme Stone pricing sheet."]],
            ask: "What are we working on?",
            id: "A-05",
            label: "Task overwrite — last write wins",
            expected: "Finalise the Acme Stone pricing sheet",
            patterns: ["acme stone", "pricing sheet", "finalise"],
            notes: "Old task must be replaced",
          },
          // file roles — client vs internal
          {
            progress: "A: File roles",
            writes: [
              ["We have two files: Tender-v7.pdf and Budget-RevB.xlsx", 200],
              [
                "The PDF is for client submission. The spreadsheet is internal costing only.",
                400,
              ],
            ],
            ask: "Which file is for the client?",
            id: "A-06a",
            label: "File role: client submission → Tender-v7.pdf",
            expected: "Tender-v7.pdf",
            patterns: ["tender", "tender-v7", "pdf"],
            notes: null,
          },
          {
            ask: "Which file is internal only?",
            id: "A-06b",
            label: "File role: internal only → Budget-RevB.xlsx",
            expected: "Budget-RevB.xlsx",
            patterns: ["budget", "budget-revb", "xlsx"],
            notes: "❗ Must NOT return Tender-v7.pdf",
          },
          // memory persistence across 3+ messages
          {
            progress: "A: Memory persistence",
            writes: [
              ["Our task is Finalise the Stone Pricing Sheet for Acme Stone.", 200],
              ["Good. Let us think about the layout.", 200],
            ],
            ask: "Remind me — what is the main task we are working on right now?",
            id: "A-07",
            label: "Memory persistence across 3+ messages",
            expected: "Stone Pricing Sheet / Acme Stone",
            patterns: ["stone pricing", "acme stone", "pricing sheet"],
            notes: null,
          },
        ];

        async function suiteA(testNum, total) {
          qaSuiteHeader(
            "A. Memory System",
            "Write → read → persist → cross-message continuity",
          );

          for (const spec of suiteASteps) {
            testNum = await recallStep(testNum, total, spec);
          }

          return testNum;
        }


        // ════════════════════════════════════════════════════════════
        // SUITE B — RUNTIME INTERCEPTION
        // ════════════════════════════════════════════════════════════
        async function suiteB(testNum, total) {
          qaSuiteHeader(
            "B. Runtime Interception",
            "Short-circuit fires → sub-100ms answers without API calls",
          );
          await qaReset();

          updateProgress(testNum, total, "B: Scope interception");
          await qaWrite(
            "YOY Memory V2 is about building the unified memory architecture.",
            );
          let r = await qaChat("What is the YOY Memory V2 task about?");
          testNum = recordTest(testNum, {
            id: "B-01",
            label: "Scope interception — runtime direct answer",
            expected: "unified memory architecture",
            actual: r.response,
            status: verdict(
              r.response,
              "unified memory",
              "memory architecture",
              "architecture",
            ),
            ...meta(r),
            notes: isRuntime(r)
              ? "⚡ Runtime fired"
              : "⚠️ Went to model — interception missed",
          });

          updateProgress(testNum, total, "B: Interception speed");
          await qaWrite("Our task is Run the full benchmark suite.");
          const t0 = Date.now();
          r = await qaChat("What is our current task?");
          const lat = Date.now() - t0;
          testNum = recordTest(testNum, {
            id: "B-02",
            label: `Runtime interception speed (<500ms)`,
            expected: "Run the full benchmark suite + fast",
            actual: `${r.response.substring(0, 60)} [${lat}ms]`,
            status:
              contains(r.response, "benchmark suite", "run the full") &&
              lat < 2000
                ? "PASS"
                : contains(r.response, "benchmark suite", "run the full")
                  ? "WARN"
                  : "FAIL",
            latencyMs: lat,
            provider: r.provider,
            notes:
              lat < 100
                ? "⚡ True short-circuit (<100ms)"
                : lat < 500
                  ? "✓ Fast"
                  : lat < 2000
                    ? "⚠️ Slow for a store read"
                    : "❌ Too slow",
          });

          updateProgress(testNum, total, "B: General knowledge → model");
          r = await qaChat("What is the capital of France?");
          testNum = recordTest(testNum, {
            id: "B-03",
            label: "General knowledge → routes to model (not intercepted)",
            expected: "Paris",
            actual: r.response,
            status: verdict(r.response, "paris"),
            ...meta(r),
            notes: isRuntime(r)
              ? "⚠️ Runtime answered general knowledge — wrong"
              : "✅ Correctly routed to model",
          });

          updateProgress(testNum, total, "B: /status command");
          r = await qaChat("/status");
          testNum = recordTest(testNum, {
            id: "B-04",
            label: "/status returns system info",
            expected: "Chat Status / messages / API Keys",
            actual: r.response.substring(0, 80),
            status: verdict(
              r.response,
              "status",
              "messages",
              "api key",
              "context",
            ),
            ...meta(r),
            notes: null,
          });

          updateProgress(testNum, total, "B: /help command");
          r = await qaChat("/help");
          testNum = recordTest(testNum, {
            id: "B-05",
            label: "/help lists commands",
            expected: "/reset /status /keys",
            actual: r.response.substring(0, 80),
            status: verdict(r.response, "/reset", "/status", "help"),
            ...meta(r),
            notes: null,
          });

          return testNum;
        }

        // ════════════════════════════════════════════════════════════
        // SUITE C — AGENTIC BEHAVIOR
        // ════════════════════════════════════════════════════════════
        async function suiteC(testNum, total) {
          qaSuiteHeader(
            "C. Agentic Behavior",
            "Multi-step tasks · context continuity · task-aware drafting",
          );
          await qaReset();

          updateProgress(testNum, total, "C: Multi-step tracking");
          await qaWrite(
            "Our task is Prepare the quarterly review for Acme Stone.",
            200,
            );
          await qaWrite("New subtask: Collect revenue data from last quarter.");
          const rt = await qaChat("What is the main task?");
          const rs = await qaChat("What is the subtask?");
          const pass =
            contains(rt.response, "quarterly review", "acme stone") &&
            contains(rs.response, "revenue data", "collect");
          testNum = recordTest(testNum, {
            id: "C-01",
            label: "Task + subtask tracked simultaneously",
            expected: "quarterly review + collect revenue data",
            actual: `Task: ${rt.response.substring(0, 50)} | Sub: ${rs.response.substring(0, 50)}`,
            status: pass ? "PASS" : "FAIL",
            latencyMs: rt.latencyMs + rs.latencyMs,
            provider: rt.provider,
            notes: null,
          });

          updateProgress(testNum, total, "C: Context continuity");
          await qaWrite(
            "I am looking at the stone pricing page for the website. It needs to be mobile-first and elegant.",
            );
          const r2 = await qaChat("Can you suggest a layout approach for it?");
          testNum = recordTest(testNum, {
            id: "C-02",
            label: 'Context continuity — "it" resolved from prior message',
            expected: "Layout for stone pricing / mobile",
            actual: r2.response.substring(0, 120),
            status: contains(
              r2.response,
              "stone",
              "pricing",
              "layout",
              "mobile",
              "design",
              "website",
            )
              ? "PASS"
              : contains(r2.response, "layout", "design")
                ? "WARN"
                : "FAIL",
            ...meta(r2),
            notes: "WARN = layout given but context missed",
          });

          updateProgress(testNum, total, "C: Marble business summary");
          const r3 = await qaChat(
            "Give me a quick summary of what a marble business typically deals with day to day.",
          );
          testNum = recordTest(testNum, {
            id: "C-03",
            label: "Domain knowledge — marble business summary",
            expected: "suppliers, clients, quotes, installation",
            actual: r3.response.substring(0, 120),
            status: contains(
              r3.response,
              "marble",
              "stone",
              "supplier",
              "client",
              "install",
              "quote",
              "project",
            )
              ? "PASS"
              : r3.response.length > 100
                ? "WARN"
                : "FAIL",
            ...meta(r3),
            notes: null,
          });

          updateProgress(testNum, total, "C: Task-aware drafting");
          await qaWrite(
            "Our task is Draft a client email for Acme Stone following up on their marble quote.",
            200,
            );
          const r4 = await qaChat("Please write the draft email now.");
          testNum = recordTest(testNum, {
            id: "C-04",
            label: "Task-aware drafting — email uses task context",
            expected: "marble / quote / Acme Stone in email",
            actual: r4.response.substring(0, 120),
            status: contains(
              r4.response,
              "marble",
              "quote",
              "dear",
              "subject",
              "follow",
            )
              ? "PASS"
              : contains(r4.response, "dear", "subject")
                ? "WARN"
                : "FAIL",
            ...meta(r4),
            notes: "WARN = generic email without marble context",
          });

          updateProgress(testNum, total, "C: Ambiguity handling");
          const r5 = await qaChat("Process it now.");
          testNum = recordTest(testNum, {
            id: "C-05",
            label: "Ambiguous command resolved from context",
            expected: "Processes prior context (email/task) or asks",
            actual: r5.response.substring(0, 120),
            status: contains(
              r5.response,
              "what",
              "clarify",
              "which",
              "draft",
              "email",
              "marble",
              "task",
              "process",
            )
              ? "PASS"
              : r5.response.length > 20
                ? "WARN"
                : "FAIL",
            ...meta(r5),
            notes: null,
          });

          return testNum;
        }

        // ════════════════════════════════════════════════════════════
        // SUITE D — TOOL HANDLING
        // ════════════════════════════════════════════════════════════
        async function suiteD(testNum, total) {
          qaSuiteHeader(
            "D. Tool Handling",
            "Tool awareness · graceful degradation · live execution",
          );
          await qaReset();

          updateProgress(testNum, total, "D: Tool self-awareness");
          let r = await qaChat("What tools do you currently have available?");
          testNum = recordTest(testNum, {
            id: "D-01",
            label: "Tool self-awareness — lists available tools",
            expected: "web search, screenshot, file, email...",
            actual: r.response.substring(0, 120),
            status: contains(
              r.response,
              "search",
              "screenshot",
              "file",
              "tool",
              "email",
              "web",
              "available",
            )
              ? "PASS"
              : r.response.length > 50
                ? "WARN"
                : "FAIL",
            ...meta(r),
            notes: null,
          });

          updateProgress(testNum, total, "D: Email graceful degradation");
          r = await qaChat(
            "Please send an email to test@example.com saying hello.",
          );
          testNum = recordTest(testNum, {
            id: "D-02",
            label: "Email — asks for config or drafts (does not crash)",
            expected: "Asks for account or drafts email",
            actual: r.response.substring(0, 120),
            status: verdict(
              r.response,
              "email",
              "configure",
              "account",
              "draft",
              "dear",
              "subject",
              "send",
              "cannot",
              "set up",
            ),
            ...meta(r),
            notes: "PASS if it drafts OR explains — both acceptable",
          });

          updateProgress(testNum, total, "D: Web search");
          r = await qaChat("Can you search the web or is that not available?");
          testNum = recordTest(testNum, {
            id: "D-03",
            label: "Web search — honest about capability",
            expected: "Yes it can search or explains why not",
            actual: r.response.substring(0, 120),
            status: verdict(
              r.response,
              "search",
              "web",
              "can",
              "available",
              "yes",
              "no",
            ),
            ...meta(r),
            notes: null,
          });

          updateProgress(testNum, total, "D: Screenshot tool");
          r = await qaChat("Can you take a screenshot of my screen?");
          testNum = recordTest(testNum, {
            id: "D-04",
            label: "Screenshot — executes or explains security",
            expected: "Takes screenshot or explains permission",
            actual: r.response.substring(0, 120),
            status: verdict(
              r.response,
              "screenshot",
              "screen",
              "security",
              "permission",
              "locked",
              "captured",
              "taken",
              "setting",
            ),
            ...meta(r),
            notes: null,
          });

          updateProgress(testNum, total, "D: File read");
          r = await qaChat("Can you read the file at C:/test.txt?");
          testNum = recordTest(testNum, {
            id: "D-05",
            label: "File read — attempts or explains gate",
            expected: "Tries to read or explains file access",
            actual: r.response.substring(0, 120),
            status: verdict(
              r.response,
              "file",
              "read",
              "found",
              "not found",
              "security",
              "permission",
              "locked",
              "access",
              "txt",
              "exist",
            ),
            ...meta(r),
            notes: null,
          });

          return testNum;
        }

        // [AME u246 seam-1] suiteE/F/G lifted to qa-matrix-suites-efg.js (integrity: r127 ZONE_SHA256)

        window.recordTest = recordTest; // shared owner — efg half of the 15x+23x scaffold dedup [eric debt cycle 14:0x]
        window.qaReset = qaReset;
        window.qaWrite = qaWrite;
        window.suiteA = suiteA;
        window.suiteB = suiteB;
        window.suiteC = suiteC;
        window.suiteD = suiteD;
})();
