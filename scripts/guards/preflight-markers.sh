#!/bin/sh
# Layer 0 for the unresolved-conflict-marker class — PURE SHELL, zero node.
#
# WHY THIS EXISTS ON TOP OF G2 (scripts/guards/index.js):
#
#   1. Node-dies-first. G2 is a node program, so it cannot report the file that
#      matters most: a conflicted ROOT package.json. Node resolves its own
#      config before any user code runs and exits with ERR_INVALID_PACKAGE_CONFIG,
#      i.e. the checker dies before it can check. Proven on e8c6176ef:
#      markers in package.json => the guard run exits 1 with a *Node* error and
#      prints no G2 finding. A diagnostic tool that dies with the subject is not
#      a diagnostic tool.
#
#   2. Structurally out of G2's reach. G2 walks .js/.cjs/.json/.html/.css and
#      skips every dot-directory, so on e8c6176ef these were FALSE GREEN —
#      markers injected, `node scripts/guards/index.js` still printed
#      "all guards passed" and exited 0:
#        .github/workflows/*.yml (4 files)   conflicted CI config commits clean
#        .husky/pre-commit, .husky/pre-push  extensionless — the gate itself
#        .serena/project.yml
#      A conflicted pre-commit is the worst of the set: the thing that is
#      supposed to stop bad commits becomes a broken commit.
#
# COST MEASURED BEFORE WIRING (not after): `git grep` over the whole tracked
# tree returns 0 hits today, so this layer closes a class for free — it does
# not turn a green tree red.
#
# SCOPE: tracked files only (git grep), binary files skipped (-I). *.md and
# *.mdx are excluded on purpose — a run of 7+ "=" is a legal Markdown setext H1
# underline, so including them would fire on documentation. Same risk split and
# same reasoning as G2's .md note. Do NOT "simplify" this by dropping the
# exclude, and do NOT narrow the pathspec to src/.
#
# EXIT: 0 = clean, 1 = markers found OR the scan could not run (never silent).

set -u

# HARDENING (2026-11-11). This used to be a single check: "git rev-parse
# --git-dir fails -> assume a non-git tree -> exit 0". That made a MISSING git
# indistinguishable from an ABSENT repository, and the missing case exits 0
# (clean). Proven: spawn this script with a mangled PATH, drop conflict markers
# in the index, and it printed nothing and exited 0. A broken environment must
# report "could not check", never "clean".
if ! command -v git >/dev/null 2>&1; then
    printf '\n'
    printf '\xe2\x9b\x94 BLOCKED: preflight marker scan cannot run — git not found on PATH\n'
    printf '\n   Refusing to report "clean" for a check that did not execute.\n\n'
    exit 1
fi

if ! git rev-parse --git-dir >/dev/null 2>&1; then
    # Genuinely not a git work tree (e.g. exported tarball). Nothing to scan.
    exit 0
fi

# The pathspec below is "." — which is cwd-relative. Git normally runs
# pre-commit from the work-tree root, but husky's shim and `git -C` callers are
# not guaranteed to. Without this, a hook invoked from a subdirectory would
# scan only that subdirectory and print a confident "clean" — the same
# narrowed-scope bug as G2/G3, one layer up. Pin the root explicitly.
toplevel=$(git rev-parse --show-toplevel 2>/dev/null)
if [ -z "$toplevel" ]; then
    printf '\n'
    printf '\xe2\x9b\x94 BLOCKED: preflight marker scan cannot resolve the work-tree root\n'
    printf '\n   Refusing to report "clean" for a check that did not execute.\n\n'
    exit 1
fi
cd "$toplevel" || exit 1

# |||| = 7 pipe chars (merge base section, diff3 style) — G2's regex omits it.
pattern='^(<{7}|={7}|>{7}|\|{7})( |$)'

hits=$(git grep -n -I -E "$pattern" -- . ':(exclude)*.md' ':(exclude)*.mdx' 2>&1)
rc=$?

case $rc in
    0)
        printf '\n'
        printf '\xe2\x9b\x94 BLOCKED: unresolved conflict markers (preflight, before any node runs)\n'
        _n=0
        printf '%s\n' "$hits" | {
            while IFS= read -r _line; do
                _n=$((_n + 1))
                if [ "$_n" -gt 40 ]; then break; fi
                printf '   %s\n' "$_line"
            done
        }
        printf '\n'
        printf '   This layer exists because a conflicted package.json kills Node at\n'
        printf '   startup, and because G2 cannot see dot-dirs, .yml or extensionless\n'
        printf '   hooks. Resolve the markers above, then re-commit.\n\n'
        exit 1
        ;;
    1)
        exit 0
        ;;
    *)
        printf '\n'
        printf '\xe2\x9b\x94 BLOCKED: preflight marker scan could not run (git grep exit %s)\n' "$rc"
        _n=0
        printf '%s\n' "$hits" | {
            while IFS= read -r _line; do
                _n=$((_n + 1))
                if [ "$_n" -gt 10 ]; then break; fi
                printf '   %s\n' "$_line"
            done
        }
        printf '\n   Refusing to report "clean" for a check that did not execute.\n\n'
        exit 1
        ;;
esac
