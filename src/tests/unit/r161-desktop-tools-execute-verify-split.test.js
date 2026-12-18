/**
 * r161 — u259 seam-1 guard: _executeWithVerify split out of desktop-tools.js.
 *
 * Generated from the actual lifted zone at surgery time (no hand-typed strings).
 * Pins: real move (not copy), band isolation, runtime wiring, host budget.
 */
import { readFileSync } from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "../../..");
const HOST = path.join(ROOT, "src/tool-handlers/desktop-tools.js");
const PART = path.join(ROOT, "src/tool-handlers/desktop-tools-execute-verify.js");

const host = readFileSync(HOST, "utf8");
const part = readFileSync(PART, "utf8");

describe("r161: _executeWithVerify lifted to desktop-tools-execute-verify.js", () => {
  // G1 — the method must no longer be DEFINED in the host
  it("G1: host no longer defines _executeWithVerify", () => {
    expect(host).not.toMatch(/ToolExecutor\.prototype\._executeWithVerify\s*=/);
  });

  // G2 — host delegates to the part via the wrapper
  it("G2: host requires + invokes the wrapper", () => {
    expect(host).toContain("applyDesktopToolsExecuteVerify");
    expect(host).toMatch(/require\("\.\/desktop-tools-execute-verify\.js"\)/);
    expect(host).toMatch(/applyDesktopToolsExecuteVerify\(ToolExecutor\);/);
  });

  // G3 — REAL MOVE: distinctive statements live only in the part
  it("G3: zone body moved, not duplicated", () => {
    const tokens = ["tryDismissModal", "retryVerify", "maxRetries"];
    for (const t of tokens) {
      expect(part, "part must contain " + t).toContain(t);
      expect(host, "host must not retain " + t).not.toContain(t);
    }
    expect(part).toMatch(
      /ToolExecutor\.prototype\._executeWithVerify\s*=\s*async function \(action, executeFn, retryFn\)/,
    );
  });

  // G4 — band isolation: part has no shell-out surface
  it("G4: part is band-isolated", () => {
    expect(part).not.toMatch(/child_process/);
    expect(part).not.toMatch(/\bexecFile\s*\(/);
    expect(part).not.toMatch(/windowMatch/);
    // exact specifier list (content-anchored): logger bootstrap + the zone's
    // own lazy win-modal-guard require. Same-dir lift keeps both resolvable.
    const specs = Array.from(part.matchAll(/require\("([^"]+)"\)/g)).map((m) => m[1]);
    expect(specs).toEqual(["../runtime/logger", "../tools/win-modal-guard"]);
  });

  // G5 — runtime wiring: wrapper registers the method on the prototype
  it("G5: wrapper wires _executeWithVerify onto the prototype", () => {
    const mod = require("../../tool-handlers/desktop-tools-execute-verify.js");
    const fn = mod["applyDesktopToolsExecuteVerify"];
    expect(typeof fn).toBe("function");
    function FakeTE() {}
    fn(FakeTE);
    expect(typeof FakeTE.prototype._executeWithVerify).toBe("function");
    expect(() => fn(FakeTE)).not.toThrow();
  });

  // G6 — host stays inside the monster budget, and is not gutted
  it("G6: host non-empty lines within budget", () => {
    const ne = host.split("\n").filter((l) => l.trim().length > 0).length;
    expect(ne).toBeLessThanOrEqual(800);
    expect(ne).toBeGreaterThan(400);
  });
});
