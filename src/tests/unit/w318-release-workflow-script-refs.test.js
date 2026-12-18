/**
 * W318 — Release workflow -> package.json script refs must exist
 *
 * WHY THIS EXISTS
 * ---------------
 * release.yml is the last gate before an installer reaches a user, so it is the
 * one file where a typo is invisible until release day. The release-windows job
 * shipped calling `npm run release:win:ci` while package.json only defined
 * `release:win`. YAML is valid, every guard passed, and the job looked complete
 * — but npm exits 1 on a missing script, so the job could never produce an .exe.
 * A green-ish pipeline that is dead at the build step is worse than a missing
 * job, because it reads as "Windows is handled".
 *
 * This test walks every `npm run <script>` in the workflow and asserts the
 * script is really defined. It costs milliseconds and closes the whole class of
 * "referenced but non-existent" build steps.
 */

const { describe, it, expect } = global;
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");
const RELEASE_YML = path.join(ROOT, ".github", "workflows", "release.yml");
const PKG = path.join(ROOT, "package.json");

const readYml = () => fs.readFileSync(RELEASE_YML, "utf8");
const scripts = () => JSON.parse(fs.readFileSync(PKG, "utf8")).scripts || {};

/** Every `npm run <name>` / `npm run-script <name>` referenced in a text blob. */
function npmRunRefs(text) {
  const refs = new Set();
  const re = /\bnpm\s+(?:run|run-script)\s+(?:--\S+\s+)*([A-Za-z0-9:_-]+)/g;
  let m;
  while ((m = re.exec(text)) !== null) refs.add(m[1]);
  return [...refs];
}

describe("W318 release workflow — every npm script it calls must exist", () => {
  it("finds npm run references at all (guards against a silent no-op test)", () => {
    const refs = npmRunRefs(readYml());
    // If this ever hits 0 the workflow was restructured and the parser needs
    // revisiting — a guard that scans nothing is not a guard.
    expect(refs.length).toBeGreaterThan(0);
  });

  it("every referenced script is defined in package.json", () => {
    const defined = scripts();
    const missing = npmRunRefs(readYml()).filter((s) => !defined[s]);
    expect(missing).toEqual([]);
  });

  it("the Windows job builds through a defined, non-publishing script", () => {
    const yml = readYml();
    const defined = scripts();

    // The Windows job must still exist and still build.
    expect(yml).toMatch(/release-windows:/);
    expect(yml).toMatch(/runs-on:\s*windows-latest/);

    const winBlock = yml.slice(yml.indexOf("release-windows:"));
    const winScripts = npmRunRefs(winBlock);
    expect(winScripts.length).toBeGreaterThan(0);
    winScripts.forEach((s) => expect(defined[s]).toBeTruthy());

    // CI builds must never publish: the release gate forbids a GITHUB_TOKEN
    // fallback and the publish target repo may not exist yet. Artifacts are
    // uploaded by the job instead.
    winScripts.forEach((s) => {
      expect(defined[s]).not.toMatch(/--publish\s+always/);
    });
  });

  it("the CI Windows script is the twin of release:win, differing only in publish", () => {
    const defined = scripts();
    const ci = defined["release:win:ci"];
    const local = defined["release:win"];
    expect(ci).toBeTruthy();
    expect(local).toBeTruthy();
    expect(ci.replace("--publish never", "")).toBe(local.replace("--publish always", ""));
    expect(ci).toMatch(/--publish\s+never/);
  });
});
