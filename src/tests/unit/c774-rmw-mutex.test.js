import { mkTmpDir } from "../helpers/tmp-dir.js";
/**
 * C774 — Cross-instance RMW mutex for shared memory/skill/registry JSON.
 * Fourth surface of the multi-instance concurrency family:
 *   C771 scheduler claim fence → C772 TBM usage mutex → C773 atomic writes
 *   → C774 RMW lock (THIS) — the lost-update fix.
 *
 * C773 made every write atomic (no torn files) but the read→mutate→write
 * WINDOW is still unserialised: two Electron instances reading the same
 * base state silently drop each other's records (lost-update).
 *
 * Evidence strategy:
 *   1. REAL cross-process races — two child Node processes hammer the SAME
 *      memory file / skills file through the actual IPC handler code. Every
 *      record must survive. (This is the exact production failure shape.)
 *   2. Metadata merge semantics — two MemoryMetadata instances (same shape
 *      as two app instances), no key lost, deletes not resurrected.
 *   3. Lock hygiene — stale takeover, permissive fallback, zero residue.
 *
 * Child driver reports failure by throw (exitCode 1 via unhandled rejection), not
 * process.exit — exit codes are unreadable and strand CI on a bare number.
 */
// vitest globals: true — describe/it/expect/beforeEach/afterEach are injected
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

const SRC = path.resolve(__dirname, "../../..");
const { withRmwLockSync, RMW_TTL_MS } = require(path.join(SRC, "src/runtime/util/rmw-lock.js"));

const tmpDir = () => mkTmpDir("c774-");

// Single owner of the per-test tmp-dir lifecycle — this wiring was copy-pasted
// into three describes below (C774 debt sweep). Hooks at file scope apply to
// every suite in this file; no test body or assertion changed.
let dir;
beforeEach(() => {
  dir = tmpDir();
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const { MemoryMetadata } = require(path.join(SRC, "src/memory/memory-metadata.js"));

/** Driver run in a REAL child process: hammers memory-save + save-skill
 *  through the actual handler registration path (real ../runtime/paths). */
function driverSource() {
  return `
const path = require("path");
const { register } = require(process.env.HANDLERS);
const dir = process.env.TEST_DIR;
const handlers = {};
register({ handle: (ch, fn) => { handlers[ch] = fn; } }, { DATA_DIR: dir, getDATA_DIR: () => dir });
// Single owner of driver failure: throw, never process.exit — a hard exit hides the
// failing handler behind a bare code and strands the parent on execFile timeout.
const must = (r, what) => { if (!r || !r.success) throw new Error(what + " FAIL " + JSON.stringify(r)); };
(async () => {
  for (let i = 0; i < 10; i++) {
    must(await handlers["memory-save"]({}, { type: "conversations", data: { text: process.env.WORKER + "-" + i } }), "memory-save");
  }
  must(await handlers["save-skill"]({}, { name: "skill-" + process.env.WORKER, description: "d", handler: "h" }), "save-skill");
})();
`;
}

function runDriver(worktreeSrc, dir, worker) {
  const script = path.join(dir, `driver-${worker}.cjs`);
  fs.writeFileSync(script, driverSource());
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [script],
      {
        env: {
          ...process.env,
          HANDLERS: path.join(worktreeSrc, "src/ipc/memory-skill-handlers.js"),
          TEST_DIR: dir,
          WORKER: worker,
        },
        timeout: 30000,
      },
      (err, stdout, stderr) =>
        err ? reject(new Error(`driver ${worker}: ${err.message} | ${stderr}`)) : resolve(stdout),
    );
  });
}

describe("C774 — real cross-process RMW races (the production failure shape)", () => {
  it("two processes appending concurrently: all 20 records survive (lost-update dead)", async () => {
    await Promise.all([runDriver(SRC, dir, "a"), runDriver(SRC, dir, "b")]);
    const memFile = path.join(dir, "profile", "memories", "knowledge", "conversations.json");
    const arr = JSON.parse(fs.readFileSync(memFile, "utf8"));
    expect(arr).toHaveLength(20); // pre-C774: whichever process writes last drops the other's appends
    const texts = new Set(arr.map((r) => r.text));
    for (let i = 0; i < 10; i++) {
      expect(texts.has(`a-${i}`)).toBe(true);
      expect(texts.has(`b-${i}`)).toBe(true);
    }
  }, 45000);

  it("two processes saving distinct skills concurrently: both skills survive", async () => {
    await Promise.all([runDriver(SRC, dir, "a"), runDriver(SRC, dir, "b")]);
    const skills = JSON.parse(fs.readFileSync(path.join(dir, "skills.json"), "utf8"));
    expect(skills.map((s) => s.name).sort()).toEqual(["skill-a", "skill-b"]);
  }, 45000);

  it("zero lock/tmp residue after cross-process storm", async () => {
    await Promise.all([runDriver(SRC, dir, "a"), runDriver(SRC, dir, "b")]);
    const residue = fs
      .readdirSync(dir, { recursive: true })
      .filter((f) => String(f).endsWith(".tmp") || String(f).endsWith(".rmw.lock") || String(f).includes(".rmw.lock"));
    expect(residue).toEqual([]);
  });
});

describe("C774 — MemoryMetadata merge semantics (two instances, one _metadata.json)", () => {
  it("instance B's key survives instance A's later save (no lost-update)", () => {
    const a = new MemoryMetadata(dir);
    const b = new MemoryMetadata(dir);
    a.recordMemory("ka", { value: "va" }); // A persists ka
    b.recordMemory("kb", { value: "vb" }); // B read disk (has ka), persists ka+kb
    a.recordMemory("ka2", { value: "va2" }); // A re-reads disk INSIDE lock → ka+kb+ka2 (pre-C774: kb silently gone)
    const onDisk = JSON.parse(fs.readFileSync(a.metadataPath, "utf8"));
    expect(Object.keys(onDisk).sort()).toEqual(["ka", "ka2", "kb"]);
  });

  it("deleted key is not resurrected by the other instance's write", () => {
    const a = new MemoryMetadata(dir);
    const b = new MemoryMetadata(dir);
    a.recordMemory("keep", { value: "v" });
    b.recordMemory("killme", { value: "v" });
    a.deleteEntry("killme"); // A deletes under lock (pendingDeletes survives merge)
    b.recordMemory("other", { value: "v" }); // B's cache still has killme — merge must not resurrect it
    const onDisk = JSON.parse(fs.readFileSync(a.metadataPath, "utf8"));
    expect(Object.keys(onDisk).sort()).toEqual(["keep", "other"]);
    expect(onDisk.killme).toBeUndefined();
  });
});

describe("C774 — rmw-lock hygiene (stale takeover / permissive fallback)", () => {
  it("stale lock older than TTL is taken over and the write proceeds", () => {
    const target = path.join(dir, "state.json");
    const lock = path.join(dir, ".state.json.rmw.lock");
    fs.writeFileSync(lock, "dead-pid");
    const stale = new Date(Date.now() - (RMW_TTL_MS + 5000));
    fs.utimesSync(lock, stale, stale); // backdate past TTL
    const out = withRmwLockSync(target, () => {
      fs.writeFileSync(target, "written");
      return 42;
    });
    expect(out).toBe(42);
    expect(fs.readFileSync(target, "utf8")).toBe("written");
  });

  it("fresh foreign lock + exhausted spin => permissive fallback still runs the write", () => {
    const target = path.join(dir, "state.json");
    const lock = path.join(dir, ".state.json.rmw.lock");
    fs.writeFileSync(lock, "alive-pid"); // fresh mtime = live holder
    const out = withRmwLockSync(target, () => "ran-unlocked", { maxWaitMs: 60, spinMs: 20 });
    expect(out).toBe("ran-unlocked"); // fence must never refuse the write (C773 atomicity still holds)
  });

  it("releases its own lock — zero residue on clean path", () => {
    const target = path.join(dir, "state.json");
    withRmwLockSync(target, () => "x");
    expect(fs.existsSync(path.join(dir, ".state.json.rmw.lock"))).toBe(false);
  });
});

describe("C774 — source-level guarantee (RMW sites are lock-wrapped)", () => {
  const targets = [
    "src/ipc/memory-skill-handlers.js",
    "src/ipc/memory-import-handlers.js",
    "src/memory/memory-metadata.js",
  ];
  it.each(targets)("%s wraps RMW in withRmwLockSync", (rel) => {
    const src = fs.readFileSync(path.join(SRC, rel), "utf8");
    expect(src).toMatch(/withRmwLockSync/);
    expect(src).not.toMatch(/fs\.writeFileSync/); // C773 invariant must survive C774
  });
});
