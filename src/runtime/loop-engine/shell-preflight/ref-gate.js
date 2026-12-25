"use strict";
/**
 * shell-preflight/ref-gate.js — P3 (2026-12-23) root-cause gate.
 *
 * MEASURED (3 days, 2 agents, 400 failure rows): 181 failures (45%) were
 * `&&`-chains that died because a git ref in them did not exist — the model
 * guessed a ref name, `git show/log/diff` failed, and the rest of the chain
 * never ran. Every prior fix explained the failure AFTER the spawn; nothing
 * blocked the guess, so it re-happened 181 times.
 *
 * This runs BEFORE the spawn. For the revision-consuming git subcommands it
 * resolves the ref with `git rev-parse --verify --quiet <ref>^{commit}`.
 * Missing → refuse with the refs that DO exist, so the next line is right
 * the first time (no "list refs" round-trip either).
 *
 * Conservative by construction — it only refuses when it is certain:
 *   - the token must look like a bare ref (no `$`, glob, quote, or `..` range)
 *   - creation flags (-b -B -c -C --orphan) stand the gate down
 *   - anything that is not a git repo stands the gate down
 *   - a rev-parse that errors for any other reason stands the gate down
 */

const { spawnSync } = require("child_process");

const REF_SUBCOMMANDS = new Set([
  "show",
  "log",
  "diff",
  "diff-tree",
  "merge",
  "rebase",
  "cherry-pick",
  "revert",
  "reset",
  "checkout",
  "switch",
  "describe",
]);

const CREATION_FLAGS = /(^|\s)(-b|-B|-c|--orphan|--create)(\s|$)/;

const REF_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._\/@{}~^-]*$/;

// Flags that consume the next token as their VALUE — that token is not a ref.
const VALUE_FLAGS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--abbrev", "-n", "--max-count"]);

function _statements(command) {
  return String(command || "")
    .split(/\n|;|&&|\|\|/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function _tokenize(statement) {
  return statement.split(/\s+/).filter(Boolean);
}

/**
 * @returns {{ sub: string, ref: string } | null}
 */
function _refCandidate(statement) {
  if (CREATION_FLAGS.test(statement)) return null;
  const toks = _tokenize(statement);
  if (!toks.length) return null;

  // command word may be preceded by env assignments: FOO=1 git show X
  let i = 0;
  while (i < toks.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(toks[i])) i++;
  if (i >= toks.length) return null;

  const word = toks[i].split("/").pop();
  if (word !== "git") return null;
  i++;

  // git-level flags before the subcommand: git -C dir show X
  while (i < toks.length && toks[i].startsWith("-")) {
    if (VALUE_FLAGS.has(toks[i])) i += 2;
    else i++;
  }
  if (i >= toks.length) return null;

  const sub = toks[i];
  if (!REF_SUBCOMMANDS.has(sub)) return null;
  i++;

  for (; i < toks.length; i++) {
    const t = toks[i];
    if (t.startsWith("-")) {
      if (VALUE_FLAGS.has(t)) i++;
      continue;
    }
    // range or path-ish tokens are not single-ref verifiable
    if (t.includes("..") || t.includes(":")) return { sub, ref: null };
    if (!REF_SHAPE.test(t)) return { sub, ref: null };
    return { sub, ref: t };
  }
  return { sub, ref: null };
}

function _git(args, cwd) {
  try {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 3000 });
    return { status: r.status, stdout: (r.stdout || "").trim() };
  } catch {
    return { status: null, stdout: "" };
  }
}

function _refExists(ref, cwd) {
  const r = _git(["rev-parse", "--verify", "--quiet", ref + "^{commit}"], cwd);
  if (r.status === 0) return true;
  if (r.status === 1) return false; // definitively not a commit in this repo
  return null; // unknown → stand down
}

function _nearRefs(cwd, limit) {
  const r = _git(["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads", "refs/remotes"], cwd);
  if (r.status !== 0 || !r.stdout) return [];
  const seen = new Set();
  const out = [];
  for (const line of r.stdout.split("\n")) {
    const name = line.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= (limit || 12)) break;
  }
  return out;
}

/**
 * @param {string} command
 * @param {{ cwd?: string }} [opts]
 * @returns {null | { success: false, error: string }}
 */
function refGate(command, opts) {
  const cwd = (opts && opts.cwd) || process.cwd();
  for (const st of _statements(command)) {
    const c = _refCandidate(st);
    if (!c || !c.ref) continue;
    const ok = _refExists(c.ref, cwd);
    if (ok !== false) continue; // exists, or cannot tell → allow
    const near = _nearRefs(cwd, 12);
    const list = near.length ? near.join(", ") : "(no refs found — is this a git repo?)";
    return {
      success: false,
      error:
        `🔍 REF NOT FOUND — NOTHING RAN: \`git ${c.sub} ${c.ref}\` — \`${c.ref}\` does not resolve to a commit in ${cwd}.\n` +
        `Refs that DO exist here (newest first): ${list}\n` +
        `NEXT STEP: re-run with one of those exact names. Do not guess a ref again — ` +
        `a guessed ref kills the whole && chain behind it.`,
    };
  }
  return null;
}

module.exports = { refGate, _refCandidate, _refExists, _nearRefs };
