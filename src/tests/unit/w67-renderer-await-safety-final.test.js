/**
 * W67 guard — the 7 remaining REAL unprotected bridge awaits are now guarded,
 * and the last 5 findings are pinned as deliberate false positives.
 *
 * Baseline entering this pass (measured, not assumed):
 *   bridgeCalls 373 | protected 360 | UNPROTECTED 13 across 8 files
 *
 * Seven were real silent-failure bugs, all confirmed by reading the caller —
 * not by trusting the scanner:
 *
 *  1. hardware-mlx.js toggleMLXServer() -> invoke("mlx-stop-server")
 *     reject threw out of the toggle: button/status dot stuck on "Running".
 *  2. hardware-mlx.js toggleMLXServer() -> invoke("mlx-start-server", model)
 *     Same, and worse: the status text had already been set to
 *     "Starting MLX server..." so a failure left it there FOREVER.
 *  3. channel-functions.js stopTunnel() -> tunnelStop()
 *     Panel kept claiming the tunnel was live after a failed stop.
 *  4. channel-functions.js testTelegram() -> testTelegram(token)
 *     "Test" button did nothing at all on reject — zero toast, zero error.
 *  5. capabilities-skills.js loadSkillsAutoChains() -> loadConfig()
 *     Sat inside a for-loop over the edge caps, before any try/catch, so the
 *     FIRST reject killed the loop and left every remaining skills tab blank.
 *  6. channel-device.js saveNewChannel() -> saveChannel()
 *     DATA LOSS: this line runs only AFTER every other channel was deleted, so
 *     a silent throw discarded the user's entire channel configuration.
 *  7. qa-auto-packs-2.js setPersonality() -> savePersonality(p)
 *     Reject aborted the whole 3-pass MIN/MID/MAX QA run at pass 1.
 *  8. rich-card-add-family.js download button -> downloadFile()
 *     (moved from rich-card-media.js [AME C581], verbatim)
 *     DOM click handler with no .catch() = unhandled rejection; clicking
 *     Download produced no toast and no feedback whatsoever.
 *
 * Deliberately NOT changed (declared FPs, pinned in the suite):
 *  - qa-behavioral-packs.js 1x sendMessage — the single-owner ask() runner
 *    (3 runners folded to 1 by #4031); callers sit in the runner's try/catch.
 *  - connect-generic.js 2x gws.status / notebookLM.status — inside `verifyFn`
 *    callbacks that the connect-flow runner invokes inside its own try/catch.
 *  - extensions-tab.js 4x collector awaits — runner-protected by the
 *    _collectSafely single owner (#4087 ext242); anti-neuter pin asserts the
 *    owner keeps its try/catch + console.warn + return [] shape.
 *
 * RATCHET (re-measured 2026-11-19 beat1842 on c409cdcf1): unsafe <= 7,
 * protected >= 362, calls >= 369 (anti-metric-gaming — coverage must never
 * shrink to make the "unprotected" number fall).
 */

import { describe, it, expect } from "vitest";
import path from "path";
import fs from "fs";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const audit = require("../../../scripts/audit-renderer-await-safety.js");

const RENDERER = path.join(process.cwd(), "src", "renderer");
const JS = path.join(RENDERER, "js");

const read = (f) => fs.readFileSync(path.join(JS, f), "utf8");

// Single owner: the brace matcher was hand-copied verbatim in w66 + w67.
// Two copies of a parser drift; one owner cannot. See helpers/func-body.js.
const { funcBody } = require("./helpers/func-body.js");

/** Assert the awaited call at `needle` is inside an open try block. */
function expectGuarded(body, needle) {
  const idx = body.indexOf(needle);
  expect(idx, "call site not found: " + needle).toBeGreaterThan(-1);
  const tryIdx = body.lastIndexOf("try {", idx);
  expect(tryIdx, "no try before: " + needle).toBeGreaterThan(-1);
  const between = body.slice(tryIdx, idx);
  // the try block must still be open (unbalanced braces) at the call site
  expect((between.match(/\{/g) || []).length).toBeGreaterThan((between.match(/\}/g) || []).length);
}

describe("W67 — hardware-mlx.js MLX server toggle", () => {
  const src = read("hardware-mlx.js");

  it("stop invoke is guarded and returns on failure", () => {
    const body = funcBody(src, "toggleMLXServer");
    expectGuarded(body, 'window.YOY.invoke("mlx-stop-server")');
    expect(body).toContain("MLX stop failed: ");
  });

  it("start invoke is guarded and clears the 'Starting...' text on failure", () => {
    const body = funcBody(src, "toggleMLXServer");
    expectGuarded(body, 'window.YOY.invoke("mlx-start-server", model)');
    expect(body).toContain("MLX start failed: ");
    // the stuck-forever state must be recoverable
    expect(body).toMatch(/txt\.textContent\s*=/);
  });
});

describe("W67 — channel-functions.js tunnel stop + telegram test", () => {
  const src = read("channel-functions.js");

  it("stopTunnel() guards tunnelStop() and bails out before touching the UI", () => {
    const body = funcBody(src, "stopTunnel");
    expectGuarded(body, "window.YOY.tunnelStop()");
    // the catch must return BEFORE the "Not running" UI rewrite
    const catchIdx = body.indexOf("catch (e)");
    const uiIdx = body.indexOf('"\\u23f9\\ufe0f Not running"');
    const uiPlain = body.indexOf("Not running");
    expect(catchIdx).toBeGreaterThan(-1);
    expect(uiPlain).toBeGreaterThan(catchIdx);
    expect(body).toContain("Stop failed: ");
  });

  it("testTelegram() guards testTelegram() so the button is never dead", () => {
    const body = funcBody(src, "testTelegram");
    expectGuarded(body, "window.YOY.testTelegram(token)");
    expect(body).toContain("Test failed: ");
  });
});

describe("W67 — capabilities-skills.js edge-cap loop", () => {
  const src = read("capabilities-skills.js");

  it("loadConfig in the edge-cap for-loop is guarded by try/catch", () => {
    const body = funcBody(src, "loadSkillsAutoChains");
    expectGuarded(body, "cfg = (await window.YOY?.loadConfig?.()) || {};");
    // must be a `let` now (was `const`), otherwise the catch cannot assign
    expect(body).toContain("let cfg = {};");
    // Stronger than a regex: the scanner must see zero unprotected loadConfig
    // in the whole file. (loadSkillsAutoChains also holds the weather block's
    // const cfg, already guarded by its own try/catch since before W67.)
    const r = audit.auditSource(src);
    expect(r.unsafe.filter((u) => u.channel === "loadConfig")).toEqual([]);
  });

  it("the loop still covers every edge capability", () => {
    const body = funcBody(src, "loadSkillsAutoChains");
    expect(body).toContain('const edgeCaps = ["tts", "stt"];');
  });
});

describe("W67 — channel-device.js save is no longer a silent data-loss path", () => {
  const src = read("channel-device.js");

  it("confirmAndSaveChannel() guards its save and reports loudly", () => {
    const body = funcBody(src, "confirmAndSaveChannel");
    expectGuarded(body, "window.YOY.saveChannel(newType, newConfig)");
    expect(body).toContain("Could not save ");
    // must abandon the success path, not fall through to the "connected!" toast
    const guardIdx = body.indexOf("window.YOY.saveChannel(newType, newConfig)");
    const catchIdx = body.indexOf("catch (e)", guardIdx);
    expect(catchIdx).toBeGreaterThan(guardIdx);
    expect(body.slice(catchIdx, catchIdx + 500)).toMatch(/return false;/);
  });

  it("saveNewChannel() keeps its pre-existing own try/catch", () => {
    // Untouched by W67 — the audit never flagged it. Pinned so a refactor
    // cannot drop it and turn L184 into a new silent failure.
    const body = funcBody(src, "saveNewChannel");
    expectGuarded(body, "window.YOY.saveChannel(type, config)");
    expect(body).toContain("Failed to save channel: ");
  });

  it("other-channel cleanup runs BEFORE the save that can now fail cleanly", () => {
    const body = funcBody(src, "confirmAndSaveChannel");
    const delIdx = body.indexOf("window.YOY.deleteChannel(ch)");
    const saveIdx = body.indexOf("window.YOY.saveChannel(newType, newConfig)");
    expect(delIdx).toBeGreaterThan(-1);
    expect(saveIdx).toBeGreaterThan(delIdx);
  });
});

describe("W67 — qa-auto-packs-2.js preset save cannot abort the QA run", () => {
  // [2026-11-04 alex] u252 split (#453) moved setPersonality() into
  // qa-auto-packs-3.js; pin the whole family so a future seam-2 does not go red
  // on a correct tree (same class as the r197/r198 u265 split).
  const src = read("qa-auto-packs-2.js") + "\n" + read("qa-auto-packs-3.js");

  it("setPersonality() guards savePersonality and keeps the run alive", () => {
    const body = funcBody(src, "setPersonality");
    expectGuarded(body, "window.YOY.savePersonality(p)");
    expect(body).toContain("savePersonality failed: ");
    // handled catch: must console.warn (SILENT_CATCH baseline is 1314, not 1315)
    expect(body).toContain("console.warn(");
    // still sleeps so the config write can settle even after a failure
    expect(body).toContain("await sleep(600);");
  });
});

describe("W67 — rich-card-media.js download button", () => {
  // [AME C581] re-anchor: addRichCard (incl. the guarded Download button)
  // moved verbatim from rich-card-media.js into rich-card-add-family.js
  // (Cycle 108 connect-generic precedent — pin follows the family).
  const src = read("rich-card-add-family.js");

  it("downloadFile() is guarded and shows a toast on failure", () => {
    expectGuarded(src, "window.YOY.downloadFile({ sourcePath: filePath");
    expect(src).toContain("Download failed: ");
  });

  it("the success toast still depends on result?.success", () => {
    expect(src).toContain("result?.success");
  });
});

describe("W67 — declared false positives stay pinned (do NOT 'fix' these)", () => {
  it("connect-generic.js still has exactly 2 gws/notebookLM status calls in verifyFn", () => {
    // Cycle 108: the two declared-FP verifyFn entries moved with the
    // generic-wizard family from connect-tab.js into connect-generic.js.
    const src = read("connect-generic.js");
    const hits = src.match(/await window\.YOY\.(gws|notebookLM)\.status\(\)/g) || [];
    expect(hits.length).toBe(2);
    // each must sit inside a verifyFn (caller-protected by the connect runner)
    expect((src.match(/verifyFn:\s*async\s*\(\)\s*=>\s*\{/g) || []).length).toBeGreaterThanOrEqual(2);
  });

  it("qa-behavioral-packs.js still has exactly 1 sendMessage site inside ask()", () => {
    // [2026-11-19 beat1842] #4031 folded the 3 hand-copied local ask() runners
    // into ONE single-owner runner (dup-logic -> single owner), so the site
    // count honestly dropped 3 -> 1. The survivor keeps the same FP status:
    // every caller sits in the runner's own try/catch (W66 analysis).
    const src = read("qa-behavioral-packs.js");
    expect((src.match(/await window\.YOY\.sendMessage\(/g) || []).length).toBe(1);
    expect((src.match(/const ask = async \(msg\) => \{/g) || []).length).toBe(1);
  });

  it("extensions-tab collectors are guarded by the _collectSafely owner (ext242)", () => {
    // [2026-11-19 beat1842] #4087 (ext242) folded 4 hand-copied try/catch
    // scaffolds into one owner; #4089 routed connectMcpApp through three
    // single-owner paths. The 4 awaited bridge calls inside the collector
    // callbacks are therefore caller-protected, but they sit OUTSIDE the
    // lexical try of _collectSafely, so the detector cannot see the guard
    // and honestly counts them unsafe (7 > 5 ratchet). Pinned here instead
    // of teaching the scanner call-shape indirection — same class as the
    // verifyFn FPs above: protection lives in the RUNNER, not the call site.
    // ANTI-NEUTER: the owner must really guard — if anyone deletes its
    // try/catch, this pin goes red.
    const src = read("extensions-tab.js");
    const owner = funcBody(src, "_collectSafely");
    expect(owner).toContain("try {");
    expect(owner).toContain("return await fn();");
    expect(owner).toContain("console.warn(");
    expect(owner).toContain("return [];");
    expect((src.match(/return _collectSafely\(/g) || []).length).toBeGreaterThanOrEqual(4);
  });
});

describe("W67 — repo ratchet (tightened from W66)", () => {
  it("renderer tree: zero parse errors, <= 7 unprotected awaits, coverage not shrunk", () => {
    const results = audit.auditTree(RENDERER);
    expect(results.length).toBeGreaterThan(50);
    expect(results.filter((r) => r.parseError).map((r) => r.file)).toEqual([]);

    const unsafe = results.reduce((n, r) => n + r.unsafe.length, 0);
    const calls = results.reduce((n, r) => n + (r.bridgeCalls || 0), 0);
    const prot = results.reduce((n, r) => n + (r.safe || 0), 0);

    // W66 left 13 / 8 files / 373 calls / 360 protected.
    // W67 guards 7 of them -> 5 / 2 files / 368 protected.
    // DEBT1114: floor was red pre-PR (367/372, earlier removal never re-based); this PR deletes the packs-2 askYOY dup site — honest re-measured floor 366/371.
    // [2026-11-19 beat1842] honest re-measure on c409cdcf1: #4031 folded qa-bp's
    // 3 ask() runners to 1 (-2 calls/-2 prot) and #4087 ext242 routed the 4
    // extensions-tab collectors through _collectSafely (guard moved into the
    // runner; awaits sit outside its lexical try, so detector honestly counts
    // 7 = 2 connect-generic + 4 extensions-tab + 1 qa-bp, every site FP-pinned
    // below). Ceiling 5->7, prot 366->364, calls 371->371. The number rose
    // because two dup-logic debts were PAID (folded to single owners); making
    // it fall again would mean un-folding the owners = metric gaming.
    expect(unsafe).toBeLessThanOrEqual(7);
    // [2026-11-22 r46c] prot 364->362: dead connect-onboarding.js deleted (#4358)
    // took its 2 protected awaits with it — file-death, not a hidden call. The
    // deleted file had zero live consumers (wizard v3 owns onboarding). calls
    // floor 369 (was 371) still met.
        // [2026-12-16 pro-reserve PR #5193] prot 362->361: the Pro feature "sub-agent"
    // was reserved out of the free tree (settings module + advanced-tab panel
    // removed) and its 1 protected await went with it — feature death, not a
    // hidden call. calls floor 369->368 too (same removed site).
    expect(prot).toBeGreaterThanOrEqual(361);
    // ANTI-METRIC-GAMING: if anyone "fixes" a finding by hiding the call from
    // the scanner instead of guarding it, coverage drops and this fails.
    expect(calls).toBeGreaterThanOrEqual(368);
  });

  it("the unsafe survivors are exactly the declared FPs, nothing else", () => {
    const results = audit.auditTree(RENDERER);
    const files = new Set();
    for (const r of results) {
      if (r.unsafe.length) files.add(path.basename(r.file));
    }
    // [2026-11-19 beat1842] extensions-tab.js joins the FP list: its 4 unsafe
    // findings are runner-protected by _collectSafely (pinned above with an
    // anti-neuter); the detector cannot see through the callback indirection.
    expect([...files].sort()).toEqual(["connect-generic.js", "extensions-tab.js", "qa-behavioral-packs.js"]);
  });

  it("anti-neuter: detector still flags a bare saveChannel await", () => {
    const synthetic = [
      "async function f() {",
      "  await window.YOY.saveChannel('x', {});",
      "  showToast('ok');",
      "}",
    ].join("\n");
    const r = audit.auditSource(synthetic);
    expect(r.unsafe.map((u) => u.channel)).toEqual(["saveChannel"]);
  });

  it("anti-neuter: detector still flags a bare invoke await", () => {
    const synthetic = ["async function g() {", "  await window.YOY.invoke('mlx-start-server', m);", "}"].join("\n");
    const r = audit.auditSource(synthetic);
    expect(r.unsafe.length).toBe(1);
    expect(r.unsafe[0].channel).toBe("invoke");
  });
});
