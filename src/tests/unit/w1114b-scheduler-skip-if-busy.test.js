// W1114b — scheduled tasks must never overlap themselves.
// Root cause of 2026-11-12 Grace: a 10-minute recurring driver fired into a
// session whose previous tick was still running. 17 identical prompts piled up
// (1.24 MB history) -> prompt exceeded the model window -> failure loop.
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.resolve(here, "../../chatroom/relay-scheduled-executor.js"), "utf8");

describe("W1114b scheduler skip-if-busy", () => {
  it("declares an in-flight set + counter", () => {
    expect(src).toContain("_inFlightTasks = new Set()");
    expect(src).toMatch(/_inFlightAny\s*=\s*0/);
  });

  it("guards execution and returns a skipped result", () => {
    expect(src).toContain("if (_inFlightTasks.has(taskId))");
    expect(src).toContain("skipped: true");
    expect(src).toContain("previous tick still running");
  });

  it("releases the slot in a finally block (every exit path)", () => {
    expect(src).toContain("} finally {");
    expect(src).toContain("_inFlightTasks.delete(taskId)");
  });

  it("logs the skip so it is observable, not silent", () => {
    expect(src).toContain("EXEC_SKIP id=");
    expect(src).toContain("SKIPPED_OVERLAP");
  });

  it("registers the task BEFORE awaiting the run (no race window)", () => {
    const addIdx = src.indexOf("_inFlightTasks.add(taskId)");
    const runIdx = src.indexOf("await global.YAR.run(");
    expect(addIdx).toBeGreaterThan(0);
    expect(runIdx).toBeGreaterThan(addIdx);
  });
});
