/**
 * W1109-C1 — async timer-callback rejection guard (pin test)
 *
 * Class: `setInterval(async () => …)` / `setImmediate(async () => …)` with no
 * inner try/catch. If the awaited call rejects, the promise returned by the
 * callback is never observed → `unhandledRejection` in the Electron main
 * process → crash class. `scripts/audit-timer-async-callback.cjs` flags these
 * as UNPROTECTED. This pins the fix so a future refactor cannot silently
 * reopen the hole.
 *
 * Scope: src/chatroom/matrix.js, src/mcp/mcp-manager.js
 * (smart-monitor.js sites are owned by fix/smart-monitor-overlap — not touched here.)
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "../../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

/** Extract the callback body of the first async timer/immediate arming after `anchor`. */
function asyncCallbackBody(src, anchor) {
  const at = src.indexOf(anchor);
  if (at === -1) return null;
  const start = src.indexOf("{", src.indexOf("=>", at));
  if (start === -1) return null;
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  return null;
}

describe("W1109-C1 · matrix.js 3s long-poll sync interval", () => {
  const src = read("src/chatroom/matrix.js");
  const body = asyncCallbackBody(src, "this.pollInterval = setInterval(async");

  it("arms the poll as an async interval (audit target is present)", () => {
    expect(body).not.toBeNull();
    expect(body).toContain("await this._sync()");
  });

  it("callback wraps the awaited tick in try/catch (no leaked rejection)", () => {
    expect(body).toMatch(/try\s*{/);
    expect(body).toMatch(/catch\s*\(/);
    // the await must live INSIDE the try, not before it
    expect(body.indexOf("await this._sync()")).toBeGreaterThan(body.indexOf("try"));
  });

  it("logs the failure instead of swallowing it silently", () => {
    expect(body).toMatch(/logger\.(warn|error)/);
  });
});

describe("W1109-C1 · mcp-manager.js parallel boot setImmediate", () => {
  const src = read("src/mcp/mcp-manager.js");
  const body = asyncCallbackBody(src, "setImmediate(async");

  it("arms the boot batch as an async immediate (audit target is present)", () => {
    expect(body).not.toBeNull();
    expect(body).toContain("Promise.allSettled");
  });

  it("callback wraps the boot batch in try/catch", () => {
    expect(body).toMatch(/try\s*{/);
    expect(body).toMatch(/catch\s*\(/);
    expect(body.indexOf("Promise.allSettled")).toBeGreaterThan(body.indexOf("try"));
  });

  it("degrades with a warning rather than throwing out of the immediate", () => {
    expect(body).toMatch(/logger\.(warn|error)/);
  });
});

describe("W1109-C1 · cross-file regression net (the two fixed files)", () => {
  const files = ["src/chatroom/matrix.js", "src/mcp/mcp-manager.js"];

  for (const rel of files) {
    it(`${rel}: no async timer/immediate callback lacks an inner try/catch`, () => {
      const src = read(rel);
      const re = /(setInterval|setTimeout|setImmediate)\(\s*async\b/g;
      let m;
      let checked = 0;
      while ((m = re.exec(src)) !== null) {
        const body = asyncCallbackBody(src, m[0]);
        if (!body) continue;
        checked++;
        expect(body, `${rel} ${m[1]} callback is unprotected`).toMatch(/try\s*{/);
        expect(body, `${rel} ${m[1]} callback has no catch`).toMatch(/catch\s*\(/);
      }
      // the file must actually contain at least one such callback (guards against
      // the test silently passing because the pattern moved)
      expect(checked).toBeGreaterThan(0);
    });
  }
});
