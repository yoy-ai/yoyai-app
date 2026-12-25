import { mkTmpDir } from "../helpers/tmp-dir.js";
/**
 * wow-onfile-without-executor.test.js — regression guard
 *
 * Bug: _flush() bailed out on `!executor` BEFORE checking `this._onFile`.
 * whenready-watcher.js wires `onFile` (rich-card-ready + Telegram document)
 * but no `getExecutor`, so every shell-generated deliverable was logged as
 * "no executor — skipping push" and silently dropped (real case: the
 * ffmpeg-composited beach video never reached the chatroom).
 *
 * Fix: only skip when NEITHER path exists — onFile alone is a valid push path.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const WATCHER = path.join(REPO, "src/runtime/workspace-output-watcher.js");
const { WorkspaceOutputWatcher } = require(WATCHER);

const tick = () => new Promise((r) => setTimeout(r, 150));

describe("WOW: onFile push path works with no executor wired", () => {
  it("BEHAVIOURAL: onFile is called when getExecutor() returns null", async () => {
    const dir = mkTmpDir("yoy-wow-");
    const real = path.join(dir, "video_waves.mp4");
    fs.writeFileSync(real, "x".repeat(2048));

    let onFileCalls = 0;
    const w = new WorkspaceOutputWatcher({
      getExecutor: () => null,
      onFile: async () => {
        onFileCalls++;
      },
    });

    w._onEvent(dir, "video_waves.mp4");
    await tick();
    await w._flush();

    expect(onFileCalls).toBe(1);
    w.stop();
  });

  it("CONTROL: legacy executor path still wins when onFile is absent", async () => {
    const dir = mkTmpDir("yoy-wow-");
    const real = path.join(dir, "report.docx");
    fs.writeFileSync(real, "x".repeat(2048));

    let pushes = 0;
    const w = new WorkspaceOutputWatcher({
      getExecutor: () => ({
        _notifyFileSaved: async () => {
          pushes++;
        },
      }),
    });

    w._onEvent(dir, "report.docx");
    await tick();
    await w._flush();

    expect(pushes).toBe(1);
    w.stop();
  });

  it("GUARD: neither path present → still skips (no throw)", async () => {
    const dir = mkTmpDir("yoy-wow-");
    const real = path.join(dir, "stray.bin");
    fs.writeFileSync(real, "x".repeat(2048));

    const w = new WorkspaceOutputWatcher({ getExecutor: () => null });
    w._onEvent(dir, "stray.bin");
    await tick();
    await w._flush();

    expect(w._pending.size).toBe(0);
    w.stop();
  });
});
