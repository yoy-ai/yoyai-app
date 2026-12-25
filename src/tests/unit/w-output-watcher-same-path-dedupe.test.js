import { mkTmpDir } from "../helpers/tmp-dir.js";
/**
 * w-output-watcher-same-path-dedupe.test.js — 2026-12-23 (Boss report)
 *
 * Bug: Eric rewrote the SAME deliverable path 3× in 14 minutes while revising a report
 * (05:47 / 05:55 / 06:01Z) and the user got the same-named Word document pushed to
 * Telegram three times. The dedupe key was `${path}::${size}` + 60s TTL, so every
 * rewrite (new size, minutes apart) sailed straight through.
 *
 * Fix: once a path has been delivered, re-saves of that path are suppressed for
 * SAME_PATH_TTL_MS (30 min). The file on disk still updates — only the duplicate
 * card/upload is skipped. Other paths are unaffected.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const WATCHER = path.join(REPO, "src/runtime/workspace-output-watcher.js");
const { WorkspaceOutputWatcher } = require(WATCHER);

const tick = () => new Promise((r) => setTimeout(r, 150));

function makeWatcher() {
  const calls = [];
  const w = new WorkspaceOutputWatcher({
    getExecutor: () => null,
    onFile: async (p) => {
      calls.push(p);
    },
  });
  return { w, calls };
}

describe("output watcher — same-path re-push dedupe (2026-12-23 duplicate Word doc)", () => {
  it("BEHAVIOURAL: a rewritten deliverable at the SAME path is not pushed twice", async () => {
    const dir = mkTmpDir("yoy-duppath-");
    const file = path.join(dir, "report-2026-12-23.docx");
    const { w, calls } = makeWatcher();

    fs.writeFileSync(file, "v1 ".repeat(1000));
    w._onEvent(dir, "report-2026-12-23.docx");
    await tick();
    await w._flush();
    expect(calls.length).toBe(1);

    // revision v2 — different size, same path, minutes later (the real incident)
    fs.writeFileSync(file, "v2 ".repeat(3000));
    w._onEvent(dir, "report-2026-12-23.docx");
    await tick();
    await w._flush();
    expect(calls.length).toBe(1); // suppressed

    w.stop();
  });

  it("CONTROL: after the window expires the same path may be delivered again", async () => {
    const dir = mkTmpDir("yoy-duppath-");
    const file = path.join(dir, "report2.docx");
    const { w, calls } = makeWatcher();
    fs.writeFileSync(file, "v1 ".repeat(500));
    w._onEvent(dir, "report2.docx");
    await tick();
    await w._flush();
    expect(calls.length).toBe(1);

    // age the record past SAME_PATH_TTL_MS (simulate 31 minutes)
    for (const [k] of w._lastPushByPath) w._lastPushByPath.set(k, Date.now() - 31 * 60 * 1000);
    for (const [k] of w._recentPushes) w._recentPushes.set(k, Date.now() - 31 * 60 * 1000);

    fs.writeFileSync(file, "v2 ".repeat(900));
    w._onEvent(dir, "report2.docx");
    await tick();
    await w._flush();
    expect(calls.length).toBe(2);

    w.stop();
  });

  it("CONTROL: a different path is not suppressed", async () => {
    const dir = mkTmpDir("yoy-duppath-");
    const a = path.join(dir, "report-a.docx");
    const b = path.join(dir, "report-b.docx");
    const { w, calls } = makeWatcher();
    fs.writeFileSync(a, "a".repeat(300));
    fs.writeFileSync(b, "b".repeat(300));
    w._onEvent(dir, "report-a.docx");
    await tick();
    await w._flush();
    w._onEvent(dir, "report-b.docx");
    await tick();
    await w._flush();
    expect(calls.length).toBe(2);
    w.stop();
  });

  it("SOURCE GUARD: SAME_PATH_TTL_MS exists and the flush path checks it", () => {
    const src = fs.readFileSync(WATCHER, "utf8");
    expect(src).toMatch(/SAME_PATH_TTL_MS\s*=\s*30\s*\*\s*60\s*\*\s*1000/);
    expect(src).toMatch(/_lastPushByPath/);
  });
});
