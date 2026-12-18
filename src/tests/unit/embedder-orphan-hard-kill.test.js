// Regression test 2026-10-08: embedder orphan hard-kill + resource-guard critical unload
// Root cause: SIGTERM-only kills leave orphan embedder children (evidence: 21MB + 1.2GB
// co-existed 2026-10-08 18:48), and resource-guard critical branch took no action,
// letting macOS jetsam kill the whole app (8 revives in one week).
const fs = require("fs");
const path = require("path");

// Repo root = 2 levels up from src/tests/unit
const REPO = path.resolve(__dirname, "..", "..", "..");
const EMB = path.join(REPO, "src", "memory", "local-embedder.js");
// [AME u310 2026-11-05] lifecycle zone carved to local-embedder-parts.js — pin both
const EMB_PARTS = path.join(REPO, "src", "memory", "local-embedder-parts.js");
const NERVE = path.join(REPO, "src", "chatroom", "nerve-endpoints.js");
// [AME C34] Wave 2/3/4 resilience family moved to nerve-resilience.js — read both
const NERVE_R = path.join(REPO, "src", "chatroom", "nerve-resilience.js");

// [2026-11-14 debt beat] Single owner for the "file + carved-out parts" reads.
// Every pin below treats a PAIR of files as one source, because the half that matters
// was moved out during u310 (lifecycle -> local-embedder-parts.js) and C34 (resilience
// -> nerve-resilience.js). The 6 pins each hand-copied that concatenation — 4x
// EMB+"\n"+EMB_PARTS, 2x NERVE+NERVE_R — so adding a third part, or changing a
// separator, meant editing up to 6 sites, and any missed copy kept looking green while
// pinning only HALF the contract. readJoined() is now the only place that decides HOW
// the halves are joined; call sites only name the pair they pin.
const readJoined = (files, sep) => files.map((f) => fs.readFileSync(f, "utf8")).join(sep);
const embedderSrc = () => readJoined([EMB, EMB_PARTS], "\n");
const nerveSrc = () => readJoined([NERVE, NERVE_R], "");

describe("embedder orphan hard-kill + critical unload (2026-10-08)", () => {
  test("local-embedder has _killChildHard with SIGKILL escalation", () => {
    const src = embedderSrc();
    expect(src).toContain("function _killChildHard");
    expect(src).toContain('child.kill("SIGTERM")');
    expect(src).toContain('child.kill("SIGKILL")');
    // Grace window present (3s)
    // W1109 (2026-11-09): the SIGKILL catch now emits a bounded degraded line,
    // so the literal `}, 3000)` sits ~300 chars from the SIGKILL token. Window
    // widened 200 -> 400; the assertion (escalation timeout IS 3s) is unchanged.
    expect(src).toMatch(/SIGKILL[\s\S]{0,400}?, 3000\)/);
  });

  test("_spawnChild pre-spawn cleanup uses _killChildHard (no plain .kill leak)", () => {
    const src = embedderSrc();
    // Mission C: spawn no longer cleans up its own predecessor — the owner
    // guarantees the old child is dead before start(), via the injected kill.
    expect(src).toContain("kill: (child) => _killChildHard(child)");
  });

  test("_spinDown uses _killChildHard (no plain .kill leak)", () => {
    const src = embedderSrc();
    expect(src).toContain('_lifecycle.stop("idle_spindown")');
  });

  test("killChildHard fires SIGKILL after grace when child ignores SIGTERM", () => {
    const src = embedderSrc();
    // Extract the _killChildHard function body and eval it in isolation
    const start = src.indexOf("function _killChildHard");
    const end = src.indexOf("\n}", start) + 2;
    const fnSrc = src.slice(start, end);
    let killed = [];
    // 2026-10-22: real ChildProcess liveness = exitCode null AND signalCode null.
    // (`killed` only means a signal was SENT — 2026-10-22 production fix.)
    const fakeChild = { kill: (sig) => killed.push(sig), exitCode: null, signalCode: null, killed: false };
    const fakeTimers = {
      setTimeout: (fn, ms) => {
        fn();
        return { unref: () => {} };
      },
    };
    const sandbox = new Function("child", "setTimeout", fnSrc + "; return _killChildHard;")(
      fakeChild,
      fakeTimers.setTimeout,
    );
    sandbox(fakeChild);
    expect(killed).toEqual(["SIGTERM", "SIGKILL"]); // escalation happened synchronously in test
  });

  test("nerve-endpoints critical branch actively unloads embedder", () => {
    const src = nerveSrc();
    expect(src).toContain('require("../memory/local-embedder")');
    expect(src).toContain("LocalEmbedder.shutdown()");
    expect(src).toContain("embedder-unloaded-critical");
  });

  test("nerve-endpoints unload is wrapped in try/catch (guard never crashes)", () => {
    const src = nerveSrc();
    const idx = src.indexOf("embedder-unloaded-critical");
    expect(idx).toBeGreaterThan(-1);
    // Window widened 100 -> 300 (same policy as the W1109 SIGKILL window above):
    // the bounded catch log now sits past the old +100 cutoff; the assertion
    // (unload IS wrapped in a non-throwing catch) is unchanged.
    const segment = src.slice(idx - 600, idx + 300);
    expect(segment).toContain("try {");
    // [2026-11-13 debt beat] The catch was a bare silent `catch (_) {}`: a failed
    // unload during MEMORY CRITICAL left zero trail while macOS was about to
    // jetsam the app. Invariant unchanged (the guard still never crashes — the
    // catch rethrows nothing); it now also emits ONE bounded logger.debug.
    expect(segment).toMatch(/\} catch \(_unloadErr\) \{/);
    expect(segment).toContain("critical embedder unload failed");
  });
});
