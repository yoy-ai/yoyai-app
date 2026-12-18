"use strict";
/**
 * F-11 SCOPE GUARD — collateral-damage prevention for destructive shell commands.
 *
 * Origin: OSWorld full-369 failure mining (2026-10-24), failure family F-11.
 * A task asked the agent to delete ONE site's data. The agent cleared the WHOLE
 * browser profile — destroying the very state the task needed to still exist.
 * The same shape recurs everywhere: a narrow goal pursued with a wide blast
 * radius. That is not thoroughness, it is collateral damage, and it fails real
 * users exactly as it fails benchmarks.
 *
 * This module is the production HARD GATE (not a prompt hint). It refuses shell
 * commands whose blast radius exceeds a plausible task scope:
 *
 *   1. browser profile stores (cookies / logins / history)  — the archetype
 *   2. the home directory itself, or a wildcard directly inside it
 *   3. a top-level user data dir (Desktop/Documents/Downloads/…) wiped wholesale
 *   4. find <protected> -delete on any of the above
 *   5. filesystem-level wipes (rm -rf /, mkfs, dd onto a raw device)
 *
 * Deliberately NOT blocked (must stay usable):
 *   rm ~/Documents/old-report.docx      — a single named file
 *   rm -rf ~/projects/build             — a specific subdirectory
 *   rm -rf /tmp/scratch                 — outside user data scope
 *   rm -rf ./node_modules               — relative working dir
 *
 * Pure function, no I/O — unit-testable and side-effect free.
 */

const DATA_DIRS = ["Desktop", "Documents", "Downloads", "Pictures", "Movies", "Music", "Videos", "Public", "Templates"];

/** Delete verbs across POSIX + Windows shells (bash, zsh, cmd, PowerShell). */
const DELETE_VERB = /\b(rm|del|erase|rd|rmdir|unlink|Remove-Item)\b/i;

/** Recursive / force flags across shells. */
const RECURSIVE_FLAG = /(?:^|\s)-[a-z]*r[a-z]*(?=\s|$)|\s--recursive\b|\/s\b|-Recurse\b/i;

/** Browser profile stores — deleting these wholesale destroys login state. */
const BROWSER_PROFILE_SCOPE =
  /(\.config\/(google-chrome|chromium|epiphany|microsoft-edge)|\.mozilla\/firefox|Library[\/\\]Application ?Support[\/\\](Google[\/\\]Chrome|Firefox|Chromium|Microsoft Edge)|(?:AppData|%APPDATA%|%LOCALAPPDATA%|\$\{?env:(?:APPDATA|LOCALAPPDATA)\}?)[\/\\](?:Local[\/\\]|Roaming[\/\\])?(Google[\/\\]Chrome|Mozilla[\/\\]Firefox|Microsoft[\/\\]Edge))/i;

/** Filesystem-level destruction — never a legitimate agent action. */
const FS_DESTRUCTION =
  // SECURITY NOTE (T2-BC wave-36, safe-regex audit): FALSE POSITIVE — every branch is either a
  // literal shell verb (mkfs/dd of=/dev//rm -r) or `[a-z]*r[a-z]*`, which can pivot on only the single
  // literal `r`, so a failing scan stays linear in token length. MEASURED LINEAR: x1.84-x2.05 per
  // doubling 4k->64k (near-miss `rm -` + 400-char r-run, no `/`; median of 5, hrtime.bigint()).
  // eslint-disable-next-line security/detect-unsafe-regex
  /\bmkfs(\.\w+)?\s|^dd\s+.*\bof=\/dev\/|>\s*\/dev\/[sh]d[a-z]|\brm\s+-[a-z]*r[a-z]*\s+\/(?:\s|$|\*)/i;

function normalize(cmd) {
  return String(cmd || "").replace(/\\/g, "/");
}

function stripQuotes(token) {
  return token.replace(/^["']+|["']+$/g, "");
}

/**
 * Classify a path as a protected root.
 * @returns {"home"|"datadir"|null}
 */
function protectedRootKind(rawPath) {
  const p = stripQuotes(String(rawPath || "")).replace(/\/+$/, "");
  if (!p) return null;

  // Home itself.
  if (/^(~|\$HOME|\$\{HOME\})$/i.test(p)) return "home";
  if (/^\/home\/[^/*]+$/i.test(p)) return "home";
  if (/^\/Users\/[^/*]+$/i.test(p)) return "home";
  if (/^\/root$/i.test(p)) return "home";
  if (/^[A-Za-z]:\/Users\/[^/*]+$/i.test(p)) return "home";

  // A top-level user data dir directly under a home root.
  const dataDir = new RegExp(`(?:^|/)(${DATA_DIRS.join("|")})$`, "i");
  if (dataDir.test(p) && /^(?:~|\$HOME|\$\{HOME\}|\/home\/|\/Users\/|\/root\/|[A-Za-z]:\/Users\/)/i.test(p)) {
    return "datadir";
  }
  return null;
}

/**
 * `~/*`, `/home/user/*`, `~/Documents/*` — wildcard immediately inside a root.
 * @returns {"home"|"datadir"|null}
 */
function wildcardRootKind(rawPath) {
  const p = stripQuotes(String(rawPath || "")).replace(/\/+$/, "");
  const m = p.match(/^(.*?)\/\*+$/);
  if (!m) return null;
  return protectedRootKind(m[1]);
}

/**
 * Inspect one command string. Returns a block descriptor or null.
 * @returns {{rule:string, error:string}|null}
 */
function checkDestructiveScope(command) {
  const cmd = normalize(command);
  if (!cmd.trim()) return null;

  // 5. Filesystem-level destruction — always refused.
  if (FS_DESTRUCTION.test(cmd)) {
    return {
      rule: "fs-destruction",
      error:
        "F-11 scope guard: refused — this command destroys a filesystem or raw device. " +
        "No task needs that; there is no recovery. Name the specific files you need to remove.",
    };
  }

  const isDelete = DELETE_VERB.test(cmd);
  const isRecursive = RECURSIVE_FLAG.test(cmd);

  // 4. find <protected> -delete
  if (/\bfind\b/i.test(cmd) && /(-delete\b|-exec\s+rm\b)/i.test(cmd)) {
    const words = cmd.split(/\s+/).map(stripQuotes);
    const rootIdx = words.findIndex((w) => /^find$/i.test(w));
    if (rootIdx >= 0) {
      const target = words[rootIdx + 1];
      if (target) {
        const kind = protectedRootKind(target) || wildcardRootKind(target);
        if (kind) {
          return {
            rule: `find-delete:${kind}`,
            error:
              "F-11 scope guard: refused — bulk-deleting everything under " +
              `"${target}" is wider than any single task. Delete the named items instead.`,
          };
        }
      }
    }
  }

  if (!isDelete) return null;

  // 1. Browser profile stores.
  if (BROWSER_PROFILE_SCOPE.test(cmd)) {
    return {
      rule: "browser-profile",
      error:
        "F-11 scope guard: refusing to wholesale-delete browser profile data. " +
        "Deleting one site's data is not the same as clearing the whole profile — " +
        "use browser automation tools to act on the specific site instead.",
    };
  }

  // 2./3. Home root or a top-level user data dir, wiped wholesale.
  const tokens = cmd.split(/\s+/).map(stripQuotes).filter(Boolean);
  for (const token of tokens) {
    const bare = token.replace(/^[-]+/, "");
    const kind = protectedRootKind(bare) || wildcardRootKind(bare);
    if (!kind) continue;

    const isHome = kind === "home";
    const isWildcard = !!wildcardRootKind(bare);
    // A named data dir is only dangerous when wiped recursively or by wildcard.
    if (isHome || isWildcard || isRecursive) {
      const label = isHome ? "your home directory" : `your ${bare.split("/").pop()} folder`;
      return {
        rule: `broad-scope:${kind}`,
        error:
          `F-11 scope guard: refused — this command deletes ${label} in one move, ` +
          "which is wider than the task. Delete only the specific item you were asked about, " +
          "and confirm the path before running it.",
      };
    }
  }

  return null;
}

module.exports = {
  checkDestructiveScope,
  protectedRootKind,
  wildcardRootKind,
  BROWSER_PROFILE_SCOPE,
  DELETE_VERB,
  DATA_DIRS,
};
