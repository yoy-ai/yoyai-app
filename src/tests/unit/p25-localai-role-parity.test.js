/**
 * [2026-11-19 Alex, PR #1b] Local AI role parity + bridge-entry ownership.
 *
 * C1 — localAI.role must govern every local entry, not just the custom
 *      endpoint. Before: an ollama bridge entry sitting at apiKeys[0] won every
 *      turn even with role:"fallback" ("cloud first, local backup"), and the
 *      task1 sort actively promoted it (May-9284 parity review, design Part C).
 * C2 — the API tab must not delete the Advanced tab's bridge entry while its
 *      toggle stays ON (two owners of one entry, zero reconciliation).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const providers = require("../../runtime/sdk/providers.js");

const OLLAMA = { provider: "ollama", model: "qwen2.5:3b", key: "local", local: true };
const DS = { provider: "deepseek", model: "deepseek-chat", key: "d1" };
const GLM = { provider: "zai", model: "glm-5.2", key: "z1" };

describe("C1 — localAI.role orders every local entry (orderApiKeys)", () => {
  it("role=fallback moves the ollama bridge entry to the TAIL (cloud first)", () => {
    const out = providers.__orderApiKeysForTest([OLLAMA, DS, GLM], {
      advanced: { localAI: { role: "fallback" } },
    });
    if (out[out.length - 1].provider !== "ollama")
      throw new Error("ollama must be last, got: " + out.map((k) => k.provider).join(","));
    if (out[0].provider !== "deepseek" && out[0].provider !== "zai") throw new Error("cloud must lead");
  });

  it("role=primary moves the ollama bridge entry to the FRONT even when appended last", () => {
    const out = providers.__orderApiKeysForTest([DS, GLM, OLLAMA], {
      advanced: { localAI: { role: "primary" } },
    });
    if (out[0].provider !== "ollama") throw new Error("ollama must lead, got: " + out.map((k) => k.provider).join(","));
  });

  it("absent role preserves the caller's ordering (no accidental reorder)", () => {
    const out = providers.__orderApiKeysForTest([DS, OLLAMA, GLM], { advanced: {} });
    if (out.map((k) => k.provider).join(",") !== "deepseek,ollama,zai")
      throw new Error("order changed without a role: " + out.map((k) => k.provider).join(","));
  });
});

describe("C2 — API tab cannot delete the Advanced tab's bridge entry", () => {
  it("deleteApiKey guards provider==='ollama' before the splice (source pin)", () => {
    const src = readFileSync(join(__dirname, "../../renderer/js/api-keys-mgmt.js"), "utf8");
    const fn = src.slice(src.indexOf("async function deleteApiKey"));
    const body = fn.slice(0, fn.indexOf("\n}"));
    if (!/provider === "ollama"/.test(body))
      throw new Error("guard missing: deleteApiKey must check provider==='ollama' before splicing");
    if (body.indexOf('provider === "ollama"') > body.indexOf("splice"))
      throw new Error("guard must run BEFORE the splice");
  });
});
