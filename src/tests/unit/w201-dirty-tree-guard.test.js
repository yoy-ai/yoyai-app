/**
 * w201-dirty-tree-guard.test.js — W201 / mission C10
 *
 * The sixth deploy gate is the only one that runs BEFORE any byte leaves the
 * machine. It asks: "are the bytes I am about to upload equal to the bytes of
 * some commit?" W200 proved Cloudflare's `Source` field cannot answer that
 * after the fact (4 deployments, 1 label, 3 different index.html), so the only
 * place the fake label can be stopped is up front.
 *
 * These tests pin the parts that must not drift:
 *   1. porcelain parsing, including the rename arrow and the untracked marker
 *   2. the `.gitignore:80 deploy/` hole: a served-but-untracked file is dirt
 *      even though `git status` cannot see it
 *   3. the symmetric direction: a tracked file missing on disk is also dirt
 *   4. the volatile allowlist is exact-name only, never a wildcard
 *   5. absence of evidence can never score as a pass (any failed measurement
 *      => UNMEASURABLE exit 2)
 *   6. a waiver is loud: exit 0 but labelProven:false and a recorded reason
 *
 * Fixtures are the real measurement taken 2026-10-27T06:5xZ from
 * /Users/andyliteco.com.au/YOY/source at HEAD 3397712c0:
 *   tracked-dirty 5 (_headers _worker.js chat.js index.html sw.js)
 *   volatile 1 (buildid.txt, gitignored by `.gitignore:80 deploy/`)
 *   verdict DIRTY_BLOCKED exit 1, controls 3/3 PASS
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
// src/tests/unit/ -> repo root is three levels up
const G = require("../../../scripts/chat-link-rig/dirty-tree-guard.js");

const ROOT = "deploy/chat-web";

/** Real porcelain captured from the live tree at HEAD 3397712c0. */
const REAL_DIRTY_PORCELAIN = [
  " M deploy/chat-web/_headers",
  " M deploy/chat-web/_worker.js",
  " M deploy/chat-web/chat.js",
  " M deploy/chat-web/index.html",
  " M deploy/chat-web/sw.js",
  "",
].join("\n");

/** The tracked artifact set as `git ls-files` reports it (12 entries). */
const REAL_TRACKED = [
  "deploy/chat-web/_headers",
  "deploy/chat-web/_worker.js",
  "deploy/chat-web/chat.js",
  "deploy/chat-web/checkout/cancel/index.html",
  "deploy/chat-web/checkout/success/index.html",
  "deploy/chat-web/icon-192.png",
  "deploy/chat-web/icon-512.png",
  "deploy/chat-web/index.html",
  "deploy/chat-web/manifest.json",
  "deploy/chat-web/splash-logo.png",
  "deploy/chat-web/strings.js",
  "deploy/chat-web/sw.js",
];

/** Same set as it exists on disk, plus the volatile build id. */
const REAL_DISK = REAL_TRACKED.concat(["deploy/chat-web/buildid.txt"]);

function run(over = {}) {
  return G.evaluateCleanliness(
    Object.assign(
      {
        artifactRoot: ROOT,
        porcelainText: REAL_DIRTY_PORCELAIN,
        trackedFiles: REAL_TRACKED,
        diskFiles: REAL_DISK,
        head: "3397712c0",
      },
      over,
    ),
  );
}

describe("W201 normalizeRoot", () => {
  it("strips ./ and trailing slashes, normalises backslashes", () => {
    expect(G.normalizeRoot("./deploy/chat-web/")).toBe("deploy/chat-web");
    expect(G.normalizeRoot("deploy\\chat-web")).toBe("deploy/chat-web");
    expect(G.normalizeRoot(undefined)).toBe(G.DEFAULT_ARTIFACT_ROOT);
  });
});

describe("W201 parsePorcelain", () => {
  it("splits XY, path and flags for a worktree modification", () => {
    const e = G.parsePorcelain(REAL_DIRTY_PORCELAIN);
    expect(e).toHaveLength(5);
    expect(e[0]).toMatchObject({
      x: " ",
      y: "M",
      path: "deploy/chat-web/_headers",
      untracked: false,
      staged: false,
      worktree: true,
    });
  });

  it("marks untracked with ??", () => {
    const e = G.parsePorcelain("?? deploy/chat-web/new.js\n");
    expect(e[0]).toMatchObject({ untracked: true, path: "deploy/chat-web/new.js" });
  });

  it("keeps the NEW path of a rename (that is what gets uploaded)", () => {
    const e = G.parsePorcelain("R  deploy/chat-web/old.js -> deploy/chat-web/new.js\n");
    expect(e[0].path).toBe("deploy/chat-web/new.js");
    expect(e[0].staged).toBe(true);
  });

  it("unquotes paths git wrapped in double quotes", () => {
    const e = G.parsePorcelain(' M "deploy/chat-web/a b.js"\n');
    expect(e[0].path).toBe("deploy/chat-web/a b.js");
  });

  it("ignores blank lines instead of inventing entries", () => {
    expect(G.parsePorcelain("\n\n")).toHaveLength(0);
    expect(G.parsePorcelain("")).toHaveLength(0);
    expect(G.parsePorcelain(null)).toHaveLength(0);
  });
});

describe("W201 scope", () => {
  it("isUnder is path-segment safe, not a raw prefix match", () => {
    expect(G.isUnder("deploy/chat-web/sw.js", ROOT)).toBe(true);
    expect(G.isUnder("deploy/chat-web", ROOT)).toBe(true);
    expect(G.isUnder("deploy/chat-web-old/sw.js", ROOT)).toBe(false);
    expect(G.isUnder("src/app.js", ROOT)).toBe(false);
  });

  it("dirt outside the artifact is reported out of scope and does NOT block", () => {
    const r = run({
      porcelainText: " M src/app/index.js\n?? evidence/w201/run.json\n",
      diskFiles: REAL_TRACKED,
    });
    expect(r.verdict).toBe("CLEAN");
    expect(r.exit).toBe(0);
    expect(r.labelProven).toBe(true);
    expect(r.counts.outOfScopeDirty).toBe(2);
    expect(r.counts.scored).toBe(0);
  });
});

describe("W201 decisive dirt", () => {
  it("the REAL tree at HEAD 3397712c0 is DIRTY_BLOCKED exit 1", () => {
    const r = run();
    expect(r.verdict).toBe("DIRTY_BLOCKED");
    expect(r.exit).toBe(1);
    expect(r.blocked).toBe(true);
    expect(r.labelProven).toBe(false);
    expect(r.counts.trackedDirty).toBe(5);
    expect(r.trackedDirty).toContain("deploy/chat-web/sw.js");
  });

  it("served-but-untracked is dirt even though git status cannot see it (.gitignore:80 deploy/)", () => {
    const r = run({
      porcelainText: "",
      diskFiles: REAL_TRACKED.concat(["deploy/chat-web/secret-new.js"]),
    });
    expect(r.verdict).toBe("DIRTY_BLOCKED");
    expect(r.exit).toBe(1);
    expect(r.presentButUntracked).toContain("deploy/chat-web/secret-new.js");
    expect(r.counts.trackedDirty).toBe(0);
    expect(r.reasons.join(" ")).toContain("gitignored");
  });

  it("tracked-but-missing-on-disk is dirt in the other direction", () => {
    const r = run({
      porcelainText: "",
      diskFiles: REAL_TRACKED.filter((f) => f !== "deploy/chat-web/strings.js"),
    });
    expect(r.verdict).toBe("DIRTY_BLOCKED");
    expect(r.exit).toBe(1);
    expect(r.missingFromDisk).toContain("deploy/chat-web/strings.js");
    expect(r.reasons.join(" ")).toContain("HEAD");
  });

  it("all three kinds of dirt are counted separately and summed", () => {
    const r = run({
      diskFiles: REAL_TRACKED.filter((f) => f !== "deploy/chat-web/strings.js").concat(["deploy/chat-web/extra.js"]),
    });
    expect(r.counts.trackedDirty).toBe(5);
    expect(r.counts.presentButUntracked).toBe(1);
    expect(r.counts.missingFromDisk).toBe(1);
    expect(r.counts.scored).toBe(7);
  });
});

describe("W201 W201-fix: one untracked file is counted once", () => {
  // Found by the first REAL temp-repo fixture run, not by any unit test:
  // `git status --porcelain -uall` lists untracked files as `??`, and the
  // first version of the guard counted that path as tracked-dirty AND as
  // served-but-untracked, so one rogue asset scored 2 and was mislabelled.
  it("an untracked asset appears in presentButUntracked only", () => {
    const r = run({
      porcelainText: "?? deploy/chat-web/rogue.js\n",
      diskFiles: REAL_TRACKED.concat(["deploy/chat-web/rogue.js"]),
    });
    expect(r.counts.trackedDirty).toBe(0);
    expect(r.counts.presentButUntracked).toBe(1);
    expect(r.counts.untrackedSeenByStatus).toBe(1);
    expect(r.counts.scored).toBe(1);
    expect(r.trackedDirty).not.toContain("deploy/chat-web/rogue.js");
    expect(r.presentButUntracked).toContain("deploy/chat-web/rogue.js");
    expect(r.verdict).toBe("DIRTY_BLOCKED");
    expect(r.exit).toBe(1);
  });

  it("still blocks: not double-counting must not become not-counting", () => {
    const r = run({ porcelainText: "?? deploy/chat-web/rogue.js\n", diskFiles: REAL_TRACKED });
    // dropped from disk as well => it is no longer served, so it is not dirt
    expect(r.verdict).toBe("CLEAN");
    expect(r.counts.scored).toBe(0);
    expect(r.counts.untrackedSeenByStatus).toBe(1);
  });
});

describe("W201 volatile allowlist is exact-name only", () => {
  it("buildid.txt alone is exempt, and is still reported", () => {
    const r = run({ porcelainText: "", diskFiles: REAL_DISK });
    expect(r.verdict).toBe("CLEAN");
    expect(r.counts.volatileServed).toBe(1);
    expect(r.volatileServed[0].path).toBe("deploy/chat-web/buildid.txt");
    expect(r.volatileServed[0].why).toContain("generated per build");
  });

  it("a lookalike name is NOT exempt (no wildcard)", () => {
    const r = run({ porcelainText: "", diskFiles: REAL_DISK.concat(["deploy/chat-web/buildid.txt.bak"]) });
    expect(r.verdict).toBe("DIRTY_BLOCKED");
    expect(r.presentButUntracked).toContain("deploy/chat-web/buildid.txt.bak");
  });

  it("volatile never contributes to the scored count", () => {
    const r = run({ porcelainText: " M deploy/chat-web/buildid.txt\n", diskFiles: REAL_DISK });
    expect(r.counts.scored).toBe(0);
    expect(r.verdict).toBe("CLEAN");
  });

  it("the exemption list is one named file, not a pattern", () => {
    expect(G.VOLATILE_SERVED.map((v) => v.path)).toEqual(["buildid.txt"]);
    expect(G.VOLATILE_SERVED[0].why).toBeTruthy();
  });
});

describe("W201 waiver is loud, never silent", () => {
  it("--allow-dirty-label yields exit 0 but labelProven:false and a recorded reason", () => {
    const r = run({ allowDirtyLabel: true });
    expect(r.verdict).toBe("DIRTY_WAIVED_LABEL_UNPROVEN");
    expect(r.exit).toBe(0);
    expect(r.labelProven).toBe(false);
    expect(r.waived).toBe(true);
    expect(r.blocked).toBe(false);
    expect(r.reasons.join(" ")).toContain("CANNOT claim a commit");
  });

  it("a clean tree never reports waived", () => {
    const r = run({ porcelainText: "", diskFiles: REAL_DISK, allowDirtyLabel: true });
    expect(r.verdict).toBe("CLEAN");
    expect(r.waived).toBe(false);
  });
});

describe("W201 absence of evidence is not a pass", () => {
  it("failed git status => UNMEASURABLE exit 2", () => {
    const r = run({ statusOk: false });
    expect(r.verdict).toBe("UNMEASURABLE");
    expect(r.exit).toBe(2);
    expect(r.reasons.join(" ")).toContain("git status failed");
  });

  it("failed git ls-files => UNMEASURABLE exit 2", () => {
    const r = run({ lsFilesOk: false });
    expect(r.verdict).toBe("UNMEASURABLE");
    expect(r.exit).toBe(2);
  });

  it("unreadable artifact dir => UNMEASURABLE exit 2", () => {
    const r = run({ diskOk: false });
    expect(r.verdict).toBe("UNMEASURABLE");
    expect(r.exit).toBe(2);
  });

  it("UNMEASURABLE is never accompanied by labelProven:true", () => {
    for (const bad of [{ statusOk: false }, { lsFilesOk: false }, { diskOk: false }]) {
      expect(run(bad).labelProven).toBe(false);
    }
  });
});

describe("W201 measured numbers stay on the object", () => {
  it("keeps every count and the per-file detail (W199 dropped a measured field)", () => {
    const r = run();
    const c = r.counts;
    for (const k of [
      "porcelainEntries",
      "inScopeEntries",
      "trackedDirty",
      "presentButUntracked",
      "missingFromDisk",
      "volatileServed",
      "outOfScopeDirty",
      "scored",
    ]) {
      expect(typeof c[k], k).toBe("number");
    }
    expect(r.trackedDirtyDetail[0]).toMatchObject({
      path: "deploy/chat-web/_headers",
      index: " ",
      worktree: "M",
    });
    expect(r.head).toBe("3397712c0");
    expect(r.artifactRoot).toBe(ROOT);
  });

  it("counts always equal the arrays they summarise", () => {
    const r = run();
    expect(r.counts.trackedDirty).toBe(r.trackedDirty.length);
    expect(r.counts.trackedDirty).toBe(r.trackedDirtyDetail.length);
    expect(r.counts.presentButUntracked).toBe(r.presentButUntracked.length);
    expect(r.counts.missingFromDisk).toBe(r.missingFromDisk.length);
    expect(r.counts.volatileServed).toBe(r.volatileServed.length);
  });
});

describe("W201 controls run every time, both directions", () => {
  it("3 controls, all passing, including a gate that must go red", () => {
    const c = G.controls();
    expect(c.cases).toHaveLength(3);
    expect(c.ok).toBe(true);
    for (const x of c.cases) expect(x.ok, x.name).toBe(true);
    expect(c.cases[0].name).toContain("must never read CLEAN");
    expect(c.cases[2].name).toContain("never CLEAN");
  });

  it("wrangler scratch dirs are never counted as served files", () => {
    expect(G.SKIP_DIRS.has(".wrangler")).toBe(true);
    expect(G.SKIP_DIRS.has("node_modules")).toBe(true);
  });
});
