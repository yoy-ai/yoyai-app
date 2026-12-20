// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
// [re-anchor 2026-11-12 — PR #1792 chat-web re-stamp] deploy/chat-web/index.html touched (build id 78a1381687 re-stamp + sw.js, no DOM/hook change). Pin assertions re-verified green (161/161) in this change; no assertion change required.

/**
 * W152 — NOTICE CENTRE: notices live in the Account tab, never over the chat.
 *
 * Boss directive 2026-10-21:
 *   "唔應該無啦啦 pop up 出嚟囉，因為你 pop up 嘅地方又遮住咗一個 typing 嘅 feel"
 *
 * The defect this pins: `.yoy-dt-nudge` is `position: fixed` (viewport-relative
 * regardless of parent) AND was appended to `document.body` — a banner pinned to
 * the bottom-right corner, permanently covering the chat input.
 *
 * These tests fail if anyone re-introduces a body-level notice.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import path from "path";

const require = createRequire(import.meta.url);
// __dirname is <repo>/src/tests/unit → three levels up is the repo root.
const ROOT = path.resolve(__dirname, "../../..");
const R = (p) => path.join(ROOT, p);

// The nudge module talks to the i18n table for direction. Provide a no-op so
// the display path is exercised without pulling in the whole pricing table.
globalThis.YOY_PRICING_I18N = globalThis.YOY_PRICING_I18N || {
  isRTL: () => false,
  applyDirection: () => {},
};

// --- minimal fake DOM -------------------------------------------------------
function makeEl(tag) {
  const attrs = {};
  const el = {
    tagName: tag,
    id: "",
    className: "",
    textContent: "",
    children: [],
    parentNode: null,
    style: {},
    firstChild: null,
    setAttribute(k, v) {
      attrs[k] = String(v);
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
    },
    removeAttribute(k) {
      delete attrs[k];
    },
    appendChild(child) {
      if (child && typeof child === "object") {
        child.parentNode = el;
        el.children.push(child);
        el.firstChild = el.children[0] || null;
      }
      return child;
    },
    removeChild(child) {
      const i = el.children.indexOf(child);
      if (i >= 0) el.children.splice(i, 1);
      if (child) child.parentNode = null;
      el.firstChild = el.children[0] || null;
      return child;
    },
    querySelectorAll() {
      return [];
    },
  };
  return el;
}

function makeDoc(hostIds) {
  const body = makeEl("body");
  const map = {};
  body.appendChild = function (child) {
    if (child && typeof child === "object") {
      child.parentNode = body;
      body.children.push(child);
      body.firstChild = body.children[0] || null;
    }
    return child;
  };
  (hostIds || []).forEach((id) => {
    const el = makeEl("div");
    el.id = id;
    map[id] = el;
    body.appendChild(el);
  });
  return {
    body,
    _map: map,
    getElementById(id) {
      return map[id] || null;
    },
    createElement(tag) {
      return makeEl(tag);
    },
  };
}

// ---------------------------------------------------------------------------

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("W152 notice-centre module", () => {
  let centre;

  beforeEach(() => {
    delete require.cache[require.resolve(R("src/renderer/js/notice-centre.js"))];
    centre = require(R("src/renderer/js/notice-centre.js"));
  });

  it("exposes the host and badge ids production mounts", () => {
    expect(centre.HOST_ID).toBe("acc-notice-centre-host");
    expect(centre.BADGE_ID).toBe("acc-notice-centre-badge");
    expect(centre.UNREAD_ATTR).toBe("data-notice-unread");
  });

  it("host() returns the account container when mounted", () => {
    const d = makeDoc(["acc-notice-centre-host"]);
    expect(centre.host(d)).toBe(d.getElementById("acc-notice-centre-host"));
  });

  it("host() returns null when the account screen is not mounted — never body", () => {
    const d = makeDoc([]);
    expect(centre.host(d)).toBe(null);
    // The whole point: no silent fallback to document.body.
    expect(centre.host(d)).not.toBe(d.body);
  });

  it("never throws when there is no document at all", () => {
    expect(() => centre.host(null)).not.toThrow();
    expect(() => centre.setUnread(3, null)).not.toThrow();
    expect(() => centre.refresh(null)).not.toThrow();
    expect(() => centre.markAllRead(null)).not.toThrow();
    expect(centre.host(null)).toBe(null);
  });

  it("setUnread clamps negatives to 0 instead of showing a lie", () => {
    const d = makeDoc(["acc-notice-centre-badge"]);
    expect(centre.setUnread(-5, d)).toBe(0);
    expect(d.getElementById("acc-notice-centre-badge").textContent).toBe("0");
  });

  it("setUnread renders 99+ past ninety-nine", () => {
    const d = makeDoc(["acc-notice-centre-badge"]);
    expect(centre.setUnread(1000, d)).toBe(1000);
    expect(d.getElementById("acc-notice-centre-badge").textContent).toBe("99+");
  });

  it("setUnread hides the badge at zero and shows it above zero", () => {
    const d = makeDoc(["acc-notice-centre-badge"]);
    const badge = d.getElementById("acc-notice-centre-badge");
    centre.setUnread(0, d);
    expect(badge.style.display).toBe("none");
    centre.setUnread(2, d);
    expect(badge.style.display).toBe("");
    expect(badge.textContent).toBe("2");
  });

  it("getUnread round-trips what setUnread painted", () => {
    const d = makeDoc(["acc-notice-centre-badge"]);
    centre.setUnread(7, d);
    expect(centre.getUnread(d)).toBe(7);
    centre.setUnread(0, d);
    expect(centre.getUnread(d)).toBe(0);
  });
});

describe("W152 the popups are gone (source contract)", () => {
  const MODULES = [
    "src/renderer/js/entitlement-nudge.js",
    "src/renderer/js/signup-offer.js",
    "src/renderer/js/referral-bridge-status.js",
  ];

  it.each(MODULES)("%s never appends to document.body", (rel) => {
    const src = fs.readFileSync(R(rel), "utf8");
    expect(src).not.toMatch(/body\s*\.\s*appendChild/);
    expect(src).not.toMatch(/doc\s*\.\s*body\s*\.\s*appendChild/);
  });

  it.each(MODULES)("%s resolves the notice centre host instead", (rel) => {
    const src = fs.readFileSync(R(rel), "utf8");
    const mentionsCentre = src.includes("acc-notice-centre-host");
    const usesOwnAccountHost = /acc-referral-[a-z-]+-host/.test(src);
    expect(mentionsCentre || usesOwnAccountHost).toBe(true);
  });

  it("notice-centre.js itself never touches body", () => {
    const src = fs.readFileSync(R("src/renderer/js/notice-centre.js"), "utf8");
    // Strip comments first — the doc comment legitimately SAYS "document.body".
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/body\s*\.\s*appendChild/);
  });
});

describe("W152 nudge renders into the notice centre, not the page", () => {
  let nudge;
  beforeEach(() => {
    delete require.cache[require.resolve(R("src/renderer/js/entitlement-nudge.js"))];
    nudge = require(R("src/renderer/js/entitlement-nudge.js"));
  });

  it("paints into acc-notice-centre-host and leaves document.body empty", () => {
    const HOST = "acc-notice-centre-host";
    const d = makeDoc([HOST]);
    const host = d.getElementById(HOST);

    nudge.applyNudge({ placement: "success", message: "done", cta: "teach" }, d);

    const inHost = host.children.some((c) => c && String(c.id || "").indexOf("nudge") >= 0);
    const inBody = d.body.children.some((c) => c && String(c.id || "").indexOf("nudge") >= 0);

    expect(inHost).toBe(true);
    // THE regression guard: a body-level nudge is the popup Boss banned.
    expect(inBody).toBe(false);
  });

  it("paints nothing anywhere when the notice centre is missing", () => {
    const d = makeDoc([]); // no account screen mounted
    expect(() => nudge.applyNudge({ placement: "award", message: "x" }, d)).not.toThrow();
    const inBody = d.body.children.some((c) => c && String(c.id || "").indexOf("nudge") >= 0);
    expect(inBody).toBe(false);
  });
});

describe("W152 index.html mounts the notice centre for real", () => {
  // [re-anchor 2026-11-11 — PR #1754 email-CTA] src/renderer/index.html touched (AI Assistant CTA region only). Pin re-verified green in this change; no assertion change required.
  // [2026-12-08 re-anchor, David — Chat Link OFF for launch (#5025), Boss directive 2026-12-07]
  // index.html byte move in this PR: the Chat Link (yoy-link) block inside the AnyWhere tab is
  // hidden behind #yoy-link-hidden-wrapper[hidden], the hero copy is restored to its pre-Chat-Link
  // wording, and the " Messaging Apps" tab label is kept as "AnyWhere". No <script src> tag was
  // added or removed. This test's assertions against index.html were re-run green in the same
  // change (premerge sweep) — re-anchored per the guard-drift union rule, no assertion flips.
  // [re-anchor 2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26]
  // src/renderer/index.html touched in this change: 5 legacy first-run card tags removed (1 stylesheet, 4 scripts)
  // This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
  // union rule, no assertion flips.
  const html = () => fs.readFileSync(R("src/renderer/index.html"), "utf8");

  it("contains the host div (not just a script tag)", () => {
    expect(html()).toMatch(/id="acc-notice-centre-host"/);
  });

  it("contains the unread badge", () => {
    expect(html()).toMatch(/id="acc-notice-centre-badge"/);
  });

  it("loads the notice-centre stylesheet", () => {
    expect(html()).toMatch(/css\/notice-centre\.css/);
  });

  it("loads notice-centre.css AFTER entitlement-meter.css", () => {
    const h = html();
    const meter = h.indexOf("css/entitlement-meter.css");
    const centre = h.indexOf("css/notice-centre.css");
    expect(meter).toBeGreaterThan(-1);
    expect(centre).toBeGreaterThan(-1);
    // Order matters: the override only wins if it is declared later.
    expect(centre).toBeGreaterThan(meter);
  });

  it("loads the notice-centre script", () => {
    expect(html()).toMatch(/js\/notice-centre\.js/);
  });

  it("hosts the notice centre inside the account screen", () => {
    const h = html();
    const loggedIn = h.indexOf('id="acc-loggedin-view"');
    const host = h.indexOf('id="acc-notice-centre-host"');
    expect(loggedIn).toBeGreaterThan(-1);
    expect(host).toBeGreaterThan(loggedIn);
  });
});

describe("W152 the fixed-position banner is neutralised", () => {
  const css = fs.readFileSync(R("src/renderer/css/notice-centre.css"), "utf8");
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "");

  it("overrides position:fixed for nudges inside the centre", () => {
    expect(code).toMatch(/\.acc-notice-centre-host\s+\.yoy-dt-nudge\s*\{[^}]*position:\s*static/);
  });

  it("also clears the corner offsets so nothing is pinned off-panel", () => {
    const block = code.match(/\.acc-notice-centre-host\s+\.yoy-dt-nudge\s*\{([\s\S]*?)\}/);
    expect(block).not.toBeNull();
    const body = block[1];
    for (const prop of ["right", "bottom", "left", "top", "z-index"]) {
      expect(body).toMatch(new RegExp(prop + "\\s*:\\s*auto"));
    }
  });

  it("does not leak a global .yoy-dt-nudge override to LTR layouts", () => {
    // Any rule that changes nudge positioning must be scoped to the centre.
    const unscoped = code
      .split("}")
      .map((r) => r.split("{")[0].trim())
      .filter((sel) => sel && sel.includes(".yoy-dt-nudge"))
      .filter((sel) => !sel.includes(".acc-notice-centre-host"));
    expect(unscoped).toEqual([]);
  });
});

describe("W152 no pricing logic leaks into the notice layer", () => {
  it("notice-centre.js contains no price or quota literals", () => {
    const src = fs.readFileSync(R("src/renderer/js/notice-centre.js"), "utf8");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/\$\s*29/);
    expect(code).not.toMatch(/\$\s*290/);
    expect(code).not.toMatch(/\b2900\b/);
    expect(code).not.toMatch(/\b29000\b/);
  });
});

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
