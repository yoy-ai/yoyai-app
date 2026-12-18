/**
 * w1110-a91-stage-stats-tail-visibility.test.js — W1110 A91 pin.
 *
 * Pins the fix in src/ai/stage-stats-lib.js loadStageEntries():
 * a torn/malformed JSONL tail line must be SKIPPED (partial-write tolerance
 * is load-bearing — writer appends while reader reads) but WARNED — silent
 * skips previously hid data-quality loss from /tokenstats stage surfacing.
 *
 * A91-1  clean file → entries loaded, no warn
 * A91-2  torn tail line → warn with file marker + reason, good lines survive
 * A91-3  stageStatsLine() guard-all stays non-fatal ("" on garbage dir)
 * A91-4  anti-regression regex → warn stays inside the catch (no silent revert)
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import path from "path";
import os from "os";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modulePath = path.join(__dirname, "..", "..", "ai", "stage-stats-lib.js");

function freshRequire() {
  delete require.cache[require.resolve(modulePath)];
  return require(modulePath);
}

/* Point HOME at a sandbox so loadStageEntries never reads the real
 * ~/yoyai/qa/token-stats (isolation — same trick as C141 golden tests). */
function sandboxHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "a91-home-"));
  const dir = path.join(home, "yoyai", "qa", "token-stats");
  fs.mkdirSync(dir, { recursive: true });
  const today = new Date().toISOString().slice(0, 10);
  return { home, dir, todayFile: path.join(dir, today + ".jsonl") };
}

describe("stage-stats-lib — torn-tail visibility (W1110 A91)", () => {
  let warnSpy, realHome;

  beforeEach(() => {
    realHome = process.env.HOME;
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    process.env.HOME = realHome;
    warnSpy.mockRestore();
    delete require.cache[require.resolve(modulePath)];
  });

  it("A91-1: clean JSONL → entries loaded, no warn", () => {
    const sb = sandboxHome();
    process.env.HOME = sb.home;
    fs.writeFileSync(
      sb.todayFile,
      JSON.stringify({ stages: { agentStart: 1, llmFirstToken: 5000 } }) + "\n",
      "utf8"
    );
    const lib = freshRequire();
    const entries = lib.loadStageEntries(3);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(entries.length).toBe(1);
  });

  it("A91-2: torn tail → warns with file marker + reason, good lines survive", () => {
    const sb = sandboxHome();
    process.env.HOME = sb.home;
    const good = JSON.stringify({ stages: { agentStart: 1, llmFirstToken: 9000 } });
    fs.writeFileSync(sb.todayFile, good + "\n" + '{"stages":{"agentStart":2,"llmFirs', "utf8");
    const lib = freshRequire();
    const entries = lib.loadStageEntries(3);
    expect(entries.length).toBe(1); // good line survived
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const msg = String(warnSpy.mock.calls[0][0]);
    expect(msg).toContain("stage-stats");
    expect(msg).toMatch(/skip|malformed|torn/i);
    expect(msg).toMatch(/\.jsonl/); // carries the offending file
    expect(msg.length).toBeGreaterThan("[stage-stats]".length); // carries a reason
  });

  it("A91-3: stageStatsLine() guard-all stays non-fatal on garbage HOME", () => {
    process.env.HOME = "/nonexistent-a91"; // readFileSync ENOENT inside guard
    const lib = freshRequire();
    expect(() => lib.stageStatsLine()).not.toThrow();
    expect(typeof lib.stageStatsLine()).toBe("string");
  });

  it("A91-4: anti-regression — warn stays inside the catch (no silent revert)", () => {
    const src = fs.readFileSync(modulePath, "utf8");
    const catchIdx = src.indexOf("catch (err) {");
    expect(catchIdx).toBeGreaterThan(-1);
    const afterCatch = src.slice(catchIdx, catchIdx + 600);
    expect(afterCatch).toMatch(/console\.warn/);
    // The old silent form must not come back
    expect(src).not.toMatch(/catch \(_\) \{\s*\/\* partial tail line \*\//);
  });
});
