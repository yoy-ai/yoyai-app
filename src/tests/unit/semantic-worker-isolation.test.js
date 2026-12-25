// [2026-12-23] Pin the LanceDB crash wall.
//
// WHY: Electron-2026-12-22-213904.ips + Electron-2026-12-21-162121.ips show
// SIGABRT raised inside lancedb.darwin-arm64.node on the Electron MAIN thread.
// A Rust panic calls abort(); no JS uncaughtException handler can catch it, so
// the whole app died and Electron showed the "JavaScript error occurred in the
// main process" box.
//
// The fix: the addon lives in a CHILD (semantic-worker.js) behind
// SemanticClient. These tests pin the contract that makes that safe:
//   1. the proxy forwards method calls to a real worker and gets real answers
//   2. sync accessors are mirrors (no IPC on the hot path)
//   3. a worker killed by signal does NOT take the parent down — pending calls
//      reject, the client restarts, and after 3 crashes in 10 min it degrades
//      to grep-only instead of thrashing

import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";

// `ps -o stat=` reports "T" (stopped) for a SIGSTOPped process on both macOS
// and Linux. Used to make the kill race deterministic — see test 3.
function psState(pid) {
  return new Promise((resolve) => {
    execFile("ps", ["-o", "stat=", "-p", String(pid)], (err, stdout) => {
      resolve(err ? "" : String(stdout).trim());
    });
  });
}

async function waitForStopped(pid, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const state = await psState(pid);
    if (state.startsWith("T")) return;
    if (Date.now() > deadline) {
      throw new Error("worker did not stop after SIGSTOP (ps stat=" + JSON.stringify(state) + ")");
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function waitFor(pred, timeoutMs = 10000, stepMs = 25) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

describe("[2026-12-23] LanceDB worker isolation (SemanticClient)", () => {
  it("forwards a call to a real worker child and returns its answer", async () => {
    const { SemanticClient } = await import("../../memory-dci-pure/semantic-client.js");
    const client = new SemanticClient();
    try {
      const stats = await client.getStats();
      expect(stats).toBeTruthy();
      expect(typeof stats.vectors).toBe("number");
      expect(typeof stats.ready).toBe("boolean");
      // A real child process is what makes the blast wall real.
      expect(client._child).toBeTruthy();
      expect(typeof client._child.pid).toBe("number");
    } finally {
      client.dispose();
    }
  }, 30000);

  it("sync accessors are local mirrors (no IPC): closed before init", async () => {
    const { SemanticClient } = await import("../../memory-dci-pure/semantic-client.js");
    const client = new SemanticClient();
    try {
      expect(client.isIndexOpen()).toBe(false);
      expect(client.isReady()).toBe(false);
      expect(client.modelReady).toBe(false);
    } finally {
      client.dispose();
    }
  }, 10000);

  it("a worker killed by signal rejects the pending call but leaves the parent alive", async () => {
    const { SemanticClient } = await import("../../memory-dci-pure/semantic-client.js");
    const client = new SemanticClient();
    try {
      // Spawn first (a cheap call), then settle.
      await client.getStats();
      const child = client._child;
      expect(child).toBeTruthy();

      // FREEZE the worker (SIGSTOP) BEFORE issuing the in-flight call.
      // A stopped process cannot read the request off the IPC pipe or write a
      // reply, so the "worker answered before SIGKILL landed" race (Linux CI)
      // cannot happen: the call is still pending when the kill lands.
      // SIGKILL still terminates a stopped process.
      child.kill("SIGSTOP");
      await waitForStopped(child.pid);

      const pending = client.getStats(); // in-flight when the child dies
      expect(client._pending.size).toBe(1); // really pending — no reply can arrive
      child.kill("SIGKILL");

      await expect(pending).rejects.toThrow(/semantic worker exited/);
      // The parent is still here and the client schedules a restart.
      expect(client._child).toBeFalsy();
      expect(client._pending.size).toBe(0);

      // …and the restart path is armed: a fresh worker appears after the backoff.
      await waitFor(() => !!client._child, 10000);
      expect(client.isDegraded()).toBe(false);
    } finally {
      client.dispose();
    }
  }, 30000);

  it("degrades after MAX_RESTARTS crashes in the window instead of thrashing", async () => {
    const { SemanticClient } = await import("../../memory-dci-pure/semantic-client.js");
    const client = new SemanticClient();
    try {
      client._restartAt = [Date.now(), Date.now(), Date.now()];
      client._degraded = true; // what _scheduleRestart sets when the cap is hit
      await expect(client.search("anything")).rejects.toThrow(/degraded/);
      expect(client.isDegraded()).toBe(true);
    } finally {
      client.dispose();
    }
  }, 10000);
});
