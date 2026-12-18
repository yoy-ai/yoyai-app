/**
 * bu-u4-ax-tree-resolver.test.js — [BU-gap U4] G5 AX-tree fallback resolver.
 * BU mirror: browser-use grounds clicks via getFullAXTree -> backendNodeId ->
 * BoxModel. YOY additive lane: when scoped click AND self-heal both fail, a
 * bounded accessibility-snapshot probe proposes role+name locators and makes
 * ONE bounded click attempt. Pure ranking fn unit-tested directly.
 * Zero-touch pins: web-browser-agent-session.js carries NO byte-pin
 * (verified 2026-11-29) — wiring is a single additive block after heal.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

const MOD = require("../../tools/ax-tree-resolver.js");
const { axCandidatesFromSnapshot, axResolveClickTarget, CLICKABLE_ROLES, AX_TIMEOUT_MS, escapeName } = MOD;

const { readFileSync } = require("node:fs");

// ── U4a — pure ranking: exact match scores 100, ranked first ──────────────
describe("U4 pure ranking", () => {
  const snap = {
    role: "WebArea",
    name: "Example page",
    children: [
      { role: "heading", name: "Sign in to continue", level: 1 },
      {
        role: "button",
        name: "Sign in",
        children: [],
      },
      { role: "button", name: "Sign in with Google", children: [] },
      { role: "link", name: "Forgot password?", children: [] },
      { role: "button", name: "Cancel", children: [] },
    ],
  };

  it("U4a exact name match ranks first with score 100", () => {
    const c = axCandidatesFromSnapshot(snap, "Sign in");
    expect(c.length).toBeGreaterThan(0);
    expect(c[0].score).toBe(100);
    expect(c[0].role).toBe("button");
    expect(c[0].selector).toBe('role=button[name="Sign in"]');
  });

  it("U4b prefix/substring matches are included and ranked below exact", () => {
    const c = axCandidatesFromSnapshot(snap, "Sign in");
    const prefix = c.find((x) => x.name === "Sign in with Google");
    expect(prefix).toBeTruthy();
    expect(prefix.score).toBe(85);
    expect(c[0].score).toBeGreaterThan(prefix.score);
  });

  it("U4c non-clickable roles are ignored (heading excluded)", () => {
    const c = axCandidatesFromSnapshot(snap, "Sign in to continue");
    expect(c.find((x) => x.role === "heading")).toBeUndefined();
  });

  it("U4d empty/absent label returns no candidates", () => {
    expect(axCandidatesFromSnapshot(snap, "")).toEqual([]);
    expect(axCandidatesFromSnapshot(null, "Sign in")).toEqual([]);
    expect(axCandidatesFromSnapshot(snap, "zzz-no-match")).toEqual([]);
  });

  it("U4e embedded double-quotes in names are escaped for the locator grammar", () => {
    expect(escapeName('Say "Hi"')).toBe('Say \\"Hi\\"');
    const c = axCandidatesFromSnapshot({ role: "button", name: 'Click "OK" now' }, "Click");
    expect(c[0].selector).toContain('\\"OK\\"');
  });

  it("U4f candidate list is capped at maxCandidates", () => {
    const many = {
      role: "WebArea",
      children: Array.from({ length: 10 }, (_, i) => ({ role: "link", name: `Sign in ${i}` })),
    };
    expect(axCandidatesFromSnapshot(many, "Sign in").length).toBe(5);
    expect(axCandidatesFromSnapshot(many, "Sign in", 2).length).toBe(2);
  });

  it("U4g nesting is walked depth-first (children of children found)", () => {
    const nested = {
      role: "WebArea",
      children: [{ role: "link", name: "outer link", children: [{ role: "button", name: "Sign in deep" }] }],
    };
    const c = axCandidatesFromSnapshot(nested, "Sign in deep");
    expect(c[0].name).toBe("Sign in deep");
  });
});

// ── U4h — runtime: bounded probe, never throws, click attempt ─────────────
describe("U4 runtime resolve", () => {
  function fakePage({ snapshot, snapRejects = false, clickOk = true, clickSelector } = {}) {
    const calls = { snaps: 0, clicks: [] };
    return {
      calls,
      page: {
        accessibility: {
          async snapshot() {
            calls.snaps += 1;
            if (snapRejects) throw new Error("boom");
            return snapshot;
          },
        },
        locator(sel) {
          return {
            async click() {
              calls.clicks.push(sel);
              if (!clickOk) throw new Error("click rejected");
              return undefined;
            },
          };
        },
        ...(clickSelector ? {} : {}),
      },
    };
  }

  const SNAP = {
    role: "WebArea",
    children: [{ role: "button", name: "Sign in" }],
  };

  it("U4h resolves and clicks a strong match, via ax-tree", async () => {
    const { page, calls } = fakePage({ snapshot: SNAP });
    const r = await axResolveClickTarget(page, { label: "Sign in" });
    expect(r.ok).toBe(true);
    expect(r.clicked).toBe(true);
    expect(r.via).toBe("ax-tree");
    expect(r.selector).toBe('role=button[name="Sign in"]');
    expect(calls.clicks).toHaveLength(1);
    expect(calls.snaps).toBe(1);
  });

  it("U4i snapshot failure -> informed failure with reason, no throw", async () => {
    const { page } = fakePage({ snapRejects: true });
    const r = await axResolveClickTarget(page, { label: "Sign in" });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("boom");
    expect(r.candidates).toEqual([]);
  });

  it("U4j no accessible match -> candidates empty + screenshot hint", async () => {
    const { page } = fakePage({ snapshot: { role: "WebArea", children: [] } });
    const r = await axResolveClickTarget(page, { label: "Sign in" });
    expect(r.ok).toBe(false);
    expect(r.candidates).toEqual([]);
    expect(r.hint).toContain("web_agent_screenshot");
  });

  it("U4k click attempt fails -> candidates still surfaced for the LLM", async () => {
    const { page } = fakePage({ snapshot: SNAP, clickOk: false });
    const r = await axResolveClickTarget(page, { label: "Sign in" });
    expect(r.ok).toBe(false);
    expect(r.candidates.length).toBe(1);
    expect(r.hint).toContain("axCandidates");
  });

  it("U4l tryClick=false never attempts a click (propose-only mode)", async () => {
    const { page, calls } = fakePage({ snapshot: SNAP });
    const r = await axResolveClickTarget(page, { label: "Sign in", tryClick: false });
    expect(r.ok).toBe(false);
    expect(r.candidates.length).toBe(1);
    expect(calls.clicks).toHaveLength(0);
  });

  it("U4m page without accessibility API -> honest reason, no throw", async () => {
    const r = await axResolveClickTarget({ accessibility: null }, { label: "Sign in" });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("unavailable");
  });
});

// ── U4n — module contract pins ────────────────────────────────────────────
describe("U4 contract pins", () => {
  it("U4n AX_TIMEOUT_MS is bounded (<= 5000) and provenance-annotated", () => {
    expect(AX_TIMEOUT_MS).toBeLessThanOrEqual(5000);
    const src = readFileSync(new URL("../../tools/ax-tree-resolver.js", import.meta.url)).toString();
    expect(src).toContain("AX_TIMEOUT_MS = 4000");
    expect(src).toContain("provenance");
  });

  it("U4o clickable role set includes core interactive roles", () => {
    for (const r of ["button", "link", "tab", "checkbox", "radio", "switch", "combobox"]) {
      expect(CLICKABLE_ROLES.has(r)).toBe(true);
    }
  });

  it("U4p additive module only — resolver does not require session/heal internals", () => {
    const src = readFileSync(new URL("../../tools/ax-tree-resolver.js", import.meta.url)).toString();
    expect(src).not.toContain('require("./web-browser-agent-session');
    expect(src).not.toContain('require("./browser-privacy-filter');
    expect(src).not.toContain('require("./cdp-session');
  });
});
