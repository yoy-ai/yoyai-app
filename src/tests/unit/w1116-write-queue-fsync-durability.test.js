/**
 * [2026-11-16 21:30 beat] write-queue fsync durability — pin test (queue row 1.5)
 *
 * WHY THIS FILE EXISTS: the 19:38 beat delegated write-queue.js's hand-rolled
 * atomic write to the single owner (runtime/util/atomic-write, PR #3427) and
 * deliberately passed {fsync: true} because the hand-rolled version ALWAYS
 * fsynced and the owner DEFAULTS fsync OFF. Mutation evidence recorded in the
 * queue at the time: dropping fsync:true left EVERY suite green — crash
 * durability for facts / topic cards (not re-derivable) was protected by a
 * comment and reasoning only. Zero tests contained the string "fsync".
 *
 * Pins three independent directions so the hole cannot reopen silently:
 *   (a) CALL SITE — a WriteQueue write REACHES THE REAL FS with fsync engaged
 *       and mkdir suppressed (owner defaults fsync OFF, so fs.fsyncSync firing
 *       is evidence the call site passed fsync:true; fs.mkdirSync firing
 *       EXACTLY ONCE is evidence the local mkdir ran and mkdir:false stopped
 *       the owner from double-creating).
 *   (b) OWNER     — the flag is not decorative: fsync:false -> no fs.fsyncSync;
 *       fsync:true -> exactly one per write.
 *   (c) ORDER     — on a REAL queued write, the last fs.fsyncSync happens
 *       BEFORE fs.renameSync (fsync after rename would still leave a window:
 *       rename visible, data not durable).
 *
 * DESIGN NOTE (why fs-level spies, not a module-swap of the owner): write-queue
 * destructures the owner at require time, so a post-require spy on the module
 * is bound too late; swapping require.cache is unreliable under vitest's
 * resetModules (first attempt: 2nd test captured 0 calls). Both write-queue
 * and the owner call `fs.fsyncSync(...)` / `fs.renameSync(...)` by PROPERTY
 * LOOKUP at call time on the same fs module object — so spying the real fs
 * functions observes the full path end-to-end, call site + owner together.
 * That is a stronger pin than argument-capture: it asserts the durability
 * actually HAPPENS, not that a flag was spoken.
 *
 * Conventions: write-queue-silent-catch-fix.test.js (vitest globals:true —
 * there is NO jest global and NO vitest CJS import; vi/expect/describe are
 * injected globals, r110 lesson), w1116 mode-passthrough suite (w1110-a112
 * shape: spy the real fs functions, assert on real files).
 *
 * [21:37 lesson, this suite] a spy's mockImplementation that calls
 * `fs.fsyncSync(...)` recurses into ITSELF (spyOn replaced that very property).
 * Call-through spies must capture the real function BEFORE spyOn.
 * Also: this vitest version has no vi.discardPendingMocks — don't call it.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { WriteQueue } = require("../../memory-dci-pure/write-queue");
const { writeFileAtomicSync } = require("../../runtime/util/atomic-write");

let tmpRoot;
const spies = [];

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wq-fsync-"));
});

afterEach(() => {
  while (spies.length) spies.pop().mockRestore();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

/** Counting spy: swallows the real call (safe — we assert counts, not effects). */
function countFsFunction(name) {
  const spy = vi.spyOn(fs, name).mockImplementation(() => {});
  spies.push(spy);
  return spy;
}

/** Ordering spy: records the event, then calls the REAL function captured before spyOn. */
function traceFsFunction(name, events, label) {
  const real = fs[name].bind(fs); // capture BEFORE spyOn or we recurse forever
  const spy = vi.spyOn(fs, name).mockImplementation((...a) => {
    events.push(label);
    return real(...a);
  });
  spies.push(spy);
  return spy;
}

describe("(a) call site: a WriteQueue write reaches the fs with fsync ON and mkdir OFF", () => {
  it("static WriteQueue.writeFileAtomicSync -> owner with fsync:true engaged (fsyncSync fires) and mkdir:false (mkdirSync silent)", () => {
    const fsyncSpy = countFsFunction("fsyncSync");
    const mkdirSpy = countFsFunction("mkdirSync");
    const target = path.join(tmpRoot, "facts.json");
    WriteQueue.writeFileAtomicSync(target, "persist-me");
    expect(fsyncSpy.mock.calls.length).toBeGreaterThanOrEqual(1); // fsync:true made it through call site AND owner
    // EXACTLY ONE mkdir: the LOCAL WriteQueue.mkdir (deliberately kept at the call
    // site — it warns AND rethrows, the 2026-11-09 masquerade fix) plus the owner
    // suppressed by mkdir:false. 0 = local mkdir deleted; 2 = mkdir:false dropped
    // and the owner double-creates. Both directions are the delegated shape rotting.
    expect(mkdirSpy).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(target, "utf8")).toBe("persist-me");
  });

  it("queued instance path (writeFileSync -> enqueue) carries the same durability", async () => {
    const fsyncSpy = countFsFunction("fsyncSync");
    const mkdirSpy = countFsFunction("mkdirSync");
    const target = path.join(tmpRoot, "topic-card.json");
    await new WriteQueue().writeFileSync(target, "card");
    expect(fsyncSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(mkdirSpy).toHaveBeenCalledTimes(1); // local mkdir once, owner suppressed (mkdir:false)
    expect(fs.readFileSync(target, "utf8")).toBe("card");
  });
});

describe("(b) the owner honors the flag on the real fs (flag is not decorative)", () => {
  it("fsync:false (owner default) performs NO fs.fsyncSync but still writes correctly", () => {
    const spy = countFsFunction("fsyncSync");
    const target = path.join(tmpRoot, "no-fsync.json");
    writeFileAtomicSync(target, "fast", undefined, { fsync: false, mkdir: true });
    expect(fs.readFileSync(target, "utf8")).toBe("fast");
    expect(spy).not.toHaveBeenCalled();
  });

  it("fsync:true performs EXACTLY one fs.fsyncSync for a single write", () => {
    const spy = countFsFunction("fsyncSync");
    const target = path.join(tmpRoot, "durable.json");
    writeFileAtomicSync(target, "safe", undefined, { fsync: true, mkdir: true });
    expect(fs.readFileSync(target, "utf8")).toBe("safe");
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe("(c) a real queued write fsyncs BEFORE it renames", () => {
  it("last fsyncSync precedes renameSync (no fsync-after-rename window)", async () => {
    const order = [];
    traceFsFunction("fsyncSync", order, "fsync");
    traceFsFunction("renameSync", order, "rename");

    const target = path.join(tmpRoot, "ordered.json");
    await new WriteQueue().writeFileSync(target, "must-be-durable");

    expect(fs.readFileSync(target, "utf8")).toBe("must-be-durable"); // real path, real file
    const fsyncs = order.filter((s) => s === "fsync").length;
    const renames = order.filter((s) => s === "rename").length;
    expect(fsyncs).toBeGreaterThanOrEqual(1); // durability happened...
    expect(renames).toBeGreaterThanOrEqual(1); // ...visibility happened...
    expect(order.lastIndexOf("fsync")).toBeLessThan(order.lastIndexOf("rename")); // ...and in THAT order
  });
});
