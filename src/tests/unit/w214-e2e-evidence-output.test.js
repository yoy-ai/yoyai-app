"use strict";
/**
 * W214 — Chat Link e2e evidence must be written INSIDE the repo.
 * Mission m-chatlink-rnd-20261024, cursor unit P4.
 *
 * WHAT WENT WRONG (measured in W213's repo-wide grep, not guessed):
 *   src/tests/e2e/chat-link-e2e.js:18 and scripts/e2e/chat-link-e2e.js:46 both
 *   built their evidence path from process.env.HOME with a literal
 *   "YOY/DavidParker/workspace/missions/m-chatlink-rnd-20261024/..." suffix —
 *   the same defect class as W211/W212 (a green suite that is green only on one
 *   developer's machine). The production-path rig additionally never created the
 *   parent directory, so on any machine without that exact folder the write threw.
 *
 * WHAT THIS TEST LOCKS IN
 *   T1  default target is in-repo and writable (no env var set)
 *   T2  CHATLINK_EVIDENCE_ROOT is authoritative when set
 *   T3  when the env var points somewhere unusable we THROW — we never quietly
 *       fall back to the in-repo default (a check that cannot fail proves nothing)
 *   T4  a bare file name is enforced (no path traversal smuggling)
 *   T5  ★ STRUCTURAL TEETH: neither rig may reintroduce a home-dir literal, and
 *       both must route through resolveEvidenceOutput(). This is the test that
 *       stops the defect coming back, which is the actual point of W214.
 */

const fs = require("fs");
const path = require("path");

const { resolveEvidenceOutput, REPO_ROOT, ENV_VAR } = require("../fixtures/chatlink/evidence-fixture.js");

const ENV_BACKUP = process.env[ENV_VAR];

afterEach(() => {
  if (ENV_BACKUP === undefined) delete process.env[ENV_VAR];
  else process.env[ENV_VAR] = ENV_BACKUP;
});

describe("W214 resolveEvidenceOutput", () => {
  test("T1 default target is inside the repo and writable", () => {
    delete process.env[ENV_VAR];

    const out = resolveEvidenceOutput("w214-probe.json");

    // inside the repo...
    const rel = path.relative(REPO_ROOT, out);
    expect(rel.startsWith("..")).toBe(false);
    expect(path.isAbsolute(rel)).toBe(false);
    // ...specifically under the tracked artifacts dir
    expect(rel.split(path.sep).slice(0, 2)).toEqual(["artifacts", "chatlink-e2e"]);
    // parent exists (the resolver promises this)
    expect(fs.existsSync(path.dirname(out))).toBe(true);

    // and it really is writable — no silent no-op
    fs.writeFileSync(out, JSON.stringify({ ok: true }));
    expect(JSON.parse(fs.readFileSync(out, "utf8"))).toEqual({ ok: true });
    fs.unlinkSync(out);
  });

  test("T2 CHATLINK_EVIDENCE_ROOT is authoritative when set", () => {
    const root = path.join(REPO_ROOT, "artifacts", "chatlink-e2e", "w214-env-probe");
    process.env[ENV_VAR] = root;

    const out = resolveEvidenceOutput("w214-probe.json");

    expect(out).toBe(path.join(path.resolve(root), "w214-probe.json"));
    expect(fs.existsSync(path.dirname(out))).toBe(true);

    fs.rmSync(root, { recursive: true, force: true });
  });

  test("T3 unusable env root THROWS and never falls back to the in-repo default", () => {
    // /dev/null is a character device: mkdir under it cannot succeed.
    // [windows-variant] C:\dev\null\... IS creatable on win32 — use a path under
    // a real FILE instead (mkdir under a file always fails, any platform-appropriate file works).
    process.env[ENV_VAR] =
      process.platform === "win32"
        ? "C:\\Windows\\System32\\drivers\\etc\\hosts\\w214-cannot-exist"
        : "/dev/null/w214-cannot-exist";

    let err = null;
    let returned = null;
    try {
      returned = resolveEvidenceOutput("w214-probe.json");
    } catch (e) {
      err = e;
    }

    expect(returned).toBeNull(); // no silent success
    expect(err).not.toBeNull();
    expect(err.message).toContain(ENV_VAR);
    // explicit: the fallback path must NOT be what came back
    const inRepoDefault = path.join(REPO_ROOT, "artifacts", "chatlink-e2e", "w214-probe.json");
    expect(String(returned)).not.toBe(inRepoDefault);
  });

  test("T4 only a bare file name is accepted", () => {
    delete process.env[ENV_VAR];
    expect(() => resolveEvidenceOutput("")).toThrow(/needs a file name/);
    expect(() => resolveEvidenceOutput("sub/dir/x.json")).toThrow(/bare file name/);
    expect(() => resolveEvidenceOutput("../escape.json")).toThrow(/bare file name/);
  });
});

describe("W214 structural teeth — the two Chat Link e2e rigs", () => {
  const RIGS = [
    path.join(REPO_ROOT, "src", "tests", "e2e", "chat-link-e2e.js"),
    path.join(REPO_ROOT, "scripts", "e2e", "chat-link-e2e.js"),
  ];

  test.each(RIGS)("%s routes evidence through resolveEvidenceOutput and holds no home-dir literal", (file) => {
    const src = fs.readFileSync(file, "utf8");

    // ★ the actual regression guard: the literal home-dir path must not exist
    // anywhere in the file (comments included — W214 removed it from those too,
    // so this assertion can stay strict and simple instead of regex-guessing).
    expect(src).not.toMatch(/DavidParker\/workspace/);

    // It must resolve its evidence name THROUGH the resolver — not merely
    // mention it. Name is asserted exactly so a rename can't slip past.
    expect(src).toMatch(/resolveEvidenceOutput\(\s*["']r5b?-e2e-evidence\.json["']\s*\)/);
    expect(src).toMatch(/evidence-fixture\.js/);

    // And the old construction pattern (HOME + evidence filename joined with
    // path.join) must be gone. Matched structurally, not by distance.
    expect(src).not.toMatch(/path\.join\(\s*process\.env\.HOME[\s\S]{0,200}?e2e-evidence\.json/);
  });
});
