"use strict";
/**
 * w230 — `stamp:chat` must not be able to create a pack it cannot build.
 * Mission m-chatlink-rnd-20261024, PLAN unit D9b (W230), 2026-10-27.
 *
 * THE DEFECT THIS PINS (measured, not imagined)
 *   Until W230 `stamp-assets.js` had ZERO preconditions. W229 made
 *   "recovery pack buildable <=> all 4 upload files certified" a deploy-gate
 *   invariant (C11), but C11 runs at GATE time; the command that CREATES the
 *   unbuildable state is `stamp:chat`. On a tree whose buildid.txt was missing,
 *   the pre-W230 stamper happily wrote a fresh buildid.txt, printed
 *   "✓ post-write verification", and exited 0 — while `recovery-pack build`
 *   would refuse from that moment on, because a pack whose hashes lie is worse
 *   than no pack. The operator is left holding a green log line.
 *
 * WHAT IS ASSERTED, AND WHY EACH ASSERTION CAN FAIL
 *   1. THE THEOREM: on a CERTIFIED tree the stamper is a no-op. The id is
 *      content-addressed, so preflight.buildId === stamp.expectedId and all six
 *      references already agree. Stated as an IMPLICATION so a legitimately
 *      drifted working tree cannot make it a false red (the W229 test-1 lesson).
 *   2. REFUSAL WRITES NOTHING: DRIFT / MISSING / UNVERIFIABLE / STAMP_MISMATCH
 *      all exit 3 and leave every byte of the tree identical — asserted by
 *      before/after sha256 of the whole sandbox, not by reading a log line.
 *   3. THE FLAG CANNOT LIE: --allow-uncertified rescues only the two verdicts a
 *      re-emit can repair (DRIFT / STAMP_MISMATCH) and then exits 4, never 0, so
 *      "I overrode it" can never look like "it is certified". MISSING and
 *      UNVERIFIABLE stay hard stops even with the flag.
 *   4. --check IS NOT GATED: the one tool that names the drifted field still
 *      runs on a tree that already drifted (exit 1, never 3).
 *   5. TEETH: the tracked pre-fix fixture (fixtures/chatlink/W230/
 *      stamp-assets.js.BEFORE, taken from git HEAD before this change) DOES
 *      write buildid.txt on the same MISSING sandbox and exits 0. So the new
 *      refusal is doing work that the old code provably did not do — not a
 *      decoration that would pass either way.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const RIG = path.join(ROOT, "scripts", "chat-link-rig");
const STAMP = path.join(RIG, "stamp-assets.js");
const PREFLIGHT = path.join(RIG, "recovery-preflight.js");
const WEB = path.join(ROOT, "deploy", "chat-web");
const { resolveEvidenceFixture } = require("../fixtures/chatlink/evidence-fixture");
// Imported, never restated: the upload set has exactly one definition.
const { RECOVERY_SET } = require(path.join(RIG, "recovery-pack.js"));

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

function stampId(dir) {
  const r = spawnSync(process.execPath, [STAMP, "--check", "--json", "--dir=" + dir], {
    timeout: 120000,
    encoding: "utf8",
  });
  const out = JSON.parse(r.stdout);
  return { id: out.expectedId, exit: r.status, verdict: out.verdict, drift: out.drift };
}

/** A chat-web tree plus a baseline that certifies it exactly. */
function certifiedTree(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w230-" + tag + "-"));
  fs.cpSync(WEB, dir, { recursive: true });
  const { id } = stampId(dir);
  const manifest = {
    schema: "yoy.chat-web.prod-lineage/1",
    generatedBy: "w230 test fixture",
    buildId: id,
    assets: RECOVERY_SET.map((spec) => {
      const buf = fs.readFileSync(path.join(dir, spec.file));
      return { file: spec.file, mode: "bytes", bytes: buf.length, sha256: sha256(buf) };
    }),
  };
  const manifestPath = dir + "-baseline.json";
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return { dir, manifestPath, id };
}

/** sha256 of every file in the sandbox — "nothing was written" as bytes. */
function snapshot(dir) {
  const out = {};
  for (const name of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isFile()) out[name] = sha256(fs.readFileSync(p));
  }
  return out;
}

function runStamp(args) {
  const r = spawnSync(process.execPath, [STAMP, ...args], { timeout: 120000, encoding: "utf8" });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch (e) {
    json = null;
  }
  return { exit: r.status, stdout: r.stdout || "", stderr: r.stderr || "", json };
}

function runPreflight(dir, manifestPath) {
  const r = spawnSync(process.execPath, [PREFLIGHT, "--json", "--dir=" + dir, "--manifest=" + manifestPath], {
    timeout: 120000,
    encoding: "utf8",
  });
  return { exit: r.status, json: JSON.parse(r.stdout) };
}

describe("W230 — stamp:chat refuses to mint a build id for an unbuildable pack", () => {
  test("1. THEOREM: a CERTIFIED tree makes the stamper a no-op (implication, so no false red)", () => {
    const pre = runPreflight(WEB, path.join(RIG, "manifests", "prod-lineage.head.json"));
    if (pre.json.verdict !== "CERTIFIED") {
      // A legitimately drifted working tree proves nothing about this theorem;
      // test 2 proves the positive direction deterministically in a sandbox.
      expect(["MISSING", "DRIFT", "STAMP_MISMATCH", "UNVERIFIABLE"]).toContain(pre.json.verdict);
      return;
    }
    const st = stampId(WEB);
    expect(st.id).toBe(pre.json.buildId);
    expect(st.verdict).toBe("IN_SYNC");
    expect(st.exit).toBe(0);
  });

  test("2. certified sandbox: gate is ACTIVE, verdict CERTIFIED, exit 0, nothing written", () => {
    const t = certifiedTree("ok");
    const before = snapshot(t.dir);
    const r = runStamp(["--json", "--dir=" + t.dir, "--manifest=" + t.manifestPath]);
    expect(r.json.preflight).toBeTruthy();
    expect(r.json.preflight.active).toBe(true);
    expect(r.json.preflight.verdict).toBe("CERTIFIED");
    expect(r.json.packBuildable).toBe(true);
    expect(r.exit).toBe(0);
    expect(snapshot(t.dir)).toEqual(before);
  });

  test("3. DRIFT: exit 3, REFUSED, and every byte of the tree is unchanged", () => {
    const t = certifiedTree("drift");
    fs.appendFileSync(path.join(t.dir, "chat.js"), "\n// w230 drift\n");
    const before = snapshot(t.dir);
    const r = runStamp(["--json", "--dir=" + t.dir, "--manifest=" + t.manifestPath]);
    expect(r.exit).toBe(3);
    expect(r.json.verdict).toBe("REFUSED");
    expect(r.json.preflight.verdict).toBe("DRIFT");
    // It WOULD have written these — proving the refusal is load-bearing.
    expect(r.json.wouldWrite.length).toBeGreaterThan(0);
    expect(snapshot(t.dir)).toEqual(before); // ← the actual claim: zero writes
  });

  test("4. MISSING: exit 3 and buildid.txt is NOT created (the W226 shape)", () => {
    const t = certifiedTree("missing");
    fs.unlinkSync(path.join(t.dir, "buildid.txt"));
    const r = runStamp(["--json", "--dir=" + t.dir, "--manifest=" + t.manifestPath]);
    expect(r.exit).toBe(3);
    expect(r.json.preflight.verdict).toBe("MISSING");
    expect(fs.existsSync(path.join(t.dir, "buildid.txt"))).toBe(false);

    // The flag cannot rescue it: absent upload files are not a baseline problem.
    const r2 = runStamp(["--json", "--dir=" + t.dir, "--manifest=" + t.manifestPath, "--allow-uncertified"]);
    expect(r2.exit).toBe(3);
    expect(fs.existsSync(path.join(t.dir, "buildid.txt"))).toBe(false);
  });

  test("5. UNVERIFIABLE: unreadable baseline is a hard stop even with the flag", () => {
    const t = certifiedTree("unverif");
    const before = snapshot(t.dir);
    const bogus = path.join(os.tmpdir(), "w230-does-not-exist-" + Date.now() + ".json");
    const r = runStamp(["--json", "--dir=" + t.dir, "--manifest=" + bogus, "--allow-uncertified"]);
    expect(r.exit).toBe(3);
    expect(r.json.preflight.verdict).toBe("UNVERIFIABLE");
    expect(snapshot(t.dir)).toEqual(before);
  });

  test("6. STAMP_MISMATCH (bytes certified, stamps stale) is its own verdict and its own remedy", () => {
    const t = certifiedTree("stampmm");
    const newId = "aaaabbbbcc";
    fs.writeFileSync(path.join(t.dir, "buildid.txt"), newId + "\n");
    // Re-certify the BYTES so drift is not the reason we are refused.
    const manifest = JSON.parse(fs.readFileSync(t.manifestPath, "utf8"));
    const buf = fs.readFileSync(path.join(t.dir, "buildid.txt"));
    manifest.assets = manifest.assets.map((a) =>
      a.file === "buildid.txt" ? { ...a, bytes: buf.length, sha256: sha256(buf) } : a,
    );
    fs.writeFileSync(t.manifestPath, JSON.stringify(manifest, null, 2));

    const r = runStamp(["--json", "--dir=" + t.dir, "--manifest=" + t.manifestPath]);
    expect(r.exit).toBe(3);
    expect(r.json.preflight.verdict).toBe("STAMP_MISMATCH");
    expect(String(r.json.remedy)).toMatch(/emit/); // re-emit, never "revert"
  });

  test("7. --allow-uncertified stamps but exits 4, and the pack really is unbuildable after", () => {
    const t = certifiedTree("override");
    fs.appendFileSync(path.join(t.dir, "chat.js"), "\n// w230 intentional change\n");
    const before = snapshot(t.dir);
    const r = runStamp(["--json", "--dir=" + t.dir, "--manifest=" + t.manifestPath, "--allow-uncertified"]);
    expect(r.exit).toBe(4); // never 0 — an override is not a certification
    expect(r.json.packBuildable).toBe(false);
    expect(snapshot(t.dir)).not.toEqual(before); // it DID write, on purpose

    // Independent confirmation: the preflight now refuses to build a pack.
    const after = runPreflight(t.dir, t.manifestPath);
    expect(after.json.buildable).toBe(false);
    expect(after.json.verdict).not.toBe("CERTIFIED");
  });

  test("8. --check is NOT gated: it still names the drift on an already-broken tree", () => {
    const t = certifiedTree("check");
    fs.unlinkSync(path.join(t.dir, "buildid.txt"));
    const r = spawnSync(process.execPath, [STAMP, "--check", "--json", "--dir=" + t.dir], {
      timeout: 120000,
      encoding: "utf8",
    });
    const out = JSON.parse(r.stdout);
    expect(r.status).toBe(1); // drift, NOT 3 (refused) — diagnosis must keep working
    expect(out.verdict).toBe("DRIFT");
    expect(out.drift.map((d) => d.field)).toContain("buildid.txt");
    expect(fs.existsSync(path.join(t.dir, "buildid.txt"))).toBe(false);
  });

  test("9. foreign tree without a baseline: SKIPPED said out loud, never silently CERTIFIED", () => {
    const t = certifiedTree("foreign");
    const r = runStamp(["--json", "--dir=" + t.dir]);
    expect(r.json.preflight.active).toBe(false);
    expect(r.json.preflight.verdict).toBe("SKIPPED");
    expect(r.json.preflight.buildable).toBe(null); // unknown ≠ false, unknown ≠ true
    expect(r.stdout).not.toContain('"verdict": "CERTIFIED"');
  });

  test("10. TEETH: the tracked pre-fix stamper DOES create buildid.txt here and exits 0", () => {
    const t = certifiedTree("teeth");
    fs.unlinkSync(path.join(t.dir, "buildid.txt"));
    const BEFORE = resolveEvidenceFixture("W230", "stamp-assets.js.BEFORE");
    const old = spawnSync(process.execPath, [BEFORE, "--json", "--dir=" + t.dir], {
      timeout: 120000,
      encoding: "utf8",
    });
    // The defect, reproduced: success report + an upload file minted for a tree
    // whose pack cannot be built.
    expect(old.status).toBe(0);
    expect(fs.existsSync(path.join(t.dir, "buildid.txt"))).toBe(true);
    expect(JSON.parse(old.stdout).verdict).toBe("STAMPED");

    // And the shipped stamper on the same shape of tree refuses.
    const t2 = certifiedTree("teeth2");
    fs.unlinkSync(path.join(t2.dir, "buildid.txt"));
    const now = runStamp(["--json", "--dir=" + t2.dir, "--manifest=" + t2.manifestPath]);
    expect(now.exit).toBe(3);
    expect(fs.existsSync(path.join(t2.dir, "buildid.txt"))).toBe(false);
  });
});
