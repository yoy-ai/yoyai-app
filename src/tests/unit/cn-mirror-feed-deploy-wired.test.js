/**
 * CN update-FEED deploy wiring lock (Fay, 2026-12-13 launch cycle).
 *
 * WHY THIS EXISTS — live defect measured 2026-12-13 05:3x AEDT:
 *   https://nindeai.cn/updates/latest-mac.yml  => HTTP 404   (curl -L, 20s)
 *   https://nindeai.cn/                        => HTTP 200
 *
 * The site is up; the update manifest simply is not there. That manifest is the
 * only thing a China install can read, because dual-updater.js falls back to a
 * *generic* provider at https://nindeai.cn/updates/latest when GitHub/Pages are
 * unreachable behind the GFW. A generic provider needs a sibling file literally
 * named latest-mac.yml, so 404 means no China user can ever update.
 *
 * The plumbing for this was all already written and all already dead:
 *   - scripts/generate-update-feed.js  builds dist/feed/{latest-mac.yml,*.dmg,SHA256SUMS}
 *   - scripts/deploy-china-mirror.sh   rsyncs that bundle to the mirror and then
 *                                      verifies it over public HTTP, refusing to
 *                                      publish a PENDING/dead/mismatched manifest
 *   - release.yml:224                  runs the generator ...
 * ... and then nothing ever calls the deploy script. The bundle was uploaded to
 * a 30-day CI artifact and dropped. It was not attached to the GitHub Release
 * either (`gh release create` listed only dist/*.dmg dist/*.zip dist/latest-mac.yml),
 * so after 30 days the bundle that the mirror is supposed to be synced FROM did
 * not exist anywhere. Worst of all, feed-verification downgraded the 404 to
 * `::warning::`, so CI stayed green forever while the mirror served nothing —
 * which is exactly how this survived unnoticed.
 *
 * These gates pin the WIRING, never the network: CI must not depend on
 * nindeai.cn being reachable.
 *
 *   G1  a workflow actually invokes scripts/deploy-china-mirror.sh
 *   G2  the GitHub Release carries a durable feed bundle (dist/feed), so the
 *       mirror can always be re-synced from a permanent, versioned URL
 *   G3  the deploy step is credential-gated: a missing CHINA_MIRROR_TARGET is a
 *       clean skip, never a red build
 *   G4  feed-verification treats a 404 as a HARD FAILURE once the deploy is
 *       configured, and as an explicit, named ENV warning otherwise — the
 *       unconditional `::warning::` blind spot must not come back
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import yaml from "js-yaml";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..", "..", "..");
const WORKFLOW_DIR = path.join(ROOT, ".github", "workflows");
const RELEASE_YML = path.join(WORKFLOW_DIR, "release.yml");
const DEPLOY_SCRIPT = path.join(ROOT, "scripts", "deploy-china-mirror.sh");
const FEED_SCRIPT = path.join(ROOT, "scripts", "generate-update-feed.js");

function readRelease() {
  expect(fs.existsSync(RELEASE_YML), "release.yml must exist").toBe(true);
  return yaml.load(fs.readFileSync(RELEASE_YML, "utf8"));
}

/** Flatten every step of every job into { jobId, name, run, if, env }. */
function allSteps(wf) {
  const out = [];
  for (const [jobId, job] of Object.entries(wf.jobs || {})) {
    for (const step of job.steps || []) {
      out.push({
        jobId,
        name: step.name || "",
        run: step.run || "",
        if: step.if || "",
        env: step.env || {},
      });
    }
  }
  return out;
}

const stepBody = (s) => `${s.name}\n${s.run}`;

function workflowsText() {
  if (!fs.existsSync(WORKFLOW_DIR)) return [];
  return fs
    .readdirSync(WORKFLOW_DIR)
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => ({ name: f, text: fs.readFileSync(path.join(WORKFLOW_DIR, f), "utf8") }));
}

describe("CN update-feed deploy — the last mile is wired", () => {
  it("G0: the generator and the deploy script both still exist", () => {
    expect(fs.existsSync(FEED_SCRIPT), "scripts/generate-update-feed.js").toBe(true);
    expect(fs.existsSync(DEPLOY_SCRIPT), "scripts/deploy-china-mirror.sh").toBe(true);
    // The deploy script is the only thing that verifies the manifest over public
    // HTTP and refuses to publish a PENDING/dead one — it must not be a stub.
    const deploy = fs.readFileSync(DEPLOY_SCRIPT, "utf8");
    expect(deploy).toMatch(/latest-mac\.yml/);
    expect(deploy).toMatch(/verify_public/);
  });

  it("G1: some workflow invokes scripts/deploy-china-mirror.sh", () => {
    const callers = workflowsText().filter((w) => /deploy-china-mirror(\.sh)?/.test(w.text));
    expect(
      callers.map((c) => c.name),
      "no workflow invokes deploy-china-mirror.sh — the feed is built and then thrown away, " +
        "which is why nindeai.cn/updates/latest-mac.yml is 404",
    ).not.toHaveLength(0);
  });

  it("G2: the published Release carries a durable feed bundle (not just a 30-day CI artifact)", () => {
    const publish = allSteps(readRelease()).filter((s) => /gh release create/.test(s.run));
    expect(publish, "release.yml must publish a GitHub Release").not.toHaveLength(0);

    const durable = publish.some((s) => /dist\/feed(\.tar\.gz|\/\*|$)/.test(s.run));
    expect(
      durable,
      "the release publish does not attach dist/feed — the bundle the China mirror is synced " +
        "FROM then only exists as a 30-day GitHub Actions artifact and expires, so the mirror " +
        "can never be reliably re-synced. Attach it (e.g. dist/feed.tar.gz).",
    ).toBe(true);
  });

  it("G3: the deploy step skips cleanly when CHINA_MIRROR_TARGET is unset (never reddens CI)", () => {
    const steps = allSteps(readRelease()).filter((s) => /deploy-china-mirror/.test(stepBody(s)));
    expect(steps, "there must be a deploy step (see G1)").not.toHaveLength(0);

    for (const s of steps) {
      const body = stepBody(s);
      const envHasTarget = Object.keys(s.env).includes("CHINA_MIRROR_TARGET");
      // The credential must arrive via env, and an empty value must be a clean exit 0.
      expect(envHasTarget, `step "${s.name}" must receive CHINA_MIRROR_TARGET via env so it can be probed`).toBe(true);

      const guardsEmptyTarget = /\[\s*-z\s+"?\$\{?CHINA_MIRROR_TARGET/.test(body);
      expect(
        guardsEmptyTarget,
        `step "${s.name}" must test whether CHINA_MIRROR_TARGET is empty before deploying`,
      ).toBe(true);

      // The empty branch must exit 0 (soft skip), not fall through into the deploy.
      const softSkip = /exit\s+0/.test(body);
      expect(
        softSkip,
        `step "${s.name}" must exit 0 on a missing secret — a missing mirror credential must never redden main`,
      ).toBe(true);
    }
  });

  it("G4: a 404 on the mirror is a hard failure once deploy is configured", () => {
    const wf = readRelease();
    const verifySteps = allSteps(wf).filter(
      (s) => s.jobId === "feed-verification" || /Verify live update feeds/.test(s.name),
    );
    expect(verifySteps, "feed-verification job must still exist").not.toHaveLength(0);

    const china = verifySteps.filter((s) => /nindeai\.cn|China mirror/i.test(stepBody(s)));
    expect(china, "there must be a China-mirror verification step").not.toHaveLength(0);

    const body = china.map(stepBody).join("\n");

    // It must know whether the deploy is configured — otherwise it cannot tell
    // "not deployed yet" from "deployed and broken".
    expect(
      /CHINA_MIRROR_TARGET/.test(body) || Object.keys(china[0].env || {}).includes("CHINA_MIRROR_TARGET"),
      "the China feed verification must consult CHINA_MIRROR_TARGET so a configured-but-broken " +
        "mirror fails instead of warning",
    ).toBe(true);

    // The workflow must delegate to the platform-complete verifier, so that a
    // defect on latest.yml / latest-linux.yml can no longer hide behind a mac
    // check that only ever saw latest-mac.yml.
    expect(
      /verify-china-mirror\.js/.test(body),
      "feed-verification must delegate to scripts/verify-china-mirror.js so EVERY platform " +
        "manifest is checked — a mac-only check is how the live 2026-12-13 Windows " +
        "PENDING manifest stayed invisible",
    ).toBe(true);

    // The "configured but broken must not warn" rule still holds — it is simply
    // proven by BEHAVIOUR now instead of by matching inline bash text. The old
    // regex matched an `if [ -n "$CHINA_MIRROR_TARGET" ] ... exit 1` shape; this
    // change moved that logic into a unit-testable script, so the equivalent
    // guarantee is asserted where it can actually be executed:
    //   cn-mirror-verify-platforms.test.js
    //     > "fails when the deploy is configured but nothing usable landed"
    //     > "stays green when the deploy credential is unset, but still surfaces
    //        the dead manifest"
    // verify-china-mirror.js maps that verdict straight to the process exit code
    // (`process.exit(verdict.ok ? 0 : 1)`).
    // The existence check below keeps this guard from silently disappearing again.
    const verifierPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../../scripts/verify-china-mirror.js",
    );
    expect(
      fs.existsSync(verifierPath),
      "scripts/verify-china-mirror.js must exist — it carries the configured-but-broken " +
        "hard-failure rule that keeps a dead manifest from staying invisible",
    ).toBe(true);
  });
});
