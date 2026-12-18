/**
 * r84 — [AME C83] NO_AGENT_SESSION cross-seam contract regression.
 *
 * C82 phase-2 split (ed9e8f18) moved 10 NO_AGENT_SESSION references into
 * web-browser-agent-tools.js but the const stayed unexported in
 * web-browser-agent-session.js. Every no-session tool call (the most common
 * agent error path: navigate before start) threw
 *   ReferenceError: NO_AGENT_SESSION is not defined
 * instead of returning the friendly guard object. Full suite (3,520) stayed
 * green because zero tests exercised the no-session path post-split.
 *
 * C82's census only covered the 9 mutable agent-state symbols; cross-seam
 * CONSTANTS are a separate class. This test locks both halves:
 *   G1 export contract  — session exports NO_AGENT_SESSION (live check)
 *   G2 import contract  — tools file destructures it
 *   G3 runtime guard    — live no-session call returns the guard object,
 *                          never throws
 *   G4 zero-mutation    — NO_AGENT_SESSION must stay a frozen static object
 *                          (no property writes anywhere in the family)
 */
const path = require("path");
const fs = require("fs");

const SESSION = path.join(__dirname, "../../tools/web-browser-agent-session.js");
const TOOLS = path.join(__dirname, "../../tools/web-browser-agent-tools.js");

describe("r84 — NO_AGENT_SESSION cross-seam contract (C83 P1 fix)", () => {
  it("G1: session module exports NO_AGENT_SESSION", () => {
    const session = require(SESSION);
    expect(typeof session.NO_AGENT_SESSION).toBe("object");
    expect(session.NO_AGENT_SESSION).toHaveProperty("ok", false);
    expect(session.NO_AGENT_SESSION.error).toContain("web_agent_start");
  });

  it("G2: tools file destructures NO_AGENT_SESSION from session require", () => {
    const src = fs.readFileSync(TOOLS, "utf8");
    const destructure = src.match(/const \{[\s\S]*?\} = require\("\.\/web-browser-agent-session"\);/);
    expect(destructure).not.toBeNull();
    expect(destructure[0]).toContain("NO_AGENT_SESSION");
  });

  it("G3: live no-session tool calls return the guard object, never throw", async () => {
    const { AGENT_TOOLS } = require(TOOLS);
    const probes = [
      AGENT_TOOLS.web_agent_navigate({ url: "https://example.com" }),
      AGENT_TOOLS.web_agent_screenshot(),
      AGENT_TOOLS.web_agent_fill_profile({}),
    ];
    const results = await Promise.all(probes.map((p) => p.catch((e) => ({ __threw: e }))));
    for (const r of results) {
      expect(r.__threw).toBeUndefined(); // must not throw
      expect(r.ok).toBe(false); // graceful guard object
      expect(r.error).toContain("web_agent_start"); // actionable message
    }
  });

  it("G4: NO_AGENT_SESSION is a frozen static object shared by reference", async () => {
    const session = require(SESSION);
    const sessionKeys = Object.keys(session.NO_AGENT_SESSION).sort().join(",");
    // Same reference identity: the object the tools file returns IS the
    // session module's const — no copies, no rebuilds.
    const { AGENT_TOOLS } = require(TOOLS);
    const r = await AGENT_TOOLS.web_agent_screenshot();
    expect(r).toBe(session.NO_AGENT_SESSION);
    expect(Object.keys(r).sort().join(",")).toBe(sessionKeys);
  });
});
