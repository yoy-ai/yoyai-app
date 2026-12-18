/**
 * R14-F001 — block_run sub-step contract regression.
 *
 * A block must report success ONLY when every sub-step is ok. Before this fix
 * a sub-step result that declared failure without `success:false`
 * ({error} / {ok:false} / {blocked:true} / {aborted:true} / {isError:true})
 * was mis-read as ok, so the block reported SUCCESS (fake success).
 */
import { describe, it, expect } from "vitest";
import path from "path";

// NOTE: `path` is bound by the ESM import above. A second
// `const path = require("path")` used to sit here — a duplicate top-level
// binding that is a redeclaration error under strict ESM and only survived
// because vitest's transform happened to tolerate the CJS/ESM mix.
const REPO_ROOT = path.join(__dirname, "..", "..", "..");
const SRC = REPO_ROOT;
const { executeBlock } = require(path.join(SRC, "src/tools/block-run.js"));

const noop = () => {};
const A = (tool, args) => ({ tool, args: args || {} });

async function run(execFn, actions) {
  return executeBlock({ purpose: "t", actions }, execFn, noop);
}

describe("R14-F001 — block_run does not report fake success", () => {
  it("a sub-step returning {error} (no success field) is a FAILURE", async () => {
    const r = await run(
      async (t) => (t === "read_file" ? { error: "ENOENT: no such file" } : { success: true }),
      [A("read_file", { path: "/x" })],
    );
    expect(r.success).toBe(false);
    expect(r.results[0].status).toBe("failed");
  });

  it("a sub-step returning {ok:false} is a FAILURE", async () => {
    const r = await run(
      async (t) => (t === "search_code" ? { ok: false, message: "grep failed" } : { success: true }),
      [A("search_code", { pattern: "a", dirPath: "." })],
    );
    expect(r.success).toBe(false);
    expect(r.results[0].status).toBe("failed");
  });

  it("blocked / aborted / isError shapes are FAILURES", async () => {
    for (const shape of [
      { blocked: true, error: "blocked by gate" },
      { aborted: true },
      { isError: true, error: "tool error" },
    ]) {
      const r = await run(async () => shape, [A("read_file", { path: "/x" })]);
      expect(r.success).toBe(false);
      expect(r.results[0].status).toBe("failed");
    }
  });

  it("honors {success:false} too (regression guard for the original path)", async () => {
    const r = await run(async () => ({ success: false, error: "nope" }), [A("read_file", { path: "/x" })]);
    expect(r.success).toBe(false);
  });

  it("a genuinely successful step still reports success (no over-tightening)", async () => {
    const r = await run(async () => ({ success: true, content: "hello" }), [A("read_file", { path: "/ok" })]);
    expect(r.success).toBe(true);
    expect(r.results[0].status).toBe("ok");
  });

  it("commit barrier: ALL steps must pass, later steps skipped on failure", async () => {
    const execFn = async (t) => (t === "read_file" ? { error: "boom" } : { success: true });
    const r = await run(execFn, [A("read_file"), A("search_code"), A("list_directory")]);
    expect(r.success).toBe(false);
    expect(r.results[0].status).toBe("failed");
    expect(r.results[1].status).toBe("skipped");
    expect(r.results[2].status).toBe("skipped");
  });
});
