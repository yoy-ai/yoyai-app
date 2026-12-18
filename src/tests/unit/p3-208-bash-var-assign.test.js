/**
 * p3-208 — `$repo=/path` owns its failure (22 fleet rows / 14h, 4 agents).
 *
 * Before: the failure got "`;` multi-statement lines are unreliable" +
 * "path does not exist". Both are wrong, and both send the retry down a path
 * that keeps the broken assignment.
 */
const fs = require("fs");
const path = require("path");
const { classifyBashVarAssign } = require("../../runtime/loop-engine/shell-preflight/bash-var-assign");
const { attachShellHints } = require("../../runtime/loop-engine/shell-preflight");

const REAL_CMD = `$repo="/Users/andyliteco.com.au/YOY/deploy-main"; cd $repo; git status`;
const REAL_OUT = `/bin/bash: =/Users/andyliteco.com.au/YOY/deploy-main: No such file or directory
fatal: cannot change to 'statu`;

describe("P3-208 bash assignment shape", () => {
  it("classifies the real fleet command", () => {
    const h = classifyBashVarAssign(REAL_CMD);
    expect(h).toBeTruthy();
    expect(h).toMatch(/NO `\$` on the left/);
    expect(h).toMatch(/^bash assignment/);
  });

  it("catches the spaced-assignment variant", () => {
    const h = classifyBashVarAssign("repo = /Users/x; cd /Users/x");
    expect(h).toBeTruthy();
    expect(h).toMatch(/does not allow spaces/);
  });

  it("stays silent on correct assignments and on unrelated commands", () => {
    expect(classifyBashVarAssign('repo="/Users/x"; cd "$repo"')).toBeNull();
    expect(classifyBashVarAssign("cd /Users/x && git status")).toBeNull();
    expect(classifyBashVarAssign("echo $HOME")).toBeNull();
    expect(classifyBashVarAssign("")).toBeNull();
  });

  it("only looks at command position, not mid-argument", () => {
    expect(classifyBashVarAssign('echo "a $b=c"')).toBeNull();
  });

  it("the wired hint REPLACES the misleading `;`/path hints", () => {
    const res = attachShellHints({ success: false, error: "", stderr: REAL_OUT }, REAL_CMD, {});
    const text = String(res.error || res.output || "");
    expect(text).toMatch(/NO `\$` on the left/);
    expect(text).not.toMatch(/multi-statement lines are unreliable/);
    expect(text).not.toMatch(/path does not exist — verify/);
    // exactly one hint block, so nothing contradicts the diagnosis
    expect((text.match(/💡 shell preflight:/g) || []).length).toBe(1);
  });

  it("wiring is present in the preflight source", () => {
    // [2026-11-07 C477 retarget] shell-preflight split into ./shell-preflight/*
    // families — the call-site now lives in attach-hints.js. Read both so the
    // wiring pin survives the facade+family layout.
    const src =
      fs.readFileSync(path.join(__dirname, "../../runtime/loop-engine/shell-preflight.js"), "utf8") +
      fs.readFileSync(path.join(__dirname, "../../runtime/loop-engine/shell-preflight/attach-hints.js"), "utf8");
    expect(src).toContain("classifyBashVarAssign(cmd)");
    expect(src).toContain('require("./bash-var-assign")');
  });
});
