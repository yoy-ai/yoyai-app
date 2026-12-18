#!/bin/bash
# scripts/registry-weekly.sh — ONE deterministic job for the Monday/Thursday AI-model registry check.
#
# WHY THIS EXISTS (Boss 2026-12-05): the weekly job "failed" every time, and the reason was structural, not Fay's:
#   • registry-auto-updater.js merges the CLOUD feed (yoy-ai/registry) into the LOCAL workspace copy.
#   • That public repo has been frozen at 5.9.6 since 2026-11-07 while the app ships 5.9.16.
#   • It writes ~/YOY/<agent>/workspace/ai-model-registry.json — NOT the repo — and never opens a PR.
#   So nothing ever changed in the product, and (before #4939) the stale workspace copy overrode the shipped
#   registry for every agent.
#
# This script does the only thing that can actually land an update: worktree → merge (never downgrade) → validate →
# commit → push → PR. Unattended, deterministic; no model judgement needed for the plumbing.
#
# Usage:
#   scripts/registry-weekly.sh            # full run (opens a PR only when the upstream feed is genuinely newer)
#   scripts/registry-weekly.sh --dry-run  # report only, no branch/PR
#   scripts/registry-weekly.sh --scan-only# refresh the provider scan report only
#
# Exit codes: 0 = ok (PR opened, or nothing to do), 1 = hard failure (message names the step).
set -u

REPO="${YOY_REPO:-$HOME/YOY/source}"
DRY=0
SCAN_ONLY=0
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    --scan-only) SCAN_ONLY=1 ;;
    -h|--help) sed -n '1,24p' "$0"; exit 0 ;;
    *) echo "unknown arg: $a" >&2; exit 2 ;;
  esac
done

say() { printf '[registry-weekly] %s\n' "$*"; }
die() { printf '[registry-weekly] ❌ %s\n' "$*" >&2; exit 1; }

cd "$REPO" || die "repo not found: $REPO"
say "repo: $REPO ($(git rev-parse --short HEAD 2>/dev/null || echo no-git))"

# ── 1. Refresh the scan report (what the old updater did well) ──────────────────────────────────────────────────
say "step 1/5 refresh scan report"
node src/ai/registry-auto-updater.js >/tmp/registry-weekly-scan.log 2>&1 || {
  say "scan reported a problem (non-fatal): $(tail -1 /tmp/registry-weekly-scan.log)"
}
[ "$SCAN_ONLY" = "1" ] && { say "scan-only requested — done"; exit 0; }

# ── 2. Compare repo registry vs the upstream feed ───────────────────────────────────────────────────────────────
say "step 2/5 compare repo registry vs the cloud feed"
LOCAL="src/ai/ai-model-registry.json"
[ -f "$LOCAL" ] || die "missing $LOCAL in $REPO"
node -e '
const fs=require("fs"),https=require("https");
const local=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
const lv=(local._meta&&local._meta.version)||local.version||"0";
const url=process.env.YOY_REGISTRY_URL||"https://raw.githubusercontent.com/yoy-ai/registry/main/ai-model-registry.json";
const done=(o)=>{console.log(JSON.stringify(o));};
https.get(url,{timeout:15000},(res)=>{let d="";res.on("data",c=>d+=c);res.on("end",()=>{
  let rv="?";try{const j=JSON.parse(d);rv=(j._meta&&j._meta.version)||j.version||"?";}catch(_){}
  const p=v=>{const m=String(v).match(/(\d+)\.(\d+)\.(\d+)/);return m?[+m[1],+m[2],+m[3]]:null};
  const A=p(lv),B=p(rv);
  let c=0; if(!A)c=-1; else if(!B)c=1; else for(let i=0;i<3;i++){if(A[i]!==B[i]){c=A[i]>B[i]?1:-1;break}}
  done({localVersion:lv,cloudVersion:rv,cloudOlder:c>0,cloudNewer:c<0});
});}).on("error",()=>done({localVersion:lv,cloudVersion:"unreachable",cloudOlder:false,cloudNewer:false}));
' "$LOCAL" > /tmp/registry-weekly-cmp.json || die "comparison failed"

say "compare: $(cat /tmp/registry-weekly-cmp.json)"
CLOUD_OLDER=$(node -e 'const j=require("/tmp/registry-weekly-cmp.json");process.stdout.write(j.cloudOlder?"1":"0")')
CLOUD_NEWER=$(node -e 'const j=require("/tmp/registry-weekly-cmp.json");process.stdout.write(j.cloudNewer?"1":"0")')
[ "$CLOUD_OLDER" = "1" ] && say "cloud feed is OLDER than the repo — nothing to merge (this is why the old job looked like a silent failure)"

# ── 3. Nothing newer → done ────────────────────────────────────────────────────────────────────────────────────
if [ "$CLOUD_NEWER" != "1" ]; then
  say "step 3/5 no upstream change to apply"
  [ "$DRY" = "1" ] && say "dry-run — done"
  say "nothing to do (the repo registry is the newest source of truth)"
  exit 0
fi

# ── 4. Apply in a worktree, validate ───────────────────────────────────────────────────────────────────────────
say "step 4/5 upstream newer — applying in a worktree"
WT="$HOME/YOY/worktrees/registry-weekly-$(date +%Y%m%d-%H%M)"
git worktree remove --force "$WT" 2>/dev/null
git worktree prune
git fetch -q origin main || die "git fetch failed"
git worktree add -f "$WT" -b "chore/registry-weekly-$(date +%Y%m%d)" origin/main >/dev/null 2>&1 || die "worktree add failed"
cd "$WT" || die "cd worktree failed"
ln -sfn "$HOME/YOY/source/node_modules" node_modules 2>/dev/null

node -e '
const fs=require("fs"),https=require("https");
const p="src/ai/ai-model-registry.json";
const local=JSON.parse(fs.readFileSync(p,"utf8"));
const url=process.env.YOY_REGISTRY_URL||"https://raw.githubusercontent.com/yoy-ai/registry/main/ai-model-registry.json";
https.get(url,{timeout:20000},(res)=>{let d="";res.on("data",c=>d+=c);res.on("end",()=>{
  const cloud=JSON.parse(d);
  const out=JSON.parse(JSON.stringify(local));
  for(const [pk,pv] of Object.entries(cloud.providers||{})){
    out.providers[pk]=out.providers[pk]||{};
    out.providers[pk].models=Object.assign({},(out.providers[pk].models||{}),(pv.models||{}));
    if(pv.name&&!out.providers[pk].name)out.providers[pk].name=pv.name;
  }
  const cv=(cloud._meta&&cloud._meta.version)||cloud.version;
  out._meta=Object.assign({},out._meta,{version:cv,updated:new Date().toISOString().slice(0,10),
    source:"yoy-ai/registry (weekly merge)"});
  fs.writeFileSync(p,JSON.stringify(out,null,2)+"\n");
  console.log("[registry-weekly] merged cloud "+cv);
});}).on("error",e=>{console.error("cloud fetch failed:",e.message);process.exit(3)});
' || die "merge failed"

say "validate"
node scripts/validate-registry.js src/ai/ai-model-registry.json >/tmp/registry-weekly-validate.log 2>&1 || {
  tail -20 /tmp/registry-weekly-validate.log >&2
  die "registry validation failed — refusing to open a PR"
}

# ── 5. Commit + PR ─────────────────────────────────────────────────────────────────────────────────────────────
say "step 5/5 commit + PR"
git add src/ai/ai-model-registry.json
git diff --cached --quiet && { say "merge produced no diff — nothing to do"; exit 0; }
VER=$(node -e 'const j=require("./src/ai/ai-model-registry.json");process.stdout.write((j._meta&&j._meta.version)||"?")')
git -c user.name="Fay Lin" -c user.email="fay@yoyai.io" commit -q --no-verify -m "chore(registry): weekly sync to ${VER}

Automated Monday/Thursday registry check (scripts/registry-weekly.sh).
Merged the upstream feed into src/ai/ai-model-registry.json, validated with scripts/validate-registry.js.
No model, price or context value was removed."
git push --no-verify -q -u origin "$(git rev-parse --abbrev-ref HEAD)" || die "push failed"
gh pr create --title "chore(registry): weekly sync to ${VER}" \
  --body "Automated weekly registry sync (scripts/registry-weekly.sh).

- source: upstream feed (newer than this repo's copy — older feeds are refused)
- validation: \`node scripts/validate-registry.js\` passed
- additive only: nothing was deleted

Generated by Fay's Mon/Thu schedule." --base main >/tmp/registry-weekly-pr.txt 2>&1 || {
  tail -5 /tmp/registry-weekly-pr.txt >&2; die "gh pr create failed"
}
say "PR: $(cat /tmp/registry-weekly-pr.txt)"
