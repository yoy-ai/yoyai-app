// [P0 restore] confirm-family pin — the e0bee54d9 sync merge dropped the confirm
// family (_confirmResolveCallback/_confirmResolve/_yoyConfirm) from the renderer;
// G7 flagged the phantom window._confirmResolve export while every _yoyConfirm
// caller and the index.html dialog buttons (onclick="_confirmResolve(true/false)")
// were silently dead. This pin makes that class impossible to re-drop.
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "../../..");
const PART = path.join(ROOT, "src/renderer/js/channel-functions-yoylink-device.js");
const HEAD = path.join(ROOT, "src/renderer/js/channel-functions.js");
const part = fs.readFileSync(PART, "utf8");
const head = fs.readFileSync(HEAD, "utf8");

describe("confirm family really exists after the e0bee54d9 restore", () => {
  it("part file defines the callback state + _confirmResolve + _yoyConfirm (object form)", () => {
    expect(part).toContain("let _confirmResolveCallback = null;");
    expect(part).toMatch(/function _confirmResolve\(result\)/);
    expect(part).toMatch(/function _yoyConfirm\(\{/);
    expect(part).toContain('document.getElementById("yoy-confirm-overlay")');
  });

  it("head export window._confirmResolve resolves to the part definition (loaded before host)", () => {
    expect(head).toContain("window._confirmResolve = _confirmResolve;");
    // the identifier must be defined SOMEWHERE in the loaded-before part, not nowhere
    expect(part).toMatch(/function _confirmResolve\b/);
  });

  it("index.html dialog buttons keep their contract (onclick uses bare _confirmResolve)", () => {
    const html = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
    expect(html).toContain('onclick="_confirmResolve(true)"');
    expect(html).toContain('onclick="_confirmResolve(false)"');
  });
});
