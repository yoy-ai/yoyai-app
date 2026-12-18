/**
 * AME W1110 (2026-11-10): listener-lifecycle census pin.
 *
 * scripts/audit-listener-lifecycle.cjs is the missing third census. The two
 * existing ones (audit-interval-leaks.js, audit-timer-async-callback.cjs) only
 * see TIMER handles; every real defect of the W1109-W1110 sweeps lived in
 * `emitter.on(...)` land (log-sink console tee, autosave quit band, nerve
 * endpoints, gmail sockets, cloudflare-tunnel) and had to be found by hand
 * grepping 1413 files. This pin turns that manual step into a ratchet.
 *
 * Guards:
 *  G1 — script exists, `node --check` clean, executable via node.
 *  G2 — --json contract: parsed report shape + zero parse errors + full scan.
 *  G3 — RATCHET: findingsCount <= LISTENER_CENSUS_BASELINE (re-pinned 20 → 10
 *       on 2026-11-12 after the chatroom ws teardown sweep; see ledger below).
 *       A regression that adds an unguarded long-lived listener stack FAILS here.
 *  G4 — true positives still detected (band / tunnel / nerve endpoints /
 *       mlx-bridge).
 *  G5 — precision: a file with removal primitives (ipc-events.js, 30x
 *       removeAllListeners) is NOT reported; per-request `res`/`req` streams are
 *       never reported (the 186-finding false-positive machine of draft 1).
 *  G6 — --baseline emits a bare integer (ratchet mode used by future ticks).
 *
 * Baseline ledger (per re-pin policy: real fix lands → LOWER the number):
 *  2026-11-10  pinned 20 at main ec5de5b92 (script commit time).
 *  2026-11-12  re-pinned 20 → 10 at main 83c825ff8: the chatroom websocket
 *              families (slack / wecom / qq / discord) gained detach+terminate
 *              teardown in the W1110-A22 sweep (39428c711), so the detector now
 *              correctly classifies them as guarded and they left the findings
 *              set. Live audit on main counts exactly 10 Class B findings.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const SCRIPT = path.join(ROOT, "scripts/audit-listener-lifecycle.cjs");
const NODE = process.execPath;

// Baseline re-pinned per ledger above. Never raise without a ledger entry
// explaining the new legitimate listener.
const LISTENER_CENSUS_BASELINE = 10;

const run = (args = []) =>
  execFileSync(NODE, [SCRIPT, ...args], { timeout: 120000, cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 24 });

describe("w1110 listener lifecycle census", () => {
  it("G1: script present and syntax-clean", () => {
    expect(fs.existsSync(SCRIPT)).toBe(true);
    execFileSync(NODE, ["--check", SCRIPT], { timeout: 120000 });
    expect(fs.readFileSync(SCRIPT, "utf8")).toContain("Class B findings");
  });

  it("G2: --json report shape, full scan, zero parse errors", () => {
    const report = JSON.parse(run(["--json"]));
    expect(report.parseErrors).toEqual([]);
    expect(report.scanned).toBeGreaterThan(1000);
    expect(report.registrationsTotal).toBeGreaterThan(500);
    expect(report.longLivedTotal).toBeGreaterThan(100);
    expect(report.findingsCount).toBe(report.findings.length);
    for (const f of report.findings) {
      expect(f.listeners).toBeGreaterThanOrEqual(2);
      expect(f.removals).toBe(0);
      expect(f.guarded).toBe(false);
      expect(f.file.startsWith("src/")).toBe(true);
    }
  });

  it(`G3: ratchet — Class B findings <= ${LISTENER_CENSUS_BASELINE}`, () => {
    const report = JSON.parse(run(["--json"]));
    expect(report.findingsCount).toBeLessThanOrEqual(LISTENER_CENSUS_BASELINE);
  });

  it("G4: true positives detected (band, tunnel, nerve endpoints, mlx-bridge)", () => {
    const files = JSON.parse(run(["--json"])).findings.map((f) => f.file);
    // window-lifecycle-band: 2x app.on at a single wiring site, zero teardown.
    expect(files).toContain("src/main/window-lifecycle-band.js");
    // cloudflare-tunnel: child process listeners, eric-cftunnel lane territory.
    expect(files).toContain("src/webhooks/cloudflare-tunnel.js");
    // NOTE (2026-11-12): the old G4 expected src/chatroom/slack.js and
    // src/chatroom/wecom.js, but those ws families gained detach+terminate
    // teardown in the W1110-A22 sweep (39428c711) — the detector now correctly
    // classifies them as guarded. Expecting them here was the stale pin.
    // Current real true-positives still standing:
    expect(files).toContain("src/chatroom/nerve-endpoints-groups.js");
    expect(files).toContain("src/runtime/mlx-bridge.js");
  });

  it("G5: precision — removal primitives and per-request streams never reported", () => {
    const report = JSON.parse(run(["--json"]));
    const files = report.findings.map((f) => f.file);
    // 30x removeAllListeners — has a teardown path, must not be a finding.
    expect(files).not.toContain("src/preload-parts/ipc-events.js");
    // per-request http streams are ephemeral: no finding may be built on res/req
    for (const f of report.findings) {
      for (const em of f.emitters) {
        expect(["res", "req", "response", "request"]).not.toContain(em);
      }
      expect(f.emitters.length).toBeGreaterThan(0);
    }
  });

  it("G6: --baseline mode emits a bare integer", () => {
    const out = run(["--baseline"]).trim();
    expect(out).toMatch(/^\d+$/);
    expect(Number(out)).toBe(JSON.parse(run(["--json"])).findingsCount);
  });
});
