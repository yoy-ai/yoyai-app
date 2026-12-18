/**
 * ax-tree-resolver.js — [BU-gap U4] G5 AX-tree fallback resolver.
 *
 * BU mirror: browser-use grounds clicks through the accessibility tree
 * (getFullAXTree -> backendNodeId -> BoxModel -> click) when DOM selectors
 * miss. YOY's agent lane is Playwright-selector + self-heal; when BOTH the
 * original scoped click and _healSelector fail, the informed error used to
 * carry only DOM-scraped candidates. This module adds one last honest
 * fallback: probe the accessibility snapshot, propose role+name locators,
 * and make a single bounded click attempt before giving up.
 *
 * Contract:
 *   - best-effort: NEVER throws to callers; snapshot failure -> {ok:false,reason}
 *   - bounded: snapshot probe races AX_TIMEOUT_MS, no retry loop, timer cleared
 *   - additive module ONLY — zero edits to healing/cache/privacy-filter paths
 *   - suggested selectors are Playwright role selectors: role=button[name="Sign in"]
 *   - names are escaped for the locator grammar (embedded quotes doubled)
 */

const CLICKABLE_ROLES = new Set([
  "button",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "option",
  "checkbox",
  "radio",
  "switch",
  "combobox",
  "textbox",
  "searchbox",
]);

// Bounded snapshot probe. BU capture/captcha constants all carry their
// provenance; this mirrors that discipline: one shot, 4s ceiling, no loop.
const AX_TIMEOUT_MS = 4000;

function escapeName(name) {
  return String(name).replace(/"/g, '\\"');
}

/**
 * Pure: walk an accessibility snapshot tree, rank clickable nodes whose
 * accessible name matches label. Exposed for direct unit testing.
 * Scoring: exact 100 > prefix 85 > substring 70. Depth-first, capped.
 */
function axCandidatesFromSnapshot(snapshot, labelText, maxCandidates = 5) {
  if (!snapshot || typeof snapshot !== "object") return [];
  const label = String(labelText || "")
    .trim()
    .toLowerCase();
  if (!label) return [];
  const out = [];
  const stack = [snapshot];
  while (stack.length) {
    const node = stack.pop();
    if (node && typeof node === "object") {
      const role = String(node.role || "");
      const name = String(node.name || "");
      const nl = name.trim().toLowerCase();
      if (role && name && nl && CLICKABLE_ROLES.has(role)) {
        let score = 0;
        if (nl === label) score = 100;
        else if (nl.startsWith(label) || label.startsWith(nl)) score = 85;
        else if (nl.includes(label) || label.includes(nl)) score = 70;
        if (score > 0) {
          out.push({
            role,
            name,
            score,
            selector: `role=${role}[name="${escapeName(name)}"]`,
          });
        }
      }
      if (Array.isArray(node.children)) {
        for (const c of node.children) stack.push(c);
      }
    }
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, maxCandidates);
}

/**
 * Probe the live page's accessibility snapshot. Bounded + never throws.
 * @returns {Promise<{ok:true,snapshot:object}|{ok:false,reason:string}>}
 */
async function axSnapshot(page) {
  let timer = null;
  try {
    if (!page || typeof page.accessibility?.snapshot !== "function") {
      return { ok: false, reason: "page.accessibility unavailable" };
    }
    const snap = await Promise.race([
      page.accessibility.snapshot(),
      new Promise((_, rej) => {
        timer = setTimeout(() => rej(new Error("ax snapshot timeout")), AX_TIMEOUT_MS);
      }),
    ]);
    if (!snap) return { ok: false, reason: "empty snapshot" };
    return { ok: true, snapshot: snap };
  } catch (e) {
    return { ok: false, reason: e && e.message ? String(e.message) : "snapshot failed" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Resolve a click target via the accessibility tree, label-driven.
 * @returns click attempt result for the caller's informed error path:
 *   {ok:true, clicked:true, selector, role, name, via:'ax-tree'} on success
 *   {ok:false, candidates:[], reason, hint} otherwise (candidates may be
 *   non-empty when a match exists but the click did not land — the caller
 *   should surface them to the LLM instead of guessing).
 */
async function axResolveClickTarget(page, { label = "", tryClick = true, maxCandidates = 5 } = {}) {
  const probe = await axSnapshot(page);
  if (!probe.ok) {
    return {
      ok: false,
      candidates: [],
      reason: probe.reason,
      hint: "Take a screenshot (web_agent_screenshot) and re-identify the target.",
    };
  }
  const candidates = axCandidatesFromSnapshot(probe.snapshot, label, maxCandidates);
  if (!candidates.length) {
    return {
      ok: false,
      candidates: [],
      reason: `no accessible clickable named "${label}"`,
      hint: "Take a screenshot (web_agent_screenshot) and re-identify the target.",
    };
  }
  const best = candidates[0];
  if (tryClick && best.score >= 70) {
    try {
      await page.locator(best.selector).click({ timeout: 5000 });
      return {
        ok: true,
        clicked: true,
        selector: best.selector,
        role: best.role,
        name: best.name,
        via: "ax-tree",
      };
    } catch (e) {
      return {
        ok: false,
        candidates,
        reason: `AX candidate click failed: ${e && e.message}`,
        hint: "Top AX matches listed in axCandidates — retry with one of those role/name selectors.",
      };
    }
  }
  return {
    ok: false,
    candidates,
    reason: "below auto-click threshold",
    hint: "Top AX matches listed in axCandidates — retry with one of those role/name selectors.",
  };
}

module.exports = {
  axResolveClickTarget,
  axCandidatesFromSnapshot,
  CLICKABLE_ROLES,
  AX_TIMEOUT_MS,
  escapeName,
};
