/**
 * update-feed-resolve-readback — APP-LEVEL (call the real resolver, read the value back)
 *
 * Why not a source read: the parity gate (update-feed-publish-parity.test.js) pins
 * the *literals*. This file proves the *behaviour*: `_resolveGithubFeed()` in
 * src/runtime/dual-updater.js is executed for real and its return value is read
 * back through the module's own public API (`getStatus().githubRepo`).
 *
 * The resolver is not injected and not exported, so the honest way to vary its
 * cause is to vary the manifest it actually reads: a throwaway tree is assembled
 * with dual-updater.js at <tmp>/src/runtime/ and a fabricated <tmp>/package.json.
 * dual-updater only `require`s builtins at module scope (`electron` is a lazy
 * require inside checkForUpdates), so the copy loads standalone.
 *
 * CAUSE -> VALUE READ BACK:
 *   S1  manifest HAS a github entry   -> githubRepo === that owner/repo, NOT the
 *                                        hardcoded yoy-ai/yoyai-app fallback
 *   S2  manifest has NO github entry  -> githubRepo === yoy-ai/yoyai-app (fallback
 *                                        is reached only when the manifest is silent)
 *
 * A passing S1 alone would be satisfied by a hardcoded pair, and a passing S2
 * alone by a fallback-only module; the pair is what makes the assertion real.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const DUAL_UPDATER_SRC = path.join(REPO_ROOT, "src/runtime/dual-updater.js");
const FALLBACK_PAIR = "yoy-ai/yoyai-app";

const tmpRoots = [];

/** Build a throwaway tree: <tmp>/src/runtime/dual-updater.js + <tmp>/package.json */
function makeTree(publishBlock) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-feed-resolve-"));
  tmpRoots.push(root);
  fs.mkdirSync(path.join(root, "src", "runtime"), { recursive: true });
  fs.copyFileSync(DUAL_UPDATER_SRC, path.join(root, "src", "runtime", "dual-updater.js"));
  const pkg = { name: "feed-resolve-probe", version: "0.0.0", build: { publish: publishBlock } };
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify(pkg, null, 2));
  return root;
}

/** Load the copied module in a real child process and read the resolved value back. */
function resolveIn(root) {
  const script = `
    const du = require(${JSON.stringify(path.join(root, "src", "runtime", "dual-updater.js"))});
    process.stdout.write(JSON.stringify(du.getStatus()));
  `;
  const env = { ...process.env };
  delete env.YOY_UPDATE_OWNER;
  delete env.YOY_UPDATE_REPO;
  delete env.YOY_UPDATE_DEBUG;
  const out = execFileSync(process.execPath, ["-e", script], {
    cwd: root,
    env,
    encoding: "utf8",
  });
  return JSON.parse(out);
}

let tmpHasEntry;
let tmpNoEntry;

beforeAll(() => {
  tmpHasEntry = makeTree([{ provider: "github", owner: "acme-org", repo: "acme-repo" }]);
  tmpNoEntry = makeTree([{ provider: "generic", url: "https://mirror.example.com/updates" }]);
});

afterAll(() => {
  for (const r of tmpRoots) {
    try {
      fs.rmSync(r, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});

describe("dual-updater _resolveGithubFeed — cause -> value read back", () => {
  it("S1 manifest with a github entry -> returns THAT owner/repo, never the hardcoded fallback", () => {
    const status = resolveIn(tmpHasEntry);
    expect(
      status.githubRepo,
      `build.publish says acme-org/acme-repo but the resolver returned "${status.githubRepo}" — ` +
        `a fallback or stale pair won over the manifest (silent dead-feed 404).`,
    ).toBe("acme-org/acme-repo");
    expect(
      status.githubRepo,
      `the resolver fell back to the hardcoded pair "${FALLBACK_PAIR}" even though build.publish ` +
        `declares a github provider — that is the silent-404 class this gate exists for.`,
    ).not.toBe(FALLBACK_PAIR);
  });

  it("S2 manifest with NO github entry -> fallback pair is used, and only then", () => {
    const status = resolveIn(tmpNoEntry);
    expect(
      status.githubRepo,
      `no github provider in build.publish, so the last-resort pair must be used; got "${status.githubRepo}".`,
    ).toBe(FALLBACK_PAIR);
  });
});
