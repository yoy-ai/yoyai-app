/**
 * A6 tools-search / tools-search-browser-apps — honest-error contract.
 *
 * Doctrine: assert the RETURNED VALUE (success flag, item count, error string),
 * never a chat reply. App-level only, no model turn.
 *
 * Build stamp: @1ef0c090d77fc577b38f64544172d90e345cfb96
 *
 * Owner (measured, not guessed):
 *   tieredSearch orchestrator  src/tools/search-tiered.js:437-456
 *   terminal error envelope    src/tools/search-tiered.js:427-434  (_floorErrorEnvelope)
 *   empty-query guard          src/tools/search-tiered.js:442
 *   executor owner             src/tool-handlers/web-tools.js:614-688 (_webSearch)
 *
 * Contract under test:
 *   1. Empty query  -> { success:false, error:"No query provided" }  (never success:true)
 *   2. No network   -> { success:false, error:<string> } with resultCount 0
 *                      (never a fake { success:true, results: [] })
 *   3. Envelope is self-consistent: success:true must carry a non-empty message
 *      or a non-zero result count.
 */

import { describe, it, expect, beforeAll } from "vitest";
import { createRequire } from "node:module";

const requireCjs = createRequire(import.meta.url);

describe("A6 tools-search — honest error contract @1ef0c090d", () => {
  let tieredSearch;

  beforeAll(() => {
    ({ tieredSearch } = requireCjs("../../tools/search-tiered.js"));
  });

  it("1. empty query returns success:false with a real error (no fake success)", async () => {
    const r = await tieredSearch("", 5, null, { webSearchKeys: [] });
    expect(r.success).toBe(false);
    expect(typeof r.error).toBe("string");
    expect(r.error.length).toBeGreaterThan(0);
    // the specific guard string, so a refactor cannot silently swap in a lie
    expect(r.error).toBe("No query provided");
  });

  it("2. no-network path returns success:false + error, never a fake empty success", async () => {
    // Kill every network primitive *before* the floor runs. The floor reads the
    // globals at call time, not at module load, so this is a genuine
    // no-internet simulation rather than a mock of our own function.
    const http = requireCjs("node:http");
    const https = requireCjs("node:https");

    const realFetch = globalThis.fetch;
    const realHttpGet = http.get;
    const realHttpReq = http.request;
    const realHttpsGet = https.get;
    const realHttpsReq = https.request;

    const throwUnreachable = () => {
      const e = new Error("ENETUNREACH");
      e.code = "ENETUNREACH";
      throw e;
    };

    globalThis.fetch = async () => {
      throw new Error("ENETUNREACH");
    };
    http.get = throwUnreachable;
    http.request = throwUnreachable;
    https.get = throwUnreachable;
    https.request = throwUnreachable;

    let r;
    try {
      r = await tieredSearch("electron ipcMain", 5, null, { webSearchKeys: [] });
    } finally {
      globalThis.fetch = realFetch;
      http.get = realHttpGet;
      http.request = realHttpReq;
      https.get = realHttpsGet;
      https.request = realHttpsReq;
    }

    // The defect we are guarding against: { success: true, results: [] }.
    expect(r.success).toBe(false);
    expect(typeof r.error).toBe("string");
    expect(r.error.length).toBeGreaterThan(0);
    expect(r.results || []).toHaveLength(0);
    expect(r.tier).toBe("none");
  }, 60000);

  it("3. envelope is self-consistent — success:true must carry evidence", async () => {
    const r = await tieredSearch("", 5, null, { webSearchKeys: [] });
    const isUnearnedSuccess = r.success === true && (r.results || []).length === 0 && !r.message;
    expect(isUnearnedSuccess).toBe(false);
  });
});
