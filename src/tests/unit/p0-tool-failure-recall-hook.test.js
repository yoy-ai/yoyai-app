const path = require("path");
const MOD = path.join(__dirname, "../../runtime/loop-engine/shell-preflight/dna-recall.js");
const { recallOnFailure } = require(MOD);

describe("P0 tool-failure recall hook (generic entry)", () => {
  test("exports recallOnFailure as function", () => {
    expect(typeof recallOnFailure).toBe("function");
  });

  test("returns null safely when text empty (no throw)", () => {
    expect(recallOnFailure({ tool: "web_click", text: "" })).toBeNull();
    expect(recallOnFailure(null)).toBeNull();
    expect(recallOnFailure({})).toBeNull();
  });

  test("never throws when opts malformed", () => {
    expect(() => recallOnFailure({ tool: "mouse_click", text: "ENOENT: no such file", opts: "garbage" })).not.toThrow();
  });

  test("returns string or null for real failure text (never throws)", () => {
    const r = recallOnFailure({
      tool: "screenshot",
      text: "Error: ENOENT: no such file or directory",
      trigger: "tool_failure",
    });
    expect(r === null || typeof r === "string").toBe(true);
  });
});
