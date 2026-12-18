// P4 TCC Auto-Doctor regression guard (2026-09-25)
// Source-level: the self-heal hook must stay wired into the TCC-blocked branch.
const fs = require("fs");
const path = require("path");
const src = fs.readFileSync(path.join(__dirname, "..", "..", "tool-handlers", "a11y-tools.js"), "utf8");

describe("P4: TCC auto-doctor self-heal", () => {
  it("defines _autoRunPermissionDoctor method", () => {
    expect(src).toContain("_autoRunPermissionDoctor");
  });
  it("fires once per session (guard flag)", () => {
    expect(src).toContain("_tccDoctorFired");
  });
  it("is hooked into the TCC-blocked branch of _a11ySnapshot", () => {
    expect(src).toMatch(/tccBlocked[\s\S]{0,200}_autoRunPermissionDoctor\("a11y_snapshot"\)/);
  });
  it("spawns detached (non-blocking)", () => {
    expect(src).toContain("detached: true");
    expect(src).toContain("child.unref()");
  });
});
