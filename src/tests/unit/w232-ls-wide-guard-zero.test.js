import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// W232 / P9-3 D5c — "no write site may be skipped for more than it is worth"
// becomes a permanent invariant of the LIVE file, not a one-time audit reading.
//
// W231 (D5b) built the measuring instrument and pinned ONE invariant: zero BARE
// writes. It left two GUARDED_WIDE sites in `handleIncoming`'s token_rotated
// branch, L2387/2388 — inside a 39-line try, with 9 statements after them and 2
// of those carrying boot state. "Inside a try" reads as safe and is not: the
// catch swallows the throw and every line below is skipped, silently.
//
// The two sites were the two bare `localStorage.setItem`s, and the cost of a
// throw was the entire rotation:
//     setItem throws -> outer catch -> `token`/`devToken` keep the DEAD room
//     -> the reconnect block below never runs -> phone dials a room the desktop
//        already retired -> eternal "Connecting…"
// i.e. the "connect/auth frequently fails" report, not a dropped setting.
//
// So this file pins two different things:
//   (1) the METRIC  — live chat.js has zero GUARDED_WIDE and zero skippedRisk;
//   (2) the CAUSE   — in the live token_rotated branch the in-memory assignments
//                     come BEFORE the first storage write, so no store failure
//                     can ever own the state transition again.
// Every assertion is paired with a deliberately-broken fixture. A test that
// cannot go red proves nothing.

const REPO = path.resolve(__dirname, "../../..");
const TOOL = path.join(REPO, "scripts/chat-link-rig/ls-write-guard-audit.js");
const LIVE_CHAT = path.join(REPO, "deploy/chat-web/chat.js");

function audit(source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w232-"));
  const file = path.join(dir, "input.js");
  fs.writeFileSync(file, source);
  const out = path.join(dir, "report.json");
  const r = spawnSync(process.execPath, [TOOL, "--file", file, "--out", out, "--quiet"], {
    timeout: 120000,
    cwd: REPO,
    encoding: "utf8",
  });
  const report = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")) : null;
  return { status: r.status, stderr: r.stderr, report };
}

// The exact PRE-D5c shape, reproduced: two bare writes at the top of a long try
// whose catch swallows the throw. `token`/`devToken` sit AFTER the writes, which
// is what made a full store equal to a dead phone.
// NOTE: `skippedRisk` counts statements after the throw that match the audit's
// boot-visible vocabulary (connect|init|gate|banner|register|proceed|restore|
// render|route). `reconnect()` deliberately does NOT match — "re" + "connect"
// has no word boundary — so the fixture must carry the real boot calls the live
// branch carries, or the harm metric legitimately reads 0.
const PAD = [
  "      connect();",
  "      showInstallBanner();",
  ...Array.from({ length: 10 }, (_, i) => `      pad${i}();`),
].join("\n");
const BEFORE = `function handleIncoming(msg) {
  if (msg.type === 'token_rotated' && msg.newToken) {
    try {
      localStorage.setItem('yoy-dev-token', msg.newToken);
      localStorage.setItem('yoy-last-room', msg.newToken);
      token = msg.newToken;
      devToken = msg.newToken;
${PAD}
      reconnect();
    } catch (e) { /* non-fatal */ }
    return;
  }
}
`;

// The shape the live file now has: unthrowing assignments first, storage through
// the accessor helpers, which return false instead of throwing.
const AFTER = `function _lsSet(key, value) {
  try { localStorage.setItem(key, value); return true; } catch (_) { return false; }
}
function _lsDel(key) {
  try { localStorage.removeItem(key); return true; } catch (_) { return false; }
}
function handleIncoming(msg) {
  if (msg.type === 'token_rotated' && msg.newToken) {
    token = msg.newToken;
    devToken = msg.newToken;
    try {
      _lsSet('yoy-dev-token', msg.newToken);
      _lsSet('yoy-last-room', msg.newToken);
${PAD}
      reconnect();
    } catch (e) { /* non-fatal */ }
    return;
  }
}
`;

const maxSkippedRisk = (report) => Math.max(0, ...report.sites.map((s) => s.skippedRisk || 0));

describe("W232 D5c: GUARDED_WIDE is a red flag, not a pass", () => {
  it('TEETH: the pre-fix rotation shape is flagged GUARDED_WIDE, not "guarded, OK"', () => {
    const { report, status } = audit(BEFORE);
    expect(report).not.toBeNull();
    expect(report.summary.wideGuardSites).toBe(2);
    const first = report.sites.find((s) => s.line === 4);
    expect(first.verdict).toBe("GUARDED_WIDE");
    expect(first.severity).toBe("MEDIUM");
    // the harm is quantified, not assumed: 9+ statements would be skipped
    expect(first.stmtsAfter).toBeGreaterThan(3);
    expect(first.skippedRisk).toBeGreaterThan(0);
    // and the state transition really does sit behind the throw
    const src = BEFORE;
    expect(src.indexOf("localStorage.setItem('yoy-dev-token'")).toBeLessThan(src.indexOf("token = msg.newToken;"));
    expect(status).toBe(0); // WIDE is not CRITICAL — the tool must not cry wolf, that is the point
  });

  it("TEETH: the same shape through the accessors is GUARDED_WIDE=0 AND skippedRisk=0", () => {
    const { report } = audit(AFTER);
    expect(report.summary.wideGuardSites).toBe(0);
    expect(report.summary.trulyUnguarded).toBe(0);
    expect(maxSkippedRisk(report)).toBe(0);
    // the writes moved INTO the helpers, so they are counted there, not lost:
    const inHelpers = report.sites.filter((s) => s.inSafeHelper).length;
    expect(inHelpers).toBe(2);
  });

  it("TEETH: a helper that does more than one guarded write is NOT trusted as a helper", () => {
    // _lsDel's safety rests entirely on the tight shape (one write + returns).
    // Add a second statement and the detector must stop vouching for it.
    const loose = `function _lsDel(key) {
  try { localStorage.removeItem(key); return true; } catch (_) { return false; }
  localStorage.setItem('sneaky', '1');
}
`;
    const { report } = audit(loose);
    expect(report.summary.safeHelperNames).not.toContain("_lsDel");
  });
});

describe("W232 D5c: invariants of the LIVE chat.js", () => {
  const { report, status } = audit(fs.readFileSync(LIVE_CHAT, "utf8"));

  it("has zero GUARDED_WIDE sites — the class D5c exists to remove", () => {
    expect(report).not.toBeNull();
    expect(report.summary.wideGuardSites).toBe(0);
    expect(report.summary.critical).toBe(0);
    expect(report.summary.high).toBe(0);
    expect(report.summary.trulyUnguarded).toBe(0);
    expect(status).toBe(0);
  });

  it("has no write site whose throw would skip a consequential statement", () => {
    expect(maxSkippedRisk(report)).toBe(0);
  });

  it("handleIncoming contains no wide or narrow guard, and no bare write", () => {
    const inHandler = report.sites.filter((s) => s.enclosingFn === "handleIncoming");
    expect(inHandler.length).toBeGreaterThan(0); // deletions stay raw + single-line, by design
    for (const s of inHandler) {
      expect(["GUARDED_LOCAL"]).toContain(s.verdict);
      expect(s.skippedRisk).toBe(0);
    }
  });

  it("the token rotation is a state transition FIRST and a persistence act second", () => {
    const src = fs.readFileSync(LIVE_CHAT, "utf8");
    const start = src.indexOf("if (msg.type === 'token_rotated' && msg.newToken) {");
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf("if (msg.type === 'error')", start);
    const branch = src.slice(start, end);

    // in-memory rotation must precede every storage write
    const assignToken = branch.indexOf("token = msg.newToken;");
    const assignDevToken = branch.indexOf("devToken = msg.newToken;");
    const firstStore = branch.indexOf("_lsSet('yoy-dev-token'");
    expect(assignToken).toBeGreaterThan(-1);
    expect(assignDevToken).toBeGreaterThan(-1);
    expect(firstStore).toBeGreaterThan(-1);
    expect(assignToken).toBeLessThan(firstStore);
    expect(assignDevToken).toBeLessThan(firstStore);

    // and no bare storage write may creep back into the branch
    expect(branch).not.toMatch(/localStorage\.(setItem|removeItem|clear)\(/);
    // the reconnect still exists and still runs after the rotation
    expect(branch.indexOf("connect()")).toBeGreaterThan(firstStore);
  });
});
