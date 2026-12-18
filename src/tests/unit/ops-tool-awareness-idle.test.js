// src/tests/unit/ops-tool-awareness-idle.test.js
// [OPS/tool-awareness-text-omits-idle — 2026-11-25]
//
// Pure source-extract test. No app boot, no provider call, no scheduler.
//
// DEFECT under test
// -----------------
// src/runtime/sdk/tool-awareness-block.js:55 advertises the scheduler as:
//     "### SYSTEM\nmanage_schedule (create/list/cancel tasks), check_systems (...)"
// but the real tool enum at
// src/tool-handlers/tool-definitions/catalog-system-web.js:207 is
//     ["create", "list", "cancel", "cancel_all", "idle"]
// and src/runtime/sdk/relay-scheduled-executor.js:85 tells scheduled ticks to
// call manage_schedule with action:"idle".
//
// So an agent reading its own awareness block is taught a SMALLER action set than
// the tool it is told to use — which is exactly what made a live agent report a
// working action ("idle") as "not supported by this build".
//
// Contract asserted here:
//   1. The awareness text must mention "idle" (the scheduler actually routes it).
//   2. The tool enum must contain every action the awareness text advertises
//      (advertise-nothing-you-cannot-do, and no stale text drifting from the enum).

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../..");
const AWARENESS_FILE = path.join(REPO_ROOT, "src/runtime/sdk/tool-awareness-block.js");
const CATALOG_FILE = path.join(REPO_ROOT, "src/tool-handlers/tool-definitions/catalog-system-web.js");

/** The one awareness line that describes manage_schedule. */
function awarenessManageScheduleLine() {
  const src = fs.readFileSync(AWARENESS_FILE, "utf8");
  // The SYSTEM group line carries the parenthetical action list:
  //   "### SYSTEM\nmanage_schedule (create/list/cancel tasks), check_systems (...)"
  // NB: other lines in this file merely *mention* manage_schedule (capability
  // summaries), so anchor on the parenthetical, not the bare name.
  const line = src.split("\n").find((l) => /manage_schedule\s*\(/.test(l));
  expect(
    line,
    `tool-awareness-block.js must contain a manage_schedule description line (${AWARENESS_FILE})`,
  ).toBeTruthy();
  return line;
}

/**
 * Actions the awareness text advertises for manage_schedule.
 * "manage_schedule (create/list/cancel tasks)" -> ["create", "list", "cancel"]
 */
function advertisedActions(line) {
  const m = line.match(/manage_schedule\s*\(([^)]*)\)/);
  expect(m, `manage_schedule awareness line must carry a parenthetical action list; got: ${line.trim()}`).toBeTruthy();
  return m[1]
    .replace(/\b(tasks?|jobs?|schedules?|etc\.?)\b/gi, " ")
    .split(/[/|,]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/** The real enum belonging to the manage_schedule tool definition. */
function manageScheduleEnum() {
  const src = fs.readFileSync(CATALOG_FILE, "utf8");
  const anchor =
    src.indexOf('name: "manage_schedule"') >= 0
      ? src.indexOf('name: "manage_schedule"')
      : src.indexOf("manage_schedule");
  expect(anchor, `catalog-system-web.js must define the manage_schedule tool (${CATALOG_FILE})`).toBeGreaterThanOrEqual(
    0,
  );

  // The enum sits inside this definition's parameters — scan a bounded window.
  const window = src.slice(anchor, anchor + 4000);
  const m = window.match(/enum:\s*\[([^\]]*)\]/);
  expect(m, "manage_schedule definition must declare an action enum").toBeTruthy();
  return m[1]
    .split(",")
    .map((s) => s.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

describe("OPS/tool-awareness-text-omits-idle", () => {
  it("awareness text mentions 'idle' (the scheduler routes action:\"idle\")", () => {
    const line = awarenessManageScheduleLine();
    expect(
      line.toLowerCase(),
      `tool-awareness-block.js:55 must advertise "idle" — scheduled ticks are instructed to call ` +
        `manage_schedule({action:"idle"}), and tool-executor.js routes it to _reportScheduleIdle. ` +
        `Current text: ${line.trim()}`,
    ).toContain("idle");
  });

  it("tool enum contains every action the awareness text advertises", () => {
    const line = awarenessManageScheduleLine();
    const advertised = advertisedActions(line);
    const enumActions = manageScheduleEnum();

    expect(advertised.length, "awareness must advertise at least one action").toBeGreaterThan(0);

    const missing = advertised.filter((a) => !enumActions.includes(a));
    expect(
      missing,
      `awareness advertises actions the tool enum does not implement: ${JSON.stringify(missing)} ` +
        `(advertised=${JSON.stringify(advertised)}, enum=${JSON.stringify(enumActions)})`,
    ).toEqual([]);
  });

  it("sanity: the manage_schedule enum really does contain idle", () => {
    expect(manageScheduleEnum()).toContain("idle");
  });

  // ── BEHAVIOURAL PIN (added by David — drain:pr4665-testnames) ──────────
  // The three tests above are source-extract: they read tool-awareness-block.js
  // as TEXT and never invoke the module. They would therefore stay green if
  // _enabledGroupsSection() were dropped, reordered, or never called from
  // buildToolAwareness(). The defect this PR fixes was observed in a LIVE prompt
  // (an agent reported a working action "idle" as unsupported by this build), so
  // the RENDERED block must be pinned as well — not just the source string.
  it("rendered awareness block from buildToolAwareness() advertises idle, not just the source text", () => {
    const { buildToolAwareness } = createRequire(import.meta.url)(AWARENESS_FILE);
    expect(typeof buildToolAwareness, "tool-awareness-block.js must export buildToolAwareness").toBe("function");

    // lockedMode:false → _enabledGroupsSection() runs, which is where the change lives.
    const rendered = buildToolAwareness({ security: { lockedMode: false } });
    expect(typeof rendered, "buildToolAwareness must return the prompt text").toBe("string");

    const line = rendered.split("\n").find((l) => /manage_schedule\s*\(/.test(l));
    expect(line, "rendered awareness block must contain a manage_schedule description line").toBeTruthy();

    expect(
      line.toLowerCase(),
      `rendered block teaches a SMALLER action set than the tool implements ` +
        `(scheduled ticks are told to call manage_schedule({action:"idle"})); got: ${line.trim()}`,
    ).toContain("idle");

    expect(
      rendered,
      "the manage_schedule description must be emitted inside the SYSTEM group of the rendered block",
    ).toContain("### SYSTEM");
  });
});
