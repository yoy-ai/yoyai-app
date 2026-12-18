/**
 * W1110-A57 — scoped-abort silent-catch sentinel pins
 *
 * Lane: fix/scoped-abort-silent-catch-w1110
 * Target: src/runtime/sdk/scoped-abort.js (3 census findings — comment-only fix)
 *
 * A57-1  Anti-neutering pin: the three sentinel comments must stay. If a future
 *        refactor strips them (minifier, "cleanup", or well-meaning deletion),
 *        this goes red BEFORE the census regresses.
 * A57-2  Census-zero pin: the auditor must report zero findings for this file.
 * A57-3  Behaviour pin (the contract the comments describe, kept verbatim):
 *        - registerTopicAbort never throws, even on a hostile agent object
 *        - abortRun({topicId}) on an already-thrown controller still deletes
 *          the map entry (dead controller never leaks in the map)
 *        - abortRun global path clears the topic map and returns true
 * A57-4  Syntax floor: file stays parseable.
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const FILE = path.join(ROOT, "src", "runtime", "sdk", "scoped-abort.js");
const src = () => fs.readFileSync(FILE, "utf8");

describe("W1110-A57 scoped-abort silent-catch pins", () => {
  test("A57-1: three fail-open sites routed to the bounded once-log owner (anti-neutering)", () => {
    const s = src();
    // [beat 2221] Re-pinned: the three sites were upgraded from comment-only
    // "optional:" swallows to the shared bounded once-log owner (makeWarnOnce).
    // A bare-swallow regression now fails here, so the guard is STRONGER, not
    // weaker — we pin the owner + its stable keys, never the retired wording.
    expect(s).toMatch(/const _abortWarn = makeWarnOnce\("sdk:scoped-abort"\)/);
    // [beat 2324 re-pin 2026-11-22] P3-241's noteAbort insertions made prettier
    // rewrap these _abortWarn calls onto multiple lines, so the single-line
    // regexes went red with ZERO behaviour change. Whitespace-tolerant re-pin:
    // still pins owner + stable KEY (anti-neutering intent unchanged), but a
    // reformat can never again mask or fake a regression here.
    // registerTopicAbort — tracking catch
    expect(s).toMatch(/_abortWarn\(\s*"register:" \+ \(topicId \|\| "_global"\)/);
    // abortRun scoped — re-abort catch
    expect(s).toMatch(/_abortWarn\(\s*"reabort:" \+ _topicFilter/);
    // abortRun global — clear() catch
    expect(s).toMatch(/_abortWarn\(\s*"clear",/);
    // No site may regress to an empty swallow
    expect(s).not.toMatch(/catch \([^)]*\) \{\s*\}/);
    // Zero behaviour change guard: no console.* added inside registerTopicAbort's catch
    const reg = s.slice(s.indexOf("function registerTopicAbort"), s.indexOf("function isBackgroundTopic"));
    expect(reg).not.toMatch(/console\.(log|warn|error)/);
  });

  test("A57-2: census reports zero findings for scoped-abort.js", () => {
    const out = execFileSync("node", [path.join(ROOT, "scripts", "audit-silent-catch.cjs")], {
      timeout: 120000,
      encoding: "utf8",
      cwd: ROOT,
    });
    const hits = out.split("\n").filter((l) => l.includes("scoped-abort.js"));
    expect(hits).toHaveLength(0);
  });

  test("A57-3a: registerTopicAbort never throws on hostile agent", () => {
    const { registerTopicAbort } = require(FILE);
    const hostile = new Proxy(
      {},
      {
        set() {
          throw new Error("boom");
        },
      },
    );
    expect(() => registerTopicAbort(hostile, "t1", { abort() {} }, { source: "scheduled" })).not.toThrow();
    // Normal path still registers
    const agent = {};
    registerTopicAbort(agent, "t1", "CTRL1");
    expect(agent._abortControllersByTopic.get("t1")).toBe("CTRL1");
    registerTopicAbort(agent, null, "CTRL-G"); // topic-less -> _global
    expect(agent._abortControllersByTopic.get("_global")).toBe("CTRL-G");
  });

  test("A57-3b: scoped abortRun on throwing controller still deletes map entry", () => {
    const { registerTopicAbort, abortRun } = require(FILE);
    const agent = {};
    const deadCtrl = {
      abort() {
        throw new Error("already settled");
      },
    };
    registerTopicAbort(agent, "bg1", deadCtrl, { source: "scheduled" });
    const killed = abortRun(agent, { topicId: "bg1", reason: "user-abort" });
    expect(killed).toBe(true);
    // Dead controller must NOT leak in the map (comment contract)
    expect(agent._abortControllersByTopic.has("bg1")).toBe(false);
    expect(agent._abortMetaByTopic.has("bg1")).toBe(false);
  });

  test("A57-3c: global abortRun clears topic map and returns true", () => {
    const { registerTopicAbort, abortRun } = require(FILE);
    const agent = {};
    let abortedWith = null;
    registerTopicAbort(agent, "t1", {
      abort(r) {
        abortedWith = r;
      },
    });
    agent._activeAbortController = {
      abort(r) {
        abortedWith = r;
      },
    };
    expect(abortRun(agent, "stop")).toBe(true);
    expect(abortedWith).toBe("stop");
    expect(agent._activeAbortController).toBe(null);
    expect(agent._abortControllersByTopic.size).toBe(0);
  });

  test("A57-4: syntax floor (file parses)", () => {
    expect(() => execFileSync("node", ["--check", FILE], { timeout: 120000, stdio: "pipe" })).not.toThrow();
  });
});
