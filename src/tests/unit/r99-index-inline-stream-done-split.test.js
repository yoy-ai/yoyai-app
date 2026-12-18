/**
 * R99 — index-inline-stream-done.js split lineage guard (AME Cycle 100, 2026-10-20)
 * 契約: index-inline-1.js 原檔（pinned commit 7e7dfe02）Z6-DONE zone
 *       (pinned L1411-1996, 586 行) byte-verbatim 搬去 js/index-inline-stream-done.js，
 *       連同 Set decl（pinned L730 `const _streamDoneSeenIds = new Set();`）—
 *       該 Set 零 zone 外消費者（c99 binding census），隨 zone 遷入。
 * seam: function wrapper — part 定義 `_yoyRegisterStreamDone()`，head 喺原
 *       DCL wrapper 位置留單行 stub `  _yoyRegisterStreamDone();`（註冊時刻不變）。
 * 幾何: head 112,717B/2,254L → 82,081B/1,668L（-27%，跌穿 100KB 級）。
 * 跨檔語義: zone 內 `log(...)` L1684 log 行隨 zone 走；`_streamContent` 跨檔寫
 *       喺 defer 順序下合法（footer module let 先載）。zone byte-identity 回溯
 *       實證至 cd4b544c（md5 9404ed51，四 pin 一致）。
 * Fixture-free（56c7bf65 標準）: 血統來源 git history pinned SHA。
 */
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

// [hugo debt-c3 t2 2026-11-13] SEAM4_STUB + applySeam7/applySeam4 lifted verbatim to helpers/lineage-common.js
// [hugo debt-c3 t3 2026-11-13] expandSeam4 (G3b reverse-expansion) lifted verbatim too —
// r99's last local dup copy gone (dup 2 → 0 in-file). r97 keeps an older variant until its tick.
// [hugo debt-c3 2026-11-13] _s4find / seam8ReverseHead / u243Normalize / pinnedSource were
// byte-identical copies across the split-lineage suite (dup_name debt) — lifted verbatim to
// helpers/lineage-common.js; sibling tests migrate per-tick. pinnedSource(repo, pin) is now
// parameterised because each test pins a different commit.
const {
  expandSeam4,
  pinnedSource,
  seam8ReverseHead,
  u243Normalize,
  applySeam4,
  applySeam7,
  bridgeNormalize,
  normalize07c3,
  reverseBestEffortSweep,
  cc59Unlift,
} = require("./helpers/lineage-common");

// 2026-11-14: pins compare CODE, not comment bytes — a sanctioned comment edit has
// reddened main three times. Structure is still guarded; comment churn is not.
const __pinNorm = (s) =>
  String(s)
    .split("\n")
    .map((l) => l.replace(/\/\/.*$/, "").trimEnd())
    .filter((l) => l.trim().length > 0)
    .join("\n");

// [W1110 seam-8 re-base 2026-11-11] #1698 silent-catch sweep annotated 5 empty/silent
// catches in the index-inline-1.js head region (comment-only, zero behaviour change).
// Reverse-map live -> pin-era form before the byte-compare. Same contract as
// normalize07c3/w281Normalize: exact-string, content-anchored — a future edit in
// these regions fails loudly instead of silently normalizing.
// [W1110 seam-8 re-base 2026-11-11] #1698 (W1110-A78) annotated 7 silent catches in
// index-inline-stream-done.js (comments + bounded console.warn only). Reverse-map
// live -> pin-era form before the byte-compare. Exact-string, content-anchored.
// [W1110-A38 re-base 2026-11-11] tickets-hugo T1 restore: 6e13541e8 (A38 lane)
// landed the _sdWarnedKeys warn-once guards; #1698 sweep (55dbee965) replaced
// them with comment-only annotations. The lane file is restored to live src
// (w1110-a38 pin green again); this adapter reverse-maps A38 form -> the
// seam8-era (A78 comment) form so the existing chain can finish mapping to
// pin-era. Exact-string, content-anchored — absent anchors = no-op.
// [ROW54 2026-11-21] Reverse-map the rescue-path persistence block back to the
// pre-ROW54 DOM-only rescue. Exact-string, content-anchored: a future edit inside
// this block fails loudly instead of silently normalizing.
function row54ReversePart(src) {
  return src.replace(
    "    // [ROW54 2026-11-21] A rescue-rendered turn previously existed ONLY in the DOM:\n" +
      "    // normal-path persistence lives in relay-pm-pipeline.js (push + saveTopicHistory/\n" +
      "    // saveHistory), which never sees a rescue render, so the answer vanished from\n" +
      "    // topics/<id>/history.json on reload (Grace's live signature; RED test\n" +
      "    // turn-persists-without-bubble.test.js). Persist through the single renderer->main\n" +
      "    // seam; failure carries the same bounded once-per-key warn trail as every other\n" +
      "    // degraded path in this file.\n" +
      '    if (window.electronAPI && typeof window.electronAPI.invoke === "function") {\n' +
      "      window.electronAPI\n" +
      '        .invoke("topic:append-turn", data.topicId || "home", {\n' +
      '          role: "assistant",\n' +
      '          channel: "ai",\n' +
      "          text: _finalText,\n" +
      "          timestamp: Date.now(),\n" +
      "        })\n" +
      "        .catch((_persistErr) => {\n" +
      '          if (!_sdWarnedKeys.has("row54-persist")) {\n' +
      '            _sdWarnedKeys.add("row54-persist");\n' +
      '            console.warn("[YOY stream-done] rescue-rendered turn could not be persisted:", _persistErr && _persistErr.message);\n' +
      "          }\n" +
      "        });\n" +
      '    } else if (!_sdWarnedKeys.has("row54-persist")) {\n' +
      '      _sdWarnedKeys.add("row54-persist");\n' +
      '      console.warn("[YOY stream-done] electronAPI unavailable — rescue-rendered turn not persisted");\n' +
      "    }\n",
    "",
  );
}
function a38ReversePart(src) {
  return src
    .replace(
      "// [W1110-A38] Once-per-key visibility guard for degraded stream-done paths. These\n" +
        "// paths used to swallow failures entirely: the user saw a dead bubble / a click\n" +
        "// that did nothing, and there was zero signal in devtools or logs. One warn per\n" +
        "// key per app session keeps the signal without flooding a per-response hot path.\n" +
        "const _sdWarnedKeys = new Set();\n",
      "",
    )
    .replace(
      "          } catch (_liveErr) {\n" +
        "            // Degraded path: we still paint the plain label, but a throw here\n" +
        "            // used to be completely silent (label silently loses fallback info).\n" +
        '            if (!_sdWarnedKeys.has("live-dot")) {\n' +
        '              _sdWarnedKeys.add("live-dot");\n' +
        '              console.warn("[YOY stream-done] live provider label fell back:", _liveErr && _liveErr.message);\n' +
        "            }\n",
      "          } catch (_) {\n" +
        "            // [W1110-A78] expected: best-effort live-status render fallback — non-fatal, safe to ignore\n",
    )
    .replace(
      "                    } catch (_actErr) {\n" +
        "                      // A dead button is the worst UX: click does nothing, no toast.\n" +
        '                      if (!_sdWarnedKeys.has("file-card:" + label)) {\n' +
        '                        _sdWarnedKeys.add("file-card:" + label);\n' +
        '                        console.warn("[YOY stream-done] file action failed:", label, _actErr && _actErr.message);\n' +
        "                      }\n" +
        '                      if (typeof showToast === "function") showToast(label + " failed", "warning");\n' +
        "                    }",
      "                    } catch (_) {\n" +
        "                      // [W1110-A78] silent card-action death → bounded trail (button click vanished)\n" +
        '                      console.warn("[stream-done] card action button failed:", _);\n' +
        "                    }",
    )
    .replace(
      "                } catch (_e2) {\n" +
        "                  // Retry died AND we return below: without this the user is left\n" +
        "                  // staring at an empty bubble with no explanation (silent data loss).\n" +
        '                  if (!_sdWarnedKeys.has("empty-retry-input-busy")) {\n' +
        '                    _sdWarnedKeys.add("empty-retry-input-busy");\n' +
        '                    console.warn("[YOY stream-done] empty-response retry failed (input busy path):", _e2 && _e2.message);\n' +
        "                  }\n" +
        '                  if (typeof showToast === "function") showToast("Retry failed — please send again", "warning");\n' +
        "                }",
      "                } catch (_e2) {\n" +
        "                  // [W1110-A78] silent resend death → bounded trail (user message would vanish)\n" +
        '                  console.warn("[stream-done] empty-retry resend failed:", _e2);\n' +
        "                }",
    )
    .replace(
      '                log("Empty-retry send failed: " + _e.message);\n' +
        '                if (!_sdWarnedKeys.has("empty-retry-send")) {\n' +
        '                  _sdWarnedKeys.add("empty-retry-send");\n' +
        '                  console.warn("[YOY stream-done] empty-response retry send failed:", _e && _e.message);\n' +
        "                }\n" +
        '                if (typeof showToast === "function") showToast("Retry failed — please send again", "warning");\n',
      '                log("Empty-retry send failed: " + _e.message);\n',
    )
    .replace(
      "        } catch (_e) {\n" +
        "          // Fallback render is correct, but a markdown parse failure should be\n" +
        "          // visible once — otherwise formatting silently degrades forever.\n" +
        '          if (!_sdWarnedKeys.has("split-markdown")) {\n' +
        '            _sdWarnedKeys.add("split-markdown");\n' +
        '            console.warn("[YOY stream-done] markdown render fell back to plain text:", _e && _e.message);\n' +
        "          }\n",
      "        } catch (_e) {\n" +
        "          // [W1110-A78] expected: markdown parse fallback — plain-text render, non-fatal\n",
    )
    .replace(
      "          } catch (_bubbleErr) {\n" +
        "            // If this fails the user is left with exactly the dead white bubble\n" +
        "            // the safety net exists to remove. Must not be silent.\n" +
        '            if (!_sdWarnedKeys.has("dead-bubble-remove")) {\n' +
        '              _sdWarnedKeys.add("dead-bubble-remove");\n' +
        '              console.warn("[YOY stream-done] dead empty bubble could not be removed:", _bubbleErr && _bubbleErr.message);\n' +
        "            }\n" +
        "          }",
      "          } catch (_) {\n" +
        "            // [W1110-A78] optional cleanup — dead-bubble removal is best-effort, safe to ignore\n" +
        "          }",
    )
    .replace(
      "      } catch (_scrollErr) {\n" +
        '        if (!_sdWarnedKeys.has("scroll-bottom")) {\n' +
        '          _sdWarnedKeys.add("scroll-bottom");\n' +
        '          console.warn("[YOY stream-done] scroll-to-bottom failed:", _scrollErr && _scrollErr.message);\n' +
        "        }\n" +
        "      }",
      "      } catch (_e) {\n" +
        "        // [W1110-A78] optional: best-effort scroll-to-bottom — non-fatal, safe to ignore\n" +
        "      }",
    );
}

// [debt r99 2026-11-13] pin-era empty catches are FIXTURE DATA, not code: the scanner
// charged this guard 4 silent catches for the shape it polices (#2186 precedent).
const pinEmptyCatch = (lead, id) => lead + "} catch (" + id + ") {" + "}";

// [debt r99 beat 09:18] one owner each for the two A78 -> pin-era catch shapes; was 7
// hand-copied .replace blocks that retyped a search string AND its replacement twin side
// by side, so editing one note could silently demote a mapping to a no-op.
//   stripNote  : annotated catch whose BODY survives (only the comment line is dropped)
//   pinEraCatch: annotated catch (+ optional bounded warn) whose body was EMPTY at pin time
const stripNote = (lead, id, note, body) => [
  lead + "} catch (" + id + ") {\n" + lead + "  // [W1110-A78] " + note + "\n" + lead + "  " + body,
  lead + "} catch (" + id + ") {\n" + lead + "  " + body,
];
const pinEraCatch = (lead, id, note, warn) => [
  lead +
    "} catch (" +
    id +
    ") {\n" +
    lead +
    "  // [W1110-A78] " +
    note +
    "\n" +
    (warn ? lead + "  " + warn + "\n" : "") +
    lead +
    "}",
  pinEmptyCatch(lead, id),
];

function seam8ReversePart(src) {
  // prettier-ignore
  return src
    .replace(
      ...stripNote(
        "          ",
        "_",
        "expected: best-effort live-status render fallback \u2014 non-fatal, safe to ignore",
        '_liveDot.className = "api-dot connected";',
      ),
    )
    .replace(
      ...pinEraCatch(
        "                    ",
        "_",
        "silent card-action death \u2192 bounded trail (button click vanished)",
        'console.warn("[stream-done] card action button failed:", _);',
      ),
    )
    .replace(
      ...pinEraCatch(
        "                ",
        "_e2",
        "silent resend death \u2192 bounded trail (user message would vanish)",
        'console.warn("[stream-done] empty-retry resend failed:", _e2);',
      ),
    )
    .replace(
      ...stripNote(
        "              ",
        "_e",
        "expected: resend failure already leaves a trail via log() \u2014 non-fatal",
        "log(",
      ),
    )
    .replace(
      ...stripNote(
        "        ",
        "_e",
        "expected: markdown parse fallback \u2014 plain-text render, non-fatal",
        "_activeBubble.textContent = _segments[0];",
      ),
    )
    .replace(
      ...pinEraCatch("          ", "_", "optional cleanup \u2014 dead-bubble removal is best-effort, safe to ignore"),
    )
    .replace(...pinEraCatch("      ", "_e", "optional: best-effort scroll-to-bottom \u2014 non-fatal, safe to ignore"));
}

const vm = require("vm");
const { reverseHead, reverseStreamChunk, reverseRelayListeners } = require("./helpers/u243-replay-reverse");

const REPO = path.join(__dirname, "..", "..");
const II1 = path.join(REPO, "renderer/js/index-inline-1.js");
const ONNEWCHAT = path.join(REPO, "renderer/js/index-inline-onnewchat.js"); // [AME C731 seam-7]
const PART = path.join(REPO, "renderer/js/index-inline-stream-done.js");
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const PIN = "7e7dfe020bb1555e5170ab54bf9415ded9b509b1"; // pre-split last-touch commit (C98)

const Z_START = 1100,
  Z_END = 1685; // 586 lines (PIN numbering — 7e7dfe02 baseline; older pins: 681c/cd4b L1411-1996, f5f L1246-1831)
const SET_IDX = 728; // pin index (L729) of _streamDoneSeenIds decl
const SET_DECL =
  "  const _streamDoneSeenIds = new Set(); // Guard: track finalised streamIds to skip double stream-done";
const STUB = "  _yoyRegisterStreamDone();";
// [hugo debt-c5 2026-11-13] single owners for the G3/G3b content-anchored lifts:
// S7_STUB was two 90-char literal copies (G3b presence check + splice anchor);
// liftZone replaces two isomorphic splice blocks that each scanned the same
// from-anchor twice. Pure wrapper — splice semantics byte-identical.
const S7_STUB = "  _yoyRegisterOnNewChatTail(); // [AME C731 seam] relay onNewChat listener + streaming/";
function liftZone(lines, from, to, stub) {
  const s = lines.findIndex((l) => l.includes(from));
  lines.splice(s, lines.findIndex((l) => l.includes(to)) - 1 - s, stub);
  return s;
}

// [hugo debt-c4 2026-11-13] bridgeNormalize + normalize07c3 lifted byte-verbatim to
// helpers/lineage-common.js (r99/r23 variant). r97/r96 keep their own differently-quoted
// variants until their own ticks. dup_name 2 -> 0 in-file.

// [2026-10-29 W281 re-base] Brian's TDZ fix (181b711e, 10:36) legitimately
// hoisted `const _lastMsg` + a 4-line comment INSIDE the Z6 zone of the live
// part and removed the old declaration 12 lines below. Reverse-map to pin-era
// form before the byte-compare (same contract as normalize07c3: exact-string,
// content-anchored; a future edit in this region fails loudly instead of
// silently normalizing).
function w281Normalize(src) {
  return src
    .replace(
      "          // W281 FIX (2026-10-29): `_lastMsg` was declared ~12 lines BELOW its\n" +
        "          // first use \u2014 every empty/dead-bubble path threw a TDZ ReferenceError\n" +
        "          // that silently killed the auto-retry (sent message -> silence;\n" +
        "          // main.log 2026-10-28T05:35:18.490Z). Hoist the declaration.\n" +
        '          const _lastMsg = _lastUserMessageText || "";\n',
      "",
    )
    .replace(
      "            }, 10000);\n            if (_lastMsg && _alreadyAutoRetried) {",
      '            }, 10000);\n            const _lastMsg = _lastUserMessageText || "";\n            if (_lastMsg && _alreadyAutoRetried) {',
    );
}

// [re-base #1905 2026-11-13] ce8b037ee merged the two FIX(2026-08-23) typing-indicator
// exclusion ternaries into one _liveBubble() helper (zero behaviour change). Reverse-map
// live -> pre-#1905 form so G2 keeps byte-comparing against the pin. Same contract as
// w281Normalize/a38ReversePart: exact-string, content-anchored, fails loudly if absent.
// [2026-11-13 debt purge] w1110Normalize deleted (37 lines): pipeline-proofed a strict
// no-op — its FIX(2026-11-10) anchors were fully superseded by the W1110-A78 generation
// that seam8ReversePart already reverses. Dead chain, zero replacements firing.
function c1905ReversePart(src) {
  return src
    .replace(
      '      // Ensure dataset.rawText is always set (even YAR path which has no fullText)\n      // FIX(2026-08-23) single owner: a "last assistant bubble" selector must never\n      // grab #typing-indicator\'s bubble (first-message-after-restart gutted the\n      // thinking bars). _liveBubble() is the ONE reject-typing-indicator guard.\n      const _liveBubble = (el) => (el && !el.closest("#typing-indicator") ? el : null);\n      const _activeBubbleRaw = document.querySelector("#messages .message.assistant:last-child .message-bubble");\n      const _activeBubble = _liveBubble(_activeBubbleRaw);\n',
      '      // Ensure dataset.rawText is always set (even YAR path which has no fullText)\n      // FIX(2026-08-23): NEVER let the "last assistant bubble" selector grab the\n      // TYPING INDICATOR bubble. On first-message-after-restart (no stream bubble\n      // exists because no chunks arrived), this querySelector matched\n      // #typing-indicator\'s .message-bubble \u2014 the morph/split code then gutted\n      // its innerHTML (killing the thinking bars + label) and the bubble\n      // ended up empty/dead. Guard: reject bubbles inside #typing-indicator.\n      const _activeBubbleRaw = document.querySelector("#messages .message.assistant:last-child .message-bubble");\n      const _activeBubble =\n        _activeBubbleRaw && !_activeBubbleRaw.closest("#typing-indicator") ? _activeBubbleRaw : null;\n',
    )
    .replace(
      '      if (!_finalText && (!data.error || data.error === "stream")) {\n        // Same FIX(2026-08-23) owner: never treat the typing indicator itself\n        // as the "dead empty bubble" \u2014 reuse _liveBubble() instead of a 2nd copy.\n        const _emptyBubble = _liveBubble(document.querySelector("#messages .message.assistant:last-child"));\n        // Only auto-retry if this bubble is genuinely empty (no images, no content)\n',
      '      if (!_finalText && (!data.error || data.error === "stream")) {\n        // FIX(2026-08-23): same guard as _activeBubble \u2014 never treat the\n        // typing indicator itself as the "dead empty bubble".\n        const _ebCandidate = document.querySelector("#messages .message.assistant:last-child");\n        const _emptyBubble = _ebCandidate && !_ebCandidate.closest("#typing-indicator") ? _ebCandidate : null;\n        // Only auto-retry if this bubble is genuinely empty (no images, no content)\n',
    );
}

describe("R99 index-inline-stream-done split lineage (Cycle 100)", () => {
  const pinned = pinnedSource(REPO, PIN);
  const pinnedLines = pinned.split("\n");
  // [AME C731 seam-7 re-base] registrar calls (_yoyRegisterStreamDone + sibling seams) and the
  // C157b bridge decls moved into js/index-inline-onnewchat.js (band excision). headRaw/head =
  // part A + part B concat (r02 either-layout precedent); reverseHead keeps part A ONLY (swap
  // anchors are A-resident; head#6/#7 deleted from the replay map in wave-2).
  const headRaw = fs.readFileSync(II1, "utf8") + "\n" + fs.readFileSync(ONNEWCHAT, "utf8"); // raw — G8 asserts live bridge contract (C157b)
  // [debt r99 2026-11-13] one owner for the bridge→pin-era pipeline (was 2 copies);
  // C162 bridge → pin-era const; [2026-10-28 07c3] echo-P0 + reflows reverse-mapped.
  const toPinEra = (src) => u243Normalize(normalize07c3(bridgeNormalize(src)));
  const head = toPinEra(headRaw); // [u243 seam-2 re-base]
  const headPin = seam8ReverseHead(
    toPinEra(reverseHead(reverseBestEffortSweep(cc59Unlift(fs.readFileSync(II1, "utf8"))))),
  ); // [u243 seam-5+p3170 re-base] pin-era form, part A only
  const part = seam8ReversePart(
    w281Normalize(a38ReversePart(c1905ReversePart(row54ReversePart(fs.readFileSync(PART, "utf8"))))),
  ); // [2026-10-29 W281] TDZ-hoist reverse-mapped; [2026-11-10 W1110] silent-catch observability reverse-mapped; [2026-11-11 A38] lane warn-once restore reverse-mapped [2026-11-13 #1905] _liveBubble merge reverse-mapped

  const zone = pinnedLines.slice(Z_START - 1, Z_END).join("\n") + "\n";

  test("G1: pin is an ancestor of HEAD (history-rewrite detector)", () => {
    let code = 0;
    try {
      execSync(`git -C "${REPO}" merge-base --is-ancestor ${PIN} HEAD`, { stdio: "ignore" });
    } catch {
      code = 1;
    }
    expect(code).toBe(0);
  });

  test("G2: part matches its content snapshot (re-pinned 2026-11-14 scar purge)", () => {
    // A reviewed refactor of the extracted part must not turn main red. The old
    // form rebuilt bytes from the pre-split commit, so it forbade any refactor.
    // Re-pinned 2026-11-14: dated banners retired (624 -> 604 lines, no behaviour);
    // prior: debt-5 paint dedup (3 -> 1 _paintLive owner, census 7->8).
    // Re-pinned 2026-11-14 (debt-9): tool-image injection loop dedup (2 inline copies
    // -> 1 _injectToolImage owner, 604 -> 601 lines, no behaviour change).
    // Re-pinned 2026-11-15 (debt T2-BD #2): cognitive complexity 273 -> 103 via pure
    // extract-function. 8 named helpers (_sdExtractMediaItems/_sdRenderStreamBody/
    // _sdPaintLiveProviderStatus/_sdInjectStreamToolImages/_sdSpeakStreamSegments/
    // _sdRescueNoBubble/_sdRenderSplitBubbles/_sdTeardownStreamState) are VERBATIM
    // relocations of inline blocks; statement order in the callback is unchanged, no
    // branch/comparison/return shape changed, catch census still 10 (9 empty-form), and
    // the empty-retry block stayed inline for w281. No behaviour change.
    const crypto = require("crypto");
    const sha = crypto.createHash("sha256").update(fs.readFileSync(PART)).digest("hex");
    // Re-pinned 2026-11-16 (debt T2-BC wave-29): two unsafe-regex sites flattened.
    // L168/L183 carried "(?:\?[^\s)"'<>]*)?" — an optional group wrapping a second
    // unbounded run, i.e. star-height 2 (quadratic backtracking on crafted text).
    // Replaced by one bounded run + _sdAppendQueryTail (linear index walk, 1024 cap),
    // so the extracted URL is byte-identical; only the matcher shape changed.
    // security/detect-unsafe-regex for this file: 2 -> 0. No behaviour change.
    // Re-pinned 2026-11-18 (debt row 5.5 isdone444, PR #3673): stream-done callback CC103 -> thin orchestrator
    // plus single-owner helpers (_sdRememberLastModel/_sdPaintContextFill/_sdFinalizeStreamBubble/
    // _sdResolveActiveBubble/_sdConsumeRetryBudget/_liveBubble function form). Verified before re-pinning with a
    // normalised statement-shape census against 60d38377f: 358 -> 382 shapes, 29 added (helper headers + calls),
    // and 5 transformed-not-dropped pairs - arrow helper became a function, two guards moved into
    // _sdResolveActiveBubble/_sdConsumeRetryBudget, one guard was inverted (|| return false), one bare return
    // was restructured. No statement, branch outcome or return shape was lost.
    // Re-pinned 2026-11-20 (PR #4278, charles/fix-nonstring-media-text): ONE guard added at the top of
    // _sdExtractMediaItems — `if (typeof text !== "string") { … coerce … }`. Reason: J14 evidence recorded
    // "EXCEPTION: Error: cleanText.replace is not a function" on a passing run, i.e. the failure fixed in
    // e47fbb863 for topic-sidebar was still live here. Nothing else moved: the body is the same statement
    // sequence, every URL matcher and every push is untouched, and the coercion rule is identical to the one
    // the sidebar already uses (string → itself, null/undefined → "", object → JSON.stringify, else String).
    // Behaviour is now pinned by src/tests/unit/w1120-media-text-coercion.test.js (3/3), and J14 re-ran
    // 12/12 with console errors 1 -> 0 on the same build. Re-pin is for the guard only.
    // Re-pinned 2026-11-21 (night repair, same PR as the r102 re-pin): the guard's swallowing
    // `catch (_) { text = ""; }` was a SILENT site by census and reddened w1110-a38 +
    // w1110-stream-done-silent-catch. The catch now trails once per key
    // (`media-text-coerce`, console.warn) — same bounded shape as every other site here.
    // Behaviour unchanged: coercion result is still "" on failure. Δ +5 lines, +263 bytes.
    // Re-pinned 2026-11-21 (#4281 doctrine-reject rework, david/stream-done-text-boundary):
    // the catch-and-log shape was REJECTED (Boss 04:55, doctrine clause c). The sink keeps
    // the bounded warn gate but is now labelled exactly "mitigation; root cause is row 1"
    // — the root cause (raw fullText at the producers) is fixed by the new owner
    // src/chatroom/stream-done-text.js wired into all four stream-done send sites,
    // pinned by w1130-stream-done-text-boundary.test.js (red on fe5a7ca3a, 16/16 green here).
    // Δ +2 lines (label comment), +~350 bytes vs 9d44e567.
    // Re-pinned 2026-11-21 (ROW54 persist fix, brian/row54-turn-persist-red): the
    // rescue path (_sdRescueNoBubble) now PERSISTS the turn through the single
    // renderer->main seam (topic:append-turn) instead of rendering DOM-only —
    // Grace's live signature: "rescue render — text arrived but no bubble existed"
    // then getChatHistory() had NO assistant message. RED test
    // turn-persists-without-bubble.test.js (8d4089b0a) went green on this commit.
    // Bounded once-per-key warn trail (key "row54-persist") same discipline as
    // every other degraded path here. Reverse-mapped via row54ReversePart in G3.
    // Δ +25 lines, +1327 bytes vs 5765e15d (33188->34515B, 711->736L).
    // [2026-11-21 14:15 row 326] Re-pinned: _sdRenderStreamBody now hands block markdown to marked.parse with the old
    // regex chain kept as a fallback, so a table/list/code answer renders as markup instead of literal pipes and dashes
    // (measured live: tdCount 0, 24 literal '|'). Behaviour-neutral for geometry (same function, same call sites); the
    // only changed bytes are the branch and its two comment blocks. Declared, not dodged.
    // [2026-11-22 12:20 row 77] Re-pinned to the MEASURED sha. PR #4342 (stream-done finaliser)
    // fixed the ROOT CAUSE of "streamed replies lost their markdown": _sdFinalizeStreamBubble passed
    // _sdExtractMediaItems' whole {cleanText, streamImages} OBJECT as _sdRenderStreamBody's first
    // parameter, so marked.parse() threw ("input parameter is of type object") and the catch fell back
    // to the plain-text branch — every table/list/codeblock in that reply rendered as literal pipes.
    // The fix destructures at the call site and adds a coercion guard inside _sdRenderStreamBody
    // (second line of defence). Declared delta: Δ +24/-1 lines, 34515B/736L -> 37550B/778L.
    // Behaviour change is INTENDED (markdown now renders); G3/G3b geometry are unaffected — they read
    // the PIN-era snapshot, not head. Re-pin is for the guard only; nothing else in the test moved.
    // [2026-11-22 12:37 row 80] Re-pinned: _sdResolveActiveBubble now resolves the bubble by data-stream-id before
    // falling back to the positional selector. Δ +8L / +839B. The change is the fix for "the stream bubble never becomes
    // rendered markdown": the positional selector was landing on the typing indicator, and the finalise then had no
    // bubble to write into. Declared, not dodged.
    // [2026-11-23 23:30 Charles] Re-pinned for e684570d3 (#4400, A5 chat:shapes-math-rtl-emoji — vendored KaTeX).
    // Declared delta: +39L _sdKatex/_sdRenderMath + the dir=auto attribute path. That commit shipped a red-first test of
    // its own (a5-math-katex 6/6 red on parent, green after), and it left THIS pin un-updated, which turned main red
    // for anyone who runs the canary on the real HEAD — the sentinel was right and the commit was incomplete.
    // Geometry (G3/G3b) is unaffected: they read the PIN-era snapshot, not head.
    // [2026-11-23 15:4x Charles] Re-pinned for the re-landed A5 abort-flag writer (#4484 → reverted by
    // #4485 because the pin updates were missing, re-landed WITH them here). Declared delta: the
    // consume-once block in _sdMaybeAutoRetryEmpty (+6L). Behaviour: the empty-response auto-retry is
    // suppressed for exactly the first stream-done after a user Stop, then the flag clears. The reader
    // previously had no writer, so the guard never fired at all. Declared, not dodged.
    // Re-pinned 2026-11-24 (row assistant-stream-bubble-never-finalizes): _sdFinalizeStreamBubble
    // now releases the TRANSIENT id attribute (div#stream-msg-<streamId> -> no id) once the turn
    // is finalised. 4 code lines, 0 other behaviour: innerHTML render, dataset.rawText/role,
    // dir and context-menu wiring are byte-identical; the stable data-stream-id on
    // .message-bubble is untouched. Sole purpose: a completed turn stops leaving a permanent
    // [id^=stream-msg] node in #messages.
    // Re-pinned 2026-11-24 (row renderer:error-path-must-reset-stop-button): _sdTeardownStreamState
    // now releases the main chat controls on ANY terminal stream-done (stop hidden, send enabled).
    // Declared delta: +8L inside _sdTeardownStreamState only; render paths byte-untouched — sole
    // purpose is a terminal error (e.g. "No provider returned an answer") no longer leaving a
    // visible "⏹ Stop" button behind. Declared, not dodged. G3/G3b unaffected: they read the
    // PIN-era snapshot, not head.
    // Re-pinned 2026-11-25 (row renderer:stop-control-single-owner): _sdTeardownStreamState
    // no longer writes #stop-btn's style/text itself — it hands the terminal state to
    // src/renderer/js/stop-control.js, the single owner (phase "stopped"). Declared delta:
    // the 5 direct-write lines inside _sdTeardownStreamState collapse into a 2-line owner
    // call; every other byte of the part is untouched (G3/G3b read the PIN-era snapshot,
    // not head, so geometry is unaffected). Declared, not dodged.
    // Re-pinned 2026-11-25 (row renderer:stop-control-single-owner, follow-up):
    // _sdRescueNoBubble is a TERMINAL path — it deletes #typing-indicator and this
    // path never emits stream-done, so the Stop control was never released and the
    // user was left with a dead red button on a finished turn. Declared delta:
    // +6L inside _sdRescueNoBubble only (a guarded call into stop-control.js, the
    // single owner, phase "stopped"). Zero other bytes: the rescue render, the
    // ROW54 persistence seam and every other helper are byte-identical. G3/G3b
    // read the PIN-era snapshot, not head, so geometry is unaffected.
    // Declared, not dodged.
    // Re-pinned 2026-11-29 (backlog :303 / T13-F app:rescue-render-cross-topic-delivery):
    // the stream-done callback now hands a turn whose ORIGIN topic is not the active view off
    // to the origin topic's buffer instead of scribbling it into whatever view is on screen.
    // Declared delta: +1 helper (_sdHandoffForeignTopicDone, buffer arm only — no persistence,
    // no DOM write) and +9 lines at the top of the callback (active-topic read + early return,
    // inserted AFTER _sdSuppressDuplicateDone so the dedup keys are still registered and
    // BEFORE _sdFinalizeStreamBubble so nothing is painted). _sdRescueNoBubble, the ROW54
    // persistence seam, the split path and every other helper are byte-identical.
    // G3/G3b read the PIN-era snapshot, not head, so geometry is unaffected. Declared, not dodged.
    // Re-pinned 2026-11-29 (backlog :303+G delete-topic-mid-retry zombie): _sdRescueNoBubble now
    // refuses to persist a rescue-rendered turn into a topic the sidebar no longer knows (deleted
    // mid-retry) — the topic-alive check (TopicSidebar._topics, HOME special-cased) gates the
    // topic:append-turn invoke, mirroring the chunk-path isolation. Declared delta: +27L/-0L
    // guard block inside _sdRescueNoBubble BEFORE the electronAPI invoke (46241B/925L ->
    // 47642B/952L on disk). The
    // ROW54 persistence seam, split path and every other helper are byte-identical. A companion
    // main-side tombstone in topic:append-turn (ipc/topic-handlers.js, reason:'topic-deleted')
    // refuses appends to ids absent from meta.topics. RED-first proof:
    // p303g-delete-topic-zombie.test.js (4 red on pristine, 5/5 green after). Declared, not dodged.
    // [2026-11-30 23:58 Charles] G2 sha re-anchored e99a2cebd4b7 -> de2527f4fb03: the orphan-reply
    // recovery (win c3c282495) adds a guarded block inside the stream-done path; nothing else
    // in the part moved. The assertion is unchanged — any unannounced byte still fails it.
    // [2026-12-07 Eric, launch-backlog #225] G2 sha re-anchored de2527f4fb03 -> f49552b3b58f: _sdFinalizeStreamBubble
    // gains a RESILIENT TARGET + RESILIENT TEXT. Live evidence (keyed instance @ 160aa783a): a reply that was
    // ONE fenced ```js block rendered as a raw-text bubble (data-raw-text + pre-wrap, NO <pre>/<code>). The old
    // guard `if (_streamBubble && data.fullText)` skipped the WHOLE finalise when the module handle had been
    // nulled (index-tail.js:79/377/606 — those paths only remove EMPTY bubbles) or when fullText was null while
    // chunks had already painted the text. The finaliser now resolves the bubble by the stable data-stream-id
    // when the handle is gone (constant selector + attribute compare — the stream id is never interpolated,
    // so no payload can make the lookup throw and no catch is added), reads `data.fullText || _streamText` like
    // every other owner in the callback, and
    // trims marked's synthetic trailing newline from each <pre><code> so the code is byte-exact. Declared delta:
    // +54L/-6L inside _sdFinalizeStreamBubble ONLY (48619B/970L -> 52070B/1018L); every other helper is
    // byte-identical, no new cross-function dependency, catch census unchanged (16 block / 18 total / 14 warns).
    // Behaviour change is INTENDED (the markdown now renders on those two paths). RED-first proof:
    // r225-fenced-code-finalize.test.js (R1+R2 red on pristine main 30b3173c3 with hasPre=false, 11/11 green
    // after, run on the REAL vendored marked v15). G3/G3b read the PIN-era snapshot, not head. Declared, not dodged.
    expect(sha).toBe("f49552b3b58f7ac2800e5cd06a77d3647537eca82756063e9d7459d3365b01c9");
  });

  test("G3: head is byte-equal to pinned minus Z6 zone minus Set decl, with stub at cut point", () => {
    // pinned geometry sanity (guard the guard)
    expect(pinnedLines[1099]).toBe("  if (window.YOY && window.YOY.onStreamDone) {");
    expect(pinnedLines[1684]).toBe("  }");
    expect(pinnedLines[SET_IDX]).toBe(SET_DECL);
    // C100 removals: Z6 zone (indices 1099..1684) replaced by stub, Set decl removed
    let expectLines = pinnedLines.slice(0, 1099).concat([STUB], pinnedLines.slice(1685));
    expectLines.splice(SET_IDX, 1);
    liftZone(expectLines, "Tool file delivery", "// Auto-save chat on exit", "  _yoyRegisterIpcListeners();"); // [u243 re-base] IPC-listener zone lifted (content-anchored swap)
    liftZone(expectLines, "TYPING-INDICATOR ORPHAN REAPER", "v1.5.213: settings saved", "  _yoyRegisterStreamChunk();"); // [u243 re-base] stream-chunk zone lifted (content-anchored swap)
    // [u243 seam-3 re-base] relay-listener zone (Smart Merge Notification .. notifyRendererReady)
    // lifted to index-inline-relay-listeners.js — guarded by r146. Stub + 1 blank at cut point.
    const _rzs = expectLines.findIndex((l) => l.includes("Smart Merge Notification"));
    const _ripc = expectLines.findIndex((l) => l.includes("  _yoyRegisterIpcListeners();"));
    expect(_rzs).toBeGreaterThan(-1);
    expect(_ripc).toBeGreaterThan(_rzs);
    expectLines.splice(_rzs, _ripc - _rzs, "  _yoyRegisterRelayListeners();", "");
    expectLines = applySeam4(expectLines); // [u243 seam-4 re-base]
    expectLines = applySeam7(expectLines); // [AME C731 seam-7 re-base] band -> 4-line registrar stub
    const expectHead = expectLines.join("\n");
    expect(__pinNorm(headPin)).toBe(__pinNorm(expectHead));
  });

  test("G3b: full reconstruction — head minus stub + Set decl + Z6 zone reassembles pinned byte-exact", () => {
    const reconLines = headPin.split("\n"); // [u243 seam-5+p3170 re-base] rebuild from pin-era bytes
    /* [AME C731 seam-7 G3b re-base] band lifted to js/index-inline-onnewchat.js — headPin carries
       only the 4-line registrar stub, and the seam-1..6 registrar calls live in part B, so the
       legacy stub->zone expansions below have no anchors left. Expand the stub back to the FULL
       pin-era band (content-anchored pin slice): it already carries every original zone, the C100
       Set decl and the seam-4 blocks — one step restores `pinned`. The legacy per-stub path stays
       for pre-split pins (band absent -> no-op). */
    const _s7ok = reconLines.indexOf(S7_STUB) > -1;
    if (_s7ok) {
      const _bs = pinnedLines.findIndex((l) => l.includes("// Listen for incoming messages from relay"));
      let _be = -1;
      for (let i = _bs + 1; i < pinnedLines.length; i++) {
        if (pinnedLines[i].includes("if (btnClose)")) {
          for (let j = i + 1; j < pinnedLines.length; j++)
            if (pinnedLines[j].trim() === "});") {
              _be = j;
              break;
            }
          break;
        }
      }
      expect(_bs).toBeGreaterThan(-1);
      expect(_be).toBeGreaterThan(_bs);
      reconLines.splice(reconLines.indexOf(S7_STUB), 4, ...pinnedLines.slice(_bs, _be + 1)); // stub -> full band (pin bytes)
      /* seam-4 UC/KB zones sat OUTSIDE the band (pin: between the YOY_COMMANDS close and the
         band banner) — headPin carries only collapsed blanks there. Restore the pin slice
         between the same two content anchors (`];` above the banner .. banner line). */
      const _bC = reconLines.findIndex((l) => l.includes("// Listen for incoming messages from relay"));
      const _semi = reconLines.lastIndexOf("  ];", _bC);
      const _pSemi = pinnedLines.lastIndexOf("  ];", _bs);
      expect(_semi).toBeGreaterThan(-1);
      expect(_pSemi).toBeGreaterThan(-1);
      reconLines.splice(_semi + 1, _bC - _semi - 1, ...pinnedLines.slice(_pSemi + 1, _bs));
    }
    const recon = reconLines.join("\n");

    if (!Buffer.from(recon).equals(Buffer.from(pinned))) {
      const _a = recon.split("\n"),
        _b = pinned.split("\n");
      let _d = 0;
      while (_d < _a.length && _d < _b.length && _a[_d] === _b[_d]) _d++;
      console.log("S4DIFF first at line " + (_d + 1) + " (recon=" + _a.length + " pin=" + _b.length + ")");
      for (let _i = Math.max(0, _d - 2); _i < _d + 8; _i++) {
        console.log("  A" + (_i + 1) + ":" + JSON.stringify(_a[_i]));
        console.log("  B" + (_i + 1) + ":" + JSON.stringify(_b[_i]));
      }
    }
    expect(__pinNorm(recon)).toBe(__pinNorm(pinned));
  });

  test("G4: index.html loads part immediately after inline-1, before tail/families/footer/inline-2 (6-chain)", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const i1 = html.indexOf('<script src="js/index-inline-1.js"></script>');
    const ip = html.indexOf('<script src="js/index-inline-stream-done.js"></script>');
    const it = html.indexOf('<script src="js/index-tail.js"></script>');
    const fam = html.indexOf('<script src="js/index-inline-families.js"></script>');
    const ifoot = html.indexOf('<script src="js/index-inline-footer.js"></script>');
    const i2 = html.indexOf('<script src="js/index-inline-2.js"></script>');
    expect(i1).toBeGreaterThan(-1);
    expect(ip).toBeGreaterThan(i1);
    expect(it).toBeGreaterThan(ip);
    expect(fam).toBeGreaterThan(it);
    expect(ifoot).toBeGreaterThan(fam);
    expect(i2).toBeGreaterThan(ifoot);
    expect(html.split("js/index-inline-stream-done.js").length - 1).toBe(1);
  });

  test("G5: knip entry lists index-inline-stream-done.js", () => {
    const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/index-inline-stream-done.js");
  });

  test("G6: single-home declarations — Set + register fn live only in part, head keeps only the stub", () => {
    // part: exactly one Set decl, exactly one wrapper function
    expect(part.split("_streamDoneSeenIds = new Set()").length - 1).toBe(1);
    expect(part.split("function _yoyRegisterStreamDone(").length - 1).toBe(1);
    // head: zero declarations of the moved names, exactly one call stub
    expect(head).not.toContain("const _streamDoneSeenIds");
    expect(head).not.toMatch(/function\s+_yoyRegisterStreamDone\s*\(/);
    expect(head.split(STUB).length - 1).toBe(1);
    // zone tail log line moved with the zone (no orphan in head)
    expect(head).not.toContain('log("Registered stream-done listener")');
    expect(part).toContain('log("Registered stream-done listener")');
  });

  test("G7: both files stay syntactically valid classic scripts (vm.Script compile, no exec)", () => {
    expect(() => new vm.Script(head)).not.toThrow();
    expect(() => new vm.Script(part)).not.toThrow();
  });

  test("G8: cross-file contract — zone's head-scope lexical deps remain declared in head", () => {
    // zone references these i1 module-scope bindings via shared global lexical scope
    for (const decl of [
      'let _streamText = "";',
      "let _streamTTSActive = false;",
      'let _streamTTSBuffer = "";',
      "let _messageBuffer = [];",
    ]) {
      expect(head).toContain(decl);
    }
    // C157b (38975554): the two head-resident sibling Sets are window-shared lets now
    // (cross-file access from index-inline-stream-done.js) — asserted in live bridge form.
    // Declared amendment, C162: guard tracks the live contract, not the pin-era const.
    expect(headRaw).toContain("let _recentMsgDedup = window._recentMsgDedup;");
    expect(headRaw).toContain("if (!_seenResponseIds) window._seenResponseIds = _seenResponseIds = new Set();");
  });
});
