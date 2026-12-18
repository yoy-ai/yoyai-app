#!/usr/bin/env bash
# weapon-gap-audit.sh — [W-AUDIT 2026-10-24]
# Classifies every recorded tool failure by the WEAPON that would have solved it.
# Purpose: stop counting failures, start counting gaps. A failure is only useful
# if it names the missing capability.
#
# Usage:  bash ~/YOY/weapon-gap-audit.sh [--md] [logfile ...]
#         (default: every ~/YOY/*/system/failure-log.jsonl)
set -uo pipefail
MD=0
FILES=()
for a in "$@"; do
  if [ "$a" = "--md" ]; then MD=1; else FILES+=("$a"); fi
done
if [ ${#FILES[@]} -eq 0 ]; then
  while IFS= read -r f; do FILES+=("$f"); done < <(ls "$HOME"/YOY/*/system/failure-log.jsonl 2>/dev/null)
fi
[ ${#FILES[@]} -eq 0 ] && { echo "no failure logs found"; exit 0; }

python3 - "${FILES[@]}" <<'PY'
import sys, json, re, collections, datetime

# ── weapon gaps: (gap id, detection regex over toolName+args+error, weapon, rung) ──
GAPS = [
    ("trusted-input", r"isTrusted|synthetic|nothing happened|no effect|click ignored",
     "browser_trusted_input", "R2 CDP Input (isTrusted=true)"),
    ("auth-wall", r"signin|login|401|403|accounts\.google|auth0|okta|session expired|unauthor",
     "API/token route → real-profile session", "R1 API-first / R3 real profile"),
    ("zombie-render", r"selector not found|element not found|not-found|waiting for selector|timeout.*click|control never",
     "browser_render_control fresh_nav", "R2b re-mount"),
    ("race-stale-dom", r"stale|detached|element is not attached|navigat.*while|race",
     "browser_render_control wait_settled", "R2c settle"),
    ("dialog-lifecycle", r"dialog|modal|popover|overlay.*(gone|closed)|confirm",
     "browser_render_control chain", "R2d atomic chain"),
    ("cross-origin-iframe", r"iframe|cross-origin|oopif|frame.*denied|X-Frame",
     "YOY Bridge extension (all_frames)", "R3.5 extension"),
    ("playwright-missing", r"playwright|Executable doesn'?t exist|browserType\.launch",
     "browserMode:user (CDP lane) + install playwright", "config"),
    ("focus-window", r"focus|frontmost|not active window|activate.*failed",
     "a11y_find/a11y_click (no focus steal)", "R4 a11y-first"),
    ("empty-error", r'^\s*$|"error"\s*:\s*""|unknown error',
     "never-empty reason contract (fixed 2026-10-24)", "bug"),
    ("timeout-generic", r"timeout|timed out|ETIMEDOUT",
     "settle + fresh_nav, then API route", "R2b"),
    ("api-shape", r"400|422|schema|unexpected token|JSON parse",
     "read the console's own API contract before automating UI", "R1"),
]

counts = collections.Counter()
by_tool = collections.Counter()
examples = {}
total = 0
for path in sys.argv[1:]:
    try:
        fh = open(path, "r", errors="replace")
    except OSError:
        continue
    for line in fh:
        line = line.strip()
        if not line:
            continue
        try:
            rec = json.loads(line)
        except Exception:
            continue
        total += 1
        tool = rec.get("toolName") or rec.get("tool") or "?"
        # Classify on the ERROR surface, not on args (a shell command mentioning
        # "login" is not an auth wall). Automation weapons only.
        err = " ".join(str(rec.get(k, "")) for k in ("error", "reason", "result"))
        INFRA = ("shell_exec", "run_tests", "edit_file", "write_file", "read_file",
                 "create_document", "create_diagram_drawio", "save_file", "list_directory")
        blob = f"{tool} {err}"
        if tool in INFRA and not re.search(r"playwright|isTrusted|iframe|selector", err, re.I):
            counts["dev-infra (not an automation gap)"] += 1
            by_tool[tool] += 1
            examples.setdefault("dev-infra (not an automation gap)", (tool, err[:110] or "(no error text)"))
            continue
        hit = None
        for gid, rx, weapon, rung in GAPS:
            if re.search(rx, blob, re.I):
                hit = (gid, weapon, rung)
                break
        if not hit:
            hit = ("unclassified", "needs manual review", "—")
        counts[hit[0]] += 1
        by_tool[tool] += 1
        examples.setdefault(hit[0], (tool, blob[:110]))

lookup = {g[0]: (g[2], g[3]) for g in GAPS}
lookup["unclassified"] = ("needs manual review", "—")
lookup["dev-infra (not an automation gap)"] = ("not a weapon gap — dev/build/IO failure", "n/a")

say = print

say(f"# Weapon-Gap Audit — {datetime.datetime.now():%Y-%m-%d %H:%M}")
say("")
say(f"**{total} failures** across {len(sys.argv)-1} log(s). A failure that does not name a missing weapon is noise.")
say("")
say("| Gap | Count | Weapon that closes it | Rung |")
say("|---|---:|---|---|")
for gid, n in counts.most_common():
    weapon, rung = lookup[gid]
    say(f"| `{gid}` | {n} | {weapon} | {rung} |")
say("")
say("## Top failing tools")
say("")
for tool, n in by_tool.most_common(8):
    say(f"- `{tool}` — {n}")
say("")
say("## One example per gap")
say("")
for gid in counts:
    tool, blob = examples[gid]
    say(f"- **{gid}** ({tool}): `{blob}`")
PY
