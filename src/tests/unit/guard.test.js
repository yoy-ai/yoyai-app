/**
 * guard.test.js — W5 acceptance test.
 *
 * Proves:
 *   - a blocked WRITE returns a STRUCTURED refusal (no throw)
 *   - the attempt is recorded in the audit ledger
 *   - the kill-switch terminates an active session in <2s
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { ConsentGuard, classifyAction } from "../../tools/consent-guard.js";

// One owner for every tmp dir this suite creates: mkdtemp inside a test,
// removed in afterEach. Before this the lead test leaked a yoy-audit-* dir
// per run (20 had piled up in the system tmp on this box).
const tmpDirs = [];
function makeTmpDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-audit-"));
  tmpDirs.push(dir);
  return dir;
}
afterEach(() => {
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop(), { recursive: true, force: true });
});

describe("consent-guard — classification", () => {
  it("classifies reads and writes", () => {
    expect(classifyAction("navigate")).toBe("read");
    expect(classifyAction("getText")).toBe("read");
    expect(classifyAction("click")).toBe("write");
    expect(classifyAction("type")).toBe("write");
    expect(classifyAction("someUnknownThing")).toBe("unknown");
  });
});

describe("consent-guard — blocked write returns structured refusal", () => {
  it("refuses a write without consent and audits it", async () => {
    const ledger = path.join(makeTmpDir(), "audit.jsonl");
    const guard = new ConsentGuard({ consent: false, auditPath: ledger });

    let ran = false;
    const res = await guard.act("click", async () => {
      ran = true;
      return { ok: true };
    });

    expect(ran).toBe(false); // the write body must NOT run
    expect(res.ok).toBe(false);
    expect(res.code).toBe("CONSENT_REQUIRED");
    expect(res.nextStep).toBeTruthy();

    // audit ledger must contain the blocked attempt
    const lines = fs.readFileSync(ledger, "utf8").trim().split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(1);
    const rec = JSON.parse(lines[0]);
    expect(rec.action).toBe("click");
    expect(rec.allowed).toBe(false);
  });

  it("ALLOWS a read without consent", async () => {
    const guard = new ConsentGuard({ consent: false });
    const res = await guard.act("navigate", async () => ({ ok: true, url: "x" }));
    expect(res.ok).toBe(true);
  });

  it("ALLOWS a write WITH consent", async () => {
    const guard = new ConsentGuard({ consent: true });
    const res = await guard.act("click", async () => ({ ok: true }));
    expect(res.ok).toBe(true);
  });
});

describe("consent-guard — kill-switch terminates <2s", () => {
  it("stops an active session quickly and observably", async () => {
    const guard = new ConsentGuard();
    const session = guard.createSession({ task: "browser-run" });

    // One owner for "take another cooperative turn": a macrotask yield, never a
    // wall-clock delay. This replaces two fixed delays racing the same kill flag
    // — a 10ms delay in the loop plus a 60ms delay in the body, where "let it
    // run a few loops" was a guess that drifted with machine load.
    const turn = () => new Promise((r) => setImmediate(r));
    let stopped = false;
    let iterations = 0;
    const start = Date.now();

    // A long-running "session" that cooperatively checks the kill flag.
    const worker = (async () => {
      while (!session.killed) {
        iterations++;
        await turn();
      }
      stopped = true;
    })();

    while (iterations < 3) await turn(); // kill lands mid-loop, not on a guess
    const killResult = guard.killSwitch(session.id);
    await worker;

    const elapsed = Date.now() - start;
    expect(killResult.ok).toBe(true);
    expect(stopped).toBe(true);
    expect(iterations).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(2000);
  });

  it("killSwitch on an unknown session returns a structured result", () => {
    const guard = new ConsentGuard();
    const res = guard.killSwitch("does-not-exist");
    expect(res.ok).toBe(false);
    expect(res.code).toBe("NO_SESSION");
  });
});
