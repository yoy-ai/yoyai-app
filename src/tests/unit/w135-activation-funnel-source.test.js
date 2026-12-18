/**
 * W135 — The §10 launch gate finally has a data source (Bible §10/§4)
 * ====================================================================
 * activation-gate.js (W133/W134) could enforce the 30% rule but had nothing to
 * read, so every audit ended in "TODO(data): ... cannot fire yet". These tests
 * pin the four things that make the new source trustworthy:
 *
 *   1. It reads population counts from Supabase when creds exist.
 *   2. When they do not, it degrades to a LABELLED sample of one — never an
 *      invented number, never a throw.
 *   3. It never counts `activation_status` (beta moderation) as activation.
 *      That would report a healthy rate with zero Deep Tasks — a false "ready".
 *   4. The §10 gate now actually fires end-to-end through the readiness audit,
 *      and still refuses to say "ready" on thin or missing data.
 */

"use strict";

import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi } from "vitest";

import funnel from "../../account/activation-funnel-source.js";
import gate from "../../account/activation-gate.js";
import * as readiness from "../../account/admin-launch-readiness.js";

const MIGRATION = path.join(__dirname, "../../../migrations/2026-10-21_011_activation_funnel_counts.sql");

const CLEAN_ENV = {};

// The local "sample of one" call shape — ONE owner (was 3 hand-spelled copies).
const localSample = (o = {}) =>
  funnel.collectActivationCounts({ env: CLEAN_ENV, signedIn: true, completedFirstDeepTask: true, ...o });

// A no-data snapshot: labelled NONE, no invented counts, not ok — ONE owner.
const expectNoData = (snap) => {
  expect(snap.provenance).toBe(funnel.PROVENANCE.NONE);
  expect(snap.counts).toEqual({});
  expect(snap.ok).toBe(false);
};

/** A Supabase client double whose rpc() answers per-RPC. */
function clientWith(rpcImpl) {
  return { rpc: vi.fn(rpcImpl) };
}

describe("W135 — normaliseRow (payload shapes)", () => {
  it("reads the snake_case row PostgREST returns for the RPC", () => {
    const counts = funnel.normaliseRow([{ installed: 200, signed_in: 90, first_deep_task: 68 }]);
    expect(counts).toEqual({ installed: 200, signedIn: 90, firstDeepTask: 68 });
  });

  it("reads a camelCase object (test doubles / hand-pasted numbers)", () => {
    const counts = funnel.normaliseRow({
      installed: 10,
      signedIn: 5,
      firstDeepTask: 4,
    });
    expect(counts).toEqual({ installed: 10, signedIn: 5, firstDeepTask: 4 });
  });

  it("treats 0 as a real count, not 'missing'", () => {
    const counts = funnel.normaliseRow([{ installed: 3, signed_in: 0, first_deep_task: 0 }]);
    expect(counts).toEqual({ installed: 3, signedIn: 0, firstDeepTask: 0 });
  });

  it("returns null for an unrecognisable payload rather than zero users", () => {
    expect(funnel.normaliseRow([{ nonsense: 1 }])).toBeNull();
    expect(funnel.normaliseRow([])).toBeNull();
    expect(funnel.normaliseRow(null)).toBeNull();
  });

  it("survives string and comma-formatted counts", () => {
    const counts = funnel.normaliseRow({
      installed: "1,200",
      signed_in: "340",
      first_deep_task: "201",
    });
    expect(counts).toEqual({ installed: 1200, signedIn: 340, firstDeepTask: 201 });
  });
});

describe("W135 — remote source (Supabase)", () => {
  it("calls activation_funnel_counts and reports supabase provenance", async () => {
    const client = clientWith(async () => [{ installed: 400, signed_in: 180, first_deep_task: 132 }]);
    const snap = await funnel.collectActivationCounts({ client, env: CLEAN_ENV });

    expect(client.rpc).toHaveBeenCalledWith("activation_funnel_counts", {});
    expect(snap.provenance).toBe(funnel.PROVENANCE.SUPABASE);
    expect(snap.ok).toBe(true);
    expect(snap.counts).toEqual({ installed: 400, signedIn: 180, firstDeepTask: 132 });
    expect(snap.todos).toEqual([]);
  });

  it("never throws when the RPC explodes — it degrades to the local sample", async () => {
    const client = clientWith(async () => {
      throw new Error("permission denied for function activation_funnel_counts");
    });
    const snap = await localSample({ client, machineId: "abc123" });

    expect(snap.provenance).toBe(funnel.PROVENANCE.LOCAL_ONLY);
    expect(snap.counts).toEqual({ installed: 1, signedIn: 1, firstDeepTask: 1 });
    expect(snap.todos.join(" ")).toMatch(/TODO\(data\)/);
    expect(snap.todos.join(" ")).toMatch(/permission denied/);
  });

  it("labels a non-row payload as no data instead of inventing zeros", async () => {
    const client = clientWith(async () => [{ unexpected: true }]);
    const snap = await funnel.collectActivationCounts({ client, env: CLEAN_ENV });
    expectNoData(snap);
  });
});

describe("W135 — local fallback is labelled, never fabricated", () => {
  it("uses this machine as a sample of one and says so", async () => {
    const snap = await localSample({
      machineId: "machine-1",
      completedFirstDeepTask: false,
    });

    expect(snap.provenance).toBe(funnel.PROVENANCE.LOCAL_ONLY);
    expect(snap.counts).toEqual({ installed: 1, signedIn: 1, firstDeepTask: 0 });
    expect(snap.todos).toContain(funnel.TODO_CREDS);
    expect(snap.reason).toBe("no_credentials");
  });

  it("returns NONE (not zeroes) when the machine has not identified itself", async () => {
    const snap = await funnel.collectActivationCounts({ env: CLEAN_ENV });
    expectNoData(snap);
  });

  it("hasCreds requires BOTH url and service key", () => {
    expect(funnel.hasCreds({ SUPABASE_URL: "https://x.test" })).toBe(false);
    expect(funnel.hasCreds({ SUPABASE_SERVICE_ROLE_KEY: "k" })).toBe(false);
    expect(funnel.hasCreds({ SUPABASE_URL: "https://x.test", SUPABASE_SERVICE_ROLE_KEY: "k" })).toBe(true);
  });

  it("createActivationSource returns a function emitting plain counts", async () => {
    const src = funnel.createActivationSource({
      client: clientWith(async () => [{ installed: 50, signed_in: 20, first_deep_task: 18 }]),
      env: CLEAN_ENV,
    });
    await expect(src()).resolves.toEqual({ installed: 50, signedIn: 20, firstDeepTask: 18 });
  });
});

describe("W135 — the §10 gate now actually fires", () => {
  it("blocks marketing when a real sample is below the 30% threshold", () => {
    const verdict = gate.computeActivation({ installed: 200, signedIn: 90, firstDeepTask: 40 }, { minSample: 100 });
    expect(verdict.verdict).toBe("blocked");
    expect(verdict.ratePct).toBe(20);
    expect(verdict.instruction).toBe(gate.REMEDY);
    expect(verdict.headline).toMatch(/below the §10 gate/);
  });

  it("says ready only above threshold with a sufficient sample", () => {
    const verdict = gate.computeActivation({ installed: 400, signedIn: 200, firstDeepTask: 160 }, { minSample: 100 });
    expect(verdict.verdict).toBe("ready");
    expect(verdict.ratePct).toBe(40);
  });

  it("is still NEVER ready on the local sample of one", async () => {
    const snap = await localSample({ machineId: "m1" });
    const verdict = gate.computeActivation(snap.counts, { minSample: 100 });
    expect(verdict.verdict).toBe("warning");
    expect(verdict.headline).toMatch(/sample below/);
  });

  it("is NEVER ready when there is no data source at all", () => {
    const verdict = gate.computeActivation({});
    expect(verdict.verdict).toBe("warning");
    expect(verdict.rate).toBeNull();
  });

  it("clamps a source that violates funnel integrity and says so", () => {
    const verdict = gate.computeActivation({ installed: 10, signedIn: 12, firstDeepTask: 99 }, { minSample: 0 });
    expect(verdict.counts.signedIn).toBeLessThanOrEqual(10);
    expect(verdict.counts.firstDeepTask).toBeLessThanOrEqual(10);
  });
});

describe("W135 — readiness audit wiring (end-to-end)", () => {
  it("surfaces provenance and the source TODO instead of silence", async () => {
    const check = await readiness.checkActivation({
      activationFunnelSource: {
        collectActivationCounts: async () => ({
          counts: {},
          provenance: funnel.PROVENANCE.NONE,
          todos: [funnel.TODO_CREDS],
          ok: false,
          reason: "no_source",
        }),
      },
      activationOptions: {},
    });

    expect(check.id).toBe("activation");
    expect(check.verdict).toBe("warning");
    expect(check.detail.provenance).toBe(funnel.PROVENANCE.NONE);
    expect(check.todos).toContain(funnel.TODO_CREDS);
  });

  it("passes injected population counts through to a blocked verdict", async () => {
    const check = await readiness.checkActivation({
      activationFunnelSource: {
        collectActivationCounts: async () => ({
          counts: { installed: 300, signedIn: 100, firstDeepTask: 30 },
          provenance: funnel.PROVENANCE.SUPABASE,
          todos: [],
          ok: true,
        }),
      },
      activationOptions: { minSample: 100 },
    });

    expect(check.verdict).toBe("blocked");
    expect(check.detail.provenance).toBe(funnel.PROVENANCE.SUPABASE);
    expect(check.todos).toContain(gate.REMEDY);
  });

  it("runLaunchReadiness includes activation and never throws without deps", async () => {
    const report = await readiness.runLaunchReadiness({});
    const activation = report.checks.find((c) => c.id === "activation");
    expect(activation).toBeTruthy();
    expect(activation.verdict).toBe("warning"); // no false "ready"
    expect(report.summary).toBeTruthy();
    expect(report.summary.readyToLaunch).toBe(false);
    expect(report.summary.verdict).not.toBe("ready");
  });
});

describe("W135 — stampFirstDeepTask (write path)", () => {
  it("stamps and returns the timestamp on success", async () => {
    const client = clientWith(async () => "2026-10-21T00:00:00.000Z");
    const res = await funnel.stampFirstDeepTask({ client });
    expect(client.rpc).toHaveBeenCalledWith("activation_stamp_first_deep_task", {});
    expect(res.ok).toBe(true);
    expect(res.stampedAt).toBe("2026-10-21T00:00:00.000Z");
  });

  it("treats an anonymous caller (NULL) as a non-event, not an error", async () => {
    const client = clientWith(async () => null);
    const res = await funnel.stampFirstDeepTask({ client });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("no_profile_or_anonymous");
    expect(res.todo).toBeNull();
  });

  it("never throws and never blocks the user's task", async () => {
    const client = clientWith(async () => {
      throw new Error("network down");
    });
    const res = await funnel.stampFirstDeepTask({ client });
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/network down/);
  });

  it("returns a credential TODO when there is no client", async () => {
    const res = await funnel.stampFirstDeepTask({});
    expect(res.todo).toBe(funnel.TODO_CREDS);
  });
});

describe("W135 — migration 011 honesty contracts", () => {
  const sql = fs.readFileSync(MIGRATION, "utf8");

  it("adds first_deep_task_at and defines both functions", () => {
    expect(sql).toMatch(/first_deep_task_at/);
    expect(sql).toMatch(/activation_funnel_counts/);
    expect(sql).toMatch(/activation_stamp_first_deep_task/);
  });

  it("counts first_deep_task_at, NEVER activation_status (moderation ≠ activation)", () => {
    // The counts function body must not derive activation from the beta
    // moderation column — that would report activation with zero Deep Tasks.
    const body = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.activation_funnel_counts"));
    const countsSql = body.slice(0, body.indexOf("COMMENT ON FUNCTION"));
    expect(countsSql).toMatch(/first_deep_task_at IS NOT NULL/);
    expect(countsSql).not.toMatch(/activation_status/);
  });

  it("keeps the population counts service-role only and the stamp write-once", () => {
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.activation_funnel_counts\(\) TO service_role/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.activation_funnel_counts\(\) FROM PUBLIC/);
    expect(sql).toMatch(/COALESCE\(first_deep_task_at, now\(\)\)/);
  });

  it("stays idempotent", () => {
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS first_deep_task_at/);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION/);
    expect(sql).toMatch(/CREATE INDEX IF NOT EXISTS/);
  });

  it("does not invent a backfill of a number we never measured", () => {
    expect(sql).not.toMatch(/UPDATE public\.user_profiles\s+SET first_deep_task_at\s*=\s*now\(\)/i);
  });
});
