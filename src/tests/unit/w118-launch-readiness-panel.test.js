/**
 * W118 — Launch Readiness panel contract.
 *
 * Locks the rules that make this panel safe:
 *   1. Display only — no thresholds, no verdict logic of its own.
 *   2. Never silent — missing bridge / thrown error / empty payload all render
 *      a human sentence. A broken audit must never look like "no problems".
 *   3. Read only — only ever calls run(); never writes.
 *   4. Mounted for real — css + script + container all present in index.html,
 *      and preload actually exposes the bridge. Built-but-unmounted was the
 *      exact failure mode of the previous panel (W112 had a script tag and no
 *      container, so it could never render).
 */
import { describe, it, expect, beforeEach } from "vitest";
import fs from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "../../..");
const PANEL = path.join(ROOT, "src/renderer/js/launch-readiness-panel.js");
const CSS = path.join(ROOT, "src/renderer/css/launch-readiness-panel.css");
const HTML = path.join(ROOT, "src/renderer/index.html");
const PRELOAD = path.join(ROOT, "src/preload.js");

const panel = require(PANEL);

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

/* ------------------------------------------------------------------- tests */

describe("W118 launch readiness panel", () => {
  it("exports the expected API surface", () => {
    expect(typeof panel.refresh).toBe("function");
    expect(typeof panel.boot).toBe("function");
    expect(typeof panel.normalise).toBe("function");
    expect(panel.ROOT_ID).toBe("yoy-launch-readiness");
  });

  it("maps verdicts to human sentences and never leaves an unknown blank", () => {
    expect(panel.verdictText("ready")).toContain("All clear");
    expect(panel.verdictText("warning")).toContain("warnings");
    expect(panel.verdictText("blocked")).toContain("Blocked");
    expect(panel.verdictText("")).toBeTruthy();
    expect(panel.verdictText(undefined)).toBeTruthy();
    expect(panel.verdictText("garbage")).toBeTruthy();
  });

  it("maps every check status, including unknown ones", () => {
    ["ready", "warning", "blocked", "skipped", "", undefined, "weird"].forEach((s) => {
      expect(panel.statusText(s).length).toBeGreaterThan(0);
    });
  });

  it("normalises an IPC success envelope and reads all five subsystems", () => {
    const raw = {
      success: true,
      data: {
        verdict: "warning",
        checks: {
          stripe: { status: "ready" },
          supabase: { status: "blocked", todo: ["加 service key"] },
          entitlements: { status: "ready" },
          referral: { status: "ready" },
          signup: { status: "warning", todo: ["未接 magic link"] },
        },
      },
    };
    const m = panel.normalise(raw);
    expect(m.verdict).toBe("warning");
    expect(m.checks).toHaveLength(5);
    const byId = Object.fromEntries(m.checks.map((c) => [c.id, c]));
    expect(byId.supabase.status).toBe("blocked");
    expect(byId.stripe.label).toBeTruthy();
    expect(m.todos.join(" ")).toContain("service key");
    expect(m.todos.join(" ")).toContain("magic link");
  });

  it("surfaces an IPC failure instead of pretending it is fine", () => {
    const m = panel.normalise({ success: false, error: "launch-readiness audit failed: boom" });
    expect(m.note).toContain("boom");
    expect(m.checks).toHaveLength(0);
  });

  it("never returns an empty, silent model", () => {
    [null, undefined, 0, "", {}, { success: true, data: {} }, { success: true, data: { checks: {} } }].forEach(
      (raw) => {
        const m = panel.normalise(raw);
        const hasSpeech = !!m.note || m.checks.length > 0 || !!m.verdict;
        expect(hasSpeech).toBe(true);
      },
    );
  });

  it("accepts an array-shaped checks payload too", () => {
    const m = panel.normalise({
      success: true,
      data: { verdict: "ready", checks: [{ id: "stripe", status: "ready" }] },
    });
    expect(m.checks).toHaveLength(1);
    expect(m.checks[0].status).toBe("ready");
  });

  it("renders a sentence when the bridge is missing (never silent)", async () => {
    const root = makeEl("div");
    const doc = makeDoc(root);
    const res = await panel.refresh(winWith(undefined), doc);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("no-bridge");
    expect(textOf(root)).toContain("not connected");
  });

  it("renders the audit result on success", async () => {
    const root = makeEl("div");
    const doc = makeDoc(root);
    const bridge = {
      run: async () => ({
        success: true,
        data: {
          verdict: "ready",
          checks: { stripe: { status: "ready" }, supabase: { status: "ready" } },
        },
      }),
    };
    const res = await panel.refresh(winWith(bridge), doc);
    expect(res.ok).toBe(true);
    expect(res.verdict).toBe("ready");
    const body = textOf(root);
    expect(body).toContain("All clear");
    expect(body).toContain("Stripe");
    expect(body).toContain("Supabase");
  });

  it("renders the error when run() throws instead of leaving a blank panel", async () => {
    const root = makeEl("div");
    const doc = makeDoc(root);
    const bridge = {
      run: async () => {
        throw new Error("network down");
      },
    };
    const res = await panel.refresh(winWith(bridge), doc);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("exception");
    expect(textOf(root)).toContain("network down");
  });

  it("reports no-root rather than throwing when the container is absent", async () => {
    const doc = makeDoc(null);
    const res = await panel.refresh(winWith({ run: async () => ({}) }), doc);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("no-root");
  });

  it("only ever calls run() — the audit is read-only", () => {
    const src = fs.readFileSync(PANEL, "utf8");
    const calls = src.match(/br\.[a-zA-Z]+/g) || [];
    expect(calls.length).toBeGreaterThan(0);
    calls.forEach((c) => expect(c).toBe("br.run"));
  });

  it("never injects audit data as HTML", () => {
    const src = fs.readFileSync(PANEL, "utf8");
    // Match real assignments only — the doc comment legitimately names the API.
    expect(src).not.toMatch(/\.innerHTML\s*=/);
    expect(src).not.toMatch(/\.outerHTML\s*=/);
    expect(src).not.toMatch(/\.insertAdjacentHTML\s*\(/);
  });

  it("hard-codes no prices, limits or trial lengths (display only)", () => {
    const src = fs.readFileSync(PANEL, "utf8");
    expect(src).not.toMatch(/\$\d/);
    expect(src).not.toMatch(/2900|29000/);
    expect(src).not.toMatch(/trial_period_days|FULL_TRIAL_DAYS|PROMO_TRIAL_DAYS/);
  });
});

describe("W118 mounting is real, not just built", () => {
  it("css file exists and styles the container", () => {
    expect(fs.existsSync(CSS)).toBe(true);
    const css = fs.readFileSync(CSS, "utf8");
    expect(css).toContain("#yoy-launch-readiness");
  });

  it("index.html no longer mounts the retired panel stylesheet", () => {
    // 2026-12-05 Boss request: Pre-Launch Check block removed from Settings -> Account.
    const html = fs.readFileSync(HTML, "utf8");
    expect(html).not.toContain("css/launch-readiness-panel.css");
  });

  it("index.html no longer loads the retired panel script", () => {
    const html = fs.readFileSync(HTML, "utf8");
    expect(html).not.toContain("js/launch-readiness-panel.js");
  });

  it("index.html no longer contains the retired container div", () => {
    const html = fs.readFileSync(HTML, "utf8");
    expect(html).not.toContain('id="yoy-launch-readiness"');
  });

  it("preload exposes the launchCheck bridge", () => {
    const src = fs.readFileSync(PRELOAD, "utf8");
    expect(src).toContain("launchCheck:");
    expect(src).toContain("admin-launch-readiness");
  });

  it("the admin IPC channel is registered in the main process", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/account/admin-launch-readiness.js"), "utf8");
    // [silent-catch sweep re-anchor 2026-11-09] admin-launch-readiness.js +12/-4 (silent-catch counters +
    // warn-once voices added) — pins re-verified green same-change per C771 刀3 guard-drift union rule; no assertion flips needed.
    expect(src).toContain('ipcMain.handle("admin-launch-readiness"');
  });
});
