"use strict";
/**
 * chatlink evidence-fixture resolver — W212 / Cursor unit P2.
 *
 * THE BUG THIS FIXES (measured, not guessed):
 *   w183/w185/w186/w187 teeth tests resolved their "pre-fix bytes" fixtures as
 *     path.resolve(REPO, "../DavidParker/workspace/missions/m-chatlink-rnd-20261024/evidence/W###/x.BEFORE")
 *   i.e. a path OUTSIDE the repo, hard-wired to one developer's home layout, and
 *   those .BEFORE files were never tracked by git (`git ls-files | grep .BEFORE`
 *   = empty). Consequences, both measured in W211's 2x2 experiment:
 *     · any clean checkout / worktree / CI clone -> 5 failures (w183#0, w185#0,
 *       w185#9, w186#0, w186#16) that have nothing to do with the code under test;
 *     · the failures were invisible on the author's machine, so the suite was
 *       green there and red everywhere else — a portability landmine.
 *
 * THE FIX (three tiers, fail-closed):
 *   1. CHATLINK_EVIDENCE_ROOT env var — explicit override. If set, it is
 *      AUTHORITATIVE: a missing file under it THROWS (never silently falls back
 *      to another root, which would let a stale-externally-pointed run pass).
 *   2. in-repo golden fixtures: src/tests/fixtures/chatlink/<wave>/<file>
 *      (tracked by git, so clean checkouts are self-sufficient).
 *   3. legacy workspace layout (<repo>/../DavidParker/workspace/missions/...),
 *      kept so the original evidence tree still works for the author.
 *   If none resolve -> THROW with every path tried. No silent skip, no empty
 *   string, no "fixture missing so test passes" — the W173/W180 lesson is that a
 *   check that cannot fail proves nothing.
 */

const fs = require("fs");
const path = require("path");

/** Repo root: src/tests/fixtures/chatlink -> ../../../.. */
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");
const MISSION_EVIDENCE = path.resolve(
  REPO_ROOT,
  "..",
  "DavidParker",
  "workspace",
  "missions",
  "m-chatlink-rnd-20261024",
  "evidence",
);

const ENV_VAR = "CHATLINK_EVIDENCE_ROOT";

/**
 * Resolve one evidence fixture.
 * @param {string} wave  e.g. "W183"
 * @param {string} name  e.g. "deploy.js.BEFORE"
 * @returns {string} absolute path that definitely exists
 * @throws {Error} when no candidate exists (fail-closed)
 */
function resolveEvidenceFixture(wave, name) {
  if (!wave || !name) {
    throw new Error(
      `resolveEvidenceFixture(wave, name) needs both arguments, got wave=${JSON.stringify(
        wave,
      )} name=${JSON.stringify(name)}`,
    );
  }

  const override = process.env[ENV_VAR];
  if (override) {
    const p = path.resolve(override, wave, name);
    if (!fs.existsSync(p)) {
      throw new Error(
        `${ENV_VAR} is set to "${override}" but the fixture is missing: ${p}. ` +
          `Refusing to fall back to another root — an env var is authoritative.`,
      );
    }
    return p;
  }

  const tried = [];
  const candidates = [
    path.join(REPO_ROOT, "src", "tests", "fixtures", "chatlink", wave, name),
    path.join(MISSION_EVIDENCE, wave, name),
  ];
  for (const c of candidates) {
    tried.push(c);
    if (fs.existsSync(c)) return c;
  }

  throw new Error(
    `Evidence fixture ${wave}/${name} not found. Tried:\n  ` +
      tried.join("\n  ") +
      `\nSet ${ENV_VAR} to the directory that contains ${wave}/${name} to override.`,
  );
}

/**
 * Resolve one evidence OUTPUT path — a file we are about to WRITE.  (W214 / unit P4)
 *
 * Deliberately a DIFFERENT contract from resolveEvidenceFixture():
 *   · a write target does not exist yet, so this cannot be "fail-closed on
 *     missing file" without being useless;
 *   · what it IS closed on is LOCATION.
 *
 * THE BUG THIS FIXES (measured, W213 F10): the two Chat Link e2e rigs wrote
 * their evidence to
 *   $HOME/YOY/DavidParker/workspace/missions/<mission>/r5{,b}-e2e-evidence.json
 * i.e. outside the repo and hard-wired to one developer's home layout — the same
 * defect class as W211/W212 above (green on the author's machine, writing
 * nowhere useful anywhere else, and invisible in review because the path looks
 * like a normal string).
 *
 * RULES
 *   1. CHATLINK_EVIDENCE_ROOT set  -> AUTHORITATIVE: <root>/<name>. If that
 *      directory cannot be created the call THROWS; it never falls back to the
 *      in-repo default. An env var that silently loses is worse than an error.
 *   2. otherwise -> <repo>/artifacts/chatlink-e2e/<name>, and the resolved path
 *      is asserted to be INSIDE the repo. If that ever fails, throw rather than
 *      write outside the tree.
 *
 * @param {string} name bare file name, e.g. "r5-e2e-evidence.json"
 * @returns {string} absolute path whose parent directory exists
 */
function resolveEvidenceOutput(name) {
  if (!name || typeof name !== "string") {
    throw new Error(
      `resolveEvidenceOutput(name) needs a file name, got ${JSON.stringify(name)}`,
    );
  }
  if (
    name.includes("/") ||
    name.includes("\\") ||
    name === ".." ||
    name === "."
  ) {
    throw new Error(
      `resolveEvidenceOutput: name must be a bare file name, got ${JSON.stringify(name)}`,
    );
  }

  const override = process.env[ENV_VAR];
  const root = override
    ? path.resolve(override)
    : path.join(REPO_ROOT, "artifacts", "chatlink-e2e");
  const out = path.join(root, name);

  if (!override) {
    const rel = path.relative(REPO_ROOT, out);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(
        `resolveEvidenceOutput refused: ${out} is OUTSIDE the repo (${REPO_ROOT}). ` +
          `Evidence must land in-repo; set ${ENV_VAR} to override deliberately.`,
      );
    }
  }

  try {
    fs.mkdirSync(root, { recursive: true });
  } catch (e) {
    throw new Error(
      `resolveEvidenceOutput cannot create ${root}` +
        `${override ? ` (from ${ENV_VAR}="${override}")` : ""}: ${e.message}`,
    );
  }

  return out;
}

module.exports = {
  resolveEvidenceFixture,
  resolveEvidenceOutput,
  REPO_ROOT,
  MISSION_EVIDENCE,
  ENV_VAR,
};
