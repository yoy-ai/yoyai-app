/**
 * W234 / P9-3 D9c â€” "must stamp" and "baseline freshness" become invariants.
 * ---------------------------------------------------------------------------
 * TWO DEFECTS MEASURED 2026-10-27, both reproduced here before being fixed:
 *
 *  A. `deploy.js --no-stamp` only produced mark('P9', 'asset stamp', 'WARN', ...)
 *     and `blocked` is computed from FAIL||ERROR â€” so the step that makes a new
 *     build visible to a phone with a 4h asset TTL was OPTIONAL. A warning that
 *     cannot block is a comment.
 *  B. The certified baseline describes TEN assets; recovery-preflight (behind
 *     C11) compares exactly FOUR. A re-stamp after an emit therefore made the
 *     baseline older than the tree with nothing in the gate saying so â€” the only
 *     detector was the w227 #30 unit test.
 *
 * This suite pins BOTH the metric and the CAUSE, and every invariant gets a
 * TEETH fixture that feeds the pre-fix shape through the same code so the test
 * cannot pass for the wrong reason.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const RIG = path.join(ROOT, "scripts", "chat-link-rig");
const bf = require(path.join(RIG, "baseline-freshness.js"));
const { stripStamps } = require(path.join(RIG, "prod-lineage-guard.js"));
const { RECOVERY_SET } = require(path.join(RIG, "recovery-pack.js"));

const sha256 = (buf) => require("crypto").createHash("sha256").update(buf).digest("hex");

/**
 * Return the body of the block that starts at `needle`, found by counting braces.
 * Nesting-safe on purpose: the W233/W234 failure mode was an assertion that
 * sliced on the first '} else {' and therefore measured the wrong half of the
 * code. Braces inside strings/'//' comments are ignored well enough for this
 * file, and a mismatch returns null rather than a plausible-looking half-block.
 */
function extractBranch(src, needle) {
  const start = src.indexOf(needle);
  if (start < 0) return null;
  const open = src.indexOf("{", start);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  return null;
}

/** Minimal manifest entry the classifier can reason about. */
function asset(file, text, opts) {
  const o = opts || {};
  return {
    file,
    mode: o.mode || "bytes",
    sha256: sha256(Buffer.from(text, "utf8")),
    ...(o.unstamped !== undefined ? { sha256Unstamped: o.unstamped } : {}),
  };
}

describe("W234 D9c â€” must-stamp is an invariant, not a warning", () => {
  const deploySrc = [
    fs.readFileSync(path.join(RIG, "deploy.js"), "utf8"),
    fs.readFileSync(path.join(RIG, "deploy-preflight.js"), "utf8"),
  ].join("\n"); // u255/R157: preflight() lifted to part file
  const gateSrc = fs.readFileSync(path.join(RIG, "deploy-gate.js"), "utf8");

  it("1. a bare --no-stamp FAILS (a WARN can never block: blocked = FAIL||ERROR)", () => {
    // W233 LESSON, re-learned here the hard way: slicing on the first '} else {'
    // cut the branch at the INNER if (ALLOW_STALE_STAMP) and silently dropped the
    // FAIL arm, so this assertion went red against correct code. A test that
    // measures text shape breaks on its own source; extract the branch by brace
    // matching so nesting cannot fool it.
    const branchBody = extractBranch(deploySrc, "if (has('--no-stamp')) {");
    expect(branchBody).not.toBe(null);
    // exactly one FAIL and one WARN arm inside this branch â€” no third outcome
    const p9 = branchBody.match(/mark\('P9', 'asset stamp', '(PASS|WARN|FAIL|ERROR)'/g) || [];
    expect(p9).toHaveLength(2);
    expect(p9.join(" ")).toContain("'FAIL'");
    expect(p9.join(" ")).toContain("'WARN'");
    // the FAIL arm is the default (unacknowledged) path: it must come with the
    // guard for the acknowledged one, and the acknowledged one must be gated.
    expect(branchBody).toContain("ALLOW_STALE_STAMP");
    expect(branchBody.indexOf("ALLOW_STALE_STAMP")).toBeLessThan(branchBody.indexOf("'FAIL'"));
    // the pre-fix shape (WARN as the ONLY outcome) must be GONE
    expect(p9.join(" ")).not.toBe("mark('P9', 'asset stamp', 'WARN'");
  });

  it("2. TEETH â€” the pre-fix deploy.js shape really would not block", () => {
    // reproduce the old branch the way the file had it
    const marks = [];
    const mark = (id, name, status) => marks.push({ id, status });
    const has = (f) => f === "--no-stamp";
    if (has("--no-stamp")) mark("P9", "asset stamp", "WARN", "skipped");
    const blocked = marks.some((m) => m.status === "FAIL" || m.status === "ERROR");
    expect(blocked).toBe(false); // this is the hole, stated as an executable fact
  });

  it("3. --allow-stale-stamp exists, is defined before use, and stays loud", () => {
    const defIdx = deploySrc.indexOf("const ALLOW_STALE_STAMP");
    const useIdx = deploySrc.indexOf("if (ALLOW_STALE_STAMP)");
    expect(defIdx).toBeGreaterThan(-1);
    expect(useIdx).toBeGreaterThan(defIdx);
    expect(deploySrc).toContain("--allow-stale-stamp");
    // an acknowledged skip must still be visible in the report
    expect(deploySrc).toMatch(/SKIPPED ON PURPOSE/);
  });

  it("4. C12 is registered in the gate and runs on the LOCAL tree (offline)", () => {
    expect(gateSrc).toContain("const id = 'C12'");
    expect(gateSrc).toContain("baselineFreshness.classify");
    // C12 must sit before the offline early-return, else it never runs offline
    const c12 = gateSrc.indexOf("const id = 'C12'");
    const offlineReturn = gateSrc.indexOf("if (OFFLINE) {");
    expect(c12).toBeGreaterThan(-1);
    expect(offlineReturn).toBeGreaterThan(c12);
  });
});

describe("W234 D9c â€” baseline-freshness: the cause, not just the count", () => {
  // a text asset carrying a stamp, emitted at build id 1111aaaa22
  const STAMPED = "const _BUILD_ID = '1111aaaa22'; // <<STAMP:BUILD_ID>>\nconst real = 1;\n";

  it('5. a re-stamp after emit is STALE_MANIFEST, not "the code changed"', () => {
    const emitted = asset("sw.js", STAMPED, { unstamped: sha256(Buffer.from(stripStamps(STAMPED), "utf8")) });
    const restamped = STAMPED.replace("1111aaaa22", "9999bbbb88");
    const res = bf.classify({ assets: [emitted] }, { "sw.js": Buffer.from(restamped) }, { inPack: [], stripStamps });
    expect(res.outside).toHaveLength(1);
    expect(res.outside[0].kind).toBe(bf.STALE);
    expect(res.counts.material).toBe(0);
  });

  it("6. a real edit at the same size is MATERIAL_DRIFT â€” the opposite remedy", () => {
    const emitted = asset("sw.js", STAMPED, { unstamped: sha256(Buffer.from(stripStamps(STAMPED), "utf8")) });
    const edited = STAMPED.replace("const real = 1;", "const real = 2;"); // same length
    const res = bf.classify({ assets: [emitted] }, { "sw.js": Buffer.from(edited) }, { inPack: [], stripStamps });
    expect(res.outside[0].kind).toBe(bf.MATERIAL);
    expect(res.counts.stale).toBe(0);
  });

  it("7. TEETH â€” without sha256Unstamped a re-stamp cannot be told from an edit, and we refuse to guess", () => {
    const emitted = asset("icon-192.png", "binary-blob"); // no unstamped fingerprint
    const res = bf.classify(
      { assets: [emitted] },
      { "icon-192.png": Buffer.from("binary-blob2") },
      { inPack: [], stripStamps },
    );
    expect(res.outside[0].kind).toBe(bf.UNSTAMPABLE);
    // the remedy line must NOT tell anyone to revert a possible re-stamp
    expect(res.outside[0].why).toContain("re-emit");
  });

  it("8. drift inside the 4-file pack set is routed to C11 (INFO), not double-reported", () => {
    const emitted = asset("buildid.txt", "1111aaaa22", {
      unstamped: sha256(Buffer.from(stripStamps("1111aaaa22", { pureStamp: true }), "utf8")),
    });
    const res = bf.classify(
      { assets: [emitted] },
      { "buildid.txt": Buffer.from("9999bbbb88") },
      { inPack: ["chat.js", "index.html", "sw.js", "buildid.txt"], stripStamps },
    );
    expect(res.inPack).toHaveLength(1);
    expect(res.outside).toHaveLength(0);
    expect(res.verdict).toBe("PACK_SET_ONLY");
  });

  it("9. C12 covers assets C11 structurally cannot see", () => {
    const packFiles = RECOVERY_SET.map((s) => s.file);
    expect(packFiles.sort()).toEqual(["buildid.txt", "chat.js", "index.html", "sw.js"]);
    const emitted = asset("strings.js", "STRINGS", { unstamped: sha256(Buffer.from("STRINGS")) });
    const res = bf.classify(
      { assets: [emitted] },
      { "strings.js": Buffer.from("STRINGS v2") },
      { inPack: packFiles, stripStamps },
    );
    // strings.js is NOT in the pack set, so this is C12's own red
    expect(packFiles).not.toContain("strings.js");
    expect(res.outside.map((r) => r.file)).toEqual(["strings.js"]);
    expect(res.verdict).toBe("BASELINE_DRIFTED");
  });

  it("10. an absent file is C11 (MISSING), not a freshness verdict", () => {
    const emitted = asset("chat.js", "x");
    const res = bf.classify({ assets: [emitted] }, {}, { inPack: ["chat.js"], stripStamps });
    expect(res.compared).toBe(0);
    expect(res.inPack).toHaveLength(0);
    expect(res.verdict).toBe("CURRENT");
  });

  it("11. presence-mode assets are not byte-compared (Pages may rewrite the document)", () => {
    const emitted = { file: "checkout/success/index.html", mode: "presence", sha256: "deadbeef" };
    const res = bf.classify(
      { assets: [emitted] },
      { "checkout/success/index.html": Buffer.from("anything") },
      { inPack: [], stripStamps },
    );
    expect(res.compared).toBe(0);
    expect(res.outside).toHaveLength(0);
  });
});
