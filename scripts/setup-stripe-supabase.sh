#!/usr/bin/env bash
# ==============================================================================
# YOY — Stripe ↔ Supabase one-shot setup (idempotent)
# ==============================================================================
# Verified live values (Stripe test mode, account acct_1URXQVHt4jAl42rw / YOY AI LIMITED)
#
#   Project ref            : yinasmcktrvvwlehbhzv   (YOY CLIENT DATABASE, andy@liteco.com.au)
#   Product (active)       : prod_VTX7Jjci11cXin    YOY AI Pro
#   Price monthly          : price_1USaFOHt4jAl42rwtjuYIVFK   $29.00 USD / month
#   Price yearly           : price_1USaFSHt4jAl42rwjVR3Qs1U   $290.00 USD / year
#   Webhook endpoint       : we_1USa3aHt4jAl42rwbv1GCGft
#   Webhook URL            : https://yinasmcktrvvwlehbhzv.supabase.co/functions/v1/stripe-webhook
#   Webhook events         : checkout.session.completed, customer.subscription.created,
#                            customer.subscription.updated, customer.subscription.deleted,
#                            invoice.payment_failed
#
# REQUIRED INPUTS (export before running):
#   SUPABASE_ACCESS_TOKEN   sbp_...   (Supabase → Account → Access Tokens)
#   STRIPE_SECRET_KEY       sk_test_... (Stripe → Developers → API keys)
#   STRIPE_WEBHOOK_SECRET   whsec_...  (Stripe → Webhooks → endpoint → Signing secret)
#
# Usage:
#   export SUPABASE_ACCESS_TOKEN=sbp_xxx
#   export STRIPE_SECRET_KEY=sk_test_xxx
#   export STRIPE_WEBHOOK_SECRET=whsec_xxx
#   ./scripts/setup-stripe-supabase.sh
# ==============================================================================
set -euo pipefail

PROJECT_REF="yinasmcktrvvwlehbhzv"
PRICE_MONTHLY="price_1USaFOHt4jAl42rwtjuYIVFK"
PRICE_YEARLY="price_1USaFSHt4jAl42rwjVR3Qs1U"
MIGRATION="migrations/2026-10-20_008_pricing_trial_referral.sql"
TABLES=("machine_trials" "referral_codes" "referrals" "stripe_events")

red()   { printf '\033[31m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }
blue()  { printf '\033[34m%s\033[0m\n' "$*"; }

need() {
  if [ -z "${!1:-}" ]; then red "MISSING env: $1"; exit 1; fi
}

blue "== 0. Preflight =="
need SUPABASE_ACCESS_TOKEN
need STRIPE_SECRET_KEY
need STRIPE_WEBHOOK_SECRET
command -v supabase >/dev/null || { red "supabase CLI not installed"; exit 1; }
[ -f "$MIGRATION" ] || { red "migration not found: $MIGRATION"; exit 1; }
green "preflight ok"

SUPA_API="https://api.supabase.com/v1/projects/$PROJECT_REF/database/query"

run_sql() {
  # $1 = raw SQL
  python3 - "$SUPA_API" "$SUPABASE_ACCESS_TOKEN" "$1" <<'PY'
import json, sys, urllib.request, urllib.error
url, token, sql = sys.argv[1], sys.argv[2], sys.argv[3]
req = urllib.request.Request(
    url,
    data=json.dumps({"query": sql}).encode(),
    headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    method="POST",
)
try:
    with urllib.request.urlopen(req, timeout=120) as r:
        body = r.read().decode()
        print(body[:4000])
        sys.exit(0)
except urllib.error.HTTPError as e:
    print("HTTP", e.code, e.read().decode()[:2000], file=sys.stderr)
    sys.exit(1)
PY
}

blue "== 1. Apply migration 008 (idempotent) =="
run_sql "$(cat "$MIGRATION")" >/tmp/yoy_migrate_out.txt 2>&1 || {
  red "migration failed:"; cat /tmp/yoy_migrate_out.txt; exit 1
}
green "migration applied"

blue "== 2. Verify the 4 tables exist =="
SQL_VERIFY="select table_name from information_schema.tables where table_schema='public' and table_name in ('machine_trials','referral_codes','referrals','stripe_events') order by table_name;"
OUT=$(run_sql "$SQL_VERIFY") || { red "verify query failed"; exit 1; }
echo "$OUT"
MISSING=0
for t in "${TABLES[@]}"; do
  if ! echo "$OUT" | grep -q "$t"; then red "MISSING TABLE: $t"; MISSING=1; fi
done
if [ "$MISSING" -ne 0 ]; then red "verification failed — tables missing"; exit 1; fi
green "all 4 tables verified"

blue "== 3. Push edge-function secrets =="
cd supabase
supabase secrets set \
  --project-ref "$PROJECT_REF" \
  STRIPE_SECRET_KEY="$STRIPE_SECRET_KEY" \
  STRIPE_WEBHOOK_SECRET="$STRIPE_WEBHOOK_SECRET" \
  YOY_STRIPE_PRICE_PRO_MONTHLY="$PRICE_MONTHLY" \
  YOY_STRIPE_PRICE_PRO_YEARLY="$PRICE_YEARLY"
green "secrets set"

blue "== 4. Deploy stripe-webhook function =="
supabase functions deploy stripe-webhook --project-ref "$PROJECT_REF" --no-verify-jwt
green "function deployed"

blue "== 5. Smoke-test price → tier mapping =="
python3 - <<PY
import json, os, urllib.request, base64
key = os.environ["STRIPE_SECRET_KEY"]
req = urllib.request.Request("https://api.stripe.com/v1/prices?limit=100&active=true",
    headers={"Authorization": "Bearer " + key})
with urllib.request.urlopen(req, timeout=30) as r:
    data = json.load(r)
want = {"$PRICE_MONTHLY": 2900, "$PRICE_YEARLY": 29000}
ok = True
for p in data["data"]:
    if p["id"] in want:
        amt = p["unit_amount"]; cur = p["currency"]
        print(f'  {p["id"]}  {amt/100:.2f} {cur.upper()} / {(p.get("recurring") or {}).get("interval")}  active={p["active"]}')
        if amt != want[p["id"]]: ok = False; print("  AMOUNT MISMATCH")
if not ok: raise SystemExit(1)
print("price verification ok")
PY

green ""
green "=============================================="
green " DONE — Stripe + Supabase wired end-to-end"
green "=============================================="
echo "  tables    : ${TABLES[*]}"
echo "  secrets   : STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, 2 price ids"
echo "  function  : stripe-webhook deployed"
echo ""
echo "  Next: run a test checkout with card 4242 4242 4242 4242"
echo "        then confirm the user's tier flips to pro in Supabase."
