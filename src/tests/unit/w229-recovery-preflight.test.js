/**
 * w229-recovery-preflight.test.js
 * W229 / mission m-chatlink-rnd-20261024 / P9-3 D9
 *
 * THE UNIT THIS PINS
 * ------------------
 * D9 = wire the certified 4-file recovery set into the deploy gate as a
 * PRECONDITION, so that this equivalence becomes a CI-level invariant:
 *
 *     recovery-pack build succeeds  <=>  all four upload files are certified
 *
 * Before W229 that equivalence was held together by a human remembering to run
 * the builder. W226 is the standing proof of how much that is worth.
 *
 * HOW THIS TEST REFUSES TO BE DECORATION
 * --------------------------------------
 *  1. It never hardcodes the repo's current verdict. If the artifact tree is
 *     later re-stamped, a test asserting `CERTIFIED` would go red for a
 *     legitimate change and teach everyone to ignore it. Instead the REAL tree
 *     is driven through BOTH the preflight and `recovery-pack.buildPlan` and the
 *     test asserts they AGREE, in both directions (test 1).
 *  2. Every non-CERTIFIED state is produced by MUTATING REAL BYTES in a temp
 *     tree, not by stubbing a middle layer. If a future refactor makes the
 *     preflight skip the bytes, these tests go red.
 *  3. Two of the cases are specifically "a bytes-only implementation would pass
 *     this and be wrong":
 *       - stamps disagree while every byte is certified  -> STAMP_MISMATCH
 *       - stamp agrees with itself but bytes are the old ones (W226 shape)
 *                                                        -> DRIFT, not CERTIFIED
 *     Both would be reported CERTIFIED by a check that only compares bytes, or
 *     only compares build ids.
 *  4. `buildable` must follow the verdict exactly. A "green" preflight that
 *     cannot be turned into a pack is the exact failure mode that makes a gate
 *     lie at the moment you need it.
 *
 * No network, no git: paths are injected, temp dirs are built per test.
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";

const pre = await import(path.resolve(process.cwd(), "scripts/chat-link-rig/recovery-preflight.js"));
const pack = await import(path.resolve(process.cwd(), "scripts/chat-link-rig/recovery-pack.js"));

const { evaluate, preflight, measure, readStamps } = pre;
const { RECOVERY_SET, sha256 } = pack;

const MANIFEST = path.resolve(process.cwd(), "scripts/chat-link-rig/manifests/prod-lineage.head.json");
const ARTIFACT = path.resolve(process.cwd(), "deploy/chat-web");

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "w229-" + tag + "-"));
}

/**
 * Build a synthetic but SELF-CONSISTENT certified world: a manifest whose bytes
 * are the bug-free truth, and a tree that matches it. Then tests mutate ONE
 * thing at a time, so any failure names exactly which rule broke.
 */
function makeCertifiedWorld(buildId = "aaaa111122") {
  const dir = tmpDir("world");
  const contents = {
    "chat.js": "// chat " + buildId + "\nconsole.log('chat');\n",
    "index.html": "<!doctype html><script src=/chat.js?v=" + buildId + "></script>\n",
    "sw.js": "const _BUILD_ID = '" + buildId + "';\nself.addEventListener('install',()=>{});\n",
    "buildid.txt": buildId + "\n",
  };
  for (const [file, text] of Object.entries(contents)) fs.writeFileSync(path.join(dir, file), text);

  const assets = Object.entries(contents).map(([file, text]) => ({
    file,
    bytes: Buffer.byteLength(text),
    sha256: crypto.createHash("sha256").update(Buffer.from(text)).digest("hex"),
  }));
  // Pad the manifest with a non-recovery asset, as the real one is (11 assets).
  assets.push({ file: "strings.js", bytes: 3, sha256: "0".repeat(64) });

  const manifest = { schema: "yoy.chat-web.prod-lineage/1", buildId, git: { head: "0".repeat(40) }, assets };
  const manifestPath = path.join(dir, "prod-lineage.head.json");
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return { dir, manifestPath, manifest, contents, buildId };
}

describe("W229 D9 — recovery preflight: 'build succeeds' <=> 'four files certified'", () => {
  it("1. agrees with the pack builder on the REAL tree, in both directions", () => {
    const real = preflight({ manifestPath: MANIFEST, artifactDir: ARTIFACT });
    const manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
    const plan = pack.buildPlan(manifest, measure(ARTIFACT).disk, { allowDrifted: false });

    // The equivalence D9 asserts — asserted against the same function the
    // builder uses, so a divergence is impossible to paper over.
    expect(real.buildable).toBe(plan.ok);
    expect(real.verdict === "CERTIFIED").toBe(plan.ok);

    // And the states must line up one-for-one.
    if (!plan.ok) {
      if (plan.missing.length) expect(real.verdict).toBe("MISSING");
      else expect(["DRIFT", "STAMP_MISMATCH"]).toContain(real.verdict);
    }
    // Whatever the tree is, the four files must be described, not omitted.
    expect(real.files.length).toBe(RECOVERY_SET.length);
    expect(real.paths.artifactDir).toBe(ARTIFACT);
  });

  it("2. a certified self-consistent world is CERTIFIED and buildable", () => {
    const w = makeCertifiedWorld();
    const r = preflight({ manifestPath: w.manifestPath, artifactDir: w.dir });
    expect(r.verdict).toBe("CERTIFIED");
    expect(r.buildable).toBe(true);
    expect(r.drifted).toEqual([]);
    expect(r.missing).toEqual([]);
  });

  it("3. one flipped byte => DRIFT, names the file, NOT buildable (no empty green)", () => {
    const w = makeCertifiedWorld();
    fs.appendFileSync(path.join(w.dir, "chat.js"), " ");
    const r = preflight({ manifestPath: w.manifestPath, artifactDir: w.dir });
    expect(r.verdict).toBe("DRIFT");
    expect(r.buildable).toBe(false);
    expect(r.drifted.join(" ")).toContain("chat.js");
    // Remedy must be actionable, and must NOT pretend production is wrong.
    expect(r.remedy).toMatch(/git checkout|prod-lineage-guard\.js emit/);
    expect(r.remedy).not.toMatch(/deploy|upload/i);
  });

  it("4. a missing upload file => MISSING (cannot build at all), not DRIFT", () => {
    const w = makeCertifiedWorld();
    fs.unlinkSync(path.join(w.dir, "buildid.txt"));
    const r = preflight({ manifestPath: w.manifestPath, artifactDir: w.dir });
    expect(r.verdict).toBe("MISSING");
    expect(r.buildable).toBe(false);
    expect(r.missing.join(" ")).toContain("buildid.txt");
  });

  it("5. ALL bytes certified but stamps disagree => STAMP_MISMATCH (a bytes-only check would wrongly pass)", () => {
    const w = makeCertifiedWorld();
    // Poison the manifest's buildId field only: every file's sha256 still matches.
    const m = JSON.parse(fs.readFileSync(w.manifestPath, "utf8"));
    m.buildId = "bbbb333344";
    fs.writeFileSync(w.manifestPath, JSON.stringify(m, null, 2));

    const r = preflight({ manifestPath: w.manifestPath, artifactDir: w.dir });
    expect(r.files.every((f) => f.state === "CERTIFIED")).toBe(true); // bytes are fine
    expect(r.drifted).toEqual([]); // ...and a bytes-only check stops here
    expect(r.verdict).toBe("STAMP_MISMATCH"); // ...but the preflight does not
    expect(r.buildable).toBe(false);
    expect(r.reasons.join(" ")).toMatch(/buildid\.txt=bbbb333344|sw\.js _BUILD_ID=/);
  });

  it("6. W226 shape — stamps agree with each other, bytes are the OLD ones => DRIFT, never CERTIFIED", () => {
    const w = makeCertifiedWorld();
    // Production's accident: stamp moved forward, chat.js + index.html did not.
    const newId = "cccc555566";
    fs.writeFileSync(path.join(w.dir, "buildid.txt"), newId + "\n");
    fs.writeFileSync(
      path.join(w.dir, "sw.js"),
      "const _BUILD_ID = '" + newId + "';\nself.addEventListener('install',()=>{});\n",
    );
    fs.writeFileSync(path.join(w.dir, "index.html"), "<!doctype html><script src=/chat.js?v=" + newId + "></script>\n");

    const r = preflight({ manifestPath: w.manifestPath, artifactDir: w.dir });
    const stamps = readStamps(w.dir);
    expect(stamps.buildidTxt).toBe(newId);
    expect(stamps.swBuildId).toBe(newId);
    expect(stamps.buildidTxt).toBe(stamps.swBuildId); // internally coherent...
    expect(r.verdict).toBe("DRIFT"); // ...and still not certified
    expect(r.buildable).toBe(false);
    // Diagnosis must say WHY this differs from a plain edit: baseline is older.
    expect(r.reasons.join(" ")).toMatch(/re-stamped AFTER certification/);
    expect(r.remedy).toMatch(/prod-lineage-guard\.js emit/);
  });

  it("7. unusable baseline => UNVERIFIABLE, never a pass (fail-closed)", () => {
    const w = makeCertifiedWorld();
    const bad = path.join(w.dir, "broken.json");
    fs.writeFileSync(bad, "{ not json");
    const r = preflight({ manifestPath: bad, artifactDir: w.dir });
    expect(r.verdict).toBe("UNVERIFIABLE");
    expect(r.buildable).toBe(false);
    expect(r.reasons.join(" ")).toMatch(/baseline/);

    // A manifest that parses but has no assets[] must also fail closed: an
    // empty file list is not "everything matched".
    const noAssets = JSON.parse(fs.readFileSync(w.manifestPath, "utf8"));
    delete noAssets.assets;
    const r2 = evaluate({ manifest: noAssets, disk: measure(w.dir).disk, stamps: readStamps(w.dir) });
    expect(r2.verdict).toBe("UNVERIFIABLE");
    expect(r2.buildable).toBe(false);
  });

  it("8. verdict -> exit code is three-valued and never 0 for a non-certified state", () => {
    const { EXIT } = pre;
    expect(EXIT.CERTIFIED).toBe(0);
    expect(EXIT.DRIFT).toBe(1);
    expect(EXIT.MISSING).toBe(1);
    expect(EXIT.STAMP_MISMATCH).toBe(1);
    expect(EXIT.UNVERIFIABLE).toBe(2);
    // The invariant that matters: only CERTIFIED may exit 0.
    const zeros = Object.entries(EXIT)
      .filter(([, c]) => c === 0)
      .map(([k]) => k);
    expect(zeros).toEqual(["CERTIFIED"]);
  });

  it("9. the file list is imported from recovery-pack, not restated here", () => {
    const w = makeCertifiedWorld();
    const r = preflight({ manifestPath: w.manifestPath, artifactDir: w.dir });
    expect(r.files.map((f) => f.file)).toEqual(RECOVERY_SET.map((s) => s.file));
    // Order is load-bearing: buildid.txt is published LAST.
    expect(r.files[r.files.length - 1].file).toBe("buildid.txt");
    // And the sha256 the module reports must be the real hash of the bytes.
    const onDisk = fs.readFileSync(path.join(w.dir, "chat.js"));
    expect(r.files.find((f) => f.file === "chat.js").sha256).toBe(sha256(onDisk));
  });
});
