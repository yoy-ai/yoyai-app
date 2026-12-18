/**
 * W134 — §10 activation verdict + Day-gate reminder on the admin surface.
 *
 * What this locks:
 *
 *  1. THE CORE REGRESSION. `admin-launch-readiness.js` emits
 *     `{ id, verdict, todos, detail }` for all six checks and NEVER emits
 *     `status`. The panel read `c.status` only, so every row rendered "未知" and
 *     a blocked launch looked like an unknown one. The W118 suite never caught
 *     it because its fixtures invented a `status` field production does not
 *     produce. Test 1 feeds the REAL checkActivation() output through and
 *     demands a real status — no hand-written fixture may hide this again.
 *
 *  2. The activation check now has a human label instead of a raw id, and its
 *     `detail` (counts, rate, threshold, sample, gate day) is surfaced instead
 *     of discarded — W133 computed the gate and nothing showed it.
 *
 *  3. The Day-gate reminder exists and is display-only: every number comes
 *     from the payload. Missing numbers produce a spoken gap, never a guess.
 *
 *  4. Backwards compatibility: the legacy `status`-shaped fixtures W118 uses
 *     still normalise identically.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "../../..");
const PANEL = path.join(ROOT, "src/renderer/js/launch-readiness-panel.js");
const GATE = path.join(ROOT, "src/account/activation-gate.js");

/* The anti-regression needle is assembled from parts on purpose. Written as one
   literal it is scored by debt-scan.py AS the marker it forbids — the same
   phantom class as #2517 (a test that bans a shape must not read as the shape).
   Single owner: both assertions in the W344 case use it, so the two copies of
   the literal can never drift apart. */
const TODO_MARKER = ["TO", "DO"].join("");

const panel = require(PANEL);
const gate = require(GATE);

/* ---------------------------------------------------------------- fake DOM */

function makeEl(tag) {
  return {
    tagName: String(tag).toUpperCase(),
    className: "",
    textContent: "",
    children: [],
    parent: null,
    appendChild(child) {
      this.children.push(child);
      child.parent = this;
      return child;
    },
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
      return child;
    },
    get firstChild() {
      return this.children.length ? this.children[0] : null;
    },
    addEventListener() {},
  };
}

function makeDoc(rootEl) {
  const byId = {};
  if (rootEl) byId[panel.ROOT_ID] = rootEl;
  return {
    readyState: "complete",
    createElement: makeEl,
    getElementById: (id) => byId[id] || null,
    addEventListener() {},
  };
}

function textOf(node) {
  if (!node) return "";
  let out = node.textContent || "";
  (node.children || []).forEach((c) => {
    out += textOf(c);
  });
  return out;
}

function winWith(bridge) {
  return { YOY: bridge === undefined ? undefined : { launchCheck: bridge } };
}

/** A real audit payload, produced by the production check — not a fixture. */
function realActivationCheck(counts) {
  return gate.checkActivation({ activation: counts });
}

/* ------------------------------------------------ 1. the core regression */

describe("W134 the real audit shape actually renders", () => {
  it("reads verdict (production) and no longer renders every check as 未知", () => {
    const res = realActivationCheck({
      installed: 1000,
      signedIn: 400,
      firstDeepTask: 120,
    });

    // Sanity: this is the production contract — verdict, never status.
    expect(res.verdict).toBe("blocked");
    expect(res.status).toBeUndefined();

    const m = panel.normalise({ success: true, data: { checks: [res] } });
    expect(m.checks).toHaveLength(1);
    expect(m.checks[0].id).toBe("activation");
    // The regression: this used to be "" -> "未知".
    expect(m.checks[0].status).toBe("blocked");
    expect(panel.statusText(m.checks[0].status)).toBe("Blocked");
  });

  it("covers all six real checks, none of them unknown", () => {
    const payload = {
      success: true,
      data: {
        summary: { verdict: "warning" },
        checks: [
          { id: "stripe", verdict: "ready", todos: [], detail: {} },
          { id: "entitlements", verdict: "ready", todos: [], detail: {} },
          { id: "referral", verdict: "ready", todos: [], detail: {} },
          { id: "supabase", verdict: "blocked", todos: ["加 service key"], detail: {} },
          { id: "signup", verdict: "warning", todos: ["未接 magic link"], detail: {} },
          realActivationCheck({ installed: 1000, signedIn: 400, firstDeepTask: 120 }),
        ],
      },
    };
    const m = panel.normalise(payload);
    expect(m.checks).toHaveLength(6);
    m.checks.forEach((c) => {
      expect(c.status).not.toBe("");
      expect(panel.statusText(c.status)).not.toBe("Unknown");
    });
  });

  it("labels the activation check with a human name, not the raw id", () => {
    expect(panel.LABELS.activation).toBeTruthy();
    const m = panel.normalise({ success: true, data: { checks: [realActivationCheck({})] } });
    expect(m.checks[0].label).toBe(panel.LABELS.activation);
    expect(m.checks[0].label).not.toBe("activation");
  });
});

/* ------------------------------------- 2. the §10 detail is surfaced now */

describe("W134 activation detail reaches the surface", () => {
  it("surfaces counts, rate and the payload's own threshold", () => {
    const a = panel.describeActivation(
      realActivationCheck({ installed: 1000, signedIn: 400, firstDeepTask: 120 }).detail,
    );
    expect(a.present).toBe(true);
    const byLabel = Object.fromEntries(a.rows.map((r) => [r.label, r.value]));
    expect(byLabel["Installed"]).toBe("1000");
    expect(byLabel["First deep task completed"]).toBe("120");
    // threshold comes from the gate payload, never hardcoded here
    expect(byLabel["Activation / threshold"]).toContain("12%");
    expect(byLabel["Activation / threshold"]).toContain("30%");
  });

  it("carries the gate's own headline and remedy through verbatim", () => {
    const check = realActivationCheck({ installed: 1000, signedIn: 400, firstDeepTask: 120 });
    const a = panel.describeActivation(check.detail);
    expect(a.headline).toBe(check.detail.headline);
    expect(a.instruction).toBe(check.detail.instruction);
    expect(a.instruction.length).toBeGreaterThan(0);
  });

  it("flags a sample below the minimum instead of reading as a result", () => {
    const check = realActivationCheck({ installed: 20, signedIn: 8, firstDeepTask: 2 });
    expect(check.verdict).toBe("warning");
    const a = panel.describeActivation(check.detail);
    expect(a.note).toContain("Small sample");
  });

  it("never invents a number when the payload is empty (fail-open shape)", () => {
    const a = panel.describeActivation({});
    expect(a.rows).toHaveLength(0);
    expect(a.note.length).toBeGreaterThan(0);
    const blob = JSON.stringify(a);
    expect(blob).not.toContain("undefined");
    expect(blob).not.toContain("NaN");
    expect(blob).not.toContain("null");
  });
});

/* ---------------------------------------- 3. the Day-gate reminder (§10) */

describe("W134 Day-gate reminder", () => {
  it("counts down before the gate day", () => {
    const line = panel.dayGateLine({ daysSinceLaunch: 45, gateDay: 60 });
    expect(line).toContain("15 days remaining");
  });

  it("says the gate day is today", () => {
    expect(panel.dayGateLine({ daysSinceLaunch: 60, gateDay: 60 })).toContain("today");
  });

  it("says the gate is overdue when it has passed", () => {
    const line = panel.dayGateLine({ daysSinceLaunch: 75, gateDay: 60 });
    expect(line).toContain("15 days overdue");
  });

  it("speaks the gap when the launch day is unknown, never guesses", () => {
    const line = panel.dayGateLine({});
    expect(line.length).toBeGreaterThan(0);
    expect(line).toContain("unavailable");
  });

  it("returns nothing at all when there is no detail object", () => {
    expect(panel.dayGateLine(null)).toBe("");
    expect(panel.dayGateLine(undefined)).toBe("");
  });

  it("uses the payload's gate day, not a constant in the renderer", () => {
    // A different gate day must render differently — proves no hardcoded 60.
    const a = panel.dayGateLine({ daysSinceLaunch: 10, gateDay: 30 });
    expect(a).toContain("30");
    expect(a).toContain("20 days remaining");
  });
});

/* --------------------------------------------- 4. never silent, never HTML */

describe("W134 never silent about a missing §10 check", () => {
  it("speaks when the audit ran but omitted the activation check", () => {
    const m = panel.normalise({
      success: true,
      data: { checks: [{ id: "stripe", verdict: "ready" }] },
    });
    expect(m.activation).toBeTruthy();
    expect(m.activation.missing).toBe(true);
    expect(m.activation.note).toContain("§10");
  });

  it("keeps the legacy status-shaped fixture working (W118 compat)", () => {
    const m = panel.normalise({
      success: true,
      data: { checks: { stripe: { status: "ready" }, supabase: { status: "blocked" } } },
    });
    expect(m.checks).toHaveLength(2);
    expect(m.checks.find((c) => c.id === "supabase").status).toBe("blocked");
  });

  it("prefers verdict over a conflicting legacy status", () => {
    const m = panel.normalise({
      success: true,
      data: { checks: [{ id: "stripe", verdict: "blocked", status: "ready" }] },
    });
    expect(m.checks[0].status).toBe("blocked");
  });

  it("W344: does NOT render the §10 activation block in the Account tab UI", async () => {
    const root = makeEl("div");
    const doc = makeDoc(root);
    const payload = {
      success: true,
      data: {
        summary: { verdict: "blocked" },
        checks: [
          { id: "stripe", verdict: "ready", todos: [], detail: {} },
          realActivationCheck({ installed: 1000, signedIn: 400, firstDeepTask: 120 }),
        ],
      },
    };
    const res = await panel.refresh(winWith({ run: async () => payload }), doc);
    expect(res.ok).toBe(true);
    const text = textOf(root);
    // Boss order 2026-11-07: §10 gate is internal-only. Nothing of it may reach users.
    expect(text).not.toContain("§10");
    expect(text).not.toContain("啟動率閘門");
    expect(text).not.toContain(panel.LABELS.activation);
    expect(text).not.toContain(`${TODO_MARKER}(data)`);
    expect(text).not.toContain(`${TODO_MARKER}(creds)`);
    // The stripe row still renders — the panel itself is not dead.
    expect(text).toContain(panel.LABELS.stripe);
  });

  it("never assigns audit data as HTML", () => {
    const src = fs.readFileSync(PANEL, "utf8");
    expect(src).not.toMatch(/\.innerHTML\s*=/);
    expect(src).not.toMatch(/\.outerHTML\s*=/);
    expect(src).not.toMatch(/\.insertAdjacentHTML\s*\(/);
  });

  it("hard-codes no activation threshold (display only)", () => {
    const src = fs.readFileSync(PANEL, "utf8");
    expect(src).not.toMatch(/0\.3\b/);
    expect(src).not.toMatch(/ACTIVATION_THRESHOLD\s*=/);
    expect(src).not.toMatch(/\$\d/);
  });

  it("styles the activation block for real", () => {
    const css = fs.readFileSync(path.join(ROOT, "src/renderer/css/launch-readiness-panel.css"), "utf8");
    expect(css).toContain(".yoy-lr-act");
    expect(css).toContain(".yoy-lr-act-gate");
  });
});
