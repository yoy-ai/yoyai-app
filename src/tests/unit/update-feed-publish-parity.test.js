/**
 * update-feed-publish-parity — GATE (not a journey)
 *
 * WHY THIS EXISTS (silent-failure class, no gate before this file):
 * `build.publish` in package.json is the single source of truth for the packaged
 * update feed. TWO different resolvers read it at runtime:
 *   - src/runtime/dual-updater.js  (_resolveGithubFeed -> switchToGithub)
 *   - src/runtime/whisper-model-manager.js (_resolveGithubRepo -> GH_BASE)
 * Both read the manifest, so editing `build.publish` alone propagates — GOOD.
 * The silent-404 hole is the OTHER side of each resolver: each carries a
 * HARDCODED last-resort pair ({"yoy-ai"/"yoyai-app"}). If someone repoints
 * `build.publish` at a new org/repo and forgets the fallback, the fallback keeps
 * pointing at a repo the release pipeline no longer writes to. Manifest read then
 * fails for any reason (permissions, corrupted asar, partial install) and the app
 * silently polls a dead feed — exactly the historical mr173andy/sandbox vs
 * yoy-ai/yoyai-app bug that made updates undeliverable for every user.
 *
 * WHAT IS ASSERTED (owner/repo/URL shape must be the SAME on every path):
 *   A1 runtime   — dual-updater getStatus().githubRepo === build.publish pair
 *   A2 fallback  — dual-updater hardcoded fallback pair === build.publish pair
 *   A3 fallback  — whisper-model-manager hardcoded fallback pair === build.publish pair
 *   A4 structure — both live feeds are built from the resolved pair (no org
 *                  literal in the live URL template); switchToGithub passes the
 *                  constants, not literals
 *
 * Every failure prints BOTH values so the mismatch is actionable without grep.
 */

import { describe, it, expect } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const require = createRequire(import.meta.url);

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const DUAL_UPDATER = path.join(REPO_ROOT, "src/runtime/dual-updater.js");
const WHISPER_MGR = path.join(REPO_ROOT, "src/runtime/whisper-model-manager.js");
const PKG = path.join(REPO_ROOT, "package.json");

/** The authoritative feed pair, read from the packaged manifest. */
function readPublishPair() {
  const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
  const pub = (pkg.build && pkg.build.publish) || [];
  const gh = (Array.isArray(pub) ? pub : [pub]).find(
    (p) => p && p.provider === "github" && p.owner && p.repo,
  );
  if (!gh) throw new Error("package.json build.publish has no github provider with owner+repo");
  return { owner: gh.owner, repo: gh.repo, url: `https://github.com/${gh.owner}/${gh.repo}` };
}

/** Extract every hardcoded last-resort pair from a resolver source file. */
function readFallbackPairs(file) {
  const src = fs.readFileSync(file, "utf8");
  const re = /owner:\s*["']([^"']+)["']\s*,\s*repo:\s*["']([^"']+)["']\s*,\s*source:\s*["']fallback["']/g;
  const out = [];
  let m;
  while ((m = re.exec(src)) !== null) out.push({ owner: m[1], repo: m[2] });
  return { src, pairs: out };
}

const PUB = readPublishPair();
const PUB_PAIR = `${PUB.owner}/${PUB.repo}`;

describe("update feed / build.publish parity (anti-404 gate)", () => {
  it("A1 runtime: dual-updater resolves the SAME owner/repo as build.publish", () => {
    const modPath = require.resolve(DUAL_UPDATER);
    delete require.cache[modPath];
    const { getStatus } = require(modPath);
    const runtimePair = getStatus().githubRepo;
    expect(
      runtimePair,
      `MISMATCH — dual-updater runtime feed = "${runtimePair}" but package.json build.publish = "${PUB_PAIR}"`,
    ).toBe(PUB_PAIR);
  });

  it("A2 fallback: dual-updater's hardcoded last-resort pair is in sync with build.publish", () => {
    const { pairs } = readFallbackPairs(DUAL_UPDATER);
    expect(
      pairs.length,
      `EXPECTED at least 1 hardcoded fallback pair in ${DUAL_UPDATER}, found ${pairs.length} — the drift gate has nothing to pin`,
    ).toBeGreaterThan(0);
    const rendered = pairs.map((p) => `${p.owner}/${p.repo}`);
    for (const p of pairs) {
      expect(
        `${p.owner}/${p.repo}`,
        `MISMATCH — dual-updater fallback = "${p.owner}/${p.repo}" but package.json build.publish = "${PUB_PAIR}". ` +
          `If build.publish moved, update the fallback in the same commit; otherwise a failed manifest read silently polls a dead feed.`,
      ).toBe(PUB_PAIR);
    }
    // Guard against a second, contradictory fallback being added later.
    expect(
      new Set(rendered).size,
      `CONTRADICTORY FALLBACKS in ${DUAL_UPDATER}: ${JSON.stringify(rendered)} — all must agree with "${PUB_PAIR}"`,
    ).toBe(1);
  });

  it("A3 fallback: whisper-model-manager's hardcoded last-resort pair is in sync with build.publish", () => {
    const { pairs } = readFallbackPairs(WHISPER_MGR);
    expect(
      pairs.length,
      `EXPECTED at least 1 hardcoded fallback pair in ${WHISPER_MGR}, found ${pairs.length}`,
    ).toBeGreaterThan(0);
    for (const p of pairs) {
      expect(
        `${p.owner}/${p.repo}`,
        `MISMATCH — whisper-model-manager fallback = "${p.owner}/${p.repo}" but package.json build.publish = "${PUB_PAIR}". ` +
          `Model downloads would 404 for a fresh install.`,
      ).toBe(PUB_PAIR);
    }
  });

  it("A4 structure: live feed URLs are built from the resolved pair, never an org literal", () => {
    const { src: duSrc } = readFallbackPairs(DUAL_UPDATER);
    // switchToGithub must pass the constants — a literal here would be a third copy.
    const ghBlock = duSrc.slice(duSrc.indexOf("function switchToGithub"), duSrc.indexOf("function _withTimeout"));
    expect(
      ghBlock,
      "switchToGithub() block not found in dual-updater.js — the gate cannot verify the live feed path",
    ).not.toBe("");
    expect(
      /owner:\s*GITHUB_OWNER\s*,\s*repo:\s*GITHUB_REPO/.test(ghBlock),
      `dual-updater switchToGithub() must pass { owner: GITHUB_OWNER, repo: GITHUB_REPO }.\nBlock head: ${JSON.stringify(ghBlock.slice(0, 220))}`,
    ).toBe(true);
    expect(
      /owner:\s*["']/.test(ghBlock),
      `dual-updater switchToGithub() contains a HARDCODED owner literal — that is a third copy of the feed identity. Block: ${JSON.stringify(ghBlock.slice(0, 260))}`,
    ).toBe(false);

    // Whisper's live base must be templated off the resolved repo.
    const { src: wSrc } = readFallbackPairs(WHISPER_MGR);
    expect(
      /const GH_BASE = `https:\/\/github\.com\/\$\{_GH_REPO\.owner\}\/\$\{_GH_REPO\.repo\}\/releases\/download`/.test(wSrc),
      `whisper-model-manager GH_BASE must be built from \${_GH_REPO.owner}/\${_GH_REPO.repo} (expected live feed = ${PUB.url}); ` +
        `a literal here re-creates the dead-personal-fork bug.`,
    ).toBe(true);
  });
});
