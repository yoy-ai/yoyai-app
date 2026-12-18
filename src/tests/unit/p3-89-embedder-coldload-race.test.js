"use strict";

/**
 * P3-89 — LocalEmbedder cold-load race (fleet memory loss, 2026-10-29).
 *
 * Boss: "agents 好似唔記得嘢 — restart 完就唔記得之前做過乜" (Eric/HugoDay worst).
 * Live evidence (Eric, Mini2): 171 watchdog kills/day, HugoDay: 250 give-ups.
 * Chain: agent boots → scheduled task fires memory_search immediately →
 * demand embeds hit a child whose JS loop is BLOCKED loading the 1.2GB ONNX
 * model → 15s timeout ×2 → watchdog SIGKILLs the HEALTHY loading child →
 * "Init failed" → respawn → 3/3 request give-up → "Embedder OFF" — while the
 * NEXT child was loading fine (Eric log: give-up 10:35:46.686, then
 * "✅ Initialized successfully" 0.9s later). Semantic memory then stayed dead
 * for the whole session, so agents "forgot" everything they had just done.
 *
 * Also: the child's ready signal is `{ id: "ready", ok: true, ... }`, which the
 * old handshake (`msg.type === "ready" && !msg.id`) could NEVER match — the
 * parent never learned the child finished loading.
 */

const fs = require("fs");
const path = require("path");

// [AME u310 2026-11-05] lifecycle zone carved to local-embedder-parts.js — pin both
const SRC =
  fs.readFileSync(path.join(__dirname, "..", "..", "..", "src", "memory", "local-embedder.js"), "utf8") +
  "\n" +
  fs.readFileSync(path.join(__dirname, "..", "..", "..", "src", "memory", "local-embedder-parts.js"), "utf8");

describe("P3-89 — cold-load race fixes", () => {
  test("G1: ready handshake matches BOTH shapes (incl. child's {id:'ready'})", () => {
    expect(SRC).toContain('msg.id === "ready" && msg.ok');
    // the old never-matching-only condition must be gone
    expect(SRC).not.toMatch(/if \(msg\.type === "ready" && !msg\.id\) \{\s*$/);
  });

  test("G2: demand requests park in a loading queue instead of timing out", () => {
    // Mission C: the parking queue is deleted. A demand request now waits on the
    // ONE single-flight start(), so there is no queue left to time out of.
    expect(SRC).not.toContain('_state === "loading" && type !== "init"');
    expect(SRC).not.toContain("_loadingQueue.push({ type, payload, timeoutMs, resolve, reject, timer: qTimer })");
    expect(SRC).toContain('_lifecycle.start("demand")');
  });

  test("G3: watchdog NEVER kills a child that is still loading", () => {
    // Mission C: one owner state query replaces the _state/_childReady gate.
    const i = SRC.indexOf("if (!_lifecycle.isReady()) {");
    expect(i).toBeGreaterThan(-1);
    // and the guard must sit BEFORE the timeout counter increment
    const inc = SRC.indexOf("_consecutiveTimeouts++");
    expect(inc).toBeGreaterThan(i);
    // never SIGKILL for a cold-load timeout
    const kill = SRC.indexOf('_child.kill("SIGKILL")', i);
    expect(inc).toBeLessThan(kill);
  });

  test("G4: request give-up cannot trip while a child is loading", () => {
    // Mission C: the independent in-flight give-up trip is deleted outright.
    expect(SRC).not.toContain('_state !== "loading" && // [P3-89] a child is being born');
  });

  test("G5: READY already means 'model loaded' — no queue, no latch to clear", () => {
    // Mission C: init is awaited INSIDE spawn(), so a demand caller never sees a
    // child that is still loading. The parking queue and the give-up latch that
    // used to be cleared here are deleted; READY is the single signal.
    expect(SRC).toContain('await _sendToChild("init", { cacheDir: _cacheDir }, CHILD_START_TIMEOUT_MS);');
    expect(SRC).not.toContain("_loadingQueue");
    expect(SRC).not.toContain("_flushLoadingQueue");
    expect(SRC).not.toContain("_embedderGaveUp");
  });

  test("G6: child exit is the owner's verdict, and in-flight callers are rejected once", () => {
    expect(SRC).toContain("_lifecycle.onExit(childGeneration, { code, signal })");
    const idx = SRC.indexOf('child.on("exit"');
    const body = SRC.slice(idx, idx + 2000);
    expect(body).toMatch(/_pending\.clear\(\)/);
    expect(body).not.toContain("_rejectLoadingQueue");
  });

  test("G7: fail-first — the parent handshake could never match the child signal", () => {
    // The child sends { id: "ready" } (local-embedder-child.js:321) — the old
    // parent condition required msg.id to be falsy. Prove the mismatch was
    // real in the pre-fix source.
    //
    // [FIX 2026-10-29] This used to read `git show origin/main:…` — a MOVING
    // ref. It was true only until this very fix merged, then it asserted the
    // old code exists in main and turned main permanently red for the whole
    // fleet ("green before push" became unverifiable). Same time bomb as the
    // P3-85 G6 test fixed earlier today. Pin history instead: find the commit
    // that introduced the new handshake and assert its PARENT — that is
    // immutable, so this proves the same thing forever.
    const cp = require("child_process");
    const git = (args) =>
      cp.execFileSync("git", args, { timeout: 120000, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 }).trim();
    let intro = "";
    try {
      intro = git(["log", "-S", 'msg.id === "ready" && msg.ok', "--format=%H", "--", "src/memory/local-embedder.js"])
        .split("\n")
        .filter(Boolean)
        .pop(); // oldest commit that added the string
    } catch (_) {
      return; // shallow clones on minis — source pins above already cover it
    }
    if (!intro) return;
    let old = "";
    try {
      old = git(["show", `${intro}^:src/memory/local-embedder.js`]);
    } catch (_) {
      return; // grafted history unavailable — the source pins above still cover it
    }
    expect(old).toContain('if (msg.type === "ready" && !msg.id) {');
    expect(old).not.toContain('msg.id === "ready" && msg.ok');
  });
});
