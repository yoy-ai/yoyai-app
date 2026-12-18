#!/usr/bin/env node
/**
 * verify-stripe-webhook-deploy.cjs
 * ----------------------------------------------------------------------------
 * Answers ONE question, with evidence a log can be quoted from:
 *
 *   Is the `stripe-webhook` Edge Function actually DEPLOYED, REACHABLE and
 *   correctly configured on the LIVE Supabase project?
 *
 * WHY THIS EXISTS
 *   Stripe has been retrying deliveries since 2026-10-23 and its dashboard only
 *   says "failed" — that is not a diagnosis. The Supabase 404 body is
 *       {"code":"NOT_FOUND","message":"Requested function was not found"}
 *   which is BYTE-IDENTICAL to the response for a name that has never existed.
 *   So a 404 here means "not deployed", NOT "wrong URL". Telling those apart is
 *   the whole point, and it must be repeatable so nobody has to guess again
 *   (or burn another 30-minute cycle) to find out.
 *
 * STATE MACHINE (each state observed against the real edge runtime, not assumed)
 *   404 + code NOT_FOUND -> NOT_DEPLOYED           (registered on no project)
 *   401                  -> JWT_VERIFY_ON          (verify_jwt left true -> Stripe
 *                                                   never gets past the gateway)
 *   400 / 403            -> DEPLOYED_REACHABLE     (signature rejected, as it must be
 *                                                   for an unsigned probe: THIS IS PASS)
 *   5xx                  -> FAILING                (runtime error inside the function)
 *   network error        -> UNREACHABLE
 *   200 to an unsigned body -> UNEXPECTED_OK        (signature check NOT enforcing)
 *
 * SAFETY
 *   - Read-only. POSTs an empty JSON body with NO stripe-signature header, so the
 *     function can never construct a valid event: no subscription row can be
 *     written and no money-related state can change.
 *   - Refuses to probe the paused project (qtkuutqfmsvihqvgdnjz) — a dead host
 *     yields a meaningless "unreachable" verdict.
 *
 * EXIT CODES (so this can gate a deploy step)
 *   0 PASS  1 NOT_DEPLOYED  2 JWT_VERIFY_ON  3 UNREACHABLE  4 FAILING  5 BAD_TARGET
 *
 * USAGE
 *   node scripts/verify-stripe-webhook-deploy.cjs
 *   node scripts/verify-stripe-webhook-deploy.cjs --json
 * ============================================================================
 */
'use strict';

const LIVE_REF = 'yinasmcktrvvwlehbhzv';
const PAUSED_REF = 'qtkuutqfmsvihqvgdnjz';
const ENDPOINT =
  process.env.YOY_STRIPE_WEBHOOK_URL ||
  `https://${LIVE_REF}.supabase.co/functions/v1/stripe-webhook`;

const EXIT = {
  PASS: 0,
  NOT_DEPLOYED: 1,
  JWT_VERIFY_ON: 2,
  UNREACHABLE: 3,
  FAILING: 4,
  BAD_TARGET: 5,
};

function classify(status, body) {
  if (status === 404) {
    // The edge runtime's specific NOT_FOUND contract.
    if (/"code"\s*:\s*"NOT_FOUND"/.test(body)) return 'NOT_DEPLOYED';
    return 'FAILING'; // a different 404 (bad project ref / route) — do not mislabel
  }
  if (status === 401) return 'JWT_VERIFY_ON';
  if (status === 400 || status === 403) return 'DEPLOYED_REACHABLE';
  if (status >= 500) return 'FAILING';
  if (status >= 200 && status < 300) return 'UNEXPECTED_OK';
  return 'FAILING';
}

const HINT = {
  NOT_DEPLOYED:
    'The edge runtime is alive but holds no such function. Deploy it:\n' +
    `  supabase functions deploy stripe-webhook --no-verify-jwt --project-ref ${LIVE_REF}\n` +
    'project_id is pinned in supabase/config.toml, so the plain form also targets the live project.',
  JWT_VERIFY_ON:
    'Deployed, but the gateway demands a Supabase JWT and Stripe never sends one.\n' +
    'Redeploy with --no-verify-jwt (also pinned in supabase/config.toml).',
  DEPLOYED_REACHABLE:
    'Deployed and reachable. The 400 is the signature check rejecting an unsigned\n' +
    'probe body — exactly the correct behaviour. Next: replay the pending events.',
  UNEXPECTED_OK:
    'It answered 200 to an UNSIGNED body. Signature verification is not enforcing —\n' +
    'treat this as a security defect, not a pass.',
  FAILING: 'Reachable but erroring. Read Supabase -> Edge Functions -> Logs for this function.',
  UNREACHABLE: 'Host did not answer. Network / project status issue, not (yet) a deploy issue.',
};

async function main() {
  const asJson = process.argv.includes('--json');
  const url = new URL(ENDPOINT);

  if (url.hostname.includes(PAUSED_REF)) {
    const out = { target: ENDPOINT, verdict: 'BAD_TARGET', detail: 'paused project — refusing to probe' };
    console.log(asJson ? JSON.stringify(out, null, 2) : `x BAD_TARGET: ${out.detail} (${ENDPOINT})`);
    process.exit(EXIT.BAD_TARGET);
  }

  let status = null;
  let body = '';
  let err = null;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(15000),
    });
    status = res.status;
    body = (await res.text()).slice(0, 400);
  } catch (e) {
    err = e && e.message ? e.message : String(e);
  }

  const verdict = err ? 'UNREACHABLE' : classify(status, body);
  const exitCode =
    verdict === 'DEPLOYED_REACHABLE'
      ? EXIT.PASS
      : verdict === 'NOT_DEPLOYED'
        ? EXIT.NOT_DEPLOYED
        : verdict === 'JWT_VERIFY_ON'
          ? EXIT.JWT_VERIFY_ON
          : verdict === 'UNREACHABLE'
            ? EXIT.UNREACHABLE
            : EXIT.FAILING;

  const result = {
    target: ENDPOINT,
    http_status: status,
    verdict,
    pass: verdict === 'DEPLOYED_REACHABLE',
    body_preview: body,
    network_error: err,
    hint: HINT[verdict] || '',
    checked_at: new Date().toISOString(),
  };

  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`target      : ${result.target}`);
    console.log(
      `http_status : ${status === null ? '(none)' : status}${err ? `  network_error=${err}` : ''}`
    );
    console.log(`verdict     : ${verdict}`);
    if (body) console.log(`body        : ${body}`);
    console.log(`pass        : ${result.pass ? 'YES' : 'NO'}`);
    if (HINT[verdict]) console.log(`\n${HINT[verdict]}`);
  }

  process.exit(exitCode);
}

main();
