"use strict";
/**
 * Element grounding for the built-in browser.
 *
 * Ported from the reference computer-use browser toolset (claude-cu `browser-toolset/python/cdp_browser.py`, MIT):
 * instead of handing the model a CSS selector string and hoping it still matches when it runs, enumerate the interactive
 * elements ONCE per observation and give each a stable `ref_N`. The model then acts on a ref.
 *
 * Why it matters here: our `webClick` takes `selector|text|aria-label` and resolves that string at execution time. A page
 * that renames a button between observation and action costs a whole model step, and the model has no way to know what is
 * actually clickable before it guesses. The reference implementation solves both in ~20 lines of page JavaScript:
 *
 *   * it lists only rendered elements (a 0x0 element is not clickable whatever its markup says);
 *   * it keeps the ref→element map on `window`, so observation and action share one identity (a navigation drops it,
 *     which is correct: the old refs are meaningless on a new page);
 *   * it truncates names to 80 chars, which is the observation budget in miniature.
 *
 * This module is pure: it takes a Playwright `page`-like object with `evaluate(fn, arg)`.
 */

// Interactive elements worth naming. Headings are included on purpose: on a content page they are the landmarks a model
// uses to decide where it is.
const OBSERVE_JS = `(() => {
  const refs = (window.__yoyRefs ||= { next: 1, byRef: new Map(), byElement: new WeakMap() });
  const roles = { A: 'link', BUTTON: 'button', INPUT: 'textbox', SELECT: 'combobox', TEXTAREA: 'textbox' };
  const name = (el) => (el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || '')
    .trim().replace(/\\s+/g, ' ').slice(0, 80);
  const selector = 'h1, h2, h3, a[href], button, input, select, textarea, [role=button], [role=link]';
  const lines = [];
  for (const el of document.querySelectorAll(selector)) {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue; // not rendered → not actionable
    let ref = refs.byElement.get(el);
    if (!ref) { ref = 'ref_' + refs.next++; refs.byElement.set(el, ref); refs.byRef.set(ref, el); }
    const role = el.getAttribute('role') || roles[el.tagName] || 'heading';
    lines.push('- ' + role + ' "' + name(el) + '" [' + ref + ']');
  }
  return lines.join('\\n');
})()`;

// Resolve a ref to a viewport point, scrolling it into view first. Returns null when the ref is gone.
const RESOLVE_JS = `((ref) => {
  const el = window.__yoyRefs && window.__yoyRefs.byRef.get(ref);
  if (!el || !el.isConnected) return null;
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})($REF$)`;

const MAX_LINES = 400;

/** Enumerate the interactive elements of the current page as `role "name" [ref_N]` lines. */
async function observe(page) {
  if (!page || typeof page.evaluate !== "function") return { ok: false, error: "no browser page is open" };
  try {
    const text = await page.evaluate(OBSERVE_JS);
    const lines = String(text || "").split("\n").filter(Boolean);
    const shown = lines.slice(0, MAX_LINES);
    // Structured form of the same lines, so a merged observation across surfaces does not have to re-parse text.
    // Line shape is produced by OBSERVE_JS: - role "name" [ref_N]
    const items = [];
    for (const line of shown) {
      const m = /^- (\S+) "(.*)" \[ref_(\d+)\]$/.exec(line);
      if (m) items.push({ id: Number(m[3]), role: m[1], name: m[2] });
    }
    return {
      ok: true,
      count: lines.length,
      truncated: lines.length > MAX_LINES,
      elements: shown,
      items,
      text: shown.join("\n"),
    };
  } catch (e) {
    return { ok: false, error: `observe failed: ${(e && e.message) || e}` };
  }
}

/** Click the element a ref points at, by its centre point (the same action a human's click produces). */
async function clickRef(page, ref) {
  if (!page || typeof page.evaluate !== "function") return { ok: false, error: "no browser page is open" };
  if (!/^ref_\d+$/.test(String(ref || ""))) return { ok: false, error: `not a ref: ${ref}` };
  try {
    const point = await page.evaluate(RESOLVE_JS.replace("$REF$", JSON.stringify(ref)));
    if (!point) return { ok: false, error: `ref ${ref} is gone (page changed since the observation)` };
    await page.mouse.click(point.x, point.y);
    return { ok: true, ref, point };
  } catch (e) {
    return { ok: false, error: `clickRef failed: ${(e && e.message) || e}` };
  }
}

module.exports = { observe, clickRef, OBSERVE_JS, RESOLVE_JS, MAX_LINES };
