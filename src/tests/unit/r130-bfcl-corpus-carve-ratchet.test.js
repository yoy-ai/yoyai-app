// r130 â€” u303 guard: BFCL corpus carve-back ratchet
// Proves bfcl-v4-cases.js still holds the verbatim BFCL_TESTS zone (sha256[:16]
// 1a830152b444ccfa @ origin c395b22e1 L53-571, 519 lines) and the host harness
// has no residual inline corpus. Carve sha + line ratchet: host â‰¤ 640.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const sha = (t) => crypto.createHash("sha256").update(t, "utf8").digest("hex").slice(0, 16);

const ROOT = path.resolve(__dirname, "../../..");
const HOST = path.join(ROOT, "src/tests/e2e/bfcl-v4-harness.test.js");
const PART = path.join(ROOT, "src/tests/e2e/bfcl-v4-cases.js");

describe("u303 bfcl carve ratchet", () => {
  it("part file exists and is the verbatim corpus (sha 1a830152b444ccfa)", () => {
    expect(fs.existsSync(PART)).toBe(true);
    const part = fs.readFileSync(PART, "utf8");
    const lines = part.split("\n");
    const pStart = lines.findIndex((l) => l.startsWith("const BFCL_TESTS = {"));
    expect(pStart).toBeGreaterThan(-1);
    let pEnd = -1;
    for (let i = pStart + 1; i < lines.length; i++)
      if (lines[i] === "};") {
        pEnd = i;
        break;
      }
    const zone = lines.slice(pStart, pEnd + 1).join("\n") + "\n";
    expect(sha(zone)).toBe("1a830152b444ccfa");
    expect(pEnd - pStart + 1).toBe(519);
  });

  it("host requires the part and carries no inline corpus", () => {
    const host = fs.readFileSync(HOST, "utf8");
    expect(host.includes('require("./bfcl-v4-cases")')).toBe(true);
    expect(host.includes("const BFCL_TESTS = {")).toBe(false);
  });

  it("host ratchet: â‰¤ 640 lines (post-carve 628)", () => {
    const n = fs.readFileSync(HOST, "utf8").split("\n").length;
    expect(n).toBeLessThanOrEqual(640);
  });

  it("part exports load with all 6 categories", () => {
    const { BFCL_TESTS } = require(PART);
    expect(Object.keys(BFCL_TESTS).sort()).toEqual([
      "edge_cases",
      "multi_turn_base",
      "multi_turn_composite",
      "single_turn_multiple",
      "single_turn_parallel",
      "single_turn_simple",
    ]);
  });
});
