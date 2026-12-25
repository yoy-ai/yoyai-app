// [known-access 2026-12-22] Regression: credential-vault.listCredentials() had
// ZERO production callers → the user handed over passwords, the vault stored
// them, and the model still asked for them again every session.
// partKnownAccess() now injects LABELS ONLY (site + account + type).
const fs = require("fs");
const path = require("path");

const PP = path.join(__dirname, "..", "..", "chatroom", "personality-prompt.js");
const VAULT = path.join(__dirname, "..", "..", "runtime", "credential-vault.js");

function freshBuilderWithFakeVault(fakeExports) {
  delete require.cache[require.resolve(PP)];
  require.cache[require.resolve(VAULT)] = {
    id: require.resolve(VAULT),
    filename: VAULT,
    loaded: true,
    exports: fakeExports,
  };
  return require(PP).buildPersonalityPrompt;
}

function cleanup() {
  delete require.cache[require.resolve(PP)];
  delete require.cache[require.resolve(VAULT)];
}

describe("KNOWN ACCESS credential awareness (2026-12-22)", () => {
  afterEach(() => cleanup());

  it("source: buildPersonalityPrompt calls partKnownAccess", () => {
    const src = fs.readFileSync(PP, "utf8");
    expect(src).toContain("prompt = partKnownAccess(prompt);");
    expect(src).toContain("function partKnownAccess");
  });

  it("injects site + account labels and the do-not-re-ask rule", () => {
    const build = freshBuilderWithFakeVault({
      listCredentials: () => [
        {
          site: "vodafone.com.au",
          account: "user@example.com",
          secretType: "password",
          hasSecret: true,
          secret: "TOP-SECRET-VALUE",
        },
      ],
    });
    const out = build({ aiName: "YOY" });
    expect(out).toContain("vodafone.com.au");
    expect(out).toContain("user@example.com");
    expect(out).toContain("KNOWN ACCESS");
    expect(out.toLowerCase()).toContain("do not ask");
  });

  it("NEVER leaks the secret value into the prompt", () => {
    const build = freshBuilderWithFakeVault({
      listCredentials: () => [
        {
          site: "example.com",
          account: "u@example.com",
          secretType: "password",
          hasSecret: true,
          secret: "TOP-SECRET-VALUE",
        },
      ],
    });
    const out = build({ aiName: "YOY" });
    expect(out).not.toContain("TOP-SECRET-VALUE");
  });

  it("skips rows without a stored secret", () => {
    const build = freshBuilderWithFakeVault({
      listCredentials: () => [
        { site: "nokey.example.com", account: "x@y.z", secretType: "password", hasSecret: false },
      ],
    });
    const out = build({ aiName: "YOY" });
    expect(out).not.toContain("nokey.example.com");
  });

  it("fail-open: a throwing vault never breaks the prompt", () => {
    const build = freshBuilderWithFakeVault({
      listCredentials: () => {
        throw new Error("boom");
      },
    });
    const out = build({ aiName: "YOY" });
    expect(typeof out).toBe("string");
    expect(out).toContain("You are YOY");
  });
});
