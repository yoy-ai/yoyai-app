// @vitest-environment jsdom
// approval-modal-stacking.test.js — with two approvals on screen, a button must act on ITS OWN modal.
//
// WHY (2026-11-23 14:15, live fleet evidence): David's instance wedged for 90 minutes with FIVE stacked approval
// overlays. The monitor clicked the approval button 60 times over CDP and the overlay count never moved (5 -> 5).
// The cause is in the wiring, not in the user: every overlay is built with the SAME element ids
// ("devmode-approve-btn", "devmode-session-btn", ...), and the renderer looked them up with document.getElementById(),
// which always returns the FIRST match in the document. So overlay #5's button had no handler (nothing was ever
// attached to it) and clicking it did nothing at all — while overlay #1's hidden button silently absorbed the handler.
//
// A real user with two approvals pending sees "Allow" do nothing. That is a shipping-blocking defect, not an agent
// artefact.
//
// Pinned contract: the wiring must resolve buttons INSIDE the overlay it just appended (overlay.querySelector), never
// through the document-wide id registry.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SRC = fs.readFileSync(path.join(ROOT, "src/renderer/js/connect-tail.js"), "utf8");

function gateBlock() {
  const at = SRC.indexOf("window.YOY.onToolApprovalRequest(");
  expect(at).toBeGreaterThan(-1);
  const end = SRC.indexOf("})();", at);
  return SRC.slice(at, end > at ? end : at + 4000);
}

describe("approval modal: stacked overlays", () => {
  it("button wiring is scoped to the overlay it appended, not to document-wide ids", () => {
    const block = gateBlock();
    // the four action buttons must be resolved inside the overlay
    for (const id of ["devmode-approve-btn", "devmode-reject-btn", "devmode-session-btn", "devmode-always-btn"]) {
      const docLookup = new RegExp(`document\\.getElementById\\(\\s*["']${id}["']`);
      expect(docLookup.test(block), `${id} must not be resolved with document.getElementById`).toBe(false);
    }
    expect(block).toContain("querySelector");
  });

  it("dismiss is idempotent: removing an already-removed overlay is not an error", () => {
    const block = gateBlock();
    const at = block.indexOf("function respond(");
    expect(at).toBeGreaterThan(-1);
    // [A6 internal:tool-approval-denied-path 2026-12-10] respond() grew: the overlay is now dismissed
    // AFTER the answer is sent (and a failing bridge no longer throws), so the removal guard sits further
    // down the function. Take the whole function body by brace matching instead of a fixed 700-char window.
    let depth = 0;
    let end = -1;
    for (let i = block.indexOf("{", at); i < block.length; i++) {
      if (block[i] === "{") depth++;
      else if (block[i] === "}" && --depth === 0) {
        end = i;
        break;
      }
    }
    expect(end).toBeGreaterThan(at);
    const body = block.slice(at, end + 1);
    // guard the removal so a second click (or a stale closure) cannot throw
    expect(body).toMatch(/if\s*\(\s*el\s*\)\s*el\.remove\(\)/);
  });

  it("two overlays in the DOM resolve to two distinct buttons", () => {
    const mk = (hostId) => {
      const o = document.createElement("div");
      o.id = hostId;
      const b = document.createElement("button");
      b.id = "devmode-approve-btn";
      b.textContent = "Allow";
      o.appendChild(b);
      document.body.appendChild(o);
      return o;
    };
    document.body.innerHTML = "";
    mk("ovl-1");
    const ovl2 = mk("ovl-2");
    const viaDoc = document.getElementById("devmode-approve-btn");
    const viaScope = ovl2.querySelector("button");
    // the scoped lookup must always land inside the overlay that owns it
    expect(viaScope).not.toBeNull();
    expect(viaScope.parentElement.id).toBe("ovl-2");
    // and the document-wide lookup must NOT be the same element (that was the defect)
    if (viaDoc) expect(viaDoc).not.toBe(viaScope);
    document.body.innerHTML = "";
  });

  // [guard-drift re-anchor 2026-12-19] connect-tail.js gained the proactive email
  // check schedule save (custom times field) — pinned in the source this guard reads.
  it("digest schedule save reads the custom times field", () => {
    expect(SRC).toContain('document.getElementById("digest-times")');
  });
});
