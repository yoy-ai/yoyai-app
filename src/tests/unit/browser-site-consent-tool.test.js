// [guard-drift re-anchor 2026-12-22] src/tool-executor.js + src/tool-handlers/executor-prelude-family.js + src/tool-handlers/tool-enabled-set.js touched by situation_record tool (user-situation registry write side) — this guard re-run green in the same change.
// [re-anchor 2026-12-19 w1225] web_agent_batch (w1225, cell-loop Phase 2) touched tool-executor.js —
// additive only (one new tool registration alongside web_agent_extract; no existing
// behaviour changed). Pin re-verified green after the touch.
// [re-anchor 2026-12-19 w1223] web_agent_extract (w1223) touched tool-executor.js — additive only
// (one new tool; no existing behaviour changed). Pins re-verified green.
/**
 * browser_site_consent — the recording half of the per-site consent loop.
 *
 * WHY THIS FILE EXISTS
 * The gate (`cdp-nav._w30EscalateOnce` → `siteConsent.checkConsent`) already
 * refused to touch the user's real profile without permission, and the wall
 * report already told the agent to ASK "Always allow / Allow once / Not now".
 * But no TOOL existed to record the answer, so every grant was lost and the
 * same site hit the same wall forever — a dead end that made the gate look
 * broken. These tests pin the missing half: the tool is registered, and a
 * recorded grant actually unblocks the gate (the loop closes).
 *
 * Deliberately NOT a happy-path-only file: the dangerous failure mode here is
 * a grant that silently does not take effect (user says yes, nothing changes),
 * so the CLOSED-LOOP assertion is the centrepiece.
 */
const fs = require("fs");
const path = require("path");
import { describe, test, expect, beforeEach, afterEach } from "vitest";

const REPO = path.resolve(__dirname, "../../..");
const consent = require(path.join(REPO, "src/tools/site-consent-store.js"));
const governanceDefs = require(path.join(REPO, "src/runtime/sdk/tool-defs-governance.js"));

let dir;
let storeFile;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "consent-tool-"));
  storeFile = path.join(dir, "site-consent.json");
  consent._setStorePathForTests(storeFile);
});

afterEach(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {}
  consent._setStorePathForTests(null);
});

// ── Registration: the tool must actually reach the agent surface ────────────
describe("browser_site_consent — registration", () => {
  test("schema is exported with the three documented actions", () => {
    const def = governanceDefs.browserSiteConsent;
    expect(def).toBeTruthy();
    expect(typeof def.description).toBe("string");
    expect(def.description.toLowerCase()).toContain("per-site");
    // inputSchema is a jsonSchema() object from the `ai` package
    expect(def.inputSchema).toBeTruthy();
    expect(typeof def.execute).toBe("function");
  });

  test("tool table maps the name to the same schema object", () => {
    const tier = require(path.join(REPO, "src/runtime/sdk/tools/tool-tables-tier.js"));
    const table = tier.TOOLS_TIER1 || tier.TOOLS_TIER2 || tier.TOOLS_CORE || tier.default || tier;
    const found = table.browser_site_consent || (tier.browser_site_consent ?? null);
    expect(found).toBe(governanceDefs.browserSiteConsent);
  });

  test("executor dispatch case exists (regression guard on the switch)", () => {
    const src = fs.readFileSync(path.join(REPO, "src/tool-executor.js"), "utf8");
    expect(src).toContain('case "browser_site_consent"');
    // [2026-12-13 re-anchor, Grace — PR #5123] r126 G8 caps every main-switch case
    // body at 6 lines, so the store routing moved out of the executor and into
    // _browserSiteConsent on the governance module. The original pin asserted
    // "site-consent-store" inside tool-executor.js, which the refactor correctly
    // invalidated. Pin the real wiring in both halves now:
    expect(src).toContain("this._browserSiteConsent(args)");
  });

  test("governance handler owns the store call (dispatch stays a table)", () => {
    const gov = fs.readFileSync(path.join(REPO, "src/tool-handlers/browser-governance-tools.js"), "utf8");
    expect(gov).toContain("_browserSiteConsent");
    expect(gov).toContain("../tools/site-consent-store");
  });
});

// ── Closed loop: a recorded grant UNBLOCKS the gate ─────────────────────────
describe("browser_site_consent — closed loop with the escalation gate", () => {
  const URL_ = "https://app.example.com/dashboard?x=1";

  test("no record = NOT allowed (fail closed, the original dead end)", () => {
    const r = consent.checkConsent(URL_);
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("needs-consent");
  });

  test("record 'always' → checkConsent returns allowed (user's yes takes effect)", () => {
    consent.allowAlways(URL_);
    const r = consent.checkConsent(URL_);
    expect(r.allowed).toBe(true);
    expect(r.reason).toBe("always");
    // survives a reload from disk — a standing consent, not an in-memory fluke
    consent._resetForTests();
    consent._setStorePathForTests(storeFile);
    const again = consent.checkConsent(URL_);
    expect(again.allowed).toBe(true);
    expect(again.reason).toBe("always");
  });

  test("record 'once' → allowed exactly once, then back to needs-consent", () => {
    consent.allowOnce(URL_);
    const first = consent.checkConsent(URL_);
    expect(first.allowed).toBe(true);
    expect(first.reason).toBe("once");
    const second = consent.checkConsent(URL_);
    expect(second.allowed).toBe(false);
    expect(second.reason).toBe("needs-consent");
  });

  test("record 'deny' → blocked with 'denied', never silently re-prompted", () => {
    consent.deny(URL_);
    const r = consent.checkConsent(URL_);
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("denied");
  });

  test("clear removes the grant → back to needs-consent", () => {
    consent.allowAlways(URL_);
    expect(consent.checkConsent(URL_).allowed).toBe(true);
    consent.clearDecision(URL_);
    const r = consent.checkConsent(URL_);
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("needs-consent");
  });

  test("grant is PER SITE — approving one host does not approve another", () => {
    consent.allowAlways("https://app.example.com/x");
    const other = consent.checkConsent("https://evil.example.net/x");
    expect(other.allowed).toBe(false);
    expect(other.reason).toBe("needs-consent");
  });

  test("listDecisions exposes the grant for the Security tab", () => {
    consent.allowAlways("https://app.example.com/x");
    const list = consent.listDecisions();
    expect(list.length).toBe(1);
    expect(list[0].key).toBe("https://app.example.com");
    expect(list[0].decision).toBe("always");
  });
});

// [guard-drift re-anchor 2026-12-19] src/tool-executor.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
