/**
 * AME W1110 — lifecycle pins for the TTS PyWorker (src/ipc-handlers/tts.js).
 *
 * Hermetic: NO real Electron, NO real Python. `electron` + `pack-aware` +
 * `python-resolver` are planted in require.cache before tts.js loads, and
 * `child_process.spawn` is swapped for a fake child built from EventEmitters.
 *
 * Why these pins exist (all four were real defects before W1110):
 *   P1 spawn attached 4 listeners and NOTHING ever removed them.
 *   P2 the init-failure branch did `_pyW = null` and nothing else — the loaded
 *      Python process kept running and the next call spawned a SECOND worker
 *      on top of it (orphan that could never be killed).
 *   P3 `exit` swept _pyWPending but left _pyWQueue full of dead requests which
 *      were then replayed into the next worker.
 *   P4 cleanupTTS() only called child.kill() — pending 30s timers and the four
 *      listeners survived shutdown.
 */
const EventEmitter = require("node:events");
const path = require("node:path");

const spawnCalls = [];
let fakeChildFactory = null;

function makeFakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdin.writes = [];
  child.stdin.write = (buf) => {
    child.stdin.writes.push(String(buf));
    return true;
  };
  for (const s of [child.stdin, child.stdout, child.stderr]) s.unref = () => {};
  child.unref = () => {};
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    return true;
  };
  return child;
}

// ── Pre-seed require.cache (C181 idiom: beats the vitest module registry) ──────
function plant(request, exportsObj) {
  const resolved = require.resolve(request);
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: exportsObj,
  };
  return resolved;
}

const electronStub = {
  app: { getPath: () => "/tmp/yoy-w1110-test" },
  ipcMain: { handle: () => {}, on: () => {}, removeHandler: () => {} },
};
plant("electron", electronStub);
plant("../../runtime/pack-aware", {
  voiceWorkerPath: () => "/tmp/kokoro-worker.py",
  kokoroModelDir: () => "/tmp/kokoro-model",
  appRoot: () => "/tmp",
});
plant("../../runtime/python-resolver", {
  findPython: () => ({ bin: "python3", source: "test-stub" }),
});

const childProcess = require("node:child_process");
childProcess.spawn = (...args) => {
  spawnCalls.push(args);
  const c = fakeChildFactory();
  return c;
};

const TTS = require("../../ipc-handlers/tts");
const T = TTS.__test__;

function startWorker() {
  const child = makeFakeChild();
  fakeChildFactory = () => child;
  T._startPyWorker();
  return child;
}

function readyWorker() {
  const child = startWorker();
  child.stdout.emit("data", Buffer.from(`${JSON.stringify({ id: "init", ready: true, voiceCount: 54 })}\n`));
  return child;
}

describe("W1110 — TTS PyWorker settle-once lifecycle", () => {
  beforeEach(() => {
    spawnCalls.length = 0;
    fakeChildFactory = makeFakeChild;
    TTS.cleanupTTS(); // start every test from a clean slate
    spawnCalls.length = 0;
  });

  afterEach(() => {
    TTS.cleanupTTS();
    vi.useRealTimers();
  });

  it("P1: attaches exactly one listener per event, and cleanupTTS removes all four", () => {
    const child = startWorker();

    expect(child.listenerCount("error")).toBe(1);
    expect(child.listenerCount("exit")).toBe(1);
    expect(child.stdout.listenerCount("data")).toBe(1);
    expect(child.stderr.listenerCount("data")).toBe(1);
    expect(T.state().handlers).toBe(4);

    TTS.cleanupTTS();

    // P4 — kill AND detach. Before W1110 only kill() happened: 4 listeners stayed.
    expect(child.killed).toBe(true);
    expect(child.listenerCount("error")).toBe(0);
    expect(child.listenerCount("exit")).toBe(0);
    expect(child.stdout.listenerCount("data")).toBe(0);
    expect(child.stderr.listenerCount("data")).toBe(0);
    expect(T.state().handlers).toBe(0);
    expect(T.state().worker).toBeNull();
    expect(T.state().ready).toBe(false);
  });

  it("P2: init failure kills the orphan instead of dropping the reference", () => {
    const first = startWorker();
    first.stdout.emit("data", Buffer.from(`${JSON.stringify({ id: "init", ready: false, error: "no models" })}\n`));

    // The old process must be dead — previously it survived as an unkillable orphan.
    expect(first.killed).toBe(true);
    expect(T.state().worker).toBeNull();
    expect(T.state().handlers).toBe(0);
    expect(first.listenerCount("exit")).toBe(0);

    // A fresh call spawns exactly one replacement, and the dead one is not re-wired.
    const second = startWorker();
    expect(spawnCalls.length).toBe(2);
    expect(T.state().worker).toBe(second);
    expect(second.listenerCount("exit")).toBe(1);
    expect(first.listenerCount("exit")).toBe(0);
  });

  it("P3: exit settles pending calls once, clears their timers and empties the queue", async () => {
    vi.useFakeTimers();
    const child = readyWorker();

    // Queued before ready → must not survive the exit as a stale replay entry.
    child.killed = false;
    const pendingCall = T._pyWorkerCall({ action: "speak", text: "hello" }, 30000);
    expect(T.state().pending).toBe(1);
    expect(vi.getTimerCount()).toBe(1);

    child.emit("exit");

    const res = await pendingCall;
    expect(res).toEqual({ success: false, error: "worker_exited" });
    expect(T.state().pending).toBe(0);
    expect(T.state().queue).toBe(0);
    expect(vi.getTimerCount()).toBe(0); // P4 — no 30s timer survives the exit
    expect(child.listenerCount("exit")).toBe(0);
  });

  it("P3b: queued (not-yet-ready) requests are dropped, never replayed into the next worker", async () => {
    const child = startWorker(); // never becomes ready
    const queued = T._pyWorkerCall({ action: "speak", text: "queued" }, 30000);
    expect(T.state().queue).toBe(1);

    child.emit("exit");
    expect(await queued).toEqual({ success: false, error: "worker_exited" });
    expect(T.state().queue).toBe(0);

    // Next worker must start with an empty queue — old behaviour replayed stale ids.
    const next = readyWorker();
    expect(next.stdin.writes.filter((w) => w.includes("queued"))).toEqual([]);
  });

  it("P4: cleanupTTS is idempotent (settle-once) — no double resolve, no throw", async () => {
    vi.useFakeTimers();
    const child = readyWorker();
    const call = T._pyWorkerCall({ action: "speak", text: "twice" }, 30000);

    TTS.cleanupTTS();
    TTS.cleanupTTS(); // second call must be a no-op, not a second resolve

    expect(await call).toEqual({ success: false, error: "app_shutdown" });
    expect(vi.getTimerCount()).toBe(0);
    expect(child.killed).toBe(true);
    expect(T.state().handlers).toBe(0);
  });

  it("unrefs the worker and its pipes so a persistent worker cannot pin the loop", () => {
    const child = startWorker();
    const unrefd = [];
    // Re-spawn with instrumented streams — startPyWorker calls unref() on each.
    TTS.cleanupTTS();
    const probe = makeFakeChild();
    probe.unref = () => unrefd.push("child");
    probe.stdin.unref = () => unrefd.push("stdin");
    probe.stdout.unref = () => unrefd.push("stdout");
    probe.stderr.unref = () => unrefd.push("stderr");
    fakeChildFactory = () => probe;
    T._startPyWorker();

    expect(child.killed).toBe(true);
    expect(unrefd.sort()).toEqual(["child", "stderr", "stdin", "stdout"]);
    TTS.cleanupTTS();
  });
});
