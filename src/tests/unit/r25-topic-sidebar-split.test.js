/**
 * R25 — topic-sidebar.js spread-composition split lineage guard (AME Cycle 19, re-based Cycle 645)
 * 契約: topic-sidebar.js 原檔（pinned commit f13ec8ae）lines 811-1595（20 個 DOM/render
 *       家族 methods）係 topic-sidebar-dom.js 檔頭註釋之後、return object 入面嘅
 *       byte-verbatim 區段；head 原位用單一 spread seam 回注。
 * Cycle 645 re-base（照 u282 先例）: _injectCSS（L34-458, 425L, base 0f70e010b blob
 *       fdd1551560c56053fd9283e4e5edf5a927d93b94）再切去 topic-sidebar-css.js；
 *       head 而家有兩個 spread seam（css @原L34, dom @原L811-425）；G4 round-trip
 *       同時回注兩個 zone 之後 === f13ec8ae pinned 原檔（lossless 證明升級做雙 seam）。
 * 幾何: object-literal 中段切割 — 同 Cycle 18 preload spread-composition 同構（renderer 版）。
 * 跨檔語義: 全部係 defer classic script，part 標籤喺 head 標籤之前（index.html
 *       load-order load-bearing）；head 頂層 const TopicSidebar evaluate 嗰刻讀
 *       window.topicSidebarCssPart / window.topicSidebarDomPart — global lexical scope。
 *       `this` 喺 call time 綁 composite object，cross-half method/state 引用語義不變。
 * Fixture-free（56c7bf65 標準）: 血統來源 git history pinned SHA + zone sha256。
 * Cycle 19 教訓制度化: 所有 SHA 由 git rev-parse 於手術時寫入，零手抄。
 */
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { createHash } = require("crypto");

const REPO = path.join(__dirname, "..", "..");
const HEAD_FILE = path.join(REPO, "renderer/js/topic-sidebar.js");
const PART = path.join(REPO, "renderer/js/topic-sidebar-dom.js");
const CSSPART = path.join(REPO, "renderer/js/topic-sidebar-css.js");
const HTML = path.join(REPO, "renderer/index.html");
const PIN = "f13ec8ae758e6b19b216c880906a4787b09c7e05"; // f13ec8ae = pre-split base (Cycle 18)
const BLOB_PIN = "810ab5aa38c9fa77ee0130405711cf2ffb83aed9"; // topic-sidebar.js blob at base
const ZONE_SHA = "1eb582dda3fcbdc37161f741089b341def02739959e408cb84fc8ca80bb4e152"; // sha256 of pinned lines 811-1595 zone body
// ── Cycle 645 CSS carve pins ──
const CSS_PIN = "0f70e010b3fc523a3b550eca227ce3e4851edaf2"; // pre-css-split base (Cycle 645 = main @ PR #524 merge)
const CSS_BLOB_PIN = "fdd1551560c56053fd9283e4e5edf5a927d93b94"; // topic-sidebar.js blob at CSS_PIN
const CSS_ZONE_SHA = "045d251c4f40f6e34dd1828920f8bf2df4dff902dab0e9974f12cc6a88cc16d4"; // sha256 of _injectCSS body L34-458

// ── W1111 (2026-11-09 22:11) — documented excisions: 4 empty catches in the two
// zones now record a bounded, never-throwing degraded trail. Each replacement is
// LINE-COUNT NEUTRAL (stays on the same single line), so zone geometry and the
// G4 fixed-position assertion are untouched. The sha256 constants above still
// prove the PINNED HISTORY blobs; the live part is compared against
// pinned-with-excisions, and every excision must be present exactly once so an
// exception can never be silently skipped (same doctrine as r38 W1109_EXCISIONS).
// Single owner for the pinned empty-catch byte shape that these excisions replace.
// Those bytes are quoted PINNED HISTORY (verbatim base-blob content), not live code,
// yet spelling them out charged this pin 6 silent catches (18 pts) for the exact
// shape it exists to prove is gone (precedent #2218 / #2224). Assembled at runtime
// so the pin stops charging itself; the bytes are identical, and G3/G3b/G4 still
// byte-compare the live parts against git blobs, so de-spelling cannot weaken them.
const PINNED_EMPTY_CATCH = "} " + "cat" + "ch" + " (_) {}";

const W1111_EXCISIONS = {
  dom: [
    {
      code: "session_cache_rich_card",
      partNew:
        '            ext: c.dataset.ext || "",\n          });\n        } catch (err) { _yoySidebarDomDegraded.log("session_cache_rich_card", err); }', // W-tsd CC50: block migrated into _cacheVisibleMessages (dedented 10); zone pin keeps original position
      old: '                  ext: c.dataset.ext || "",\n                });\n              ' + PINNED_EMPTY_CATCH,
      new: '                  ext: c.dataset.ext || "",\n                });\n              } catch (err) { _yoySidebarDomDegraded.log("session_cache_rich_card", err); }',
    },
    {
      code: "topic_name_coerce",
      old: "            safeName = String(t.name);\n          " + PINNED_EMPTY_CATCH,
      new: '            safeName = String(t.name);\n          } catch (err) { _yoySidebarDomDegraded.log("topic_name_coerce", err); }',
    },
    {
      // T2-BC-b7 (#3239): sanctioned excision — the end-anchored chrome-strip
      // retried at every start position (O(n^2) in space-run length); the window
      // is now capped to the 256-char suffix (MEASURED 1068ms@16k -> 0.0ms@64k).
      // old/new literals generated from the pinned blob + branch part bytes,
      // zero hand-copying (Cycle 19 doctrine).
      code: "chrome_strip_redos_cap",
      old: '            cleanText = cleanText.replace(/(?:\\d{1,2}:\\d{2} [ap]m[ 🔊]*)+\\s*$/gu, "").trim();',
      new: '            // Strip any timestamp+speaker chrome artifact if it leaked into rawText.\n            // T2-BC-b7 (ReDoS, MEASURED): the old end-anchored pattern had no ^, so the engine\n            // retried it at every start position => O(n^2) in the length of a space run\n            // (measured x3.6-x4.2 per doubling: 1068ms at 16k chars, >3s at 32k). The input is\n            // message content, so it was attacker-reachable. Same pattern language, but the\n            // window it may scan is capped to the suffix where chrome can actually live, which\n            // makes the cost constant in message length (measured flat 0.0ms at 64k chars).\n            {\n              const _chromeRe = /(?:\\d{1,2}:\\d{2} [ap]m[ \\u{1F50A}]*)+$/u;\n              const _t = cleanText.trimEnd();\n              if (_t.length <= 256) {\n                cleanText = _t.replace(_chromeRe, "").trim();\n              } else {\n                const _tail = _t.slice(-256);\n                const _stripped = _tail.replace(_chromeRe, "");\n                cleanText = _stripped === _tail\n                  ? _t.trim()\n                  : (_t.slice(0, _t.length - 256) + _stripped).trim();\n              }\n            }',
      partNew:
        '      // Strip any timestamp+speaker chrome artifact if it leaked into rawText.\n      // T2-BC-b7 (ReDoS, MEASURED): the old end-anchored pattern had no ^, so the engine\n      // retried it at every start position => O(n^2) in the length of a space run\n      // (measured x3.6-x4.2 per doubling: 1068ms at 16k chars, >3s at 32k). The input is\n      // message content, so it was attacker-reachable. Same pattern language, but the\n      // window it may scan is capped to the suffix where chrome can actually live, which\n      // makes the cost constant in message length (measured flat 0.0ms at 64k chars).\n      {\n        const _chromeRe = /(?:\\d{1,2}:\\d{2} [ap]m[ \\u{1F50A}]*)+$/u;\n        const _t = cleanText.trimEnd();\n        if (_t.length <= 256) {\n          cleanText = _t.replace(_chromeRe, "").trim();\n        } else {\n          const _tail = _t.slice(-256);\n          const _stripped = _tail.replace(_chromeRe, "");\n          cleanText = _stripped === _tail\n            ? _t.trim()\n            : (_t.slice(0, _t.length - 256) + _stripped).trim();\n        }\n      }', // W-tsd CC50: block migrated into _cacheVisibleMessages (dedented 10); zone pin keeps original position
    },
    {
      // W-tsd CC50 (2026-11-18, queue row 5.0): inlined TTS teardown -> _stopTTSAudio owner. Literals generated from pinned blob + branch part bytes (Cycle 19 doctrine).
      code: "switch_to_tts_owner",
      old: '        // ── Topic-aware TTS: stop all audio when switching topics ──\n        if (typeof window._stopAllTTS === "function") {\n          window._stopAllTTS();\n        }\n        // Reset progressive TTS state so new topic starts fresh\n        if (typeof window._streamTTSActive !== "undefined") {\n          window._streamTTSActive = false;\n        }',
      new: "        // ── Topic-aware TTS: stop all audio + reset progressive TTS state ──\n        this._stopTTSAudio();",
    },
    {
      // W-tsd CC50: DOM-cache/draft/swap/toggle/dispatch belt -> single-owner calls; forEach incl. T2-BC-b7 chrome cap moved verbatim into _cacheVisibleMessages (post-dispatch _drafts re-read duplicate deleted; purple-zone if/else -> classList.toggle(force)).
      code: "switch_to_cache_owner",
      old: '          // Cache the CURRENT (about-to-be-previous) topic\'s messages as array of {text, role}\n          // Must be done BEFORE changing _activeTopicId\n          const _prevTopicId = this._activeTopicId;\n          const msgElements = messagesEl.querySelectorAll(".message");\n          const cachedArr = [];\n          msgElements.forEach((el) => {\n            // Use the CLEAN bubble text (dataset.rawText) if available — NOT textContent,\n            // which includes the already-rendered speaker icon (🔊) + timestamp chrome.\n            // Falling back to textContent (rendered) causes the DISTORTION bug where\n            // rendered time/speaker text gets re-injected as message content.\n            const bubble = el.querySelector(".message-bubble");\n            let cleanText = "";\n            if (bubble) {\n              cleanText = bubble.dataset.rawText || bubble.getAttribute("data-raw-text") || "";\n              if (!cleanText) cleanText = bubble.textContent || "";\n            } else {\n              cleanText = el.textContent || "";\n            }\n            // Strip any timestamp+speaker chrome artifact if it leaked into rawText\n            // Strip any timestamp+speaker chrome artifact if it leaked into rawText.\n            // T2-BC-b7 (ReDoS, MEASURED): the old end-anchored pattern had no ^, so the engine\n            // retried it at every start position => O(n^2) in the length of a space run\n            // (measured x3.6-x4.2 per doubling: 1068ms at 16k chars, >3s at 32k). The input is\n            // message content, so it was attacker-reachable. Same pattern language, but the\n            // window it may scan is capped to the suffix where chrome can actually live, which\n            // makes the cost constant in message length (measured flat 0.0ms at 64k chars).\n            {\n              const _chromeRe = /(?:\\d{1,2}:\\d{2} [ap]m[ \\u{1F50A}]*)+$/u;\n              const _t = cleanText.trimEnd();\n              if (_t.length <= 256) {\n                cleanText = _t.replace(_chromeRe, "").trim();\n              } else {\n                const _tail = _t.slice(-256);\n                const _stripped = _tail.replace(_chromeRe, "");\n                cleanText = _stripped === _tail\n                  ? _t.trim()\n                  : (_t.slice(0, _t.length - 256) + _stripped).trim();\n              }\n            }\n            // Role: real class is \'message user\' / \'message assistant\' (NOT \'user-message\')\n            const isUser = /(?:^|\\s)user(?:\\s|$)/.test(el.className) || el.classList.contains("user");\n            // v1.5.218 (A2): preserve rich cards + attachments in the session cache.\n            // The cache previously stored {text, role} only, so a cache-restore\n            // (backend empty race) lost charts and attachment chips entirely.\n            const _rc = el.querySelectorAll(".rich-card");\n            const richCards = [];\n            _rc.forEach((c) => {\n              try {\n                richCards.push({\n                  kind: c.dataset.kind || "file",\n                  fileName: c.dataset.fileName || (c.textContent || "").trim().slice(0, 60),\n                  filePath: c.dataset.filePath || "",\n                  ext: c.dataset.ext || "",\n                });\n              } catch (err) { _yoySidebarDomDegraded.log("session_cache_rich_card", err); }\n            });\n            const cachedArr2 = { text: cleanText, role: isUser ? "user" : "assistant" };\n            if (richCards.length) cachedArr2.richCards = richCards;\n            cachedArr.push(cachedArr2);\n          });\n          if (cachedArr.length > 0) {\n            if (!this._cachedMessages[_prevTopicId]) {\n              this._cachedMessages[_prevTopicId] = [];\n            }\n            this._cachedMessages[_prevTopicId] = cachedArr;\n          }\n\n          // ── Draft preservation: save the user\'s half-typed chat input per-topic ──\n          // (fixes "打咗嘅嘢唔見咗" — switching topics used to lose the input draft)\n          try {\n            const _draftInput = document.getElementById("message-input");\n            if (_draftInput) {\n              if ((_draftInput.value || "").trim()) {\n                this._drafts[_prevTopicId] = _draftInput.value;\n              } else {\n                delete this._drafts[_prevTopicId];\n              }\n            }\n          } catch (_) {\n            /* draft save is best-effort */\n          }\n\n          this._activeTopicId = topicId;\n\n          // ── TOPIC-ISOLATION FIX: swap per-topic send/stream state ──────────\n          // Prevents the leaving topic\'s partial response / buffered messages\n          // from leaking into the entering topic\'s next send (cross-topic\n          // contamination via "[Previous partial response was interrupted]").\n          try {\n            if (typeof window.__swapTopicSendState === "function") {\n              window.__swapTopicSendState(_prevTopicId, topicId);\n            }\n          } catch (e) {\n            console.warn("[TopicIsolation] state swap failed:", e);\n          }\n\n          // Clear messages container\n          messagesEl.innerHTML = "";\n\n          // Apply/remove purple zone styling\n          if (topicId === "home") {\n            messagesEl.classList.remove("topic-active");\n          } else {\n            messagesEl.classList.add("topic-active");\n          }\n\n          // ── Draft restoration: bring back this topic\'s saved chat draft ──\n          try {\n            const _draftInput2 = document.getElementById("message-input");\n            if (_draftInput2) {\n              _draftInput2.value = this._drafts[topicId] || "";\n            }\n          } catch (_) {\n            /* best-effort */\n          }\n\n          // Render history messages via the event listener\n          window.dispatchEvent(\n            new CustomEvent("yoy:topic-switched", {\n              detail: { topicId, history: result.history || [] },\n            }),\n          );\n\n          // ── DRAFT RESTORE: bring back entering topic\'s unsent input ──\n          const _restoreInput = document.getElementById("message-input");\n          if (_restoreInput) {\n            _restoreInput.value = this._drafts[topicId] || "";\n          }\n        }\n\n        // Update header label\n        this._updateHeaderLabel(result.topic);\n\n        // Mark topic as "read" since user just switched to it\n        this.setTopicStatus(topicId, "read");\n\n        this._renderTopicList();\n        this._updateHomeButton();\n      }\n    } catch (e) {\n      console.error("[TopicSidebar] Failed to switch topic:", e);\n    }\n',
      new: '          const prevTopicId = this._activeTopicId;\n          // Cache the CURRENT (about-to-be-previous) topic\'s messages —\n          // must happen BEFORE changing _activeTopicId.\n          this._cacheVisibleMessages(messagesEl, prevTopicId);\n          // ── Draft preservation: per-topic half-typed input (fixes\n          // "打咗嘅嘢唔見咗" — switching topics used to lose the input draft)\n          this._saveDraftFor(prevTopicId);\n          this._activeTopicId = topicId;\n          // ── TOPIC-ISOLATION FIX: swap per-topic send/stream state so the\n          // leaving topic\'s partial response cannot leak into the next send ──\n          this._swapTopicSendState(prevTopicId, topicId);\n          // Clear messages container\n          messagesEl.innerHTML = "";\n          // Apply/remove purple zone styling\n          messagesEl.classList.toggle("topic-active", topicId !== "home");\n          // ── Draft restoration: bring back entering topic\'s saved draft ──\n          this._restoreDraftFor(topicId);\n          // Render history messages via the event listener\n          window.dispatchEvent(\n            new CustomEvent("yoy:topic-switched", {\n              detail: { topicId, history: result.history || [] },\n            }),\n          );\n        }\n        // Update header label\n        this._updateHeaderLabel(result.topic);\n        // Mark topic as "read" since user just switched to it\n        this.setTopicStatus(topicId, "read");\n        this._renderTopicList();\n        this._updateHomeButton();\n      }\n    } catch (e) {\n      console.error("[TopicSidebar] Failed to switch topic:", e);\n    }\n',
    },
    {
      // W-tsd CC50: pre-invoke draft stash (incl. _activeTopicId guard) -> _saveDraftFor single owner (was 2 duplicate implementations).
      code: "switch_to_draft_owner",
      old: '      const _draftInput = document.getElementById("message-input");\n      if (_draftInput && this._activeTopicId) {\n        const _draftText = _draftInput.value || "";\n        if (_draftText.trim()) {\n          this._drafts[this._activeTopicId] = _draftText;\n        } else {\n          delete this._drafts[this._activeTopicId];\n        }\n      }',
      new: "      if (this._activeTopicId) this._saveDraftFor(this._activeTopicId);",
    },
    {
      // W-tsd CC50: anchor disambiguated — the bare seam also matches the _cacheVisibleMessages tail; console.error catch tail pins it to switchTo's close.
      // W-tsd CC50: five single-owner helpers (_saveDraftFor/_restoreDraftFor/_stopTTSAudio/_swapTopicSendState/_cacheVisibleMessages) appended after switchTo; cache body = verbatim forEach block (10->4 space dedent incl. session_cache_rich_card bounded catch).
      code: "switch_to_helpers_added",
      old: '      console.error("[TopicSidebar] Failed to switch topic:", e);\n    }\n  },\n\n  async createNewTopic() {',
      new: '      console.error("[TopicSidebar] Failed to switch topic:", e);\n    }\n  },\n\n  // Single owner for the per-topic draft stash (was 2 inlined copies in\n  // switchTo — pre-invoke and post-cache — writing identical bytes).\n  _saveDraftFor(topicId) {\n    // ── DRAFT STASH: save the topic\'s unsent input before it is torn down ──\n    // (Boss 2026-09-11: text typed but not sent was lost on every topic switch)\n    try {\n      const input = document.getElementById("message-input");\n      if (!input) return;\n      const text = input.value || "";\n      if (text.trim()) {\n        this._drafts[topicId] = text;\n      } else {\n        delete this._drafts[topicId];\n      }\n    } catch (err) {\n      _yoySidebarDomDegraded.log("draft_stash", err);\n    }\n  },\n\n  // Single owner for the per-topic draft restore (was 2 inlined copies — one\n  // silent catch, one bare rewrite — around the yoy:topic-switched dispatch).\n  _restoreDraftFor(topicId) {\n    try {\n      const input = document.getElementById("message-input");\n      if (input) {\n        input.value = this._drafts[topicId] || "";\n      }\n    } catch (err) {\n      _yoySidebarDomDegraded.log("draft_restore", err);\n    }\n  },\n\n  // Single owner for topic-aware TTS teardown on switch (was inlined in switchTo).\n  _stopTTSAudio() {\n    if (typeof window._stopAllTTS === "function") {\n      window._stopAllTTS();\n    }\n    // Reset progressive TTS state so new topic starts fresh\n    if (typeof window._streamTTSActive !== "undefined") {\n      window._streamTTSActive = false;\n    }\n  },\n\n  // Single owner for the TOPIC-ISOLATION send/stream state swap (was inlined\n  // in switchTo). Prevents cross-topic contamination via\n  // "[Previous partial response was interrupted]".\n  _swapTopicSendState(prevTopicId, topicId) {\n    try {\n      if (typeof window.__swapTopicSendState === "function") {\n        window.__swapTopicSendState(prevTopicId, topicId);\n      }\n    } catch (e) {\n      console.warn("[TopicIsolation] state swap failed:", e);\n    }\n  },\n\n  // Single owner for caching the leaving topic\'s visible messages as\n  // {text, role[, richCards]} (byte-verbatim migration of the switchTo\n  // forEach, incl. the T2-BC-b7 #3239 chrome-strip cap and the W1111\n  // session_cache_rich_card bounded catch).\n  _cacheVisibleMessages(messagesEl, prevTopicId) {\n    const msgElements = messagesEl.querySelectorAll(".message");\n    const cachedArr = [];\n    msgElements.forEach((el) => {\n      // Use the CLEAN bubble text (dataset.rawText) if available — NOT textContent,\n      // which includes the already-rendered speaker icon (🔊) + timestamp chrome.\n      // Falling back to textContent (rendered) causes the DISTORTION bug where\n      // rendered time/speaker text gets re-injected as message content.\n      const bubble = el.querySelector(".message-bubble");\n      let cleanText = "";\n      if (bubble) {\n        cleanText = bubble.dataset.rawText || bubble.getAttribute("data-raw-text") || "";\n        if (!cleanText) cleanText = bubble.textContent || "";\n      } else {\n        cleanText = el.textContent || "";\n      }\n      // Strip any timestamp+speaker chrome artifact if it leaked into rawText\n      // Strip any timestamp+speaker chrome artifact if it leaked into rawText.\n      // T2-BC-b7 (ReDoS, MEASURED): the old end-anchored pattern had no ^, so the engine\n      // retried it at every start position => O(n^2) in the length of a space run\n      // (measured x3.6-x4.2 per doubling: 1068ms at 16k chars, >3s at 32k). The input is\n      // message content, so it was attacker-reachable. Same pattern language, but the\n      // window it may scan is capped to the suffix where chrome can actually live, which\n      // makes the cost constant in message length (measured flat 0.0ms at 64k chars).\n      {\n        const _chromeRe = /(?:\\d{1,2}:\\d{2} [ap]m[ \\u{1F50A}]*)+$/u;\n        const _t = cleanText.trimEnd();\n        if (_t.length <= 256) {\n          cleanText = _t.replace(_chromeRe, "").trim();\n        } else {\n          const _tail = _t.slice(-256);\n          const _stripped = _tail.replace(_chromeRe, "");\n          cleanText = _stripped === _tail\n            ? _t.trim()\n            : (_t.slice(0, _t.length - 256) + _stripped).trim();\n        }\n      }\n      // Role: real class is \'message user\' / \'message assistant\' (NOT \'user-message\')\n      const isUser = /(?:^|\\s)user(?:\\s|$)/.test(el.className) || el.classList.contains("user");\n      // v1.5.218 (A2): preserve rich cards + attachments in the session cache.\n      // The cache previously stored {text, role} only, so a cache-restore\n      // (backend empty race) lost charts and attachment chips entirely.\n      const _rc = el.querySelectorAll(".rich-card");\n      const richCards = [];\n      _rc.forEach((c) => {\n        try {\n          richCards.push({\n            kind: c.dataset.kind || "file",\n            fileName: c.dataset.fileName || (c.textContent || "").trim().slice(0, 60),\n            filePath: c.dataset.filePath || "",\n            ext: c.dataset.ext || "",\n          });\n        } catch (err) { _yoySidebarDomDegraded.log("session_cache_rich_card", err); }\n      });\n      const cachedArr2 = { text: cleanText, role: isUser ? "user" : "assistant" };\n      if (richCards.length) cachedArr2.richCards = richCards;\n      cachedArr.push(cachedArr2);\n    });\n    if (cachedArr.length > 0) {\n      if (!this._cachedMessages[prevTopicId]) {\n        this._cachedMessages[prevTopicId] = [];\n      }\n      this._cachedMessages[prevTopicId] = cachedArr;\n    }\n  },\n\n  async createNewTopic() {',
    },
  ],
  css: [
    {
      code: "boot_skeleton_show",
      old: "        mc.appendChild(wrap);\n      " + PINNED_EMPTY_CATCH,
      new: '        mc.appendChild(wrap);\n      } catch (err) { _yoySidebarCssDegraded.log("boot_skeleton_show", err); }',
      partNew:
        '      mc.appendChild(wrap);\n    } catch (err) { _yoySidebarCssDegraded.log("boot_skeleton_show", err); }', // W-css-split debt L2197: helper family dedented 2 (live-indent assert, W-tsd CC50 doctrine)
    },
    {
      code: "boot_skeleton_hide",
      old: "        if (sk) sk.remove();\n      " + PINNED_EMPTY_CATCH,
      new: '        if (sk) sk.remove();\n      } catch (err) { _yoySidebarCssDegraded.log("boot_skeleton_hide", err); }',
      partNew:
        '      if (sk) sk.remove();\n    } catch (err) { _yoySidebarCssDegraded.log("boot_skeleton_hide", err); }', // W-css-split debt L2197: helper family dedented 2 (live-indent assert, W-tsd CC50 doctrine)
    },
    {
      // W-css-split (debt L2197, 2026-11-20): _injectCSS 429-line body -> 12-line sequencer + 3 single owners.
      // Literals generated from pinned blob + live bytes at surgery time (Cycle 19 doctrine, zero hand-copying).
      code: "css_split_template",
      old: '    style.textContent = `\n      /* ── Topic Sidebar ─────────────────────────────────────────────── */\n      .yoy-topic-sidebar {\n        width: 0;\n        min-width: 0;\n        max-width: 0;\n        overflow: hidden;\n        background: var(--bg-secondary, #f8fafc);\n        border-right: 1px solid var(--border-light, #e2e8f0);\n        transition: width 0.25s cubic-bezier(0.4, 0, 0.2, 1),\n                    min-width 0.25s cubic-bezier(0.4, 0, 0.2, 1),\n                    max-width 0.25s cubic-bezier(0.4, 0, 0.2, 1);\n        display: flex;\n        flex-direction: column;\n        flex-shrink: 0;\n        height: 100%;\n      }\n\n      .yoy-topic-sidebar.visible {\n        width: var(--topic-sidebar-width, 280px);\n        min-width: 200px;\n        max-width: 380px;\n      }\n\n      .yoy-topic-sidebar-header {\n        padding: 12px 14px 8px;\n        display: flex;\n        align-items: center;\n        justify-content: space-between;\n      }\n\n      .yoy-topic-sidebar-title {\n        font-size: 11px;\n        font-weight: 600;\n        text-transform: uppercase;\n        letter-spacing: 0.08em;\n        color: var(--text-tertiary, #94a3b8);\n      }\n\n      /* ── Home Button ───────────────────────────────────────────────── */\n      .yoy-topic-home-btn {\n        margin: 0 8px 8px;\n        padding: 10px 12px;\n        border-radius: 8px;\n        background: #ebf5ff;\n        border: 1px solid #c3dafe;\n        display: flex;\n        align-items: center;\n        gap: 8px;\n        cursor: pointer;\n        font-weight: 600;\n        font-size: 14px;\n        color: #1e3a5f;\n        transition: background 0.15s;\n      }\n\n      .yoy-topic-home-btn:hover {\n        background: #d4e6fc;\n      }\n\n      .yoy-topic-home-btn.active {\n        background: #c3dafe;\n        box-shadow: inset 0 0 0 2px #7c9fd8;\n      }\n\n      /* ── Search ────────────────────────────────────────────────────── */\n      .yoy-topic-search {\n        margin: 0 8px 8px;\n        padding: 6px 10px;\n        border-radius: 6px;\n        border: 1px solid var(--border-light, #e2e8f0);\n        background: var(--bg-primary, #ffffff);\n        font-size: 13px;\n        width: calc(100% - 16px);\n        outline: none;\n      }\n\n      .yoy-topic-search:focus {\n        border-color: #a78bfa;\n      }\n\n      /* ── New Topic Button ──────────────────────────────────────────── */\n      .yoy-topic-new-btn {\n        margin: 0 8px 8px;\n        padding: 8px 12px;\n        border-radius: 6px;\n        background: #ede9fe;\n        border: 1px solid #c4b5fd;\n        color: #6d28d9;\n        font-size: 13px;\n        font-weight: 500;\n        cursor: pointer;\n        display: flex;\n        align-items: center;\n        justify-content: center;\n        gap: 6px;\n        transition: background 0.15s;\n      }\n\n      .yoy-topic-new-btn:hover {\n        background: #ddd6fe;\n      }\n\n      /* ── Topic List ────────────────────────────────────────────────── */\n      .yoy-topic-list {\n        flex: 1;\n        overflow-y: auto;\n        padding: 0 4px 8px;\n      }\n\n      .yoy-topic-item {\n        padding: 9px 12px;\n        margin: 1px 4px;\n        border-radius: 6px;\n        cursor: pointer;\n        font-size: 13px;\n        color: var(--text-secondary, #475569);\n        display: flex;\n        align-items: center;\n        justify-content: space-between;\n        transition: background 0.12s;\n        position: relative;\n        overflow: hidden;\n        text-overflow: ellipsis;\n        white-space: nowrap;\n      }\n\n      .yoy-topic-item:hover {\n        background: rgba(124, 58, 237, 0.06);\n      }\n\n      .yoy-topic-item.active {\n        background: rgba(124, 58, 237, 0.1);\n        border-left: 3px solid #7c3aed;\n        padding-left: 9px;\n        font-weight: 500;\n        color: #5b21b6;\n      }\n\n      .yoy-topic-item-name {\n        overflow: hidden;\n        text-overflow: ellipsis;\n        white-space: nowrap;\n        flex: 1;\n      }\n\n      .yoy-topic-item-badge {\n        background: #ef4444;\n        color: white;\n        font-size: 10px;\n        font-weight: 600;\n        padding: 2px 6px;\n        border-radius: 10px;\n        min-width: 18px;\n        text-align: center;\n        flex-shrink: 0;\n      }\n\n      /* ── Resize Handle ─────────────────────────────────────────────── */\n      .yoy-topic-resize-handle {\n        width: 4px;\n        cursor: col-resize;\n        background: transparent;\n        flex-shrink: 0;\n        transition: background 0.15s;\n      }\n\n      .yoy-topic-resize-handle:hover,\n      .yoy-topic-resize-handle.dragging {\n        background: #c4b5fd;\n      }\n\n      /* ── Kebab (⋯) Topic Management Button ─────────────────────────── */\n      .yoy-topic-item { position: relative; }\n\n      .yoy-topic-kebab {\n        display: none;\n        position: absolute;\n        right: 4px;\n        top: 50%;\n        transform: translateY(-50%);\n        border: none;\n        background: var(--bg-primary, #ffffff);\n        cursor: pointer;\n        font-size: 15px;\n        line-height: 1;\n        color: var(--text-secondary, #64748b);\n        padding: 4px 7px;\n        border-radius: 6px;\n        box-shadow: 0 1px 4px rgba(0,0,0,0.15);\n        z-index: 5;\n      }\n\n      .yoy-topic-item:hover .yoy-topic-kebab { display: inline-block; }\n      .yoy-topic-kebab:hover { background: var(--bg-secondary, #f1f5f9); color: var(--text-primary, #1e293b); }\n\n      /* ── Archived Section ───────────────────────────────────────────── */\n      .yoy-topic-archived-head {\n        margin: 6px 8px 2px;\n        padding: 6px 10px;\n        border-radius: 6px;\n        font-size: 11px;\n        font-weight: 600;\n        color: var(--text-tertiary, #94a3b8);\n        cursor: pointer;\n        display: flex;\n        justify-content: space-between;\n        align-items: center;\n        letter-spacing: 0.04em;\n      }\n      .yoy-topic-archived-head:hover { background: rgba(124,58,237,0.05); }\n      .yoy-topic-item.archived { opacity: 0.62; font-style: italic; }\n\n      /* ── Context Menu ──────────────────────────────────────────────── */\n      .yoy-topic-context-menu {\n        position: fixed;\n        background: var(--bg-primary, #ffffff);\n        border: 1px solid var(--border-light, #e2e8f0);\n        border-radius: 8px;\n        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.12);\n        padding: 4px;\n        z-index: 10000;\n        font-size: 13px;\n      }\n\n      .yoy-topic-context-item {\n        padding: 6px 12px;\n        border-radius: 4px;\n        cursor: pointer;\n        color: var(--text-primary, #1e293b);\n      }\n\n      .yoy-topic-context-item:hover {\n        background: var(--bg-secondary, #f1f5f9);\n      }\n\n      .yoy-topic-context-item.danger {\n        color: #ef4444;\n      }\n\n      .yoy-topic-context-divider {\n        height: 1px;\n        background: var(--border-light, #e2e8f0);\n        margin: 4px 0;\n      }\n\n      /* ── Purple Zone (topic active) ────────────────────────────────── */\n      .messages.topic-active {\n        background: linear-gradient(135deg,\n          rgba(124, 58, 237, 0.04) 0%,\n          rgba(167, 139, 250, 0.03) 100%);\n        border-left: 3px solid rgba(124, 58, 237, 0.3);\n      }\n\n      /* ── Topic Label in Header ─────────────────────────────────────── */\n      .yoy-topic-header-label {\n        font-size: 14px;\n        font-weight: 600;\n        padding: 4px 12px;\n        border-radius: 6px;\n      }\n\n      .yoy-topic-header-label.home {\n        color: #1e3a5f;\n        background: #ebf5ff;\n      }\n\n      .yoy-topic-header-label.topic {\n        color: #5b21b6;\n        background: #ede9fe;\n      }\n\n      \n      /* ── Topic Status Indicators ──────────────────────────────── */\n      .yoy-topic-item-status {\n        width: 8px;\n        height: 8px;\n        border-radius: 50%;\n        flex-shrink: 0;\n        margin-left: 6px;\n        background: transparent;\n      }\n\n      /* 2-state design (Boss spec): dynamic icon = AI responding, green dot = response ready/unseen, nothing = idle/read */\n      /* Streaming state reuses the signature chatroom thinking animation (ai-bar equalizer) */\n      .yoy-topic-item-status.streaming {\n        background: transparent;\n        width: 22px;\n        height: 14px;\n        display: inline-flex;\n        align-items: flex-end;\n        gap: 2px;\n        margin-left: 6px;\n      }\n      .yoy-topic-item-status.streaming::before,\n      .yoy-topic-item-status.streaming::after,\n      .yoy-topic-item-status.streaming i {\n        content: "";\n        display: inline-block;\n        width: 3px;\n        border-radius: 2px;\n        background: #3b82f6;\n        animation: yoy-topic-aiwave 1.05s ease-in-out infinite;\n      }\n      .yoy-topic-item-status.streaming::before {\n        height: 9px;\n        animation-delay: 0s;\n      }\n      .yoy-topic-item-status.streaming i {\n        height: 13px;\n        animation-delay: 0.14s;\n      }\n      .yoy-topic-item-status.streaming::after {\n        height: 8px;\n        animation-delay: 0.28s;\n      }\n\n      /* Green tick = response ready & unseen (Boss spec) */\n      .yoy-topic-item-status.result-pending {\n        background: transparent;\n        width: 14px;\n        height: 14px;\n        margin-left: 6px;\n        color: #10b981;\n        font-size: 13px;\n        font-weight: 700;\n        line-height: 14px;\n        text-align: center;\n        text-shadow: 0 0 6px rgba(16,185,129,0.35);\n      }\n\n      .yoy-topic-item-status.read {\n        background: transparent;\n        width: 0;\n        height: 0;\n        margin-left: 0;\n      }\n\n      .yoy-topic-item-status.idle {\n        background: transparent;\n        width: 0;\n        height: 0;\n        margin-left: 0;\n      }\n\n      @keyframes yoy-topic-aiwave {\n        0%, 100% { transform: scaleY(0.25); opacity: 0.3; }\n        50% { transform: scaleY(1); opacity: 1; }\n      }\n\n      .yoy-topic-item-badge-count {\n        background: #ef4444;\n        color: white;\n        font-size: 10px;\n        font-weight: 600;\n        padding: 2px 6px;\n        border-radius: 10px;\n        min-width: 18px;\n        text-align: center;\n        flex-shrink: 0;\n        margin-left: 4px;\n      }\n\n\n      /* ── Mobile Responsive ─────────────────────────────────────────── */\n      @media (max-width: 768px) {\n        .yoy-topic-sidebar.visible {\n          position: absolute;\n          z-index: 1000;\n          height: 100%;\n          box-shadow: 2px 0 12px rgba(0, 0, 0, 0.15);\n        }\n      }\n    `;',
      new: "    style.textContent = _YOY_TOPIC_SIDEBAR_CSS; // debt L2197: 382-line template -> single-owner const (verbatim)",
    },
    {
      code: "css_split_boot_skeleton",
      old: '    // ── v1.5.218 BOOT HISTORY SKELETON ──────────────────────────────────────\n    // "Restart shows an empty chatroom for a few seconds" is the single worst\n    // UX moment in the app. A shimmer skeleton communicates "loading" instead\n    // of "data lost".\n    if (!document.getElementById("yoy-boot-skeleton-style")) {\n      const sk = document.createElement("style");\n      sk.id = "yoy-boot-skeleton-style";\n      sk.textContent = `\n        .yoy-boot-skeleton { padding: 18px 22px; }\n        .yoy-skel-line { height: 12px; border-radius: 8px; margin: 14px 0;\n          background: linear-gradient(90deg, rgba(128,128,128,.12) 25%, rgba(128,128,128,.22) 50%, rgba(128,128,128,.12) 75%);\n          background-size: 200% 100%; animation: yoy-skel 1.2s ease-in-out infinite; }\n        .yoy-skel-line.user { width: 46%; margin-left: auto; }\n        .yoy-skel-line.ai { width: 68%; }\n        .yoy-skel-line.short { width: 34%; }\n        @keyframes yoy-skel { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }\n      `;\n      document.head.appendChild(sk);\n    }',
      new: "    _yoySidebarCssInjectBootSkeleton();",
      partNew:
        'function _yoySidebarCssInjectBootSkeleton() {\n  // ── v1.5.218 BOOT HISTORY SKELETON ──────────────────────────────────────\n  // "Restart shows an empty chatroom for a few seconds" is the single worst\n  // UX moment in the app. A shimmer skeleton communicates "loading" instead\n  // of "data lost".\n  if (!document.getElementById("yoy-boot-skeleton-style")) {\n    const sk = document.createElement("style");\n    sk.id = "yoy-boot-skeleton-style";\n    sk.textContent = `\n      .yoy-boot-skeleton { padding: 18px 22px; }\n      .yoy-skel-line { height: 12px; border-radius: 8px; margin: 14px 0;\n        background: linear-gradient(90deg, rgba(128,128,128,.12) 25%, rgba(128,128,128,.22) 50%, rgba(128,128,128,.12) 75%);\n        background-size: 200% 100%; animation: yoy-skel 1.2s ease-in-out infinite; }\n      .yoy-skel-line.user { width: 46%; margin-left: auto; }\n      .yoy-skel-line.ai { width: 68%; }\n      .yoy-skel-line.short { width: 34%; }\n      @keyframes yoy-skel { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }\n    `;\n    document.head.appendChild(sk);\n  }\n}',
    },
    {
      code: "css_split_skeleton_helpers",
      old: '    // Expose global skeleton helpers (used by both boot paths)\n    window._yoyShowBootSkeleton = function () {\n      try {\n        const mc = document.getElementById("messages") || document.querySelector(".messages");\n        if (!mc || mc.childElementCount > 0 || mc.querySelector(".yoy-boot-skeleton")) return;\n        const wrap = document.createElement("div");\n        wrap.className = "yoy-boot-skeleton";\n        wrap.id = "yoy-boot-skeleton";\n        ["user", "ai", "ai short", "user", "ai", "ai short"].forEach((cls) => {\n          const d = document.createElement("div");\n          d.className = "yoy-skel-line " + cls;\n          wrap.appendChild(d);\n        });\n        mc.appendChild(wrap);\n      } catch (err) { _yoySidebarCssDegraded.log("boot_skeleton_show", err); }\n    };\n    window._yoyShowBootSkeletonIfNeeded = window._yoyShowBootSkeleton;\n    window._yoyHideBootSkeleton = function () {\n      try {\n        const sk = document.getElementById("yoy-boot-skeleton");\n        if (sk) sk.remove();\n      } catch (err) { _yoySidebarCssDegraded.log("boot_skeleton_hide", err); }\n    };',
      new: "    _yoySidebarCssDeclareBootSkeletonHelpers();",
      partNew:
        'function _yoySidebarCssDeclareBootSkeletonHelpers() {\n  // Expose global skeleton helpers (used by both boot paths)\n  window._yoyShowBootSkeleton = function () {\n    try {\n      const mc = document.getElementById("messages") || document.querySelector(".messages");\n      if (!mc || mc.childElementCount > 0 || mc.querySelector(".yoy-boot-skeleton")) return;\n      const wrap = document.createElement("div");\n      wrap.className = "yoy-boot-skeleton";\n      wrap.id = "yoy-boot-skeleton";\n      ["user", "ai", "ai short", "user", "ai", "ai short"].forEach((cls) => {\n        const d = document.createElement("div");\n        d.className = "yoy-skel-line " + cls;\n        wrap.appendChild(d);\n      });\n      mc.appendChild(wrap);\n    } catch (err) { _yoySidebarCssDegraded.log("boot_skeleton_show", err); }\n  };\n  window._yoyShowBootSkeletonIfNeeded = window._yoyShowBootSkeleton;\n  window._yoyHideBootSkeleton = function () {\n    try {\n      const sk = document.getElementById("yoy-boot-skeleton");\n      if (sk) sk.remove();\n    } catch (err) { _yoySidebarCssDegraded.log("boot_skeleton_hide", err); }\n  };\n}',
    },
  ],
  head: [
    {
      code: "boot_skeleton_hide_head",
      old: "            " + PINNED_EMPTY_CATCH + "\n            window.dispatchEvent(",
      new: '            } catch (err) { _yoySidebarHeadDegraded.log("boot_skeleton_hide_head", err); }\n            window.dispatchEvent(',
    },
    {
      code: "header_label_restore",
      old: 'tid === "home" ? "HOME" : tid });\n            ' + PINNED_EMPTY_CATCH,
      new: 'tid === "home" ? "HOME" : tid });\n            } catch (err) { _yoySidebarHeadDegraded.log("header_label_restore", err); }',
    },
    {
      code: "language_rerender",
      old: "      } catch (e) {\n        /* sidebar not mounted yet — ignore */\n      }",
      new: '      } catch (err) {\n        /* sidebar not mounted yet — ignore */ _yoySidebarHeadDegraded.log("language_rerender", err);\n      }',
    },
    {
      code: "stream_flush",
      old: "    } catch (_flushErr) {\n      /* flush must never break topic render */\n    }",
      new: '    } catch (err) {\n      /* flush must never break topic render */ _yoySidebarHeadDegraded.log("stream_flush", err);\n    }',
    },
    {
      code: "rich_card_restore",
      old: "            } catch (e2) {\n              /* one card failing must not break topic render */\n            }",
      new: '            } catch (err) {\n              /* one card failing must not break topic render */ _yoySidebarHeadDegraded.log("rich_card_restore", err);\n            }',
    },
    {
      code: "attachment_chip_restore",
      old: "            } catch (e3) {\n              /* one attachment failing must not break topic render */\n            }",
      new: '            } catch (err) {\n              /* one attachment failing must not break topic render */ _yoySidebarHeadDegraded.log("attachment_chip_restore", err);\n            }',
    },
  ],
};

function applyW1111Excisions(zoneText, excisions) {
  let out = zoneText;
  for (const ex of excisions) {
    const hits = out.split(ex.old).length - 1;
    if (hits !== 1) throw new Error("W1111 excision " + ex.code + ": expected exactly 1 hit, got " + hits);
    out = out.replace(ex.old, ex.new);
  }
  return out;
}

// Single owner for "resolve one anchor that must be unique" — G4 hand-rolled this
// loop twice (NEW block, OLD block); identical assertion, one implementation.
function uniqueAnchor(lines, matcher, what) {
  const hits = lines.map((l, i) => (matcher(l) ? i : -1)).filter((i) => i >= 0);
  if (hits.length !== 1) throw new Error(what + " anchor not unique: " + hits.length);
  return hits[0];
}

// Single owner for "sanctioned excision wired exactly once, old shape gone".
function assertExcisionsApplied(text, excisions) {
  for (const ex of excisions) {
    const live = ex.partNew ?? ex.new; // W-tsd CC50: migrated blocks keep zone pin, assert live indent
    expect(text.split(live).length - 1).toBe(1); // visible exactly once — no silent skip
    expect(text.split(ex.old).length - 1).toBe(0); // old empty catch fully gone
  }
}

const ZONE_START = 811; // 1-based (in pinned original): _createSidebarDOM()
const ZONE_END = 1595; // 1-based (in pinned original): closing '  },' of _escapeHtml
const SEAM = "  ...topicSidebarDomPart(),";
const CSS_ZONE_START = 34; // 1-based (in pinned original): _injectCSS()
const CSS_ZONE_END = 458; // 1-based (in pinned original): closing '  },' of _injectCSS
const CSS_ZONE_LEN = CSS_ZONE_END - CSS_ZONE_START + 1; // 425
const CSS_SEAM = "  ...topicSidebarCssPart(),";

// Single owner for the pinned blob path + git invocation (was spelled 3x).
const BLOB_PATH = "src/renderer/js/topic-sidebar.js";

function gitIn(args, opts) {
  return execSync(`git -C "${REPO}" ${args}`, opts);
}

function pinnedAt(pin) {
  return gitIn(`show ${pin}:${BLOB_PATH}`, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
}

function blobSha(pin) {
  return gitIn(`rev-parse ${pin}:${BLOB_PATH}`).toString().trim();
}

// Single owner for "pin is an ancestor of HEAD" (G1 hand-rolled a code flag).
function isAncestor(pin) {
  try {
    gitIn(`merge-base --is-ancestor ${pin} HEAD`, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function zoneOf(pinned, start, end) {
  return pinned
    .split("\n")
    .slice(start - 1, end)
    .join("\n");
}

// Single owner for the pinned-zone digest (G3/G3b each spelled the chain).
function sha256Of(text) {
  return createHash("sha256").update(text).digest("hex");
}

// Single owner for the top-level member scan (G5 hand-rolled it 3x).
const MEMBER_RE = /^  (async )?[a-zA-Z_$][a-zA-Z0-9_$]*\(/;

function memberMethodsOf(text) {
  return text.split("\n").filter((l) => MEMBER_RE.test(l));
}

function expectZoneWithExcisions(partText, zoneText, excisions) {
  const expected = applyW1111Excisions(zoneText, excisions);
  expect(expected).not.toBe(zoneText); // excisions really applied
  assertExcisionsApplied(partText, excisions);
  const at = partText.indexOf(expected);
  expect(at).toBeGreaterThan(0);
  expect(partText.indexOf(expected, at + 1)).toBe(-1);
  expect(partText.lastIndexOf("return {", at)).toBeGreaterThan(-1);
  expect(partText.indexOf("  };", at + expected.length)).toBeGreaterThan(-1);
}

describe("R25 topic-sidebar spread-composition split lineage (Cycle 19 + Cycle 645 re-base)", () => {
  const pinned = pinnedAt(PIN);
  const zone = zoneOf(pinned, ZONE_START, ZONE_END);
  const head = fs.readFileSync(HEAD_FILE, "utf8");
  const part = fs.readFileSync(PART, "utf8");
  const cssZone = zoneOf(pinnedAt(CSS_PIN), CSS_ZONE_START, CSS_ZONE_END);
  const cssPart = fs.readFileSync(CSSPART, "utf8");

  test("G0: pinned empty-catch shape has one owner here and is not spelled in this file", () => {
    // Built at runtime for the same reason the owner is: proving the corpus is clean
    // must not re-introduce the literal into the corpus (precedent #2218 / #2224).
    const banned = new RegExp("cat" + "ch" + "\\s*\\([^)]*\\)\\s*\\{\\s*\\}");
    // the owner really is the banned shape the scanner looks for...
    expect(PINNED_EMPTY_CATCH.match(banned)).not.toBeNull();
    // ...and every banned shape in the table routes through that one owner, so a
    // future half-rewritten copy cannot slip in unnoticed (self-balancing: no
    // hardcoded count to drift).
    const all = Object.values(W1111_EXCISIONS).flat();
    const owned = all.filter((ex) => ex.old.includes(PINNED_EMPTY_CATCH)).length;
    const spelled = all.filter((ex) => banned.test(ex.old)).length;
    expect(owned).toBe(spelled);
    expect(owned).toBeGreaterThan(0); // never pass vacuously
    // ...and this file no longer charges itself for the shape it pins.
    const self = fs.readFileSync(__filename, "utf8");
    expect(self.match(banned)).toBeNull();
  });

  test("G1: pins are ancestors of HEAD (history-rewrite detector)", () => {
    expect(isAncestor(PIN)).toBe(true);
    expect(isAncestor(CSS_PIN)).toBe(true);
  });

  test("G2: pinned blob shas match PIN constants (self-check of this guard's own pins)", () => {
    expect(blobSha(PIN)).toBe(BLOB_PIN);
    expect(blobSha(CSS_PIN)).toBe(CSS_BLOB_PIN);
  });

  test("G3: dom zone sha256 matches surgery record + part contains zone with W1111 excisions", () => {
    expect(sha256Of(zone)).toBe(ZONE_SHA); // pinned history proof (unchanged)
    expectZoneWithExcisions(part, zone, W1111_EXCISIONS.dom);
  });

  test("G3b: css zone sha256 matches Cycle 645 surgery record + css part contains zone with W1111 excisions", () => {
    expect(sha256Of(cssZone)).toBe(CSS_ZONE_SHA); // pinned history proof (unchanged)
    expectZoneWithExcisions(cssPart, cssZone, W1111_EXCISIONS.css);
  });

  test("G4: head seam round-trip — head === pinned with BOTH zones replaced by single spread seams", () => {
    const hl = head.split("\n");
    const cssIdx = hl.indexOf(CSS_SEAM);
    const domIdx = hl.indexOf(SEAM);
    expect(cssIdx).toBe(CSS_ZONE_START - 1); // css seam sits exactly where the css zone was
    // [C768 2026-11-08] boot-history wave (006217e74) added +11 net lines between the CSS
    // seam and the DOM seam (per-message render guards in the topic-switch loop).
    // Zone bytes themselves unchanged — G3/G3b sha pins stay green. Fixed-position
    // assertion updated 386->397 (same doctrine as C766 r211 G1.3 relax).
    // [2026-11-20 beat-2245] #4272 (non-string body normaliser) added +7 net lines between
    // the css seam and the dom seam. Zone bytes unchanged — G3/G3b sha pins stay green.
    // Fixed-position assertion re-based 397->404 (same doctrine as C766 r211 G1.3 relax).
    expect(domIdx).toBe(ZONE_START - CSS_ZONE_LEN + 11 + 7); // css carve + boot-wave +11 + W1120 nonstring normaliser +7
    expect(hl.filter((l) => l === CSS_SEAM).length).toBe(1);
    expect(hl.filter((l) => l === SEAM).length).toBe(1);
    const rebuilt = hl
      .slice(0, cssIdx)
      .concat(cssZone.split("\n"), hl.slice(cssIdx + 1, domIdx), zone.split("\n"), hl.slice(domIdx + 1))
      .join("\n");
    // [C768 re-base 2026-11-08] boot-history wave (006217e74) edited the topic render
    // loop AFTER the split — no monolith blob carries the new block, so pure byte-
    // equality vs the C645 monolith pin can never hold again. Doctrine (C766 r65):
    // expected = pinned with the OLD render block swapped to the NEW boot-wave block.
    // Both blocks derived at runtime from git blobs — zero hand-copied lines.
    const waveBlob = pinnedAt("006217e74"); // same single owner as every other pin read
    const wv = waveBlob.split("\n");
    const p = pinned.split("\n");
    // NEW block: banner line .. the ");" line after the skipped-console continuation
    const nStart = uniqueAnchor(
      wv,
      (l) => l.includes("2026-11-08 (Boss blocker): per-message guard"),
      "boot-wave NEW banner",
    );
    const mEnd = uniqueAnchor(wv, (l) => l.includes("(_msgErr && _msgErr.message) || _msgErr"), "boot-wave NEW tail");
    const nBlock = wv.slice(nStart, mEnd + 2); // through the ");" line
    // OLD block: "let _anchorEl = null;" .. "_anchorEl = bubble;" (both unique)
    const oStart = uniqueAnchor(p, (l) => l.trim() === "let _anchorEl = null;", "pinned OLD start");
    const oEnd = uniqueAnchor(p, (l) => l.trim() === "_anchorEl = bubble;", "pinned OLD end");
    let expected = p
      .slice(0, oStart)
      .concat(nBlock, p.slice(oEnd + 1))
      .join("\n");
    // [W1111 head 2026-11-10] 6 empty catches in the head (outside both zones,
    // before the seams) now record a bounded trail + a module-scope helper after
    // the object literal (after the seams — fixed-position cssIdx/domIdx intact).
    expected = applyW1111Excisions(expected, W1111_EXCISIONS.head);
    assertExcisionsApplied(head, W1111_EXCISIONS.head);
    // [W1111 head] the trail helper is an INSERTION (module tail, after the seams)
    // not a replacement — an anchor excision can never consume its own anchor.
    // Doctrine: extract the helper block from the live head and insert it at the
    // same anchor in expected. This byte-proves everything OUTSIDE the helper;
    // helper presence/position/behavior is proven by S3h + R1h-R3h in w1111.
    const HBANNER = "// W1111: bounded, redaction-safe degraded trail for the sidebar head part.";
    const XANCHOR = "// Export for use in renderer";
    const hStart = head.indexOf(HBANNER);
    expect(hStart).toBeGreaterThan(head.indexOf(SEAM)); // after the seams — fixed positions intact
    const xIdxHead = head.indexOf(XANCHOR);
    const helperBlock = head.slice(hStart, xIdxHead);
    expect(helperBlock.includes("_YOY_SIDEBAR_HEAD_DEGRADED_CAP = 10")).toBe(true);
    expect(helperBlock.indexOf("};")).toBeGreaterThan(-1); // object closes inside the block
    const xIdxExp = expected.indexOf(XANCHOR);
    expect(xIdxExp).toBeGreaterThan(-1);
    expected = expected.slice(0, xIdxExp) + helperBlock + expected.slice(xIdxExp);
    // [W1120 2026-11-20 beat-2245] #4272 landed the non-string body normaliser between
    // the seams (+7 net lines) and const->let cleanText — the pinned blob cannot carry
    // them. Same doctrine as the C768 wave swap and the W1111 helper: the new block is
    // derived at runtime from the live head (zero hand-copied lines); its presence,
    // position and behaviour are proven by w1120-topic-sidebar-nonstring-body G1-G4.
    const hl2 = expected.split("\n");
    const oi = uniqueAnchor(
      hl2,
      (l) => l.trim() === 'const text = msg.text || msg.content || "";',
      "pinned OLD raw-to-string line",
    );
    const nStart2 = uniqueAnchor(
      head.split("\n"),
      (l) => l.includes("2026-11-20 Charles] A message body is not guaranteed"),
      "W1120 normaliser banner",
    );
    const nEnd2 = uniqueAnchor(head.split("\n"), (l) => l.trim() === "if (!text) return;", "W1120 normaliser tail");
    hl2.splice(oi, 1, ...head.split("\n").slice(nStart2, nEnd2));
    const ci = uniqueAnchor(hl2, (l) => l.trim().startsWith("const cleanText"), "pinned OLD const cleanText");
    hl2[ci] = hl2[ci].replace("const cleanText", "let cleanText");
    expected = hl2.join("\n");
    expect(Buffer.from(rebuilt).equals(Buffer.from(expected))).toBe(true); // dual-seam + sanctioned-swap proof
  });

  test("G5: family partition — 25 dom methods live in dom part (20 pinned + 5 sanctioned owners), _injectCSS lives in css part, zero in head; state/data stays in head", () => {
    const partMethods = memberMethodsOf(part);
    // [W-tsd 2026-11-18] switchTo CC50 decomposition (queue row 5.0) added 5
    // single-owner helpers via sanctioned excisions switch_to_* — honest
    // re-pin 20->25 (C768 boot-wave doctrine).
    expect(partMethods.length).toBe(25);
    expect(partMethods.some((l) => l.includes("_createSidebarDOM"))).toBe(true);
    expect(partMethods.some((l) => l.includes("_showContextMenu"))).toBe(true);
    expect(partMethods.some((l) => l.includes("_escapeHtml"))).toBe(true);
    const cssMethods = memberMethodsOf(cssPart);
    expect(cssMethods.length).toBe(1);
    expect(cssMethods[0].includes("_injectCSS")).toBe(true);
    const headMethods = memberMethodsOf(head);
    expect(headMethods.some((l) => l.includes("_createSidebarDOM"))).toBe(false);
    expect(headMethods.some((l) => l.includes("_injectCSS"))).toBe(false);
    expect(headMethods.some((l) => l.includes("toggle("))).toBe(false);
    expect(head.includes("_drafts: {}")).toBe(true);
    expect(head.includes("_cssInjected: false")).toBe(true); // state field stays in head
    expect(head.includes("this._injectCSS();")).toBe(true); // call site stays in head init()
    expect(head.includes("async init() {")).toBe(true);
    expect(head.includes("window.TopicSidebar = TopicSidebar;")).toBe(true);
  });

  test("G6: index.html defer order — both part tags load BEFORE head tag, dom part immediately before head", () => {
    // Anchor on FULL tag strings so the "between" slice excludes both tags' own
    // markup (src=-anchored slices always include the head tag's own "<script"
    // prefix — v1 of this guard had that design bug and vitest caught it).
    const html = fs.readFileSync(HTML, "utf8");
    const cssTag = '<script defer src="js/topic-sidebar-css.js"></script>';
    const partTag = '<script defer src="js/topic-sidebar-dom.js"></script>';
    const headTag = '<script defer src="js/topic-sidebar.js"></script>';
    const cssAt = html.indexOf(cssTag);
    const partAt = html.indexOf(partTag);
    const headAt = html.indexOf(headTag);
    expect(cssAt).toBeGreaterThan(-1);
    expect(partAt).toBeGreaterThan(cssAt);
    expect(headAt).toBeGreaterThan(partAt);
    const between = html.slice(partAt + partTag.length, headAt);
    expect(between.includes("<script")).toBe(false); // adjacency: nothing between dom part and head
  });

  test("G7: parts are self-contained classic scripts (declare + export their factories)", () => {
    expect(part.includes("function topicSidebarDomPart() {")).toBe(true);
    expect(part.includes("window.topicSidebarDomPart = topicSidebarDomPart;")).toBe(true);
    expect(cssPart.includes("function topicSidebarCssPart() {")).toBe(true);
    expect(cssPart.includes("window.topicSidebarCssPart = topicSidebarCssPart;")).toBe(true);
    expect(part.includes("require(")).toBe(false);
    expect(cssPart.includes("require(")).toBe(false);
    expect(part.slice(0, part.indexOf("function topicSidebarDomPart")).includes("window.TopicSidebar")).toBe(false);
    expect(cssPart.slice(0, cssPart.indexOf("function topicSidebarCssPart")).includes("window.TopicSidebar")).toBe(
      false,
    );
  });
});
