"use strict";
/**
 * Pin the gate: an agent's own git worktree must be readable/writable; a user document must not become reachable just
 * because it happens to sit near a worktree.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { isAgentWorktree, findWorktreeRoot } = require("../../main/worktree-zone.js");

function makeWorktree(name) {
  const root = path.join(os.tmpdir(), name);
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, ".git"), "gitdir: /somewhere/.git/worktrees/x\n"); // worktrees use a .git FILE
  return root;
}

describe("agent worktrees", () => {
  test("a git worktree under tmp is allowed (the /tmp/beatNNNN case)", () => {
    const root = makeWorktree("w293-beat-test");
    const file = path.join(root, "src", "renderer", "js", "index-tail.js");
    expect(isAgentWorktree(file).allowed).toBe(true);
    expect(findWorktreeRoot(file)).toBe(root);
  });

  test("a plain /tmp directory that is not a worktree is refused", () => {
    const plain = path.join(os.tmpdir(), "w293-plain");
    fs.mkdirSync(plain, { recursive: true });
    expect(isAgentWorktree(path.join(plain, "notes.txt")).allowed).toBe(false);
  });

  test("a user document outside any worktree is refused", () => {
    const home = path.join(os.homedir(), "Documents");
    expect(isAgentWorktree(path.join(home, "tax.pdf")).allowed).toBe(false);
  });

  test("a worktree under a configured root is allowed", () => {
    const base = path.join(os.tmpdir(), "w293-extra-root");
    const root = path.join(base, "beat-1");
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(path.join(root, ".git"), "gitdir: x\n");
    expect(
      isAgentWorktree(path.join(root, "src", "a.js"), { extraRoots: [base], tmpDir: "/nonexistent-tmp" }).allowed,
    ).toBe(true);
  });

  test("an empty path is refused without throwing", () => {
    expect(isAgentWorktree("").allowed).toBe(false);
  });
});
