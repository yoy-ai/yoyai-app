/**
 * Microsoft provider slug mapping in SupabaseClient.createOAuthFlow
 * ================================================================
 * Supabase's auth server registers the Microsoft sign-in provider under the
 * slug "azure". Passing provider=microsoft returns 400
 * "Provider microsoft could not be found" (live-verified 2026-11-13 against
 * project yinasmcktrvvwlehbhzv.supabase.co). UI/IPC keep the id "microsoft";
 * only the wire param maps. The other three providers are pass-through.
 */
import { describe, it, expect } from "vitest";

const { SupabaseClient } = require("../../account/supabase-client.js");

const BASE = "https://example.supabase.co";

function makeClient() {
  return new SupabaseClient(BASE, "anon-key");
}

describe("microsoft→azure provider slug mapping", () => {
  it("maps microsoft to the azure slug on the wire", () => {
    const c = makeClient();
    const { url } = c.createOAuthFlow("microsoft", "http://127.0.0.1:9/callback");
    const u = new URL(url);
    expect(u.pathname).toBe("/auth/v1/authorize");
    expect(u.searchParams.get("provider")).toBe("azure");
  });

  it("keeps every other provider id pass-through (google/apple/facebook)", () => {
    const c = makeClient();
    for (const p of ["google", "apple", "facebook"]) {
      const { url } = c.createOAuthFlow(p, "http://127.0.0.1:9/callback");
      expect(new URL(url).searchParams.get("provider")).toBe(p);
    }
  });

  it("still builds a valid PKCE flow alongside the mapping", () => {
    const c = makeClient();
    const { url, verifier } = c.createOAuthFlow("microsoft", "http://127.0.0.1:9/callback");
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(verifier.length).toBeLessThanOrEqual(128);
    const u = new URL(url);
    expect(u.searchParams.get("code_challenge_method")).toBe("s256");
    expect(u.searchParams.get("flow_type")).toBe("pkce");
    expect(u.searchParams.get("redirect_to")).toBe("http://127.0.0.1:9/callback");
  });
});
