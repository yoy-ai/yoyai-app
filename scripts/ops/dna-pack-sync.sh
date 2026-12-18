#!/usr/bin/env bash
# dna-pack-sync.sh — [W-DNA-AUTO 2026-10-24]
# Keeps the shipped YOY DNA pack honest: the manifest must describe EXACTLY the
# lesson files on disk. Drift here means the agent either forgets a lesson or
# ships a phantom one — both are silent quality loss.
#
# Usage: bash ~/YOY/dna-pack-sync.sh [--fix] [--md]
#   --fix  rewrite manifest totals (total/total_bytes/avg_bytes/cats/built_at)
set -uo pipefail
SRC="${YOY_SRC:-$HOME/YOY/source}"
PACK="$SRC/resources/yoy-dna"
LESSONS="$PACK/lessons"
MAN="$PACK/manifest.json"
SHARED="${YOY_SHARED_KNOWLEDGE:-$HOME/YOY/shared-knowledge}/lessons"
[ -d "$LESSONS" ] || { echo "DNA pack not found at $LESSONS"; exit 1; }

FIX=0
for a in "$@"; do [ "$a" = "--fix" ] && FIX=1; done

python3 - "$LESSONS" "$MAN" "$SHARED" "$FIX" <<'PY'
import sys, os, json, glob, datetime

lessons_dir, man_path, shared_dir, fix = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4] == "1"
files = sorted(glob.glob(os.path.join(lessons_dir, "*.md")))
disk = {os.path.basename(f): os.path.getsize(f) for f in files}

man = {}
if os.path.exists(man_path):
    try:
        man = json.load(open(man_path))
    except Exception as e:
        print(f"FATAL: manifest is not valid JSON: {e}")
        sys.exit(2)
entries = man.get("lessons") or man.get("entries") or []
listed = {}
for e in entries:
    name = e.get("out") or e.get("file") or e.get("path") or e.get("name")
    if name:
        listed[os.path.basename(name)] = e

missing_files = sorted(set(listed) - set(disk))      # manifest lies: file gone
unlisted      = sorted(set(disk) - set(listed))      # lesson will NEVER be injected
size_drift    = {n: (listed[n].get("bytes"), disk[n]) for n in listed if n in disk and listed[n].get("bytes") and listed[n]["bytes"] != disk[n]}

total_files = len(disk)
total_bytes = sum(disk.values())
avg = round(total_bytes / total_files) if total_files else 0

print(f"# DNA pack integrity — {datetime.datetime.now():%Y-%m-%d %H:%M}")
print("")
print(f"- lessons on disk: **{total_files}** ({total_bytes:,} bytes, avg {avg})")
print(f"- manifest says: **{man.get('total', '?')}** files / {man.get('total_bytes', '?')} bytes")
print(f"- shipped pack: `{man.get('pack', 'unknown')}`")
print("")
if not (missing_files or unlisted or size_drift):
    print("✅ manifest == disk — pack is honest.")
else:
    print("## Drift")
    print("")
    if missing_files:
        print(f"**{len(missing_files)} phantom entries** (in manifest, not on disk): " + ", ".join(missing_files[:10]))
    if unlisted:
        print(f"**{len(unlisted)} orphan lessons** (on disk, NOT in manifest → never injected): " + ", ".join(unlisted[:10]))
    if size_drift:
        print(f"**{len(size_drift)} size mismatches:** " + ", ".join(f"{k} {a}→{b}" for k, (a, b) in list(size_drift.items())[:10]))

# Feedstock: shared-knowledge lessons that were never distilled into the pack
if os.path.isdir(shared_dir):
    sk = {os.path.basename(p) for p in glob.glob(os.path.join(shared_dir, "*.md"))}
    pack_slugs = " ".join(disk.keys()).lower()
    cands = [n for n in sorted(sk) if n.lower()[:24] not in pack_slugs]
    if cands:
        print("")
        print(f"## Distill candidates from shared-knowledge ({len(cands)})")
        for c in cands[:12]:
            print(f"- `{c}`")

CAT_RULES = [
    (r"browser|cdp|web_|nav|render|automation-weapon|trusted", "browser-automation"),
    (r"git|commit|merge|rebase|worktree", "git-workflow"),
    (r"api|provider|relay|token|key|quota|429", "api-network"),
    (r"test|vitest|regression|pin", "testing-qa"),
    (r"memory|dna|knowledge|distill", "memory-system"),
    (r"electron|node|npm|v8|cache", "node-electron"),
    (r"ssh|remote|fleet|mini", "ssh-remote"),
    (r"windows|powershell", "windows-specific"),
    (r"mac|apple|osascript|a11y", "macos-specific"),
    (r"desktop|screen|mouse|click|a11y", "desktop-automation"),
    (r"tts|stt|voice|lang", "tts-stt"),
    (r"shell|bash|zsh|command", "shell-command"),
]

def guess_cats(name):
    import re as _re
    low = name.lower()
    for rx, cat in CAT_RULES:
        if _re.search(rx, low):
            return [cat]
    return ["general"]

if fix:
    import re as _re
    # 1. drop phantom entries (manifest points at a file that no longer exists)
    before = len(entries)
    entries = [e for e in entries if os.path.basename(e.get("out") or e.get("file") or e.get("name") or "") in disk]
    dropped = before - len(entries)
    # 2. append orphans so they actually ship
    listed_now = {os.path.basename(e.get("out") or "") for e in entries}
    added = 0
    for n in sorted(set(disk) - listed_now):
        entries.append({"out": n, "cats": guess_cats(n), "tier": "B"})
        added += 1
    man["entries"] = entries
    man["cats"] = {}
    for e in entries:
        for c in (e.get("cats") or ["general"]):
            man["cats"][c] = man["cats"].get(c, 0) + 1
    man["total"] = total_files
    man["total_bytes"] = total_bytes
    man["avg_bytes"] = avg
    man["built_at"] = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    json.dump(man, open(man_path, "w"), indent=2)
    open(man_path, "a").write("\n")
    print("")
    print(f"🔧 manifest rewritten: +{added} entries, -{dropped} phantom, total={total_files}, bytes={total_bytes}, avg={avg}")
PY
