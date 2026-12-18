// [W261] stray-Finder-window guard — pins the decision core.
// Root cause (fleet forensic 2026-11-05): on agent Macs Finder is the idle
// frontmost app; nut.js cmd-combos meant for Chrome land in Finder and open
// stray "Recents" windows that block screenshots/automation. Empirically
// verified: Cmd-N to a frontmost Finder opens a window titled "Recents".
const { guardFinderStrayCombo } = require("../../../src/tool-handlers/desktop-tools.js");

describe("[W261] press_key stray-Finder-window guard", () => {
  it("blocks window-opening cmd combos when Finder is frontmost", () => {
    for (const key of [
      "cmd+n",
      "cmd+t",
      "cmd+w",
      "cmd+o",
      "cmd+shift+n",
      "CMD+N",
      " cmd + t ",
      "meta+t",
      "command+o",
      "cmd+shift+t",
    ]) {
      const g = guardFinderStrayCombo(key, "Finder");
      if (!g.block) throw new Error(`expected block for "${key}" on Finder`);
      if (!/stray Finder window/.test(g.reason)) throw new Error(`reason not actionable for "${key}"`);
    }
  });

  it("does not block when another app is frontmost", () => {
    for (const key of ["cmd+n", "cmd+t", "cmd+w", "cmd+o"]) {
      const g = guardFinderStrayCombo(key, "Google Chrome");
      if (g.block) throw new Error(`should not block "${key}" on Chrome`);
    }
  });

  it("does not block harmless keys even on Finder", () => {
    for (const key of ["enter", "esc", "tab", "n", "c", "cmd+c", "cmd+v", "cmd+a", "ctrl+c", "alt+tab", "F5", ""]) {
      const g = guardFinderStrayCombo(key, "Finder");
      if (g.block) throw new Error(`should not block "${key}" on Finder`);
    }
  });

  it("does not block when frontmost is unknown (probe failure must never hard-block)", () => {
    const g = guardFinderStrayCombo("cmd+n", "");
    if (g.block) throw new Error("unknown frontmost must pass through");
  });
});
