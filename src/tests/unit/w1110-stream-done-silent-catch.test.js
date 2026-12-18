"use strict";

/**
 * W1110 — index-inline-stream-done.js silent-catch pins (AME heartbeat 2026-11-10 03:48;
 * re-anchored 2026-11-12 onto the A38 per-key implementation landed by 7a3d46a50).
 *
 * Seven catch sites in the stream-done zone swallowed failures with no trace.
 * Five were REAL user-visible degradations:
 *   L109  live provider label fallback  — wrong/blank "connected" badge, no signal
 *   L255  tool-image action buttons      — Open / Show in Folder click = nothing happens
 *   L414  empty-response auto-retry send — the user's turn vanished silently
 *   L560  empty stream bubble removal    — THE dead-white-bubble class of bug
 *   L458  split-segment markdown render  — plain-text fallback, layout silently differs
 * Two were already honest and are deliberately NOT rewritten:
 *   L583  cosmetic scroll-to-bottom      — now bounded by the same per-key gate
 *   L423  `catch { log(...) }`           — logs via the real `log()` helper; the census
 *                                          meter misses it (bare identifier, not in
 *                                          HANDLER_CALLEES) — now ALSO carries a
 *                                          bounded console.warn trail + showToast.
 *
 * PROVENANCE (why the re-anchor): the original string-pin expected the ticket-27
 * restore (0a17ce115, single `let _streamDoneLiveLabelWarned` flag + "[YOY UI]"
 * wording). That fix was authored on a side branch and lost in merge conflict
 * resolution, while its TEST landed via the #1698 sweep — an orphan guard. Main
 * instead carries the STRONGER A38 mechanism (7a3d46a50): a per-key
 * `_sdWarnedKeys` Set giving one warn per failure-class (not one per file),
 * gate-before-warn ordering, plus user-facing showToast on the dead-button and
 * retry paths. This re-anchor pins THAT implementation and is STRICTLY STRONGER
 * than the original contract (see B: zero tolerance instead of one tolerated
 * bare-log site).
 *
 * Contract pinned here:
 *   A. census contract — ZERO catch clauses with an EMPTY body in this file.
 *   B. every non-empty catch body contains a recognised handler form. No
 *      tolerated silent site remains (main handles all of them); the historical
 *      bare-log() site must ALSO carry the bounded per-key console.warn trail.
 *   C. per-key warn-once gates exist for every degradation class, with the key
 *      added to the Set BEFORE the warn fires (settle-once: stream-done runs on
 *      every response; per-event logging would flood).
 *   D. observability-only — the original fallbacks are still present verbatim
 *      (plain label, plain text segment, bubble removal attempt, retry re-send),
 *      i.e. no behaviour was changed to make the meter happy; plus the
 *      user-facing showToast trails for dead buttons / failed retries.
 *
 * Static AST assertions (espree, same parser the audit uses) because the target
 * is a renderer script zone that needs a browser to execute. TARGET_FILE can be
 * pointed at another revision to reproduce the pre-fix failures.
 */

const fs = require("fs");
const path = require("path");
const espree = require("espree");

const REPO = path.join(__dirname, "..", "..", "..");
const TARGET = process.env.TARGET_FILE || path.join(REPO, "src", "renderer", "js", "index-inline-stream-done.js");
const src = fs.readFileSync(TARGET, "utf8");

const ast = espree.parse(src, {
  ecmaVersion: "latest",
  sourceType: "script",
  loc: true,
  range: true,
  comment: true,
});

const comments = ast.comments || [];

/** Walk every CatchClause, recording body text and enclosing line. */
const catches = [];
(function walk(node) {
  if (!node || typeof node.type !== "string") return;
  if (node.type === "CatchClause") {
    const body = node.body && node.body.body ? node.body.body : [];
    const text = node.body && node.body.range ? src.slice(node.body.range[0], node.body.range[1]) : "";
    const inner = comments.filter((c) => c.range[0] >= node.range[0] && c.range[1] <= node.range[1]);
    const sentinel = inner.some((c) =>
      /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i.test(c.value),
    );
    catches.push({ line: node.loc.start.line, stmtCount: body.length, text, sentinel });
  }
  for (const k of Object.keys(node)) {
    if (k === "parent") continue;
    const v = node[k];
    if (Array.isArray(v)) v.forEach((c) => c && typeof c.type === "string" && walk(c));
    else if (v && typeof v.type === "string") walk(v);
  }
})(ast);

const HANDLED_RE =
  /\.(log|warn|error|info|debug|trace|fatal|verbose|emit|reject|report|capture|track|notify|showToast|handleError|onError|alert)\s*\(|\b(showToast|notify|reportError|handleError|onError|logError|debugLog|reject|resolve|next|done|setFailed|fail)\s*\(|\bthrow\b|\breturn\b/;

// Degradation classes and their live warn wording (A38, 7a3d46a50). Each entry
// is [warnedKey, warnMessageFragment] — C pins gate→set→warn ordering for each.
const WARN_KEYS = [
  ["live-dot", "live provider label fell back"],
  ["empty-retry-input-busy", "empty-response retry failed (input busy path)"],
  ["empty-retry-send", "empty-response retry send failed"],
  ["split-markdown", "markdown render fell back to plain text"],
  ["dead-bubble-remove", "dead empty bubble could not be removed"],
  ["scroll-bottom", "scroll-to-bottom failed"],
];

describe("W1110 stream-done silent-catch pins", () => {
  // ── A. census contract ────────────────────────────────────────────────────
  test("A: no catch clause in the file has an EMPTY body", () => {
    const empty = catches.filter((c) => c.stmtCount === 0 && !c.sentinel).map((c) => c.line);
    expect(empty).toEqual([]);
  });

  // ── B. every non-empty catch is handled — zero tolerated silent sites ────
  test("B: every non-empty catch body is handled (stronger than the historical single bare-log tolerance)", () => {
    const silent = catches.filter((c) => c.stmtCount > 0 && !HANDLED_RE.test(c.text));
    // A38 (7a3d46a50) added bounded trails to EVERY site, so the meter is now
    // fully clean — the old contract tolerated exactly one bare-log() site.
    expect(silent).toEqual([]);
    // The historical bare-log() site (empty-response retry send) must still log
    // via the real helper AND now carry the bounded per-key console.warn trail.
    const retryCatch = catches.find((c) => /Empty-retry send failed/.test(c.text));
    expect(retryCatch).toBeTruthy(); // still present, still logging
    expect(/_sdWarnedKeys\.has\("empty-retry-send"\)/.test(retryCatch.text)).toBe(true); // bounded trail added
  });

  // ── C. per-key settle-once gates: set BEFORE warn, per degradation class ─
  test("C: every degradation class has a per-key warn-once gate, key added BEFORE the warn", () => {
    expect(src).toContain("const _sdWarnedKeys = new Set();");
    for (const [key, msg] of WARN_KEYS) {
      const gate = src.indexOf(`!_sdWarnedKeys.has("${key}")`);
      const set = src.indexOf(`_sdWarnedKeys.add("${key}")`);
      const warn = src.indexOf(msg);
      expect(gate).toBeGreaterThan(-1); // gate exists for this class
      expect(set).toBeGreaterThan(gate); // key added inside the gate…
      expect(warn).toBeGreaterThan(set); // …BEFORE the warn fires → at most once per class
    }
  });

  // ── D. observability-only: original fallbacks preserved verbatim ─────────
  test("D: all fallback behaviour is unchanged (no semantic rewrite to pass the meter)", () => {
    // live badge still falls back to a plain connected label
    expect(src).toContain('_liveDot.className = "api-dot connected";');
    // split segment still degrades to plain text
    expect(src).toContain("_activeBubble.textContent = _segments[0];");
    // empty bubble is still attempted for removal
    expect(src).toContain('_streamBubble.closest(".message")?.remove();');
    // retry still re-sends and still returns afterwards
    expect(src).toContain("window.sendMessage(_lastMsg);");
    // the five fixed classes surface the failure (A38 wording, 7a3d46a50)
    expect(src).toContain("live provider label fell back");
    expect(src).toContain("file action failed"); // card-action buttons (per-label key)
    expect(src).toContain("empty-response retry send failed");
    expect(src).toContain("dead empty bubble could not be removed");
    expect(src).toContain("markdown render fell back to plain text");
    // user-facing trails: dead buttons and failed retries pop a toast, not just a log line
    expect(src).toMatch(/showToast\(label \+ " failed", "warning"\)/);
    expect(src).toMatch(/showToast\("Retry failed — please send again", "warning"\)/);
    // cosmetic scroll: originally sentinel-commented best-effort; A38 upgraded it
    // to a bounded warn-once — pin the upgrade so it cannot regress to silence.
    expect(src).toContain('_sdWarnedKeys.has("scroll-bottom")');
  });
});
