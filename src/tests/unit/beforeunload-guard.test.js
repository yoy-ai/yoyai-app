/** beforeunload-guard tests — L1 policy / L2 signature / L3 verify / L4 max-attempts / L5 never-throw */
// [C947 2026-11-12] converted from node-style runner to vitest suite (same proven
// pattern as #1811 g13-wiring/scroll-primitive, #1812 ui-gaps, #1813 g15/laneb-cdp-registry):
// assertion bodies identical to the node version; the trailing process.exit tally
// is now a strict assert (fails === 0) plus a pinned total (14) so the suite cannot
// silently lose coverage. Node version ran green (14/14). Pure stub injection —
// no require.cache mutation, no real Apple Events.
import { describe, it } from "vitest";
const assert = require("assert");
const { guard, isDialogSignature, MAX_ATTEMPTS } = require("../../tools/beforeunload-guard");

describe("beforeunload-guard — L1 policy / L2 signature / L3 verify / L4 bounded / L5 never-throw", () => {
  it("dialog guard contract suite (14 checks, verbatim from node-style runner)", async () => {
    let pass = 0,
      fail = 0;
    const failed = [];
    const ok = (n, c) => {
      if (c) {
        pass++;
      } else {
        fail++;
        failed.push(n);
      }
    };

    try {
      // L2: signature detection
      ok(
        "sig: apple-events blocked matches",
        isDialogSignature("execution error: Not authorized to send Apple events"),
      );
      ok(
        "sig: allow-javascript hint matches",
        isDialogSignature("user has not allowed Allow JavaScript from Apple Events"),
      );
      ok("sig: plain error no-match", !isDialogSignature("element not found"));

      // L1: non-dialog errors -> NONE, runner untouched
      let touched = 0;
      const resNone = await guard("element not found", {
        systemEvents: async () => {
          touched++;
          return { ok: true, stdout: "" };
        },
      });
      ok("L1: non-dialog -> NONE", resNone.status === "NONE");
      ok("L1: runner untouched for non-dialog", touched === 0);

      // L1: no runner -> SKIP
      const resSkip = await guard("apple events blocked", null);
      ok("L1: no runner -> SKIP", resSkip.status === "SKIP");

      // L3: signature but System Events lists no buttons -> NONE with evidence
      const resNoBtn = await guard("apple events blocked", { systemEvents: async () => ({ ok: true, stdout: "" }) });
      ok(
        "L3: sig-hit no dialog -> NONE",
        resNoBtn.status === "NONE" && resNoBtn.detail === "signature-hit-but-no-dialog",
      );

      // L1+L3: beforeunload policy=stay clicks "Stay", verify absent -> HANDLED
      const seq = [];
      const stayRunner = {
        systemEvents: async (src) => {
          seq.push(src.includes('"Stay"') ? "click-stay" : "list");
          if (src.includes('"Stay"')) {
            // after click, list query says gone; click returns CLICKED
            if (seq[seq.length - 2] !== undefined && src.includes("return \u0022CLICKED\u0022"))
              return { ok: true, stdout: "CLICKED" };
            return { ok: true, stdout: "CLICKED" };
          }
          // list: before click -> has Stay; after click -> empty
          return { ok: true, stdout: seq.includes("click-stay") ? "" : "Google Chrome|Stay\n" };
        },
      };
      const resHandled = await guard("apple events blocked", stayRunner, "stay");
      ok("L1: stay policy -> HANDLED", resHandled.status === "HANDLED");
      ok("L3: used Stay not Leave", seq.includes("click-stay"));

      // L1: policy=leave clicks "Leave"
      const seq2 = [];
      const leaveRunner = {
        systemEvents: async (src) => {
          if (src.includes('"Leave"')) {
            seq2.push("click-leave");
            return { ok: true, stdout: "CLICKED" };
          }
          seq2.push("list");
          return { ok: true, stdout: seq2.includes("click-leave") ? "" : "Google Chrome|Leave\n" };
        },
      };
      const resLeave = await guard("apple events blocked", leaveRunner, "leave");
      ok("L1: leave policy -> HANDLED", resLeave.status === "HANDLED");
      ok("L1: used Leave not Stay", seq2.includes("click-leave"));

      // L4: button never disappears -> FAIL after MAX_ATTEMPTS (not infinite)
      let clicks = 0;
      const stuckRunner = {
        systemEvents: async (src) => {
          if (src.includes('"Stay"')) {
            clicks++;
            return { ok: true, stdout: "CLICKED" };
          }
          return { ok: true, stdout: "Google Chrome|Stay\n" }; // verify keeps finding it
        },
      };
      const resStuck = await guard("apple events blocked", stuckRunner, "stay");
      ok("L4: stuck dialog -> FAIL not loop", resStuck.status === "FAIL");
      ok("L4: attempts bounded by MAX_ATTEMPTS", clicks === MAX_ATTEMPTS);

      // L5: runner throws -> structured FAIL, no throw
      const boom = await guard("apple events blocked", {
        systemEvents: async () => {
          throw new Error("boom");
        },
      });
      ok("L5: runner throw -> FAIL structured", boom.status === "FAIL" && /boom/.test(boom.detail));
    } finally {
      // pure stub injection — nothing global was mutated; nothing to restore
    }

    // pinned: exactly 14 checks; any drift in coverage count is a failure
    assert.strictEqual(pass, 14, `expected 14 checks, got ${pass}`);
    assert.strictEqual(fail, 0, `failed checks: ${failed.join(" | ")}`);
  });
});
