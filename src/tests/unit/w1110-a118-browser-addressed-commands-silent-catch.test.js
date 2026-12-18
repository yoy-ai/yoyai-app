/**
 * W1110-A118 pin: silent-catch sentinels in tools/browser-addressed-commands.js
 *
 * Comment-only lane (fleet 1046 -> 1044). Two intentional best-effort
 * cleanup catches were flagged EMPTY by scripts/audit-silent-catch.cjs:
 *   1. unlinkSync of a blank screenshot thumb (must not mask the
 *      "blank screenshot" error returned right below it)
 *   2. ws.close() inside the settle-once done() (socket may already be
 *      dead; the settled promise result is the source of truth)
 *
 * RULES LOCKED HERE:
 *   - both cleanup catches keep on-vocab sentinel comments
 *   - no catch clause in this file is ever empty again
 *   - the guarded behaviours are real: blank thumb is deleted AND reported;
 *     the ws transport surfaces an error and never hangs
 */
const { describe, test, expect } = globalThis;
const fs = require("fs");
const os = require("os");
const path = require("path");

const MOD = path.join(__dirname, "../../tools/browser-addressed-commands.js");
const src = fs.readFileSync(MOD, "utf8");
const { executeCommand, makeWsTransports, resolveTarget, DESTRUCTIVE } = require(MOD);

describe("W1110-A118 browser-addressed-commands silent-catch sentinels", () => {
  test("A118-0 file surface: exports unchanged (comment-only lane, zero behavior change)", () => {
    expect(typeof executeCommand).toBe("function");
    expect(typeof makeWsTransports).toBe("function");
    expect(typeof resolveTarget).toBe("function");
    expect(DESTRUCTIVE.has("close")).toBe(true);
  });

  test("A118-1 unlinkSync blank-screenshot cleanup catch carries on-vocab sentinel", () => {
    const i = src.indexOf("fs.unlinkSync(p)");
    expect(i).toBeGreaterThan(0);
    const window = src.slice(i, i + 300);
    expect(/intentional[\s\S]*?best-effort cleanup/.test(window)).toBe(true);
  });

  test("A118-2 ws.close() settle-once cleanup catch carries on-vocab sentinel", () => {
    const i = src.indexOf("if (ws) ws.close()");
    expect(i).toBeGreaterThan(0);
    const window = src.slice(i, i + 300);
    expect(/intentional[\s\S]*?best-effort cleanup/.test(window)).toBe(true);
  });

  test("A118-3 regression guard: zero empty catch clauses in the file", () => {
    const empties = src.match(/catch\s*\([^)]*\)\s*\{\s*\}/g) || [];
    expect(empties.length).toBe(0);
  });

  test("A118-4 functional: blank screenshot is deleted AND reported (the unlink path)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "a118-thumbs-"));
    const tinyJpeg = Buffer.alloc(64, 0xff).toString("base64"); // <200 bytes => blank
    const res = await executeCommand(
      { name: "chrome", debugPort: 9222 },
      { targetId: "T1", title: "t", url: "u" },
      "screenshot",
      {},
      { thumbDir: dir, sendToTab: async () => ({ result: { data: tinyJpeg } }) },
    );
    expect(res.ok).toBe(false);
    expect(res.error).toBe("blank screenshot");
    expect(fs.readdirSync(dir).length).toBe(0); // the thumb was unlinked, not leaked
  });

  test("A118-5 functional: ws transport surfaces an error and never hangs (the settle-once path)", async () => {
    const t = makeWsTransports(80);
    const res = await t.sendToBrowser({ name: "chrome", wsUrl: "ws://127.0.0.1:1/devtools/browser/x" });
    expect(res && typeof res.error === "string" && res.error.length > 0).toBe(true);
    const res2 = await t.sendToBrowser({ name: "chrome" }); // no wsUrl -> not CDP-reachable
    expect(res2.error).toContain("no wsUrl");
  });
});
