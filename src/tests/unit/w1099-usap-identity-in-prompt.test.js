// [usap-wire 2026-12-22] Regression: IdentityCore.formatForUSAP() must be wired
// into buildPersonalityPrompt. Root cause: formatForUSAP() existed since
// v1.5.155 with ZERO callers → the model never learned who the user is
// (owner name, timezone, businesses, key people).
const fs = require("fs");
const os = require("os");
const path = require("path");

const PP = path.join(__dirname, "..", "..", "chatroom", "personality-prompt.js");

function freshBuilder() {
  delete require.cache[require.resolve(PP)];
  return require(PP).buildPersonalityPrompt;
}

function withDataDir(dir, fn) {
  const prev = process.env.YOY_DATA_DIR;
  process.env.YOY_DATA_DIR = dir;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.YOY_DATA_DIR;
    else process.env.YOY_DATA_DIR = prev;
  }
}

describe("USAP identity wiring (2026-12-22)", () => {
  it("source: buildPersonalityPrompt calls partUserSituation", () => {
    const src = fs.readFileSync(PP, "utf8");
    expect(src).toContain("prompt = partUserSituation(prompt);");
    expect(src).toContain("function partUserSituation");
  });

  it("injects owner name + timezone from identity core.json", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-usap-"));
    const dir = path.join(tmp, "profile", "memories", "identity");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "core.json"),
      JSON.stringify({
        owner: { name: "Andy Tse", preferredAddress: "Boss", timezone: "Asia/Tokyo" },
      }),
    );
    const out = withDataDir(tmp, () => freshBuilder()({ aiName: "YOY", userName: "Andy" }));
    expect(out).toContain("Andy Tse");
    expect(out).toContain("Asia/Tokyo");
  });

  it("fail-open: unreadable identity dir never breaks the prompt", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-usap-bad-"));
    // make 'profile' a FILE so mkdir of profile/memories/identity throws ENOTDIR
    fs.writeFileSync(path.join(tmp, "profile"), "not-a-dir");
    const out = withDataDir(tmp, () => freshBuilder()({ aiName: "YOY" }));
    expect(typeof out).toBe("string");
    expect(out).toContain("You are YOY");
  });

  it("does not leak raw identity JSON into the prompt", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-usap-noleak-"));
    const dir = path.join(tmp, "profile", "memories", "identity");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "core.json"),
      JSON.stringify({ owner: { name: "Andy Tse", timezone: "Asia/Tokyo" } }),
    );
    const out = withDataDir(tmp, () => freshBuilder()({ aiName: "YOY" }));
    expect(out).not.toContain('"schemaVersion"');
  });
});
