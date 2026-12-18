/**
 * PR#4290 doctrine follow-up pin (2026-11-22) — OAuth callback server single owner.
 *
 * ROOT CAUSE (one sentence): the IPC layer ran its own second fixed-port
 * (8897/8877) callback server with a 20x-retry EADDRINUSE fallback machine that
 * duplicated the connect flow's server and was the sole source of 1,927
 * EADDRINUSE errors — it was deleted so the sole owner is
 * src/integrations/oauth.js _startLocalCallbackServer(), which listens on an
 * ephemeral port (listen(0)) making EADDRINUSE impossible by construction.
 *
 * Red on parent 5b739b857 (handlers still contain the createServer callback
 * server + fixed-port EADDRINUSE fallback machinery), green on main after
 * f39b749b5 (#4290).
 *
 * Scope note: the rationale comment legitimately names the deleted
 * machinery ("EADDRINUSE", "HQ_CONFIG.ports.oauth") — so every negative pin
 * below targets CODE constructs (calls, config reads, error-code branches),
 * and the createServer pin is scoped to skip comment lines.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const HANDLERS = path.join(ROOT, "src/ipc/integration-oauth-handlers.js");
const OAUTH = path.join(ROOT, "src/integrations/oauth.js");

const handlersSrc = fs.readFileSync(HANDLERS, "utf8");
const oauthSrc = fs.readFileSync(OAUTH, "utf8");

// Strip // comments so rationale text about the deleted machinery cannot
// trip machinery pins (comment lines are prose, not behaviour).
const codeOnly = handlersSrc
  .split("\n")
  .filter((l) => !l.trimStart().startsWith("//"))
  .join("\n");

describe("OAuth callback server — single owner (PR#4290 doctrine pin)", () => {
  it("ipc handlers no longer create their own HTTP server", () => {
    expect(codeOnly).not.toMatch(/createServer\s*\(/);
  });

  it("ipc handlers no longer read the fixed oauth port config", () => {
    expect(codeOnly).not.toMatch(/ports\?\.oauth|ports\.oauth/);
  });

  it("ipc handlers no longer branch on the EADDRINUSE error code", () => {
    expect(codeOnly).not.toMatch(/err\.code\s*[!=]==?\s*["'`]EADDRINUSE/);
  });

  it("fixed-port server is stubbed to null with the single-owner rationale comment", () => {
    expect(handlersSrc).toMatch(/Single owner: OAuth callback server/);
    expect(handlersSrc).toMatch(/_createOAuthCallbackServer\(\)\s*\{\s*return null;/);
  });

  it("sole owner integrations/oauth.js starts the callback server on an ephemeral port", () => {
    expect(oauthSrc).toMatch(/_startLocalCallbackServer/);
    expect(oauthSrc).toMatch(/listen\(0\s*,/);
  });
});
