/**
 * W1110-A92 pin test — src/ai/failover.js _emit() listener catch visibility
 *
 * Before: bare discarded catch with only a comment inside — a listener that
 * threw vanished with zero trail (silent-catch census site L714 EMPTY).
 * After:  catch (e) logs a bounded debug line via logger.debug — dispatch
 *         still continues (semantics pinned), but a trail now exists.
 *
 * Note: describe/it/expect come from vitest globals (see vitest.config.js).
 */
const fs = require("fs");
const path = require("path");

const SRC = path.resolve(__dirname, "../../ai/failover.js");
const source = fs.readFileSync(SRC, "utf8");

describe("W1110-A92: failover _emit() listener-error trail", () => {
  it("A92-1 source pin: _emit catch logs bounded debug trail (no bare discards)", () => {
    const emitBlock = source.match(/_emit\(event, data\) \{[\s\S]*?\n  \}/);
    expect(emitBlock).toBeTruthy();
    expect(emitBlock[0]).toMatch(/catch \(e\)/);
    expect(emitBlock[0]).toMatch(/logger\.debug\(\`\[Failover\] listener error on/);
    // bounded: no JSON.stringify of whole error/stack, message only
    expect(emitBlock[0]).not.toMatch(/JSON\.stringify/);
  });

  it("A92-2 anti-regression: _emit block contains no discarded-identifier catch", () => {
    const emitBlock = source.match(/_emit\(event, data\) \{[\s\S]*?\n  \}/);
    expect(emitBlock[0]).not.toMatch(/catch\s*\(_\)/);
  });

  describe("behaviour (real module, logger.debug spied)", () => {
    let logger, calls, UniversalFailover, origDebug;
    beforeAll(() => {
      logger = require("../../runtime/logger.js");
      origDebug = logger.debug;
      calls = [];
      logger.debug = (msg) => calls.push(String(msg));
      delete require.cache[require.resolve("../../ai/failover.js")];
      ({ UniversalFailover } = require("../../ai/failover.js"));
    });
    afterAll(() => {
      logger.debug = origDebug;
    });

    it("A92-3 dispatch continues past a throwing listener", () => {
      const fo = new UniversalFailover({}); // no dataDir -> no fs side effects
      const seen = [];
      fo.on("providerSwitch", () => {
        throw new Error("listener boom");
      });
      fo.on("providerSwitch", (d) => seen.push(d));
      expect(() => fo._emit("providerSwitch", { to: "x" })).not.toThrow();
      expect(seen).toEqual([{ to: "x" }]); // second listener still fired
    });

    it("A92-4 throwing listener leaves a debug trail with event name + message", () => {
      const fo = new UniversalFailover({});
      fo.on("providerSwitch", () => {
        throw new Error("listener boom");
      });
      fo._emit("providerSwitch", {});
      const hit = calls.find((m) => m.includes('[Failover] listener error on "providerSwitch"'));
      expect(hit).toBeTruthy();
      expect(hit).toContain("listener boom");
    });
  });
});
