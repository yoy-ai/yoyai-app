"use strict";
/**
 * w1121 - wiring: physical desktop tools go through the single-owner lease.
 *
 * The lease module itself is covered behaviourally in w1121-desktop-single-owner. This file pins
 * the wiring, because a correct lease that nothing calls protects nothing - the exact failure mode
 * of DesktopSafetyManager (detection present, ownership absent).
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const SRC = path.join(__dirname, "..", "..", "tool-executor.js");
const src = fs.readFileSync(SRC, "utf8");

const PHYSICAL = [
  "take_screenshot",
  "keyboard_type",
  "type_text",
  "move_mouse",
  "mouse_click",
  "mouse_scroll",
  "mouse_drag",
  "press_key",
  "focus_window",
  "get_windows",
  "clipboard_read",
  "clipboard_write",
  "a11y_snapshot",
  "a11y_find",
  "a11y_record",
  "a11y_replay",
  "a11y_click",
  "perceive",
  "desktop_agent",
  "fill_field",
  "get_mouse_position",
];

const NOT_PHYSICAL = ["read_file", "write_file", "save_file", "run_command", "shell_exec", "generate_image"];

function setMembers() {
  const m = src.match(/const DESKTOP_SINGLE_OWNER_TOOLS = new Set\(\[([\s\S]*?)\]\)/);
  assert.ok(m, "the single-owner tool set must exist");
  return m[1]
    .split(",")
    .map((s) => s.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
}

test("every physical desktop tool is in the single-owner set", () => {
  const members = setMembers();
  for (const tool of PHYSICAL) assert.ok(members.includes(tool), `${tool} must take the desktop lease`);
});

test("file and command tools are NOT serialised (multi-topic work keeps its parallelism)", () => {
  const members = setMembers();
  for (const tool of NOT_PHYSICAL) assert.ok(!members.includes(tool), `${tool} must stay concurrent`);
});

test("the set is not a subset of the dispatch switch by accident: every member has a case arm", () => {
  for (const tool of setMembers()) {
    assert.ok(src.includes(`case "${tool}":`), `${tool} has no dispatch case - stale set entry`);
  }
});

test("dispatch is wrapped, not re-implemented: unleased path still owns the switch", () => {
  assert.ok(src.includes('require("./tools/desktop-lease")'), "lease module must be required");
  assert.strictEqual((src.match(/async _executeToolDispatch\(toolName, args\)/g) || []).length, 1);
  assert.strictEqual((src.match(/async _executeToolDispatchUnleased\(toolName, args\)/g) || []).length, 1);
  assert.ok(src.includes("withDesktopLease("), "the wrapper must call the lease");
  // the busy result must be surfaced, not swallowed into a generic failure
  assert.ok(src.includes('leased.error === "desktop_busy"'));
  assert.ok(src.includes("[DesktopLease]"));
});

test("desktop_busy is a retryable answer, not an exception", () => {
  const lease = require("../../tools/desktop-lease");
  lease._resetForTests();
  return lease
    .withDesktopLease({ owner: "A", tool: "mouse_drag" }, async () => {
      const refused = await lease.withDesktopLease({ owner: "B", tool: "mouse_click", waitMs: 20 }, () => "x");
      assert.strictEqual(refused.ok, false);
      assert.strictEqual(refused.error, "desktop_busy");
      assert.ok(refused.retryAfterMs > 0);
      return "";
    })
    .finally(() => lease._resetForTests());
});
