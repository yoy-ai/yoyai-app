/**
 * r85 — [AME C83] phase-3 split guard: web-browser-agent-tools family.
 *
 * C83 split web-browser-agent-tools.js (45.1KB/1,185L, P1-flagged by scan
 * the morning after C82 created it) into:
 *   web-browser-agent-tools.js  (head — 9 nav/interaction tools, 22,463B)
 *   web-browser-agent-tasks.js  (part — 8 form/task-flow tools, 23,429B,
 *                                agentTasksPart() factory, zone sha
 *                                0b5564f84eed145d)
 * composed via `...agentTasksPart()` spread at the original seam — key
 * order is load-bearing for the tool registry UI.
 *
 * Guards:
 *   G1 zone lineage  — part's factory zone sha256 pinned (byte-verbatim move)
 *   G2 family sizes  — both halves under the 40KB red line, exact pins
 *   G3 key order     — 17 keys in original order through live require
 *   G4 live guards   — no-session path returns guard object from BOTH halves
 *   G5 wiring        — head has spread + part require; part exports factory only
 */
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const TOOLS = path.join(__dirname, "../../tools/web-browser-agent-tools.js");
const TASKS = path.join(__dirname, "../../tools/web-browser-agent-tasks.js");

// AME C146 declared amendment (guards-follow-code): u011 1db15272 (2026-10-21 #888) surfaced
// silent price-monitor save failures — 3 zone lines drift from the C83 pin.
const ZONE_SHA16 = "7d65b45be8f1de26"; // [2026-11-18 re-pin] 31c871e63d06c5ec -> 7d65b45be8f1de26 (price-monitor CC67 refactor: dispatcher + 9 single-owner helpers, verbatim relocation incl. the w1110-pinned per-monitor catch; declared amendment, guards-follow-code; machine-derived from live zone @ this branch)
const EXPECT_KEYS = [
  "web_agent_start",
  "web_agent_navigate",
  "web_agent_screenshot",
  "web_agent_click",
  "web_agent_autofill",
  "web_agent_type",
  "web_agent_confirm",
  "web_agent_status",
  "web_agent_check_captcha",
  "web_agent_downloads", // [BU-gap U2 2026-11-29] G11 downloads ledger (additive)
  "web_agent_extract", // [re-anchor 2026-12-18] cell-loop one-call extraction (additive)
  "web_agent_batch", // [re-anchor 2026-12-19] cell-loop Phase 2 bounded batch (additive)
  "web_agent_fill_profile",
  "web_agent_checkpoint",
  "web_agent_resume",
  "web_agent_smart_fill",
  "web_agent_select",
  "web_agent_scroll",
  "web_agent_price_monitor",
  "web_agent_stop",
];

function partZone(text) {
  const lines = text.split("\n");
  const open = lines.indexOf("  return {");
  if (open === -1) throw new Error("factory open not found");
  // zone runs from the line after "  return {" to the line before "  };"
  let depth = 1;
  const zone = [];
  for (let i = open + 1; i < lines.length; i++) {
    if (lines[i] === "  };") break;
    zone.push(lines[i]);
  }
  return zone.join("\n");
}

describe("r85 — web-browser-agent-tools phase-3 split (C83)", () => {
  it("G1: part zone is byte-verbatim (sha256 pinned)", () => {
    const text = fs.readFileSync(TASKS, "utf8");
    const sha = crypto
      .createHash("sha256")
      .update(partZone(text) + "\n")
      .digest("hex")
      .slice(0, 16);
    expect(sha).toBe(ZONE_SHA16);
  });

  it("G2: family sizes pinned and under red line", () => {
    const toolsB = fs.statSync(TOOLS).size;
    const tasksB = fs.statSync(TASKS).size;
    // [2026-11-09 re-pin]: 24071 → 28120 (W1109 §5 silent-catch sweep — 8 catch
    // sites in this head got warning trails; declared amendment, guards-follow-code)
    // [2026-11-10 re-pin]: 28120 → 29105 (PR#1511 rebase onto b33: dual-track —
    // b33 counters stay as single-flight gates on the 2 overlapping sites,
    // _trailOnce inventory keeps all 8 §5 sites; deliberate re-pin)
    // [2026-11-12 C937 re-pin]: 29105 → 25376 / 23881 → 24039 (#1698 W1110 sweep
    // 55dbee965: head dropped the _trailOnce inventory + cdpDiag array in favour of
    // per-site counters (`_reuseFailErrors`, `_identityAuditFailures`) with warn-once
    // console.warn + `[lane-b]` tags; part zone pruned. Declared amendment,
    // guards-follow-code; live-verified @ main 61bb7192a)
    // [2026-11-14T11:29 re-pin]: 25376 -> 25630 (row 52: teardown trio -> `_dropAgentSession`).
    // [2026-11-15 re-pin]: 24039 -> 24100 (same row: close() swallow got a bounded warn trail; +61 bytes; PR #3007; declared amendment, guards-follow-code).
    // [2026-11-18 re-pin]: 24100 -> 24368 (price-monitor CC67 -> 0: dispatcher + 9 single-owner
    // helpers; _pmPersist sole owner of the save trail (3 inline copies deleted); zone sha
    // re-pinned same PR; declared amendment, guards-follow-code).
    // [2026-11-18 re-pin, row 120]: tools byte-size pin -> sha256 pin
    // (web_agent_start cplx 57 -> 9: reuse gate / CDP scan / identity audit /
    // isolated launch -> 4 single-owner helpers; 3 goto literals -> _gotoDomLoaded
    // owner). Size tripwire kept via the <40000 red line. Declared amendment,
    // guards-follow-code.
    // [2026-11-19 re-pin, row PR-3811-REBASE]: zone sha re-pinned for #3811's 4th
    // click-target defence. web_agent_click now propagates every actionable signal
    // the resolver produced (`scopeMiss`, `ambiguous`+`candidates`, `verified`,
    // `suspectTarget`) instead of dropping them at the tool boundary — the dropped
    // fields are what made the 2026-11-18 Google Ads lead-form incident invisible.
    // Behaviour-additive only: no tool key added/removed/reordered (G3 green),
    // byte growth 27190 < 40000 red line. Declared amendment, guards-follow-code.
    const toolsSha = crypto.createHash("sha256").update(fs.readFileSync(TOOLS)).digest("hex").slice(0, 16);
    // [2026-11-19 re-pin, debt row 57]: c11e65e1d0be3a24 -> 9e476dd741e595a7
    // (web_agent_type cplx 35 -> 12: direct fill + self-heal probe -> _typeFill /
    // _healSelectorForType single owners, bodies verbatim; file 26219 bytes (heal engine compacted + weights comment corrected, zero behaviour delta),
    // tripwire <40000 kept; declared amendment, guards-follow-code.)
    // [2026-11-20 REBASE re-pin, PR #3811 -> origin/main @662c2a294]:
    // 9e476dd741e595a7 (main row-57 split) + a0204466725a0eda (#3811 pre-rebase) -> 86750598e3525607.
    // Both ancestor pins invalid after rebase (row-57 AND the dialog-scoped click guard
    // land in this file). Pin derived from the merged bytes, not picked from a side.
    // 27372 bytes, tripwire <40000 kept; tasks 24368 unchanged.
    // [2026-11-20 UNION re-pin, #3815 brought to main @c789a4c74 by Charles]:
    // 86750598e3525607 -> 7028c34078f6a43c. The PR was rebased by its author onto 662c2a294; by the time it merged,
    // main had moved and the click path conflicted with the 2026-11-18 lead-form work (`suspect` flag). Both halves
    // were kept — the resolver's scopeMiss/ambiguous AND the obstruction guard's blockedBy/dialogs — so the merged
    // bytes differ from either side. 28499 bytes (< 40000 tripwire), tasks 24368 unchanged, tool keys unchanged (G3
    // green). Declared amendment: the pin follows the union, and the two behaviours are complementary, not duplicates.
    // [2026-11-20 re-pin, debt row 480]: 86750598e3525607 -> dfbb02fc037c6135
    // (web_agent_click cplx 31 -> 0-warning: dialog sweep / ok-payload / fail-payload
    // -> _sweepDialogsAfterClick + _clickOkPayload + _clickFailPayload single owners,
    // bodies verbatim; the only fold is the 3x `Clicked "<sel>" [risk: <r>]` message
    // prefix -> one `banner` local, all arms render byte-identical (node-verified 5/5);
    // file 29351 bytes, tripwire <40000 kept; tasks 24368 unchanged; declared
    // amendment, guards-follow-code.)
    // [2026-11-29 re-pin, BU-gap U2+U3+U6]: dfbb02fc037c6135 -> 56866b2260c989a9
    // (U2 downloads ledger + _setAgentPage arming wrapper + web_agent_downloads
    // enumeration; U3 hidden-tab capture require + wiring; U6 captcha-solver-tier
    // require. File 33924 bytes < 40000 tripwire; tasks 24368 unchanged; tool
    // keys 17 -> 18 (+web_agent_downloads, G3 re-pinned same PR); declared
    // amendment, guards-follow-code.)
    // [2026-12-12 re-pin, browser launch single owner]: 56866b2260c989a9 -> 135fb99e805be41c
    // (the one raw `pw.chromium.launch` in this file and the one in web-browser-agent-tasks
    // now call launchChromium (tools/playwright-launch.js), so a missing bundled Chromium
    // falls back to the system browser instead of killing the isolated tier. Comment +
    // require + 1 call site per file; no tool key added/removed/reordered (G3 green),
    // tool behaviour unchanged when the bundled browser is present. File 34314 bytes
    // < 40000 tripwire; tasks 24368 -> 24516 for the same one-line swap; declared
    // amendment, guards-follow-code.)
    // [2026-12-18 re-pin, BU-gap select-guard]: 135fb99e805be41c -> 182cbd1b2bdfd159
    // (web_agent_click now probes the clicked element's tag BEFORE clicking: a native
    // <select> cannot be operated by a click — the browser only opens the OS dropdown,
    // no option is chosen, and the call comes back "click landed but the page did not
    // change", so the model looped on the selector. A native SELECT now returns a
    // blocked, actionable payload pointing at web_agent_select (the real dropdown tool
    // in web-browser-agent-tasks.js). Probe failure is bounded by the lane-b warn-once
    // owner (no empty catch). No tool key added/removed/reordered (G3 green); behaviour
    // unchanged for every non-SELECT target. File 35217 bytes < 40000 tripwire; tasks
    // 24516 unchanged; declared amendment, guards-follow-code.)
    // [2026-12-18 re-pin 2, web_agent_extract]: 182cbd1b2bdfd159 -> 30c5ef6738eaedea
    // (one new AGENT_TOOLS key web_agent_extract + its handler — additive, order-stable;
    // def lives in tool-defs-governance.js so the byte-pinned browser pack is untouched).
    // [2026-12-19 re-pin, cell-loop Phase 2]: 30c5ef6738eaedea -> 37d266a8782292f7
    // (one new AGENT_TOOLS key web_agent_batch + its 162-L handler; additive,
    // order-stable; +1 catch with a [lane-b] console.warn trail). Declared
    // amendment, guards-follow-code.
    expect(toolsSha).toBe("3d1e26b3f65c69ba");
    expect(tasksB).toBe(24516);
    expect(toolsB).toBeLessThan(40000);
    expect(tasksB).toBeLessThan(40000);
  });

  it("G3: 20 tool keys in original order via live require", () => {
    const { AGENT_TOOLS } = require(TOOLS);
    expect(Object.keys(AGENT_TOOLS)).toEqual(EXPECT_KEYS);
  });

  it("G4: no-session guard path live from BOTH halves", async () => {
    const { AGENT_TOOLS } = require(TOOLS);
    const headHalf = await AGENT_TOOLS.web_agent_navigate({ url: "https://example.com" });
    const partHalf = await AGENT_TOOLS.web_agent_fill_profile({});
    for (const r of [headHalf, partHalf]) {
      expect(r.ok).toBe(false);
      expect(r.error).toContain("web_agent_start");
    }
  });

  it("G6: every catch in the head leaves a trail (§5 sweep, W1109)", () => {
    const head = fs.readFileSync(TOOLS, "utf8");
    // [C937 2026-11-12 re-anchor] #1698 W1110 sweep (55dbee965) retired the shared
    // `_trailOnce(site)` inventory. Trail contract now lives per-site:
    //   - 2 warn-once sites keep dedicated counters with a `[lane-b]`-tagged
    //     console.warn INSIDE the catch body (single-flight `=== 1` gate):
    //       reuse-failed        → `_reuseFailErrors` counter
    //       identity-audit-failed → `_identityAuditFailures` counter
    //   - teardown catches share ONE owner `_dropAgentSession(why)` (pinned in w1110).
    // Fail-open observability must survive; a truly silent catch must never return.
    expect(head).toContain("_reuseFailErrors += 1");
    expect(head).toContain("_reuseFailErrors === 1");
    expect(head).toContain("[lane-b] web_agent_start session reuse failed");
    expect(head).toContain("_identityAuditFailures += 1");
    expect(head).toContain("_identityAuditFailures === 1");
    expect(head).toContain("[lane-b] identity-check auditLog fallback failed");
    expect(head).toContain("/* expected: port refused — CDP scan tries next port");
    expect(head).toContain("/* expected: heal failed — original error returned to caller");
    expect(head).toContain('pf.auditLog("session_start_error"'); // outer start catch → audited + returned
    // A bare ignored-teardown catch must never come back.
    expect(head).not.toContain("/* ignore */");
    // The retired inventory must not sneak back in half-alive.
    expect(head).not.toContain("function _trailOnce");
  });

  it("G7: cdp failure diagnostics are additive, never a dropped field", () => {
    const head = fs.readFileSync(TOOLS, "utf8");
    // [C937 2026-11-12 re-anchor] #1698 swept away the cdpDiag[] per-port array and
    // the "Probe diagnostics (...)" summary line. The additive contract now lives
    // in the structured !connected return: multi-line setup guidance + tier echo +
    // setupRequired:true — no port-specific field may be dropped from that payload.
    expect(head).toContain("Could not connect to your browser.");
    expect(head).toContain("--remote-debugging-port=9222");
    expect(head).toContain('tier: "live"');
    expect(head).toContain("setupRequired: true");
  });

  it("G5: wiring — spread seam in head, factory-only exports in part", () => {
    const head = fs.readFileSync(TOOLS, "utf8");
    expect(head).toContain("  ...agentTasksPart(),");
    expect(head).toContain('require("./web-browser-agent-tasks")');
    const part = fs.readFileSync(TASKS, "utf8");
    expect(part).toContain("module.exports = { agentTasksPart };");
    expect(part).not.toContain("AGENT_TOOLS =");
  });
});
