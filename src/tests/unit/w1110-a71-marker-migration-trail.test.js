/**
 * [W1110-A71] Pin test — internal-marker-migration catch trails
 *
 * Lane: fix/internal-marker-migration-trail-w1110
 * Target: src/runtime/internal-marker-migration.js — 3 catches previously
 *   vanishing with zero trail (census: parse-fallback SILENT + marker-read
 *   EMPTY; read-fail catch fixed alongside for symmetry).
 *
 * Contract pinned here (ZERO behavior change vs pre-fix):
 *   A71-1  Corrupt .json with marker -> bounded [MarkerMigration] warn trail
 *          AND regex fallback still cleans it (fail-safe path unchanged).
 *   A71-2  Corrupt marker file -> re-run happens (NOT skipped) + warn trail.
 *   A71-3  .md parse "failure" stays SILENT (normal path, no warn-spam).
 *   A71-4  Unreadable file -> no throw; read-fail warn trail present.
 *   A71-5  Source pins: sentinel [W1110-A71] present; no bare `catch {` left.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { runInternalMarkerMigration } = require("../../runtime/internal-marker-migration");

const MOD_SRC = fs.readFileSync(path.join(__dirname, "..", "..", "runtime", "internal-marker-migration.js"), "utf8");

function tmpProfile() {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), "w1110-a71-"));
  fs.mkdirSync(path.join(t, "topics", "home"), { recursive: true });
  fs.mkdirSync(path.join(t, "system"), { recursive: true });
  return t;
}

function withWarnSpy(fn) {
  // logger.warn writes to process.stderr.write directly (see src/runtime/logger.js
  // L109-111) — not console.warn — so intercept the real sink.
  const warns = [];
  const orig = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk, ...rest) => {
    warns.push(String(chunk));
    return orig(chunk, ...rest);
  };
  try {
    return { warns, ret: fn() };
  } finally {
    process.stderr.write = orig;
  }
}

describe("[W1110-A71] internal-marker-migration catch trails", () => {
  it("A71-1 corrupt .json with marker: warn trail + regex fallback still cleans", () => {
    const t = tmpProfile();
    const f = path.join(t, "topics", "home", "history.json");
    fs.writeFileSync(f, "{ broken [[[ [[INTERNAL-MEMORY-CONTEXT]] leaked [[/INTERNAL-MEMORY-CONTEXT]] tail");
    const { warns, ret } = withWarnSpy(() => runInternalMarkerMigration(t));
    const got = fs.readFileSync(f, "utf8");
    expect(warns.some((w) => /JSON parse failed/.test(w))).toBe(true);
    expect(got.includes("[[INTERNAL-MEMORY-CONTEXT]]")).toBe(false);
    expect(ret.cleaned).toBe(1);
  });

  it("A71-2 corrupt marker file: re-run (not skipped) + warn trail", () => {
    const t = tmpProfile();
    fs.writeFileSync(path.join(t, "system", ".internal-marker-migration.json"), "{ corrupt");
    const { warns, ret } = withWarnSpy(() => runInternalMarkerMigration(t));
    expect(ret.skipped).toBe(false);
    expect(warns.some((w) => /marker unreadable/.test(w))).toBe(true);
  });

  it("A71-3 .md file: no parse warn (normal path)", () => {
    const t = tmpProfile();
    fs.writeFileSync(
      path.join(t, "topics", "home", "note.md"),
      "doc with [[INTERNAL-MEMORY-CONTEXT]] leaked [[/INTERNAL-MEMORY-CONTEXT]] ok",
    );
    const { warns } = withWarnSpy(() => runInternalMarkerMigration(t));
    expect(warns.filter((w) => /JSON parse failed/.test(w)).length).toBe(0);
  });

  it("A71-4 unreadable file: no throw; read-fail warn trail present", () => {
    const t = tmpProfile();
    const f = path.join(t, "topics", "home", "x.json");
    fs.writeFileSync(f, JSON.stringify({ a: "[[INTERNAL-MEMORY-CONTEXT]]b[[/INTERNAL-MEMORY-CONTEXT]]" }));
    fs.chmodSync(f, 0o000);
    let threw = false;
    let warns = [];
    try {
      const r = withWarnSpy(() => runInternalMarkerMigration(t));
      warns = r.warns;
    } catch {
      threw = true;
    } finally {
      fs.chmodSync(f, 0o644);
    }
    expect(threw).toBe(false);
    expect(warns.some((w) => /read failed/.test(w))).toBe(true);
  });

  it("A71-6 unreadable dir: collect() no throw; scan-skipped warn trail present", () => {
    const t = tmpProfile();
    const sub = path.join(t, "topics", "home", "locked");
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, "x.json"), "{}");
    fs.chmodSync(sub, 0o000);
    let threw = false;
    let warns = [];
    try {
      const r = withWarnSpy(() => runInternalMarkerMigration(t));
      warns = r.warns;
    } catch {
      threw = true;
    } finally {
      fs.chmodSync(sub, 0o755);
    }
    expect(threw).toBe(false);
    expect(warns.some((w) => /scan skipped/.test(w))).toBe(true);
  });

  it("A71-5 source pins: sentinel + no bare catch {}", () => {
    expect(MOD_SRC.includes("[W1110-A71]")).toBe(true);
    expect(/catch\s*\{\s*\}/.test(MOD_SRC)).toBe(false);
    expect(/catch\s*\{\s*\/\*/.test(MOD_SRC)).toBe(false);
  });
});
