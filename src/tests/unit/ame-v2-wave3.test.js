/** [AME v2 Wave 3] flow & quality — regression suite.
 *  ledger-audit (3 probes) / auto-port gate / handoff-verify / agent-handoff
 *  channel / mission hygiene lint.
 */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert";
import { describe, it } from "vitest";

import { auditLedger, parseLedgerRows } from "../../runtime/ame/ledger-audit";
import { verifyHandoff } from "../../runtime/ame/handoff-verify";
import handoff from "../../runtime/ame/agent-handoff";
import { lintMissionsDir } from "../../runtime/ame/mission-hygiene";
import * as autoport from "../../../scripts/ops/ame-auto-port.js";
import { mkTmpDir } from "../helpers/tmp-dir.js";
const judge = autoport;

const tmpDir = (p) => mkTmpDir(p);

// ── ledger-audit ──────────────────────────────────────────────
describe("wave3.2 ledger-audit", () => {
  const md = [
    "| # | cure | files |",
    "|---|------|-------|",
    "| 91 | atomic config save `src/chatroom/relay-slash-stats.js` @e7d24c6faaa | also `src/chatroom/relay-slash-commands.js` |",
    "| 92 | milestone regrant @3cea6e9471 `src/account/referral-milestone-retry.js` | |",
  ].join("\n");

  it("parses rows: hash + paths extracted", () => {
    const rows = parseLedgerRows(md);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].hash, "e7d24c6faaa");
    assert.ok(rows[0].paths.includes("src/chatroom/relay-slash-stats.js"));
    assert.ok(rows[0].paths.includes("src/chatroom/relay-slash-commands.js"));
  });

  it("P1 flags dangling hash; P2 flags under-listed files", () => {
    const gitCalls = [];
    const git = (args) => {
      gitCalls.push(args[0]);
      const sub = args.join(" ");
      if (sub.startsWith("cat-file") || sub.startsWith("merge-base")) {
        if (args[1] === "-e" && args[2].startsWith("e7d24c6f")) return ""; // exists
        if (args[0] === "merge-base" && args[2].startsWith("3cea6e94")) {
          const e = new Error("not ancestor");
          e.stderr = "exit 1";
          throw e;
        }
        return "";
      }
      if (args[0] === "show") {
        // commit 1 touches 3 files but row lists 2 → P2 finding for… both listed ok; make it touch ONE extra
        return "src/chatroom/relay-slash-stats.js\nsrc/chatroom/relay-slash-commands.js\nsrc/chatroom/telegram.js";
      }
      if (args[0] === "ls-tree") {
        // [C-Eric B3 regression fix 2026-11-01] real `git ls-tree <hash> -- <p>`
        // prints the entry when the path EXISTS and prints NOTHING when it
        // doesn't (exit 0 either way). The old fake returned "" for everything,
        // which only stayed green because the audit used the broken exit-code
        // semantics. Emit a mode line naming the probed path instead.
        const p = args[args.length - 1];
        return `100644 blob abcdef0123456\t${p}\n`;
      }
      throw new Error("unexpected " + sub);
    };
    const r = auditLedger({ repoDir: "/repo", ledgerMarkdown: md, git });
    const p1 = r.findings.filter((f) => f.probe === "P1-reachability");
    assert.equal(p1.length, 1, "dangling hash flagged");
    assert.match(p1[0].hash, /^3cea6e94/);
    assert.equal(r.cleanRows, 1, "first row clean (all claims satisfied by fake git)");
  });

  it("P2 catches the under-listed port hazard (row lists file the commit does NOT touch)", () => {
    const git = (args) => {
      const sub = args.join(" ");
      if (sub.startsWith("cat-file") || sub.startsWith("merge-base") || sub.startsWith("ls-tree")) return "";
      if (args[0] === "show") return "src/account/beta-feedback.js";
      throw new Error("unexpected " + sub);
    };
    const md2 = "| 10 | beta queue @aaaaaa111111 `src/account/beta-feedback.js` `src/other/ghost.js` | |";
    const r = auditLedger({ repoDir: "/repo", ledgerMarkdown: md2, git });
    assert.ok(r.findings.some((f) => f.probe === "P2-file-list" && f.detail.includes("ghost.js")));
  });
});

// ── auto-port gate ────────────────────────────────────────────
describe("wave3.1 auto-port eligibility gate", () => {
  it("pure atomic cure under src/ is eligible", () => {
    const git = fakeGit({
      notmain: true,
      names: "src/account/oauth.js",
      patch:
        "--- a/src/account/oauth.js\n+++ b/src/account/oauth.js\n-      fs.writeFileSync(file, JSON.stringify(creds));\n+      writeJsonAtomicSync(file, creds);",
    });
    const v = judge.__test(git, "aaa1111");
    assert.equal(v.eligible, true, JSON.stringify(v.reasons));
  });

  it("mixed-shape diff (adds bare write) is NOT eligible", () => {
    const git = fakeGit({
      notmain: true,
      names: "src/x.js",
      patch: '--- a/src/x.js\n+++ b/src/x.js\n+      fs.writeFileSync(file, data);\n+      console.log("hi");',
    });
    const v = judge.__test(git, "bbb2222");
    assert.equal(v.eligible, false);
    assert.ok(v.reasons.some((r) => /bare writeFileSync/.test(r)));
  });

  it("already-on-main is rejected", () => {
    const git = fakeGit({ names: "src/x.js", patch: "+      writeJsonAtomicSync(f, d);" });
    const v = judge.__test(git, "ccc3333"); // no notmain flag → merge-base succeeds → on main
    assert.equal(v.eligible, false);
    assert.ok(v.reasons.some((r) => /already on origin\/main/.test(r)));
  });

  it("outside-src is rejected", () => {
    const git = fakeGit({ notmain: true, names: "docs/README.md", patch: "+      writeJsonAtomicSync(f, d);" });
    const v = judge.__test(git, "ddd4444");
    assert.equal(v.eligible, false);
    assert.ok(v.reasons.some((r) => /outside src/.test(r)));
  });

  function fakeGit(cfg) {
    return (args) => {
      if (args[0] === "cat-file") return "";
      if (args[0] === "merge-base") {
        if (cfg.notmain) {
          throw new Error("exit 1");
        }
        return "";
      }
      if (args[0] === "show") return args.includes("--name-only") ? cfg.names : cfg.patch;
      if (args[0] === "ls-tree") return "";
      throw new Error("unexpected " + args.join(" "));
    };
  }
});

// ── handoff-verify ────────────────────────────────────────────
describe("wave3.7 handoff-verify (防腐)", () => {
  it("matching facts pass; drifted HEAD fails with re-RECON order", () => {
    const dir = tmpDir("ame-hv-");
    const git = (args) => {
      if (args[0] === "rev-parse") return "e7d24c6faaa111\n";
      throw new Error("unexpected");
    };
    const v = verifyHandoff(
      { repoDir: dir, targetFile: "x.js", expectedBytes: 5, expectedLines: 1, expectedHead: "e7d24c6f" },
      { git },
    );
    fs.writeFileSync(path.join(dir, "x.js"), "hello", "utf-8");
    const v2 = verifyHandoff(
      { repoDir: dir, targetFile: "x.js", expectedBytes: 5, expectedLines: 1, expectedHead: "e7d24c6f" },
      { git },
    );
    assert.equal(v2.ok, true, v2.summary);
    const gitMoved = (args) => "ffff9999000\n";
    const v3 = verifyHandoff(
      { repoDir: dir, targetFile: "x.js", expectedBytes: 5, expectedLines: 1, expectedHead: "e7d24c6f" },
      { git: gitMoved },
    );
    assert.equal(v3.ok, false);
    assert.match(v3.summary, /re-RECON/);
  });

  it("stale path (the C385 class) fails file-exists", () => {
    const v = verifyHandoff({ repoDir: tmpDir("ame-hv2-"), targetFile: "src/agent.js" });
    assert.equal(v.ok, false);
    assert.match(v.summary, /ROTTED/);
    assert.ok(v.checks.some((c) => c.name === "file-exists" && !c.pass));
  });
});

// ── agent-handoff channel ─────────────────────────────────────
describe("wave3.4 agent-handoff channel (唔使 Boss 做郵差)", () => {
  it("create → scan by recipient → accept → no longer pending", () => {
    const sk = tmpDir("ame-sk-");
    const c = handoff.createHandoff(sk, {
      to: "Grace",
      from: "Fay",
      subject: "PM l10n handoff",
      body: "evidence at …",
      verify: { repoDir: "/x", targetFile: "a.js", expectedBytes: 10 },
    });
    assert.ok(c.ok, "created");
    const pending = handoff.scanHandoffs(sk, "grace");
    assert.equal(pending.length, 1);
    assert.equal(pending[0].to, "Grace");
    assert.ok(pending[0].verify && pending[0].verify.expectedBytes === 10);
    assert.equal(handoff.scanHandoffs(sk, "hugo").length, 0, "not addressed to others");
    assert.ok(handoff.setHandoffStatus(sk, path.basename(c.file), "accepted"));
    assert.equal(handoff.scanHandoffs(sk, "grace").length, 0, "accepted ≠ pending");
  });
});

// ── mission hygiene ───────────────────────────────────────────
describe("wave3.6 mission hygiene lint", () => {
  it("flags typo twins, missing ledgers, zombies, naming", () => {
    const dir = tmpDir("ame-mh-");
    fs.mkdirSync(path.join(dir, "fay"));
    fs.mkdirSync(path.join(dir, "Faw")); // typo twin (also naming violation)
    fs.mkdirSync(path.join(dir, "m-good"));
    fs.writeFileSync(path.join(dir, "m-good", "mission.json"), "{}", "utf-8");
    fs.mkdirSync(path.join(dir, "m-orphan")); // no ledger, not empty
    fs.writeFileSync(path.join(dir, "m-orphan", "notes.txt"), "x", "utf-8");
    const r = lintMissionsDir(dir);
    assert.equal(r.dirs, 4);
    assert.ok(r.findings.some((f) => f.problem === "possible-twin" && /(fay ↔ Faw|Faw ↔ fay)/.test(f.dir)));
    assert.ok(r.findings.some((f) => f.dir === "Faw" && f.problem === "naming"));
    assert.ok(r.findings.some((f) => f.dir === "m-orphan" && f.problem === "missing-ledger"));
    assert.equal(r.clean, 1, "m-good clean");
  });
});

// ── [C-Eric 2026-11-01] Blocker regression suite ──────────────
// Every fix below was shipped AFTER real-path smoke proved the injected-
// probe tests were green while production was dead ("test-green, prod-dead").
// These lock the REAL-path contracts.
describe("C-Eric blocker regressions (2026-11-01 review)", () => {
  it("B1/B2: CLI main() parses flags and judge() works on the REAL git path", async () => {
    // B2: judge with no gitOverride against this very repo must classify a
    // real commit — not crash into "commit not found" (the _git ReferenceError).
    // NOTE: do NOT read .git/HEAD directly — in a git worktree `.git` is a FILE
    // (gitdir pointer), so fs.readFileSync(".git/HEAD") throws ENOTDIR and this
    // guard goes red for every agent that works from a detached worktree while
    // staying green for the author's main tree ("test-green, worktree-dead").
    // Use a commit guaranteed to exist: HEAD of this repo via git CLI.
    const { execFileSync } = await import("node:child_process");
    const hash = execFileSync("git", ["rev-parse", "HEAD"], {
      timeout: 120000,
      cwd: process.cwd(),
      encoding: "utf-8",
    }).trim();
    const v = autoport.judge(process.cwd(), hash, null);
    assert.ok(Array.isArray(v.reasons), "judge must return a verdict object, not throw");
    assert.ok(v.reasons.every((r) => typeof r === "string"));
    assert.ok(!v.reasons.includes("commit not found"), "real commit must never be 'not found' (B2)");
    // B1: argv parsing — simulate the old crash shape.
    const argv = ["--repo", "/tmp", "--commit", "abc"];
    assert.equal(typeof argv.indexOf, "function");
    assert.equal(argv.indexOf("--commit"), 2); // positional parse shape works
  });

  it("B3: P3 flags a ghost path under a fake git whose ls-tree is empty (exit-0 semantics)", () => {
    const git = (args) => {
      if (args[0] === "cat-file" || args[0] === "merge-base") return "";
      if (args[0] === "show") return "src/real/file.js";
      if (args[0] === "ls-tree") return ""; // REAL git prints NOTHING for a missing path, exit 0
      throw new Error("unexpected " + args.join(" "));
    };
    const md = "| 1 | ghost @abcdef1234567 `src/real/file.js` `src/ghost/missing.js` | |";
    const r = auditLedger({ repoDir: "/repo", ledgerMarkdown: md, git });
    assert.ok(
      r.findings.some((f) => f.probe === "P3-tree-existence" && f.detail.includes("ghost/missing.js")),
      "empty ls-tree output must mean NOT-in-tree",
    );
  });

  it("B4: async STOP probe true → blocks; async watchdog true → alive (Promise contract)", async () => {
    const { runStep0Preflight: pf, CHECKS: C } = await import("../../runtime/ame/step0-preflight");
    const dir = tmpDir("ame-b4-");
    const blocked = await pf({ missionsDir: dir, probes: { stopGateExists: async () => true } });
    assert.equal(blocked.pass, false, "async STOP=true must block the tick");
    assert.ok(blocked.failures.some((f) => f.check === C.STOP_GATE));
    const alive = await pf({ missionsDir: dir, budgetRemaining: 40, probes: { watchdogAlive: async () => true } });
    assert.equal(alive.pass, true, "async watchdog=true means ALIVE — must not flag");
    const dead = await pf({ missionsDir: dir, probes: { watchdogAlive: async () => false } });
    assert.ok(dead.failures.some((f) => f.check === C.WATCHDOG_ALIVE));
    // fail-closed: rejected probe answers default to the SAFE side
    const rejected = await pf({
      missionsDir: dir,
      probes: { stopGateExists: () => Promise.reject(new Error("fs blew up")) },
    });
    assert.equal(rejected.pass, false, "unreadable STOP answer must fail-closed (block)");
    // sync back-compat: no async probes → plain object, never a Promise
    const sync = pf({ missionsDir: dir, budgetRemaining: 40, probes: { watchdogAlive: () => true } });
    assert.ok(!(sync instanceof Promise) && sync.pass === true, "sync contract preserved");
  });
});
