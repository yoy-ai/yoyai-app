/**
 * Boss 2026-12-05: "阿飛 update 咗好多次 registry，最後個個都仲係未 update"。
 *
 * Root cause: `_getBundledSourcePath()` listed the AGENT-WRITABLE workspace copies first. Every HQ agent keeps one at
 * 5.9.12 while the app ships 5.9.15, so the stale copy was treated as the "bundled source" — builds came from it and
 * the anti-downgrade guard compared against it. A merged registry update could never win.
 *
 * The rule now: the shipped registry is the floor; a workspace copy wins only when it is genuinely newer.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const { pickNewestSource, isNewer } = require_(path.join(ROOT, "src/runtime/registry/registry-source-pick.js"));

describe("registry source: newest version wins", () => {
  it("an older agent workspace copy can never shadow the shipped registry (the incident)", () => {
    const r = pickNewestSource([
      { path: "/app/src/ai/ai-model-registry.json", version: "5.9.15", kind: "shipped" },
      { path: "/YOY/Brian/workspace/ai-model-registry.json", version: "5.9.12", kind: "workspace" },
    ]);
    expect(r.winner.path).toBe("/app/src/ai/ai-model-registry.json");
    expect(r.ignored).toHaveLength(1);
    expect(r.reason).toMatch(/newest-wins/);
  });

  it("a genuinely newer workspace copy still wins (the user-updatable path is preserved)", () => {
    const r = pickNewestSource([
      { path: "/app/src/ai/ai-model-registry.json", version: "5.9.15", kind: "shipped" },
      { path: "/YOY/Brian/workspace/ai-model-registry.json", version: "5.10.0", kind: "workspace" },
    ]);
    expect(r.winner.path).toBe("/YOY/Brian/workspace/ai-model-registry.json");
  });

  it("equal versions keep the shipped copy (deterministic)", () => {
    const r = pickNewestSource([
      { path: "/shipped.json", version: "5.9.15", kind: "shipped" },
      { path: "/workspace.json", version: "5.9.15", kind: "workspace" },
    ]);
    expect(r.winner.path).toBe("/shipped.json");
  });

  it("an unparsable version never wins", () => {
    expect(isNewer("not-a-version", "5.9.15")).toBe(false);
    const r = pickNewestSource([
      { path: "/shipped.json", version: "5.9.15", kind: "shipped" },
      { path: "/broken.json", version: null, kind: "workspace" },
    ]);
    expect(r.winner.path).toBe("/shipped.json");
  });

  it("no candidates is reported, not crashed", () => {
    expect(pickNewestSource([]).winner).toBeNull();
  });
});
