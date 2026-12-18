/**
 * [2026-12-10] Staging must not require editing the manifest.
 *
 * The launch feed is `yoy-ai/yoyai-app` and two guards pin that (update-feed-publish-parity,
 * w316-release-tooling). To prove the update loop before that org exists, staging injects
 * YOY_UPDATE_OWNER / YOY_UPDATE_REPO at build time. This test proves the override really wins —
 * otherwise "staging" would silently read the launch feed and the rehearsal would be a lie.
 *
 * Each case runs in a FRESH node process: the feed is resolved once at module load, and a
 * same-process re-require keeps the first answer (measured), so in-process env swapping cannot
 * be trusted here.
 */
const path = require("path");
const { execFileSync } = require("child_process");

const MOD = path.join(__dirname, "..", "..", "runtime", "dual-updater.js");

function statusInFreshProcess(extraEnv) {
  const script = `const d=require(${JSON.stringify(MOD)});process.stdout.write(JSON.stringify(d.getStatus()))`;
  const env = { ...process.env };
  delete env.YOY_UPDATE_OWNER;
  delete env.YOY_UPDATE_REPO;
  Object.assign(env, extraEnv || {});
  const out = execFileSync(process.execPath, ["-e", script], { env, encoding: "utf8" });
  return JSON.parse(out);
}

describe("dual-updater — staging override", () => {
  it("YOY_UPDATE_OWNER / YOY_UPDATE_REPO override the manifest feed", () => {
    expect(statusInFreshProcess({ YOY_UPDATE_OWNER: "mr173andy", YOY_UPDATE_REPO: "sandbox" }).githubRepo).toBe(
      "mr173andy/sandbox",
    );
  });

  it("without the override the feed is the launch org from package.json", () => {
    expect(statusInFreshProcess({}).githubRepo).toBe("yoy-ai/yoyai-app");
  });
});
