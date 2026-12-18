/** debt 3.0 — single owner truth table for the shared osascript env-skip owner */
"use strict";
const { envSkipReason } = require("../probes/osascript-env.cjs");

it("environment-caused failures → named skip (never a hard FAIL)", () => {
  expect(
    envSkipReason(
      { message: "Command failed: /usr/bin/osascript" },
      "osascript is not allowed assistive access. (-1719)",
      "",
    ),
  ).toContain("denied by environment");
  expect(
    envSkipReason({ message: "Command failed: /usr/bin/osascript" }, "Not authorized to send Apple events (-1743)", ""),
  ).toContain("denied by environment");
  expect(
    envSkipReason({ message: "Command failed: /usr/bin/osascript", killed: true, signal: "SIGTERM" }, "", ""),
  ).toContain("hung");
  expect(envSkipReason({ message: "Command failed: /usr/bin/osascript s.scpt" }, "", "")).toContain("session-level");
});

it("clean runs and genuine script defects → NO skip (must stay assertable / fail)", () => {
  expect(envSkipReason(null, "", "YOY_DIALOG_NONE")).toBe("");
  expect(
    envSkipReason(
      { message: "Command failed: /usr/bin/osascript\n…execution error: The variable x is not defined. (-2753)" },
      "…execution error: The variable x is not defined. (-2753)",
      "",
    ),
  ).toBe("");
});
