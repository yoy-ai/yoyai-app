/**
 * [W1110-A28] ledger-audit — path fidelity pins.
 *
 * Two defects proven on the pre-fix source (2026-11-10 02:5x tick):
 *   D1 FALSE POSITIVE (parse): every backticked span became a "claimed path",
 *      including commands/refs/hashes. Real smoke on a well-formed row:
 *        input  "… `src/chatroom/relay-slash-stats.js` @e7d24c6faaa | see `git log` and `origin/main`"
 *        pre-fix paths = ["src/chatroom/relay-slash-stats.js","git log","origin/main"]
 *      → P2/P3 fire on rows that are actually clean. The probes then get muted
 *      by noise, which is how a real under-listed row slips through.
 *   D2 FALSE NEGATIVE (P2): the matcher compared basenames only, so a row that
 *      named the WRONG DIRECTORY scored clean. Real smoke: row claims
 *      `src/renderer/index.html`, commit touched only `src/main/index.html`
 *      → pre-fix findings [] and cleanRows 1.
 *
 * Both are asserted below against the fixed source. The historical numbers are
 * recorded in the header so the pins are meaningful without re-running pre-fix.
 */
import assert from "node:assert";
import { describe, it } from "vitest";

import { auditLedger, parseLedgerRows } from "../../runtime/ame/ledger-audit";

function fakeGit(opts = {}) {
  const calls = [];
  const git = (args) => {
    calls.push(args.join(" "));
    const sub = args.join(" ");
    if (sub.startsWith("cat-file")) return "";
    if (sub.startsWith("merge-base")) return "";
    if (args[0] === "show") return opts.touched || "";
    if (args[0] === "ls-tree") return "100644 blob abcdef0123456\t" + args[args.length - 1] + "\n";
    throw new Error("unexpected " + sub);
  };
  git.calls = calls;
  return git;
}

describe("W1110-A28 ledger-audit path fidelity", () => {
  it("D1: backticked commands / refs / hashes are NOT claimed paths", () => {
    const md =
      "| 91 | atomic config save `src/chatroom/relay-slash-stats.js` @e7d24c6faaa | see `git log` and `origin/main` and `4d69f1215` |";
    const rows = parseLedgerRows(md);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].paths, ["src/chatroom/relay-slash-stats.js"]);
  });

  it("D1b: backticked `file:line` disease keys normalise to the file path", () => {
    const rows = parseLedgerRows("| 5 | cure @aaaaaaaa1111 `src/main/index.html:138` | |");
    assert.deepEqual(rows[0].paths, ["src/main/index.html"]);
  });

  it("D2: wrong-directory claim on the same basename now FIRES (was silently clean)", () => {
    const git = fakeGit({ touched: "src/main/index.html" });
    const r = auditLedger({
      repoDir: "/repo",
      ledgerMarkdown: "| 12 | cure @aaaaaa111111 `src/renderer/index.html` | |",
      git,
    });
    const p2 = r.findings.filter((f) => f.probe === "P2-file-list");
    assert.equal(p2.length, 1, "wrong directory must be flagged");
    assert.match(p2[0].detail, /src\/renderer\/index\.html/);
    assert.equal(r.cleanRows, 0);
  });

  it("D2b: abbreviated path still tolerated (the leniency's legitimate purpose)", () => {
    const git = fakeGit({ touched: "src/renderer/index.html" });
    const r = auditLedger({
      repoDir: "/repo",
      ledgerMarkdown: "| 12 | cure @aaaaaa111111 `renderer/index.html` | |",
      git,
    });
    assert.equal(r.findings.filter((f) => f.probe === "P2-file-list").length, 0);
    assert.equal(r.cleanRows, 1);
  });

  it("D2c: correct full path stays clean (no regression)", () => {
    const git = fakeGit({ touched: "src/account/oauth.js\nsrc/account/oauth-store.js" });
    const r = auditLedger({
      repoDir: "/repo",
      ledgerMarkdown: "| 3 | cure @bbbbbb222222 `src/account/oauth.js` `account/oauth-store.js` | |",
      git,
    });
    assert.deepEqual(r.findings, []);
    assert.equal(r.cleanRows, 1);
  });

  it("D2d: unrelated same-named file elsewhere still flags exactly once", () => {
    const git = fakeGit({ touched: "src/other/index.html" });
    const r = auditLedger({
      repoDir: "/repo",
      ledgerMarkdown: "| 7 | cure @cccccc333333 `src/renderer/index.html` | |",
      git,
    });
    assert.equal(r.findings.filter((f) => f.probe === "P2-file-list").length, 1);
  });

  it("P1 still short-circuits before P2/P3 (dangling hash = one finding, not three)", () => {
    const git = (args) => {
      const sub = args.join(" ");
      if (sub.startsWith("merge-base")) {
        const e = new Error("not ancestor");
        e.stderr = "exit 1";
        throw e;
      }
      if (sub.startsWith("cat-file")) return "";
      if (args[0] === "show") return "src/x.js";
      if (args[0] === "ls-tree") return "100644 blob abc\t" + args[args.length - 1] + "\n";
      throw new Error("unexpected " + sub);
    };
    const r = auditLedger({ repoDir: "/repo", ledgerMarkdown: "| 1 | cure @dddddd444444 `src/x.js` | |", git });
    assert.equal(r.findings.length, 1);
    assert.equal(r.findings[0].probe, "P1-reachability");
  });
});
