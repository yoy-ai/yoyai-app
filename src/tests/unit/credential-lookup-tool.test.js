"use strict";
/**
 * credential_lookup — USAP gap #1
 *
 * Contract:
 *   1. registered in TOOLS_TIER1 (def + name table) so the model can call it
 *   2. not-in-vault → tells the model to ask the user ONCE (then it gets stored)
 *   3. found → returns the secret AND the "do not print it back" warning
 */
const path = require("path");

const DEFS = path.join(__dirname, "../../runtime/sdk/tool-defs-core.js");
const TIER = path.join(__dirname, "../../runtime/sdk/tools/tool-tables-tier.js");
const VAULT = path.join(__dirname, "../../runtime/credential-vault.js");

describe("credential_lookup tool (USAP gap #1)", () => {
  it("is registered in TOOLS_TIER1 with a callable execute", () => {
    const { TOOLS_TIER1 } = require(TIER);
    expect(TOOLS_TIER1.credential_lookup).toBeTruthy();
    expect(typeof TOOLS_TIER1.credential_lookup.execute).toBe("function");
  });

  it("asks the user once when the site is not in the vault", async () => {
    const { credentialLookup } = require(DEFS);
    const out = await credentialLookup.execute({ site: "zzz-not-in-vault-example.invalid" });
    expect(String(out)).toContain("No saved credential");
    expect(String(out)).toContain("Ask the user for this login once");
  });

  it("returns the stored secret together with the do-not-print warning", async () => {
    const { credentialLookup } = require(DEFS);
    const vault = require(VAULT);
    const orig = vault.lookupCredential;
    vault.lookupCredential = () => ({
      ok: true,
      site: "github.com",
      account: "me@example.com",
      secret: "s3cr3t-token",
      secretType: "password",
      url: "https://github.com",
    });
    try {
      const out = String(await credentialLookup.execute({ site: "github.com" }));
      expect(out).toContain("s3cr3t-token");
      expect(out).toContain("me@example.com");
      expect(out).toContain("Do NOT print the secret");
    } finally {
      vault.lookupCredential = orig;
    }
  });
});
