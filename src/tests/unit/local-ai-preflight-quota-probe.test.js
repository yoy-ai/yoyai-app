/** Row A6 test-infra:local-provider-11434-orphan-mock — failing-first pin.
 *
 *  DEFECT (confirmed live 2026-11-22 05:07): a mock on :11434 answered the
 *  health URL with 200 but returned `insufficient_quota` 429 to every real
 *  call. lifecycle.ensure() only pings the health URL, so preflight reported
 *  `{ready:true, external:true}` and the user hit the failure mid-turn.
 *
 *  ACCEPTANCE (app-level, no model turn): a provider that answers its own API
 *  with 401/402/403/429 must make preflight return ready:false with the status
 *  named — BEFORE the run starts. A liveness-only 200 is not a licence to run.
 */
import { describe, it, expect } from "vitest";

import { evaluatePreflight, probeProviderApi } from "../../runtime/sdk/local-ai-preflight.js";

const UP = { ready: true, external: true };
const UP_LOCAL = { ready: true, external: false };

describe("local-ai preflight — liveness is not capability (row A6)", () => {
  it("quota-dead provider (429) must fail closed instead of ready:true", () => {
    const r = evaluatePreflight("ollama", UP, { ok: false, status: 429 });
    expect(r.ready).toBe(false);
    expect(r.probeStatus).toBe(429);
    expect(r.message).toMatch(/429/);
    expect(r.message).toMatch(/quota/);
  });

  it("auth-rejected provider (401) must fail closed", () => {
    const r = evaluatePreflight("lmstudio", UP, { ok: false, status: 401 });
    expect(r.ready).toBe(false);
    expect(r.message).toMatch(/401/);
  });

  it("healthy provider (200) passes through unchanged — external flag preserved", () => {
    expect(evaluatePreflight("ollama", UP_LOCAL, { ok: true, status: 200 })).toEqual({
      ready: true,
      external: false,
    });
  });

  it("skipped probe (network blip / no URL) is not a verdict", () => {
    expect(evaluatePreflight("ollama", UP, { ok: true, skipped: true })).toEqual({
      ready: true,
      external: true,
    });
  });

  it("lifecycle not-ready still wins, and names the provider", () => {
    const r = evaluatePreflight("ollama", { ready: false, error: "not installed" }, null);
    expect(r.ready).toBe(false);
    expect(r.message).toMatch(/Ollama is not available/);
  });

  it("llamacpp has no fixed API URL and is skipped, never failed", async () => {
    const r = await probeProviderApi("llamacpp");
    expect(r.ok).toBe(true);
    expect(r.skipped).toBe(true);
  });
});

/** Row OPS/ensure-429-misreported-as-crashed — failing-first pin.
 *
 *  DEFECT (confirmed 2026-11-25 by reading the live path): when an incumbent
 *  holds :11434 and rejects every request with 429, our spawned `ollama` exits
 *  (port busy), so lifecycle.ensure() reports "{X} crashed during startup. Check
 *  it is properly installed." The user is told to reinstall a working install
 *  while the real cause is the incumbent's quota.
 *
 *  ACCEPTANCE: ensure() failed + provider API says 401/402/403/429 => the message
 *  names the status/quota. ensure() failed + nothing answers => crash copy stays.
 */
describe("local-ai preflight — a dead start must not hide a live-but-rejecting provider", () => {
  const CRASHED = { ready: false, error: "Ollama crashed during startup. Check it is properly installed." };

  it("ensure() failed + probe 429 => quota named, no reinstall advice", () => {
    const r = evaluatePreflight("ollama", CRASHED, { ok: false, status: 429 });
    expect(r.ready).toBe(false);
    expect(r.probeStatus).toBe(429);
    expect(r.message).toMatch(/429/);
    expect(r.message).toMatch(/quota/);
    expect(r.message).not.toMatch(/crashed during startup/);
    expect(r.message).not.toMatch(/properly installed/);
  });

  it("ensure() failed + probe skipped (nothing answering) => crash copy unchanged", () => {
    const r = evaluatePreflight("ollama", CRASHED, { ok: true, skipped: true });
    expect(r.ready).toBe(false);
    expect(r.message).toMatch(/crashed during startup/);
    expect(r.message).toMatch(/Ollama/);
    expect(r.probeStatus).toBeUndefined();
  });
});
