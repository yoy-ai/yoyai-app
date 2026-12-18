/**
 * W1110 pin — harness-generator probe stage failures (5 sites).
 *
 * Failure class (real, user-visible): probeApp() discovers an app's deep
 * capabilities via sdef / man / A11y and then caches the result. Every one of
 * those stages discarded its error outright, so ANY failure left
 * probeResult.method at "open_only" with deepCapabilities empty. The generated
 * harness then exposed a single `open` action and the user got "unknown action"
 * with zero diagnostic — indistinguishable from "this app really has no
 * capabilities".
 *
 * Contract pinned here:
 *   1. A failing man-page probe warns (stage named) and does NOT abort probing.
 *   2. A failing A11y probe warns and does NOT abort probing.
 *   3. No bare error-discarding catch survives in harness-generator (structural
 *      ratchet against re-introducing the swallow) — the CLI JSON fallback keeps
 *      its body and documents itself as intentional instead of being empty.
 *   4. The intentional JSON fallback still returns raw stdout (behaviour kept,
 *      not merely annotated).
 *   5. Retry path in buildPowerShellExecutor (audit SILENT false positive) still
 *      surfaces the last error to the caller — i.e. we did NOT "fix" the FP by
 *      weakening it.
 */
import { describe, test, expect, vi, afterEach } from "vitest";
import path from "path";
import fs from "fs";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const REPO = path.resolve(__dirname, "../../..");
const MOD = process.env.W1110_TARGET || path.join(REPO, "src/app-control/harness-generator.js");

const cleanups = [];

afterEach(() => {
  while (cleanups.length) {
    try {
      cleanups.pop()();
    } catch (err) {
      // Bounded log: one line, never rethrown. A teardown failure used to vanish
      // and leave a stubbed child_process.exec installed for later tests in the
      // shard — a silent cascade of the same shape this pin keeps out of MOD.
      console.warn(`[w1110-harness-pin] teardown failed: ${err && err.message}`);
    }
  }
  vi.restoreAllMocks();
});

/** Load the module with child_process.exec replaced (module captures exec at require time). */
function loadWithExec(stub) {
  const cp = require("child_process");
  const saved = cp.exec;
  cp.exec = stub;
  delete require.cache[require.resolve(MOD)];
  const mod = require(MOD);
  return {
    mod,
    restore() {
      cp.exec = saved;
      delete require.cache[require.resolve(MOD)];
    },
  };
}

/**
 * Single owner for "stub exec + load module + schedule the restore". Call sites
 * used to hand-pair those three steps, so a forgotten push() leaked a stubbed
 * exec into every later test in the shard.
 */
function loadWithExecForTest(stub) {
  const { mod, restore } = loadWithExec(stub);
  cleanups.push(restore);
  return mod;
}

describe("W1110 harness-generator probe silent-catch", () => {
  test("failing man-page / A11y probes warn with the stage name and probing continues", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mod = loadWithExecForTest((cmd, opts, cb) => {
      // "open -a" -> success so probe marks the app as found
      if (/^open -a/.test(cmd)) return cb(null, { stdout: "", stderr: "" });
      // "which" -> success with empty output (no CLI)
      if (/^which /.test(cmd)) return cb(null, { stdout: "", stderr: "" });
      // everything else (man, sdef grep, a11y helper shell-outs) -> hard failure
      return cb(new Error("probe-stage-failed"));
    });

    const gen = new mod.HarnessGenerator();
    // The discovery block lives in deepProbe(), gated on found && method ===
    // "open_only" — that is exactly the post-probe state of an app with no
    // known capability and no CLI, i.e. the case users hit in the wild.
    const res = await gen.deepProbe("ZzzNoSuchAppW1110", {
      appName: "ZzzNoSuchAppW1110",
      found: true,
      method: "open_only",
    });

    expect(res).toBeTruthy();
    expect(res.method).toBe("open_only"); // degrade is still allowed...
    const msgs = warn.mock.calls.map((c) => String(c[0]));
    expect(msgs.some((m) => /harness-probe.*man-page probe failed/.test(m))).toBe(true); // ...but it is no longer silent
    expect(msgs.some((m) => /harness-probe.*a11y probe failed/.test(m))).toBe(true);
  }, 20000);

  test("no bare error-discarding catch remains in the module (structural ratchet)", () => {
    const src = fs.readFileSync(MOD, "utf8");
    const bare = src.match(/catch\s*\(_\)\s*\{\s*\}/g) || [];
    expect(bare).toEqual([]);
  });

  test("intentional CLI JSON fallback still yields raw stdout instead of throwing", async () => {
    const mod = loadWithExecForTest((cmd, opts, cb) => {
      if (/--help/.test(cmd)) return cb(null, { stdout: "", stderr: "" });
      return cb(null, { stdout: "not json at all", stderr: "" });
    });

    const gen = new mod.HarnessGenerator();
    const built = gen.generate({
      appName: "W1110Demo",
      found: true,
      method: "cli-anything",
      template: { entry_point: "w1110-demo-bin", display_name: "W1110 Demo" },
    });
    expect(built).toBeTruthy();
    const out = await built.executor({ action: "run" });
    expect(out.success).toBe(true);
    expect(out.output).toBe("not json at all");
  }, 20000);

  test("PowerShell retry still surfaces the last error (audit SILENT site is a false positive)", async () => {
    const mod = loadWithExecForTest((cmd, opts, cb) => cb(new Error("com-file-lock")));

    const exec = mod.buildPowerShellExecutor("Word", {
      open: (args) => `Start-Process "${args.file || "x"}"`,
    });
    const out = await exec({ action: "open", file: "doc.docx" });
    expect(out).toContain("PowerShell error");
    expect(out).toContain("com-file-lock"); // error text reached the caller, nothing swallowed
  }, 20000);
});
