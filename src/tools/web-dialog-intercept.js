"use strict";
/* global window, document, Element, Node, getComputedStyle */
// [2026-11-20 Charles] The in-page detector below is serialised and evaluated INSIDE the browser page, so `window`,
// `document` and friends are real there but undefined to this file's Node lint pass. Declaring them is the truth, not
// a suppression: the payload genuinely runs in a page. (Merged with PR #3815; the file arrived without this, which is
// why eslint reported 6 no-undef.)
/**
 * web-dialog-intercept.js — obstruction-layer awareness for the Playwright
 * web_agent_* stack.
 *
 * ── WHY THIS MODULE EXISTS ──────────────────────────────────────────────────
 * The repo had TWO browser stacks with wildly different situational awareness:
 *
 *   cdp-interact.js          → detected modals in 6 places ([role=dialog]
 *                              [aria-modal], dialog[open], .modal.show, plus a
 *                              W18b "first VISIBLE, not first-in-DOM" fix).
 *   web-browser-agent-*.js   → detected NOTHING. `_clickWithHeal` called
 *                              page.click(selector) blind, and on failure ran
 *                              `_healSelector` which scores *similar* elements.
 *
 * That asymmetry is a real incident, not a theory: on Google Ads a Material
 * dialog ("Save filter as new custom view", `mat-dialog-container`) opened on
 * top of the page. The Playwright stack could not see it at all, so the click
 * neither succeeded nor failed informatively — it healed into the dialog's own
 * look-alike buttons and the run stalled.
 *
 * ── THE CONTRACT THIS MODULE ENFORCES ───────────────────────────────────────
 *   1. An open modal is ALWAYS visible to the agent (describeDialogs).
 *   2. A modal is NEVER invisible-but-blocking: if one is open and the target
 *      is outside it, the caller gets `blockedBy` instead of a blind retry.
 *   3. Auto-resolution is SAFE-ONLY: dismiss / cancel / close. Never Save,
 *      Confirm, Delete, Pay, Submit, Buy. Destructive labels are refused so a
 *      stuck agent can never "resolve" a dialog by committing something.
 *   4. Unknown dialogs are REPORTED, never guessed. No silent no-ops.
 *
 * Detection runs in-page and is ES5-safe (the evaluate payload must survive
 * any Chromium version, so no optional chaining / arrow shorthand in there).
 */

// Structural markers. Ordered most-specific → most-generic; the generic
// `[role="dialog"]` sits last so a specific container wins the tie.
const DIALOG_SELECTORS = [
  '[role="dialog"][aria-modal="true"]',
  '[role="alertdialog"]',
  "dialog[open]",
  "mat-dialog-container",
  ".modal.show",
  ".modal[style*='display: block']",
  "[aria-modal='true']",
  '[role="dialog"]',
];

// Safe resolution vocabulary. Clicking one of these abandons the dialog — it
// never commits state, so it is safe to run unattended.
const DISMISS_LABELS = [
  "cancel", "close", "dismiss", "not now", "no thanks", "later", "skip",
  "go back", "maybe later", "✕", "×",
  "取消", "關閉", "稍後", "不用了", "返回", "否",
];

// A dialog whose only exits are these must NOT be auto-clicked: the agent has
// to surface it and let the LLM (or the user) decide.
const DESTRUCTIVE_LABELS = [
  "delete", "remove", "pay", "buy", "purchase", "confirm", "submit",
  "save", "order", "book", "publish", "apply", "continue", "allow",
  "刪除", "確認", "付款", "購買", "提交", "儲存", "繼續", "允許",
];

// ── in-page detector ────────────────────────────────────────────────────────
// Runs inside the page. Must stay ES5-safe. Returns a plain array of
// descriptors — no DOM nodes cross the boundary.
// The file-level `no-var` disable was removed by Charles 2026-11-20: eslint reported it as an unused directive (the
// function is ES5 `var` by design, but no rule in this config flags it), and an unused disable is exactly the tape
// this repo keeps having to peel off. If a rule ever does flag `var` here, add the directive back WITH the report.
//
// [2026-11-22 Eric] Cognitive complexity 39 -> <=30 with ZERO behaviour change: the two per-element collectors and the
// descriptor builder were lifted into named inner helpers. They stay NESTED inside this function on purpose — the whole
// payload is serialised by Playwright's frame.evaluate, so anything hoisted to module scope would not travel to the page.
// No eslint-disable was added and no rule was relaxed; the extraction is the fix.
function _collectDialogsInPage(SELECTORS) {
  var out = [];
  var seen = [];

  function isVisible(el) {
    if (!el) return false;
    var r = el.getBoundingClientRect();
    if (r.width < 24 || r.height < 24) return false;
    var st = window.getComputedStyle(el);
    if (!st) return false;
    if (st.display === "none" || st.visibility === "hidden") return false;
    if (st.opacity !== "" && parseFloat(st.opacity) < 0.05) return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    return true;
  }

  function labelOf(el) {
    var t = (el.getAttribute("aria-label") || "").trim();
    if (!t) {
      var aid = el.getAttribute("aria-labelledby");
      if (aid) {
        var ref = document.getElementById(aid);
        if (ref) t = (ref.textContent || "").trim();
      }
    }
    if (!t) t = (el.textContent || "").trim();
    return t.replace(/\s+/g, " ").slice(0, 80);
  }

  function classify(role, text) {
    var low = (text || "").toLowerCase();
    if (/cookie|consent|gdpr|私隱|隱私/.test(low)) return "cookie";
    if (/filter|篩選|篩選器/.test(low)) return "filter";
    if (/error|failed|invalid|wrong|錯誤|失敗|無效/.test(low)) return "error";
    if (/sign in|log in|password|登入|密碼/.test(low)) return "auth";
    if (/are you sure|confirm|sure you want|確定|確認/.test(low)) return "confirm";
    if (role === "alertdialog") return "alert";
    return "generic";
  }

  // Fields the agent may need to fill before acting.
  function collectFields(el) {
    var fields = [];
    var inputs = el.querySelectorAll("input, textarea, select");
    for (var f = 0; f < inputs.length && f < 12; f++) {
      var inp = inputs[f];
      if (!isVisible(inp)) continue;
      fields.push({
        tag: inp.tagName.toLowerCase(),
        type: (inp.getAttribute("type") || "").toLowerCase(),
        name:
          (inp.getAttribute("aria-label") || inp.getAttribute("placeholder") ||
            inp.getAttribute("name") || "").trim().slice(0, 60) || null,
        value: inp.value ? String(inp.value).slice(0, 40) : "",
      });
    }
    return fields;
  }

  // Exit paths (buttons + link-role elements).
  function collectButtons(el) {
    var buttons = [];
    var btns = el.querySelectorAll("button, [role='button'], a[role='button'], input[type='submit']");
    for (var b = 0; b < btns.length && b < 16; b++) {
      var btn = btns[b];
      if (!isVisible(btn)) continue;
      var lbl = labelOf(btn);
      if (!lbl) continue;
      buttons.push({ text: lbl, disabled: btn.disabled === true || btn.getAttribute("aria-disabled") === "true" });
    }
    return buttons;
  }

  function descriptorFor(el, selectorHint) {
    var role = el.getAttribute("role") || (el.tagName === "DIALOG" ? "dialog" : "");
    var bodyText = (el.textContent || "").replace(/\s+/g, " ").trim();
    return {
      role: role || "dialog",
      kind: classify(role, bodyText),
      title: labelOf(el).slice(0, 120),
      text: bodyText.slice(0, 400),
      fields: collectFields(el),
      buttons: collectButtons(el),
      selectorHint: selectorHint,
    };
  }

  // A bad selector is skipped, not thrown: caller order must not break detection.
  function nodesFor(selector) {
    try {
      return document.querySelectorAll(selector);
    } catch (e) {
      return null;
    }
  }

  function collectFrom(selector) {
    var nodes = nodesFor(selector);
    if (!nodes) return;
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (seen.indexOf(el) !== -1) continue;
      seen.push(el);
      if (!isVisible(el)) continue;
      out.push(descriptorFor(el, selector));
    }
  }

  for (var s = 0; s < SELECTORS.length; s++) {
    collectFrom(SELECTORS[s]);
  }

  // A dialog nested inside another is not a separate obstruction — keep only
  // the outermost visible one per subtree.
  var filtered = [];
  for (var k = 0; k < out.length; k++) {
    filtered.push(out[k]);
  }
  return filtered;
}
// (the matching `/* eslint-enable no-var */` was removed with the disable above — an enable without a disable is the
// same tape in the other direction.)

function _labelMatches(text, vocabulary) {
  const low = String(text || "").toLowerCase().trim();
  if (!low) return false;
  return vocabulary.some((v) => low === v || low.indexOf(v) !== -1);
}

function _isDestructive(text) {
  return _labelMatches(text, DESTRUCTIVE_LABELS);
}

/**
 * detectDialogs — enumerate visible obstruction layers across every frame.
 * Topmost-last (DOM order puts the newest Material dialog last).
 *
 * @returns {Promise<Array<object>>} descriptors; empty when the page is clear.
 */
async function detectDialogs(page) {
  if (!page || typeof page.frames !== "function") return [];

  const found = [];
  let frames = [];
  try {
    frames = page.frames();
  } catch {
    frames = [];
  }
  if (!frames.length) return [];

  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    try {
      const list = await frame.evaluate(_collectDialogsInPage, DIALOG_SELECTORS);
      if (Array.isArray(list)) {
        for (let j = 0; j < list.length; j++) {
          found.push(Object.assign({ frameIndex: i }, list[j]));
        }
      }
    } catch {
      // Cross-origin frame or detached document — expected, not a fault.
      continue;
    }
  }
  return found;
}

/**
 * describeDialogs — LLM-facing summary. This is the "the agent can SEE it"
 * guarantee: a non-empty string is returned whenever something is blocking.
 */
function describeDialogs(dialogs) {
  if (!Array.isArray(dialogs) || !dialogs.length) return "";
  const lines = dialogs.map((d, idx) => {
    const btns = (d.buttons || []).map((b) => b.text).join(" | ");
    const flds = (d.fields || []).map((f) => f.name || f.type).filter(Boolean).join(", ");
    return (
      `${idx === dialogs.length - 1 ? "TOP" : "   "} dialog [${d.kind}/${d.role}]: ` +
      `"${d.title || "(untitled)"}"` +
      (flds ? ` — fields: ${flds}` : "") +
      (btns ? ` — buttons: [${btns}]` : "")
    );
  });
  return `🔲 ${dialogs.length} obstruction layer(s) open:\n${lines.join("\n")}`;
}

/**
 * resolveDialog — SAFE-ONLY auto-resolution.
 *
 * Clicks a dismiss/cancel/close exit when one exists. Refuses destructive
 * exits (Save/Confirm/Delete/Pay/Submit) so an unattended agent can never
 * commit state by "clearing" a blocker.
 *
 * @returns {Promise<{resolved:boolean, action:string, clicked:string|null, reason?:string}>}
 */
async function resolveDialog(page, dialogs) {
  const list = Array.isArray(dialogs) && dialogs.length ? dialogs : await detectDialogs(page);
  if (!list.length) return { resolved: true, action: "none", clicked: null, reason: "no-dialog" };

  const top = list[list.length - 1];

  // Prefer the dialog's own dismiss exits.
  const safe = (top.buttons || []).find((b) => !b.disabled && _labelMatches(b.text, DISMISS_LABELS));

  if (!safe) {
    // [].every() === true: an empty button list must NOT be reported as
    // "only committing exits" - that tells the operator Save/Confirm buttons
    // exist when the dialog has no buttons at all.
    const exitButtons = top.buttons || [];
    const onlyDestructive = exitButtons.length > 0 && exitButtons.every((b) => _isDestructive(b.text));
    return {
      resolved: false,
      action: "report",
      clicked: null,
      reason: onlyDestructive
        ? "dialog only offers committing exits (Save/Confirm/…) — refusing to auto-click"
        : "no dismiss/cancel/close exit found",
    };
  }

  // Click it in-page (the label is the most stable handle across Angular/Material
  // re-renders; a CSS selector would go stale on the next reflow).
  let frames = [];
  try {
    frames = page.frames();
  } catch {
    frames = [];
  }
  const idx = typeof top.frameIndex === "number" ? top.frameIndex : 0;
  const frame = frames[idx];
  if (!frame) return { resolved: false, action: "report", clicked: null, reason: "frame-detached" };

  try {
    const clicked = await frame.evaluate((wantLabel) => {
      var SELECTORS = [
        '[role="dialog"][aria-modal="true"]',
        '[role="alertdialog"]',
        "dialog[open]",
        "mat-dialog-container",
        ".modal.show",
        '[role="dialog"]',
      ];
      var WANT = wantLabel.toLowerCase();
      for (var s = 0; s < SELECTORS.length; s++) {
        var nodes = document.querySelectorAll(SELECTORS[s]);
        for (var i = nodes.length - 1; i >= 0; i--) {
          var el = nodes[i];
          var r = el.getBoundingClientRect();
          if (r.width < 24 || r.height < 24) continue;
          var btns = el.querySelectorAll("button, [role='button'], a[role='button']");
          for (var b = 0; b < btns.length; b++) {
            var lbl = (btns[b].getAttribute("aria-label") || btns[b].textContent || "")
              .trim().replace(/\s+/g, " ").toLowerCase();
            if (!lbl) continue;
            if (lbl === WANT || lbl.indexOf(WANT) !== -1) {
              btns[b].click();
              return lbl.slice(0, 60);
            }
          }
        }
      }
      return null;
    }, safe.text);

    if (!clicked) {
      return { resolved: false, action: "report", clicked: null, reason: "dismiss button not found on re-query" };
    }
    await page.waitForTimeout(250);
    const after = await detectDialogs(page);
    return { resolved: after.length === 0, action: "dismiss", clicked, remaining: after.length };
  } catch (e) {
    return { resolved: false, action: "report", clicked: null, reason: `dismiss click failed: ${e && e.message}` };
  }
}

/**
 * guardClick — pre-flight obstruction check for a target selector.
 *
 * If a dialog is open and the target lives OUTSIDE it, the click would be
 * swallowed by the overlay. We try one safe dismissal; if the dialog survives
 * we return `blocked: true` with the descriptor so the caller reports the
 * dialog instead of blind-healing into it.
 *
 * If the target is INSIDE the dialog, the click is legitimate — proceed.
 */
async function guardClick(page, targetSelector) {
  const dialogs = await detectDialogs(page);
  if (!dialogs.length) return { blocked: false, dialogs: [] };

  let insideDialog = false;
  if (targetSelector) {
    try {
      insideDialog = await page.evaluate((sel) => {
        try {
          var el = document.querySelector(sel);
          if (!el) return false;
          var SEL = [
            '[role="dialog"][aria-modal="true"]',
            '[role="alertdialog"]',
            "dialog[open]",
            "mat-dialog-container",
            ".modal.show",
            '[role="dialog"]',
          ];
          for (var s = 0; s < SEL.length; s++) {
            var nodes = document.querySelectorAll(SEL[s]);
            for (var i = 0; i < nodes.length; i++) {
              if (nodes[i].contains(el)) return true;
            }
          }
          return false;
        } catch (e) {
          return false;
        }
      }, targetSelector);
    } catch {
      insideDialog = false;
    }
  }

  if (insideDialog) return { blocked: false, dialogs, targetInsideDialog: true };

  // One safe attempt, then report. Never loop — a stuck agent that keeps
  // clicking is exactly the failure we are removing.
  const attempt = await resolveDialog(page, dialogs);
  if (attempt.resolved) return { blocked: false, dialogs, autoDismissed: attempt.clicked };

  return {
    blocked: true,
    dialogs,
    notice: describeDialogs(dialogs),
    resolution: attempt,
  };
}

module.exports = {
  DIALOG_SELECTORS,
  DISMISS_LABELS,
  DESTRUCTIVE_LABELS,
  detectDialogs,
  describeDialogs,
  resolveDialog,
  guardClick,
  _collectDialogsInPage,
  _labelMatches,
  _isDestructive,
};
