"use strict";
/**
 * [2026-10-26 fleet audit] Browser-governance lane success normalization.
 *
 * The governance mixin (tool-handlers/browser-governance-tools.js) answers in
 * the { ok } dialect; executeTool / repeat-guard / tool-telemetry key off
 * `.success`. Nothing translated between the two, so every SUCCESSFUL
 * browser_tab_arbitrate / browser_identity / safari_control call reached the
 * agent as success:undefined:
 *   • the agent saw a false failure of a tool that had worked (HugoDay: 29
 *     identical arbitrate calls, same url, in one 14h window)
 *   • failure-log rows carried an EMPTY error — 34 rows/14h, i.e. 21% of all
 *     fleet "failures" in that audit were this blank-message cluster
 *   • repeat-guard counts them as consecutive failures (threshold 3) → it can
 *     hard-block a tool that never failed
 *
 * Contract pinned here:
 *   1. ok:true  → success:true, and NO failure packet is written
 *   2. ok:false → success:false AND a non-empty, actionable error (the modules
 *      often report only `code` — zero-silent-failure rule)
 *   3. the mixin's own { ok } shape is NOT rewritten (single normalization
 *      point, at the executor boundary)
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

// Isolate telemetry/failure-log writes from the real agent data dir.
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-gov-normalize-"));
process.env.YOY_DATA_DIR = TMP_DATA;
const FAILURE_LOG = path.join(TMP_DATA, "system", "failure-log.jsonl");

const _failureRows = () => {
  if (!fs.existsSync(FAILURE_LOG)) return [];
  return fs
    .readFileSync(FAILURE_LOG, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
};

// ── Safari seam: osascript probe reports "not running" (-600) ──
const cp = require("child_process");
const origExec = cp.execFile;
beforeEach(() => {
  cp.execFile = (bin, args, opts, cb) => {
    const script = Array.isArray(args) ? String(args[args.length - 1] || "") : "";
    if (/to version/.test(script))
      return process.nextTick(() => cb(new Error("execution error: Application isn't running. (-600)")));
    return process.nextTick(() => cb(null, JSON.stringify({ ok: false, code: "unexpected" })));
  };
});
afterEach(() => {
  cp.execFile = origExec;
});

const { ToolExecutor } = require("../../tool-executor");
const cdpNav = require("../../tools/cdp-nav");
const origListTabs = cdpNav.listTabs;
const TABS = [
  { id: "g1", url: "https://github.com/mr173andy/sandbox", type: "page" },
  { id: "b1", url: "about:blank", type: "page" },
];
beforeAll(() => {
  cdpNav.listTabs = async () => ({ ok: true, tabs: TABS });
});
afterAll(() => {
  cdpNav.listTabs = origListTabs;
  try {
    fs.rmSync(TMP_DATA, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

test("arbitrate ok:true → success:true and NO failure packet (was a phantom failure)", async () => {
  const ex = new ToolExecutor();
  const before = _failureRows().length;
  const r = await ex.executeTool("browser_tab_arbitrate", { url: "https://github.com/new/path" });
  expect(r.success).toBe(true);
  expect(r.ok).toBe(true);
  expect(r.decision.action).toBe("reuse-tab");
  expect(r.guidance).toMatch(/Do NOT open a new tab/);
  // the whole point: a working call must not pollute the failure log
  expect(_failureRows().length).toBe(before);
  expect(_failureRows().filter((p) => p.toolName === "browser_tab_arbitrate")).toHaveLength(0);
});

test("safari_control ok:false → success:false + actionable error (never blank)", async () => {
  const ex = new ToolExecutor();
  // safari_control is gated by security.checkSecurity (unlike the read-only
  // arbiter) → give the executor a config with PC control unlocked.
  ex.loadConfig = () => ({ security: { lockedMode: false, powerMode: "unlocked" } });
  const r = await ex.executeTool("safari_control", { action: "navigate", url: "https://example.com" });
  expect(r.success).toBe(false);
  expect(r.code).toBe("safari-not-running");
  expect(typeof r.error).toBe("string");
  expect(r.error.length).toBeGreaterThan(20);
  expect(r.error).toMatch(/safari-not-running/);
  expect(r.error).toMatch(/Safari isn't running/);
  expect(r.error).toMatch(/Chrome lane/);

  // and the failure packet that lands in the audit now carries that message
  const rows = _failureRows().filter((p) => p.toolName === "safari_control");
  expect(rows).toHaveLength(1);
  expect(String(rows[0].error || "")).toMatch(/safari-not-running/);
});

test("an existing error message is preserved verbatim (no double-wrapping)", async () => {
  const ex = new ToolExecutor();
  const r = await ex.executeTool("browser_identity", { action: "assert", url: "https://x.test" });
  expect(r.success).toBe(false);
  expect(r.error).toBe("assert requires account");
});

test("mixin contract untouched: _browserGovernance still answers in { ok } only", async () => {
  const ex = new ToolExecutor();
  const r = await ex._browserGovernance("browser_tab_arbitrate", { url: "https://github.com/x" });
  expect(r.ok).toBe(true);
  expect("success" in r).toBe(false); // normalization lives at the executor boundary, once
});
