/**
 * recipe-readback — store-load failure signal (W1109 pin)
 * ──────────────────────────────────────────────────────────────────────────
 * INSTITUTIONAL GUARANTEE under test:
 *   A corrupt/unreadable recipe store must still degrade to "empty, never
 *   fatal" — but it must NOT be silent. Losing every learned recipe is
 *   otherwise indistinguishable from "nothing learned yet", so the executor
 *   silently retries from the bottom rung forever.
 *
 * Scope of the fix: bounded warn-once, code/name only (no err.message, which
 * can embed absolute paths or user content), and zero change to the
 * never-throw / empty-store contract.
 */
const { describe, it, expect, vi, beforeEach, afterEach } = global;

const { createRecipeReadback } = require("../../runtime/automation/recipe-readback.js");

describe("recipe-readback store load failure signal", () => {
  let warnSpy;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it("warns once on an unreadable store, tagged and without message leakage", async () => {
    const err = new Error("EACCES: permission denied, open '/Users/boss/secret/recipes.json'");
    err.code = "EACCES";

    const rb = createRecipeReadback({
      load: async () => {
        throw err;
      },
    });

    // Never-fatal contract preserved.
    await expect(rb.suggest({ action: "click", target: "Save" })).resolves.toBeNull();

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const line = String(warnSpy.mock.calls[0][0]);
    expect(line).toContain("recipe_store_load");
    expect(line).toContain("EACCES");
    // No path / message payload may escape.
    expect(line).not.toContain("/Users/boss");
    expect(line).not.toContain("permission denied");
  });

  it("stays bounded: a second failing load emits no further warn", async () => {
    const rb = createRecipeReadback({
      load: async () => {
        throw new Error("disk on fire");
      },
    });

    await rb.suggest({ action: "a" });
    await rb.record({ rung: { key: "cli" }, request: { action: "a" } });
    await rb.suggest({ action: "a" });

    // At most one line for the whole process — a hot retry loop must not flood.
    expect(warnSpy.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("a healthy store emits no warning and still round-trips", async () => {
    let disk = {};
    const req = { action: "type", target: "search box" };
    const rb1 = createRecipeReadback({
      load: async () => disk,
      save: async (e) => {
        disk = e;
      },
      now: () => 5_000_000,
    });
    await rb1.record({ rung: { key: "browser" }, request: req });
    await rb1.record({ rung: { key: "browser" }, request: req });

    const rb2 = createRecipeReadback({
      load: async () => disk,
      save: async () => {},
      now: () => 5_000_001,
    });

    await expect(rb2.suggest(req)).resolves.toBe("browser");
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("a non-object store still normalises to empty without warning", async () => {
    const rb = createRecipeReadback({ load: async () => ["not", "a", "map"] });
    await expect(rb.suggest({ action: "click" })).resolves.toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
