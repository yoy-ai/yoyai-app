/**
 * click-target-resolver.js — ONE owner for "which element did the caller mean?"
 *
 * ROOT CAUSE (2026-11-18, Google Ads lead-form incident):
 *   `page.click("text=Save")` resolved to the FIRST match in document order —
 *   the toolbar's "Save filters as new custom view" — instead of the Save button
 *   inside the open drawer. The call still returned `{ok: true}`, so the caller
 *   believed it had succeeded, retried, and spun for minutes.
 *
 * Three defects, all fixed here:
 *   1. NO SCOPE      — an open dialog/drawer must win over the page behind it.
 *   2. NO AMBIGUITY  — 2+ plausible matches must be reported, never silently picked.
 *   3. NO VERIFY     — a click that changes nothing is a suspect, not a success.
 *
 * Fail-open by contract: this module never throws to break an automation run.
 * Every silent path routes through _warnOnce so a swallowed fault stays visible.
 */

const _faults = new Map(); // label → { count, warned }
function _warnOnce(label, message) {
  const f = _faults.get(label) || { count: 0, warned: false };
  f.count += 1;
  _faults.set(label, f);
  if (f.warned) return;
  f.warned = true;
  console.warn(`[click-resolver] ${message}`);
}

// ── Candidate ranking (pure — unit-testable without a browser) ────────────────

const TAG_PRIORITY = {
  button: 60,
  "material-button": 60,
  "paper-button": 60,
  input: 55,
  a: 30,
};

/**
 * Text-fidelity tier for a candidate versus what the caller asked for.
 *   3 = exact match      2 = prefix      1 = substring      0 = unrelated
 * Two candidates in DIFFERENT tiers are never a tie — the more faithful text
 * wins outright. This is what keeps "Save" from being confused with
 * "Save filters as new custom view".
 */
function textTierOf(text, wantedText) {
  const wanted = (wantedText || "").trim().toLowerCase();
  const actual = (text || "").trim().toLowerCase();
  if (!wanted || !actual) return 0;
  if (actual === wanted) return 3;
  if (actual.startsWith(wanted)) return 2;
  if (actual.includes(wanted)) return 1;
  return 0;
}

/**
 * Score one candidate. Higher wins; 0 means "must not be clicked".
 * @param {object} c candidate from collectCandidatesInPage()
 * @param {object} opts { wantedText }
 */
function scoreCandidate(c, opts = {}) {
  if (!c || c.visible === false) return 0;
  if (c.disabled) return 0;

  let score = 0;

  // 1. Scope dominates: an element inside the open dialog/drawer is what the
  //    user is looking at. The page behind it is decoy content.
  if (c.inScope) score += 1000;

  // 2. Text fidelity — the discriminator that fixes this exact incident.
  //    "Save" must beat "Save filters as new custom view".
  const wanted = (opts.wantedText || "").trim().toLowerCase();
  const actual = (c.text || "").trim().toLowerCase();
  if (wanted) {
    if (actual === wanted) score += 300;
    else if (actual.startsWith(wanted)) score += 60;
    else if (actual.includes(wanted)) score += 20;
    else if (wanted.includes(actual) && actual) score += 10;
  }

  // 3. Clickability of the resolved element itself.
  if (c.role === "button" || c.tag === "button") score += TAG_PRIORITY.button;
  else if (TAG_PRIORITY[c.tag]) score += TAG_PRIORITY[c.tag];
  else if (c.type === "submit" || c.type === "button") score += TAG_PRIORITY.input;
  else score += 5;

  // 4. Geometry / obstruction.
  if (c.inViewport) score += 100;
  if (c.covered) score -= 250; // an overlay sits on top — clicking hits the overlay
  if (c.offscreen) score -= 60;

  // 5. Prefer the innermost matching element (most specific intent).
  score += Math.min(c.depth || 0, 20);

  return score;
}

/**
 * Rank candidates and decide whether the choice is safe.
 * Ambiguous = the top two are too close to call → the caller must choose.
 * @returns {{best: object|null, ranked: object[], ambiguous: boolean}}
 */
function rankCandidates(candidates, opts = {}) {
  const scored = (candidates || [])
    .map((c) => ({
      ...c,
      score: scoreCandidate(c, opts),
      tier: textTierOf(c.text, opts.wantedText),
    }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score);

  if (!scored.length) return { best: null, ranked: [], ambiguous: false };

  const best = scored[0];
  const runnerUp = scored[1];
  // Ambiguity requires BOTH of: same text-fidelity tier, and a score gap too
  // small to separate them. A different tier is a real distinction, not a tie —
  // that is exactly why an exact "Save" beats "Save filters as new custom view"
  // without being reported as ambiguous.
  const ambiguous =
    Boolean(runnerUp) && best.tier === runnerUp.tier && best.score - runnerUp.score < 400;

  return { best, ranked: scored, ambiguous };
}

// ── Open-dialog detection ────────────────────────────────────────────────────

const SCOPE_SELECTORS = [
  "[role=dialog]",
  "[aria-modal=true]",
  "material-dialog",
  "paper-dialog",
  "[class*=drawer]",
  "[class*=modal]",
  "[class*=Dialog]",
].join(",");

// ── Browser-side collection (runs INSIDE the page) ───────────────────────────
// Single-argument form so Playwright can serialise it directly — no `new
// Function`, which page CSP is allowed to block.
function collectCandidatesInPage(args) {
  const opts = args || {};
  const selector = opts.selector || "";
  const scopeSelector = opts.scopeSelector || "";
  const root = scopeSelector
    ? Array.from(document.querySelectorAll(scopeSelector))
        .filter((n) => n.offsetWidth || n.offsetHeight)
        .pop() || document
    : document;

  let nodes = [];
  try {
    if (/^xpath=|^\/\//.test(selector)) {
      const expr = selector.replace(/^xpath=/, "");
      const snap = document.evaluate(expr, root, null, 7, null); // ORDERED_NODE_SNAPSHOT
      for (let i = 0; i < snap.snapshotLength; i += 1) nodes.push(snap.snapshotItem(i));
    } else if (/^text=/.test(selector) || !/^[.#[]/.test(selector)) {
      const needle = selector.replace(/^text=/, "").trim().toLowerCase();
      const pool = root.querySelectorAll("button,a,[role=button],input,label,span,div,li,td,material-button");
      for (const el of pool) {
        const t = (el.textContent || "").trim();
        if (!t || t.length > 120) continue;
        if (t.toLowerCase().includes(needle)) nodes.push(el);
      }
    } else {
      nodes = Array.from(root.querySelectorAll(selector));
    }
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }

  const viewport = { w: window.innerWidth, h: window.innerHeight };
  const out = [];

  for (const el of nodes.slice(0, 40)) {
    const rect = el.getBoundingClientRect();
    if (!rect.width && !rect.height) continue; // not rendered

    const style = window.getComputedStyle(el);
    const visible =
      style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) !== 0;

    // Is the visual centre covered by another element (overlay / modal scrim)?
    let covered = false;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    if (cx >= 0 && cy >= 0 && cx <= viewport.w && cy <= viewport.h) {
      const top = document.elementFromPoint(cx, cy);
      covered = Boolean(top) && top !== el && !el.contains(top) && !top.contains(el);
    }

    let depth = 0;
    for (let p = el.parentElement; p; p = p.parentElement) depth += 1;

    out.push({
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute("role") || "",
      type: el.getAttribute("type") || "",
      text: (el.textContent || "").trim(),
      disabled: el.disabled === true || el.getAttribute("aria-disabled") === "true",
      visible,
      inScope: Boolean(scopeSelector),
      inViewport:
        rect.top >= 0 && rect.left >= 0 && rect.bottom <= viewport.h && rect.right <= viewport.w,
      offscreen: rect.bottom < 0 || rect.top > viewport.h,
      covered,
      depth,
      path: (() => {
        const parts = [];
        let cur = el;
        while (cur && cur.nodeType === 1 && parts.length < 5) {
          const parent = cur.parentElement;
          const idx = parent ? Array.prototype.indexOf.call(parent.children, cur) : 0;
          parts.unshift(`${cur.tagName.toLowerCase()}:nth-child(${idx + 1})`);
          cur = parent;
        }
        return parts.join(" > ");
      })(),
    });
  }

  return { candidates: out, scoped: Boolean(scopeSelector) && root !== document };
}

// ── Post-click verification ──────────────────────────────────────────────────

/** Cheap structural fingerprint of the page, used to prove a click changed something. */
async function snapshotSignature(page) {
  try {
    return await page.evaluate(() => {
      const dialogs = document.querySelectorAll(
        "[role=dialog],[aria-modal=true],material-dialog,paper-dialog",
      );
      const text = (document.body && document.body.innerText) || "";
      return `${location.href}|${text.length}|${dialogs.length}`;
    });
  } catch (e) {
    _warnOnce("signature", `page signature failed — verification will be skipped: ${e && e.message}`);
    return null;
  }
}

/**
 * true  = the page visibly changed (click almost certainly landed on the intent)
 * false = nothing changed — the element may have been the wrong one, or the
 *         action needs a different control. The caller should re-read state, NOT loop.
 */
async function verifyClickEffect(page, before) {
  if (!before) return true; // cannot prove either way — do not claim failure
  const after = await snapshotSignature(page);
  if (!after) return true;
  return after !== before;
}

// ── Resolver ─────────────────────────────────────────────────────────────────

/**
 * Build the most precise locator we can from a resolved candidate.
 * Exact-text (quoted) first — unquoted `text=` is substring matching, which is
 * the exact trap that caused the incident. CSS path is the fallback.
 */
function buildLocator(base, candidate) {
  const text = (candidate.text || "").trim();
  if (text && !/["\\]/.test(text)) {
    return base.locator(`text="${text}"`).first();
  }
  return base.locator(candidate.path).first();
}

function ambiguousResult(selector, ranked, where) {
  return {
    ok: false,
    error: `Ambiguous click target "${selector}" — ${ranked.length} matches ${where}; refusing to guess.`,
    ambiguous: true,
    candidates: ranked.slice(0, 8).map((c) => ({ text: c.text, score: c.score, path: c.path })),
    hint: "Re-call with a more specific selector (exact text, CSS id, or one of the candidate paths above).",
  };
}

// ── 4th defence: a dialog is open, so page chrome is DECOY content ───────────
// 2026-11-18 Google Ads lead-form incident, second flavour. Defences 1-3 still
// let the wrong click through when the dialog was open but the target sat below
// the fold of the dialog's own scroll container:
//   - pass 1 found zero in-scope candidates (control out of view / lazily rendered)
//   - pass 2 fell back to the whole page and matched the toolbar
//     "Save filters as new custom view"
//   - that button really does open a dialog, so verifyClickEffect saw a changed
//     signature and reported SUCCESS while the lead form was never saved.
// The invariant: with a dialog open, only the dialog may be clicked.

const MAX_DIALOG_SCROLL_PASSES = 4;

/**
 * Is the whole-page fallback allowed at all?
 * Never while a dialog/drawer is open — page-level matches are the decoy.
 * Pure so the rule is testable without a browser.
 */
function shouldTryPageFallback(state = {}) {
  return !state.dialogOpen;
}

/** Structured refusal the caller can act on, instead of clicking the page behind. */
function scopeMissResult(selector) {
  return {
    ok: false,
    scopeMiss: true,
    error: `"${selector}" not found inside the open dialog/drawer — refusing to click the page behind it.`,
    hint:
      "A dialog is open, so page-level matches are decoy content. The control is often below the fold or in a fixed footer of the dialog: scroll the dialog's own scroll container to the bottom, then re-read state (web_get_text / web_agent_screenshot) before retrying.",
  };
}

/**
 * Browser-side: scroll every overflowing container inside the open dialog.
 * Returns { scrolled, containers } — scrolled:false means nothing moved, i.e.
 * the dialog is already at its end and the caller should stop retrying.
 * Single-argument form so Playwright can serialise it directly (no `new Function`,
 * which page CSP may block).
 */
function scrollDialogInPage(args) {
  const opts = args || {};
  const scopeSelector = opts.scopeSelector || "";
  const fraction = opts.fraction || 0.85;
  const roots = Array.from(document.querySelectorAll(scopeSelector)).filter(
    (n) => n.offsetWidth || n.offsetHeight,
  );
  if (!roots.length) return { scrolled: false, containers: 0 };
  let moved = false;
  let containers = 0;
  for (const root of roots) {
    const pool = [root, ...root.querySelectorAll("*")];
    for (const node of pool) {
      if (node.scrollHeight <= node.clientHeight + 8) continue;
      containers += 1;
      const before = node.scrollTop;
      const delta = Math.max(160, Math.floor(node.clientHeight * fraction));
      node.scrollTop = Math.min(before + delta, node.scrollHeight);
      if (node.scrollTop !== before) moved = true;
    }
  }
  return { scrolled: moved, containers };
}

/**
/* --- Scoped (dialog) collection ------------------------------------------- */

/** Pass 1 probe. A throw is not fatal: the caller degrades to whole-page. */
async function _collectScoped(page, selector) {
  try {
    return await page.evaluate(collectCandidatesInPage, {
      selector,
      scopeSelector: SCOPE_SELECTORS,
    });
  } catch (e) {
    _warnOnce(
      "scoped-collect",
      `scoped collection failed — falling back to whole page: ${e && e.message}`,
    );
    return null;
  }
}

/**
 * Rank a candidate list collected inside the open dialog and build the answer.
 * Returns null when nothing is usable, so the caller can try the scroll defence.
 */
function _pickScoped(page, selector, candidates, wantedText, signature, scope) {
  const { best, ranked, ambiguous } = rankCandidates(candidates, { wantedText });
  if (!best) return null;
  if (ambiguous) return ambiguousResult(selector, ranked, "inside the open dialog");
  const base = page.locator(SCOPE_SELECTORS).last();
  return { ok: true, locator: buildLocator(base, best), scope, signature };
}

/**
 * Pass 1b — 4th defence. A dialog is open but nothing usable matched inside it:
 * scroll the dialog's own containers and re-probe before giving up.
 * Returns null when the dialog cannot move any further (scope miss upstream).
 */
async function _scrollAndReprobe(page, selector, wantedText, signature) {
  for (let pass = 0; pass < MAX_DIALOG_SCROLL_PASSES; pass += 1) {
    let moved = false;
    try {
      const s = await page.evaluate(scrollDialogInPage, { scopeSelector: SCOPE_SELECTORS });
      moved = Boolean(s && s.scrolled);
    } catch (e) {
      _warnOnce("dialog-scroll", `dialog scroll failed — treating as scope miss: ${e && e.message}`);
      return null;
    }
    if (!moved) return null;

    let retry = null;
    try {
      retry = await page.evaluate(collectCandidatesInPage, {
        selector,
        scopeSelector: SCOPE_SELECTORS,
      });
    } catch (e) {
      _warnOnce("dialog-reprobe", `re-probe after scroll failed — scope miss: ${e && e.message}`);
      return null;
    }

    const hit = _pickScoped(
      page,
      selector,
      (retry && retry.candidates) || [],
      wantedText,
      signature,
      "dialog-after-scroll",
    );
    if (hit) return hit;
  }
  return null;
}

/* --- Whole-page pass ------------------------------------------------------ */

/** Pass 2 — whole page. Reached ONLY when no dialog is open at all. */
async function _resolveOnPage(page, selector, wantedText, signature) {
  const whole = await page.evaluate(collectCandidatesInPage, { selector, scopeSelector: "" });
  if (!whole || whole.error) {
    return {
      ok: false,
      error: `Selector could not be parsed: ${(whole && whole.error) || "unknown"}`,
    };
  }

  const candidates = whole.candidates || [];
  if (!candidates.length) {
    return {
      ok: false,
      error: `No element matched "${selector}"`,
      candidates: [],
      hint: "Take a screenshot (web_agent_screenshot) and re-identify the target.",
    };
  }

  const { best, ranked, ambiguous } = rankCandidates(candidates, { wantedText });
  if (!best) {
    return { ok: false, error: `No clickable element matched "${selector}"`, candidates: [] };
  }
  if (ambiguous) return ambiguousResult(selector, ranked, "on the page");

  return { ok: true, locator: buildLocator(page, best), scope: "page", signature };
}

/**
 * Resolve the element the caller means, scoped to the open dialog when there is one.
 * @returns {{ok: true, locator, scope, signature}
 *          | {ok: false, error, ambiguous?, candidates?, hint?}}
 */
async function resolveClickTarget(page, selector, opts = {}) {
  if (!page) return { ok: false, error: "resolveClickTarget: no page" };
  if (!selector) return { ok: false, error: "resolveClickTarget: empty selector" };

  const signature = await snapshotSignature(page);
  const wantedText = selector.replace(/^text=/, "");

  // Pass 1 — inside the topmost open dialog/drawer: that is what the user sees.
  const scoped = await _collectScoped(page, selector);
  const dialogOpen = Boolean(scoped && !scoped.error && scoped.scoped);

  if (dialogOpen) {
    const insideHit = _pickScoped(
      page,
      selector,
      scoped.candidates || [],
      wantedText,
      signature,
      "dialog",
    );
    if (insideHit) return insideHit;

    const afterScroll = await _scrollAndReprobe(page, selector, wantedText, signature);
    if (afterScroll) return afterScroll;
  }

  // Hard invariant: with a dialog open, the page behind it is never clickable.
  if (!shouldTryPageFallback({ dialogOpen })) return scopeMissResult(selector);

  return _resolveOnPage(page, selector, wantedText, signature);
}

module.exports = {
  SCOPE_SELECTORS,
  textTierOf,
  scoreCandidate,
  rankCandidates,
  collectCandidatesInPage,
  snapshotSignature,
  verifyClickEffect,
  resolveClickTarget,
  buildLocator,
  shouldTryPageFallback,
  scopeMissResult,
  scrollDialogInPage,
  MAX_DIALOG_SCROLL_PASSES,
  _warnOnce,
};
