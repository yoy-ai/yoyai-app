/**
 * OPS/lifecycle-startup-failure-attribution — failing-first pin.
 *
 * DEFECT (static audit 2026-11-25, origin/main 71d24d1ee, code review only):
 *
 *   src/runtime/lifecycle/index.js:276 — `notInstalled: true` + `_notInstalledMsg()`
 *     fire whenever `_resolveStartCmd()` returns null, WITHOUT ever inspecting the
 *     cause. For the detect-only tools (comfyui / llamacpp / jan, `managed: false`)
 *     that null is unconditional, and for lmstudio:1234 (`managed: "conditional"`)
 *     it depends only on the lms binary existing. So when the binary is present but
 *     the PORT IS TAKEN by another process, the user is told "ComfyUI is not
 *     installed yet" / "Ollama is not installed" — advice that can never fix a
 *     port collision.
 *
 *   src/runtime/lifecycle/index.js:325 — "crashed during startup. Check it is
 *     properly installed." A spawned process that dies of EADDRINUSE (the classic
 *     port-collision exit) is folded into install advice.
 *
 *   src/runtime/lifecycle/index.js:357 — timeout copy "Make sure it is installed
 *     and working." A port collision that makes our process hang is also blamed on
 *     installation.
 *
 * Same misattribution class as PR #4663 (ensure-429-reported-as-crashed), one
 * layer down: the failure CAUSE is never consulted before the remedy is printed.
 *
 * ACCEPTANCE
 *   1. A port-collision failure must NAME THE PORT and must NOT advise install
 *      or reinstall — in every startup failure path, not just one of them.
 *   2. Install advice remains legal only for a genuine ENOENT (binary missing).
 *   3. The :276 call site must actually consult the collision evidence — pinned by
 *      driving ensure() with an injected port probe.
 */
import { describe, it, expect, afterEach } from "vitest";

const lifecycle = require("../../runtime/lifecycle");

const lc = lifecycle;

// Install/reinstall advice — legal ONLY when the binary is genuinely missing.
const INSTALL_ADVICE = /install|reinstall/i;

afterEach(() => {
  delete lc._cfg.__porttest;
  delete lc._state.__porttest;
  delete lc._procs.__porttest;
  delete lc._external.__porttest;
  delete lc._pinned.__porttest;
  delete lc._pending.__porttest;
  delete lc._portInUse;
});

describe("lifecycle startup-failure attribution — cause before remedy", () => {
  // ── The classifier itself (pure): port collision ────────────────────────────
  it("classifier: EADDRINUSE names the port and never advises install", () => {
    const cfg = { displayName: "Ollama", port: 11434, startupTimeout: 15000 };
    const r = lc._startupFailureMsg("ollama", cfg, { code: "EADDRINUSE" });

    expect(r.error).toMatch(/11434/); // the PORT must be named
    expect(r.error).not.toMatch(INSTALL_ADVICE);
    expect(r.notInstalled).toBeFalsy();
  });

  it("classifier: occupied port without an exit code is still a port collision", () => {
    const cfg = { displayName: "ComfyUI", port: 8188, startupTimeout: 90000 };
    const r = lc._startupFailureMsg("comfyui", cfg, { portOccupied: true });

    expect(r.error).toMatch(/8188/);
    expect(r.error).not.toMatch(INSTALL_ADVICE);
    expect(r.notInstalled).toBeFalsy();
  });

  it("classifier: timeout must not blame installation", () => {
    const cfg = { displayName: "Ollama", port: 11434, startupTimeout: 15000 };
    const r = lc._startupFailureMsg("ollama", cfg, { timedOut: true });

    expect(r.error).toMatch(/11434/);
    expect(r.error).not.toMatch(INSTALL_ADVICE);
    expect(r.error).not.toMatch(/make sure it is installed/i);
  });

  it("classifier: unknown early exit keeps the port in the copy, no install advice", () => {
    const cfg = { displayName: "LM Studio", port: 1234, startupTimeout: 20000 };
    const r = lc._startupFailureMsg("lmstudio", cfg, { exitCode: 1 });

    expect(r.error).toMatch(/1234/);
    expect(r.error).not.toMatch(INSTALL_ADVICE);
    expect(r.notInstalled).toBeFalsy();
  });

  // ── Install advice must survive where it is HONEST ──────────────────────────
  it("classifier: ENOENT is a genuine install problem and keeps the install copy", () => {
    const cfg = { displayName: "Ollama", port: 11434, startupTimeout: 15000 };
    const r = lc._startupFailureMsg("ollama", cfg, { code: "ENOENT" });

    expect(r.notInstalled).toBe(true);
    expect(r.error).toMatch(INSTALL_ADVICE);
  });

  // ── Wiring at :276 — the call site must consult the collision evidence ──────
  it("ensure(): binary-less tool with an occupied port reports the PORT, not an install problem", async () => {
    // The injected seam: no real socket, deterministic answer.
    lc._portInUse = async (port) => port === 11434;

    lc._cfg.__porttest = {
      displayName: "PortTest",
      startCmd: null,
      healthUrl: null, // ping(false) without touching the network
      port: 11434,
      startupTimeout: 5000,
      idleTimeout: 60_000,
      managed: false, // the detect-only shape that made :276 unconditional
    };
    lc._state.__porttest = "stopped";

    const r = await lc.ensure("__porttest");

    expect(r.ready).toBe(false);
    expect(r.error).toMatch(/11434/);
    expect(r.error).not.toMatch(INSTALL_ADVICE);
    expect(r.notInstalled).toBeFalsy();
  });
});
