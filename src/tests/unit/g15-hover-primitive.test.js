/** hover-primitive tests — locks L1-L5 laws. */
// [G15] [C946 2026-11-12] converted from node-style runner to vitest suite
// (same proven pattern as #1811 g13-wiring/scroll-primitive and #1812 ui-gaps):
// assertion bodies are identical to the node version; the trailing process.exit
// tally is now a strict assert (fails === 0) plus a pinned total (19) so the
// suite cannot silently lose coverage. Node version ran green (19/19).
import { describe, it } from "vitest";
const assert = require("assert");
const { hover, CLAMPS } = require("../../tools/hover-primitive");

describe("hover-primitive — L1-L5 laws", () => {
  it("L1-L5 contract suite (19 checks, verbatim from node-style runner)", async () => {
    let pass = 0;
    let fail = 0;
    const failures = [];
    function check(name, cond) {
      if (cond) {
        pass++;
      } else {
        fail++;
        failures.push(name);
      }
    }

    // ── fake runner ────────────────────────────────────────────────────────────
    function makeRunner({
      center = { found: true, x: 150, y: 220, vw: 1280, vh: 800, visible: true },
      chainHovered = true,
      evalThrows = false,
      inputThrows = false,
    } = {}) {
      const moved = [];
      return {
        moved,
        evaluate: async (js) => {
          if (evalThrows) throw new Error("eval boom");
          if (js.includes("hoverCenter")) {
            return typeof center === "function" ? center() : center;
          }
          if (js.includes("hoverChain")) {
            return { found: true, hovered: chainHovered };
          }
          return null;
        },
        dispatchMouseEvent: async (p) => {
          if (inputThrows) throw new Error("input boom");
          moved.push(p);
          return {};
        },
        sleep: async () => {}, // instant — tests run fast
      };
    }

    // 1. happy path: selector -> center -> moved -> verified
    {
      const r = makeRunner();
      const out = await hover(r, { selector: "#menu-btn" });
      check("selector hover ok", out.ok === true);
      check("moved to center", out.x === 150 && out.y === 220);
      check("verified via :hover chain", out.verified === true);
      check(
        "trusted event dispatched",
        r.moved.some((m) => m.type === "mouseMoved"),
      );
    }

    // 2. BAD_SPEC
    {
      const out = await hover(makeRunner(), {});
      check("no selector/x/y -> BAD_SPEC", out.ok === false && out.code === "BAD_SPEC");
    }

    // 3. NO_RUNNER
    {
      const out = await hover(null, { selector: "#a" });
      check("null runner -> NO_RUNNER", out.ok === false && out.code === "NO_RUNNER");
    }
    {
      const out = await hover({ evaluate: async () => null }, { selector: "#a" });
      check("runner without dispatch -> NO_RUNNER", out.ok === false && out.code === "NO_RUNNER");
    }

    // 4. TARGET_NOT_FOUND
    {
      const r = makeRunner({ center: { found: false } });
      const out = await hover(r, { selector: "#ghost" });
      check("missing element -> TARGET_NOT_FOUND", out.ok === false && out.code === "TARGET_NOT_FOUND");
    }

    // 5. TARGET_INVISIBLE (zero-size)
    {
      const r = makeRunner({ center: { found: true, x: 10, y: 10, vw: 100, vh: 100, visible: false } });
      const out = await hover(r, { selector: "#thin" });
      check("zero-size element -> TARGET_INVISIBLE", out.ok === false && out.code === "TARGET_INVISIBLE");
    }

    // 6. raw coords path — verified:null
    {
      const r = makeRunner();
      const out = await hover(r, { x: 500, y: 300 });
      check(
        "raw coords ok + verified:null",
        out.ok === true && out.verified === null && out.x === 500 && out.y === 300,
      );
    }

    // 7. moveAway dismiss-hover
    {
      const r = makeRunner();
      const out = await hover(r, { moveAway: true });
      check(
        "moveAway parks at (1,1)",
        out.ok === true && out.away === true && r.moved[0].x === 1 && r.moved[0].y === 1,
      );
    }

    // 8. eval throws -> structured TARGET_NOT_FOUND (never throw)
    {
      const r = makeRunner({ evalThrows: true });
      const out = await hover(r, { selector: "#a" });
      check("eval throw -> structured, no exception", out && out.ok === false);
    }

    // 9. dispatchMouseEvent throws mid-move -> HOVER_ERROR, never throw
    {
      const r = makeRunner({ inputThrows: true });
      const out = await hover(r, { x: 400, y: 400 });
      check("input throw -> HOVER_ERROR structured", out.ok === false && out.code === "HOVER_ERROR");
    }

    // 10. long move interpolates (dist>200 => multi-step)
    {
      const r = makeRunner();
      await hover(r, { x: 900, y: 700 });
      check("long move interpolated", r.moved.length >= 2);
    }

    // 11. verification retry: first chain-check false, then true after re-move
    {
      let calls = 0;
      const r = makeRunner();
      const origEval = r.evaluate;
      r.evaluate = async (js) => {
        calls++;
        if (js.includes("hoverChain")) {
          if (calls === 2) return { found: true, hovered: false }; // first verify
          return { found: true, hovered: true }; // after retry
        }
        return origEval(js);
      };
      const out = await hover(r, { selector: "#a" });
      check("hover retry-verify succeeds", out.ok === true && out.verified === true && out.attempts === 2);
    }

    // 12. verification hard-fail -> ok:true but verified:false (structured, not throw)
    {
      const r = makeRunner({ chainHovered: false });
      const out = await hover(r, { selector: "#a" });
      check(
        "unverified hover -> ok:true verified:false + reason",
        out.ok === true && out.verified === false && typeof out.reason === "string",
      );
    }

    // 13. clamp: dwell respects max
    check("CLAMPS.dwellMax = 5000", CLAMPS.dwellMax === 5000);
    check("CLAMPS.stepsMax = 20", CLAMPS.stepsMax === 20);

    // 14. dwell clamp on moveAway path (absurd value must not hang/throw)
    {
      const r = makeRunner();
      const out = await hover(r, { moveAway: true, dwellMs: 999999 });
      check("dwell clamped on moveAway", out.ok === true);
    }

    // pinned: exactly 19 checks; any drift in coverage count is a failure
    assert.strictEqual(pass, 19, `expected 19 checks, got ${pass}`);
    assert.strictEqual(fail, 0, `failed checks: ${failures.join(" | ")}`);
  });
});
