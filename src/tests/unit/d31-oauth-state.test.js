/**
 * D31 — Integrations & MCP: OAuth `state` verification (CSRF / code-injection).
 *
 * Bug class this guards against (D31-F001, P2):
 *   src/integrations/oauth.js `connectService()` generates a per-session `state`
 *   (`_generateState`) and sends it to the provider, and the ephemeral loopback
 *   callback server hands `{ code, state }` back — but the caller NEVER compares
 *   the returned `state` against the one it generated. RFC 6749 §10.12 requires
 *   the client to verify `state` to prevent CSRF / authorization-code injection.
 *   Concrete impact: any local process (or a browser page that port-scans the
 *   loopback) that GETs
 *       http://127.0.0.1:<port>/callback?code=<ATTACKER_CODE>
 *   makes YOY exchange the ATTACKER's authorization code and store it as the
 *   user's connection — an account-linking attack. Card acceptance "OAuth 失敗可
 *   復原 / 連接狀態可解釋" is violated because a forged callback is accepted.
 *
 * The fixed global callback server (src/ipc/integration-oauth-handlers.js) has the
 * identical gap: `parseServiceFromState()` only *decodes* the service prefix, it
 * does not *validate* the state.
 *
 * Harness: drives the REAL connectService flow in a child Node process
 * (d31-oauth-flow.child.cjs) so we can stub `require("electron")` and the token
 * exchange, then deliver a callback carrying a chosen `state` to the real
 * ephemeral loopback server. This is the only reliable seam — Vitest's module
 * runner externalises `electron`, so `vi.mock` cannot intercept the CJS require
 * from oauth.js.
 *
 * Fail-first: the forged / never-issued-state cases are RED before the fix
 * (result.success === true and the attacker code IS exchanged).
 */

import { describe, it, expect, beforeAll } from "vitest";
import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";
import { fileURLToPath } from "url";

const _dir = path.dirname(fileURLToPath(import.meta.url));
const CHILD = path.join(_dir, "d31-oauth-flow.child.cjs");
const FROM_URL = "__FROM_URL__"; // sentinel: deliver the state the flow generated

let tmpDir;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-d31-"));
  const creds = path.join(tmpDir, "system", "integrations", "oauth", "credentials");
  fs.mkdirSync(creds, { recursive: true });
  fs.writeFileSync(
    path.join(creds, "google.json"),
    JSON.stringify({ clientId: "test-client", clientSecret: "test-secret" }),
  );
});

function runChild(state) {
  const out = execFileSync(process.execPath, [CHILD, state], {
    encoding: "utf8",
    timeout: 30000,
    env: { ...process.env, YOY_DATA_DIR: tmpDir, YOY_DATA_ROOT: tmpDir },
  });
  const last = out.trim().split("\n").filter(Boolean).pop();
  return JSON.parse(last);
}

describe("D31-F001 — OAuth state verification", () => {
  it("REJECTS a forged state (attacker-supplied code must not be exchanged)", () => {
    const r = runChild("Zm9yZ2Vk.rubbish");
    expect(r.stage).toBe("done");
    // Pre-fix result.success === true → RED.
    expect(r.result.success).toBe(false);
    expect(String(r.result.error || "")).toMatch(/state/i);
    // The attacker's code must never have been exchanged.
    expect(r.fetchCalls).toBe(0);
  });

  it("ACCEPTS the state it generated (legit flow still works)", () => {
    const r = runChild(FROM_URL);
    expect(r.stage).toBe("done");
    expect(r.generateStateMatchesUrl).toBe(true);
    expect(r.result.success).toBe(true);
    expect(r.fetchCalls).toBe(1);
  });

  it("REJECTS a state that was never issued this session", () => {
    const r = runChild("bm90LWlzc3VlZA.never");
    expect(r.stage).toBe("done");
    expect(r.result.success).toBe(false);
    expect(r.fetchCalls).toBe(0);
  });

  it("exposes a consuming state-verifier contract", () => {
    const r = runChild("Zm9yZ2Vk.rubbish");
    // Pre-fix typeof === "undefined" → RED.
    expect(r.verifyStateType).toBe("function");
  });
});
