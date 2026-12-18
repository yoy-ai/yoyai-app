/**
 * YOY Developer: Admin Launch-Readiness (W116)
 *
 * WHY THIS EXISTS — Boss asked for an ADMIN-side pre-launch check system:
 * "make sure everything is fully functional before launch, especially the
 * admin setup side." Until now every subsystem reports its own status through
 * IPC channels; nothing answers the ONE question an operator asks at launch:
 * "CAN WE TAKE MONEY FROM A REAL USER, END TO END, TODAY?"
 *
 * WHAT IT IS
 * A read-only aggregator across the five launch-critical systems (Stripe,
 * entitlement gate, referral chain, Supabase mirror, signup funnel). Every
 * check is fail-open — an admin page must never be the thing that breaks
 * the app. It NEVER mutates state, NEVER exposes secrets (only booleans like
 * hasServiceKey), and every failure carries a human "todo" line — never
 * silence.
 *
 * VERDICTS: "ready" | "warning" | "blocked"
 *   ready   — subsystem can serve a real user right now
 *   warning — functional but with reduced capability (launch NOT blocked)
 *   blocked — a real user path is broken until fixed
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { noteOnce } = require("../runtime/once-log");

const STRIPE_PRICE_ENV = "YOY_STRIPE_PRICE_MONTHLY";
const STRIPE_PRICE_YEAR_ENV = "YOY_STRIPE_PRICE_YEARLY";
const STRIPE_SECRET_ENV = "YOY_STRIPE_SECRET_KEY";
const SUPABASE_SERVICE_ENV = "YOY_SUPABASE_SERVICE_KEY";
/**
 * Alias lists - the SAME secret is legitimately spelled two ways in the wild:
 * the launch-readiness module's own canonical name, and the shorter name used
 * in ~/YOY/.yoy-secrets.env (which start-*.sh sources directly). Accepting
 * both is not laxity: refusing the operator's real key produces a permanent
 * false "blocked" and teaches everyone to ignore the gate (the W117 lesson).
 */
const STRIPE_SECRET_ALIASES = [STRIPE_SECRET_ENV, "STRIPE_SECRET_KEY"];
const SUPABASE_SERVICE_ALIASES = [SUPABASE_SERVICE_ENV, "SUPABASE_SERVICE_ROLE_KEY"];

/** First non-empty value among `names`, plus which name matched. */
function pickEnv(env, names) {
  for (const n of names) {
    const v = env && env[n];
    if (typeof v === "string" && v.trim() !== "") return { value: v.trim(), name: n };
  }
  return { value: undefined, name: null };
}

/** Parse a plain KEY=VALUE file. No shell, no interpolation — audit only. */
function readEnvFile(p) {
  try {
    if (!fs.existsSync(p)) return {};
    const out = {};
    for (const line of fs.readFileSync(p, "utf8").split("\n")) {
      // Shell-sourced secret files are written as `export KEY=value`, not
      // bare `KEY=value`. The old pattern rejected every one of those lines,
      // so envWithFileFallback() returned {} for a file FULL of valid keys
      // and the whole launch gate reported a permanent false "blocked".
      const cleaned = line.replace(/^\s*export\s+/, "");
      const m = cleaned.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
    return out;
  } catch (_e) {
    return {};
  }
}

/** Merge file env (two known paths) under process env (process wins). */
function envWithFileFallback() {
  const home = os.homedir?.() || "";
  const fromFile = Object.assign(
    {},
    readEnvFile(path.join(home, "YOY", ".yoy-secrets.env")),
    readEnvFile(path.join(home, ".yoy-secrets.env")),
  );
  return Object.assign({}, fromFile, process.env);
}

/**
 * ONE owner for "a fail-open probe deliberately swallowed an error".
 *
 * WHY: the probes below are fail-open BY DESIGN (see header) - an admin page
 * must never be the thing that breaks the app. But a swallow that leaves no
 * trace cannot be told apart from a bug: the audit says "ready" while a probe
 * never actually ran. Every deliberate swallow now calls this instead of
 * keeping a private comment that only a human reading the source can see.
 *
 * BOUNDED on purpose: the message is truncated to SWALLOW_MSG_MAX and the ring
 * keeps only the newest SWALLOW_MAX entries. This module must not turn into an
 * unbounded memory leak while auditing an offline Stripe account.
 */
const SWALLOW_MAX = 40;
const SWALLOW_MSG_MAX = 200;
/** Distinct mechanisms quoted per check todo — a todo line must stay readable. */
const SWALLOW_TODO_MAX = 3;
const swallowed = [];

/**
 * Monotonic sequence so ONE report can tell "swallowed during THIS audit" from
 * "swallowed ten audits ago" — the ring is process-wide and never drained.
 */
let swallowSeq = 0;

function noteSwallowed(mechanism, err) {
  const raw = err && err.message !== undefined ? err.message : err;
  swallowSeq += 1;
  swallowed.push({ seq: swallowSeq, mechanism, message: String(raw).slice(0, SWALLOW_MSG_MAX) });
  if (swallowed.length > SWALLOW_MAX) swallowed.shift();
  // The ring above is only read when someone renders the admin page; until W117c
  // this was the ONLY destination, so a swallow that happened while the operator
  // was not looking left no trace anywhere (the five fail-open probes below were
  // scored SILENT by scripts/audit-silent-catch.cjs for exactly that reason — a
  // ring push is a collector, not a report). Forwarding to the shared once-log
  // owner makes the FIRST occurrence of each mechanism reach the real log sink,
  // bounded twice (once per mechanism, hard MAX_SITES cap in the owner), so a
  // hot retry loop cannot flood. Message stays truncated to SWALLOW_MSG_MAX.
  noteOnce(
    `admin-launch-readiness:${mechanism}`,
    String(err && err.message !== undefined ? err.message : err).slice(0, SWALLOW_MSG_MAX),
  );
}

/** What the fail-open probes ate, oldest first. Copies: callers cannot mutate. */
function getSwallowed() {
  return swallowed.map((s) => ({ ...s }));
}

/**
 * Map a swallow mechanism ("checkStripe.plan-catalog", "resolveLive.getter")
 * back to the CHECK it degraded, so the trail lands on the subsystem the
 * operator is looking at instead of on an anonymous list nobody renders.
 */
function checkIdForMechanism(mechanism) {
  const m = String(mechanism || "");
  for (const id of ["stripe", "entitlements", "referral", "supabase", "signup", "activation"]) {
    const owner = `check${id[0].toUpperCase()}${id.slice(1)}`;
    if (m === owner || m.startsWith(`${owner}.`)) return id;
  }
  return null;
}

/**
 * Resolve a MODULE-or-INSTANCE down to a live object exposing `method`.
 *
 * WHY THIS EXISTS (W117): two of the five dependencies export a CLASS
 * (`ReferralCompletionBridge`, `SignupFunnel`), not a bare bag of functions.
 * `typeof mod.reportFirstDeepTask` is therefore `undefined`, which made this
 * audit report a PERMANENT false "blocked" (referral) and a permanent
 * "invariant unprovable" warning (signup). A launch gate that always screams
 * is as useless as one that never speaks — the operator learns to ignore it.
 *
 * Resolution order, every step read-only: instance -> shared singleton ->
 * class prototype. Nothing is constructed and nothing is mutated; the
 * prototype probe only PROVES the capability exists.
 */
function resolveLive(candidate, method, opts = {}) {
  if (!candidate) return null;
  // Already an instance (or a test double) exposing the method directly.
  if (typeof candidate[method] === "function") return candidate;

  // Preferred: the module's own shared singleton, if it publishes one.
  if (typeof opts.getter === "function") {
    try {
      const inst = opts.getter();
      if (inst && typeof inst[method] === "function") return inst;
    } catch (e) {
      noteSwallowed("resolveLive.getter", e);
    }
  }

  // Last resort: a class export proves the capability without instantiating.
  const ctor = opts.ctor ? candidate[opts.ctor] : null;
  if (typeof ctor === "function" && ctor.prototype && typeof ctor.prototype[method] === "function") {
    return ctor.prototype;
  }
  return null;
}

/**
 * Plan-catalog price names and cents. Single owner: every plan-catalog read in
 * this module goes through here, so env-name and amount fallbacks stay in sync.
 */
function readPlanCatalogIds() {
  const catalogEnvNames = [];
  const catalogAmounts = { monthly: 790, yearly: 7900 };
  try {
    const catalog = require("./plan-catalog");
    const plans = catalog.PLANS || {};
    const names = Object.keys(plans)
      .map((k) => plans[k] && plans[k].envVar)
      .filter(Boolean);
    if (names.length >= 2) catalogEnvNames.push(...names);
    const monthlyPlan = plans[catalog.PLAN_IDS?.MONTHLY];
    const yearlyPlan = plans[catalog.PLAN_IDS?.YEARLY];
    if (monthlyPlan && yearlyPlan) {
      catalogAmounts.monthly = monthlyPlan.amountCents;
      catalogAmounts.yearly = yearlyPlan.amountCents;
    }
  } catch (e) {
    noteSwallowed("checkStripe.plan-catalog", e);
  }
  return { catalogEnvNames, catalogAmounts };
}

/** Resolve the two Pro price IDs. Single owner of env-name precedence. */
function resolveStripePriceIds(env, catalogEnvNames) {
  const monthlyNames = [STRIPE_PRICE_ENV, ...catalogEnvNames];
  const yearlyNames = [STRIPE_PRICE_YEAR_ENV, ...catalogEnvNames];
  const monthlyPick = pickEnv(env, monthlyNames);
  const yearlyPick = pickEnv(
    env,
    yearlyNames.filter((n) => n !== monthlyPick.name),
  );
  return { monthlyId: monthlyPick.value, yearlyId: yearlyPick.value };
}

/** Blocked result when the Pro price IDs are unset. Single owner of that shape. */
function blockedStripePriceIds(catalogEnvNames, monthlyId, yearlyId) {
  const names =
    catalogEnvNames.join(" / ") || `${STRIPE_PRICE_ENV} / ${STRIPE_PRICE_YEAR_ENV}`;
  return {
    id: "stripe",
    verdict: "blocked",
    todos: [`Set the Pro price IDs (${names}) in ~/YOY/.yoy-secrets.env`],
    detail: {
      hasSecretKey: true,
      monthlyId: Boolean(monthlyId),
      yearlyId: Boolean(yearlyId),
    },
  };
}

/** Fetch one price object. Single owner of the /v1/prices call. */
async function fetchStripePrice(fetchFn, base, auth, id) {
  const r = await fetchFn(`${base}/v1/prices/${encodeURIComponent(id)}`, {
    headers: { Authorization: auth },
  });
  if (!r.ok) throw new Error(`price fetch HTTP ${r.status}`);
  return r.json();
}

/** Price contract: active, USD, exact cents, recurring. Single owner. */
function isUsablePrice(p, cents) {
  return (
    Boolean(p) &&
    p.active === true &&
    p.currency === "usd" &&
    p.unit_amount === cents &&
    p.type === "recurring"
  );
}

/** Webhook readiness. Single owner of the /v1/webhook_endpoints call. */
async function probeStripeWebhook(fetchFn, base, auth) {
  try {
    const wr = await fetchFn(`${base}/v1/webhook_endpoints?limit=100`, {
      headers: { Authorization: auth },
    });
    if (!wr.ok) return { webhookOk: false, webhookCount: 0 };
    const wj = await wr.json();
    const list = Array.isArray(wj.data) ? wj.data : [];
    const webhookOk = list.some(
      (w) =>
        w.status === "enabled" &&
        Array.isArray(w.enabled_events) &&
        w.enabled_events.includes("invoice.payment_failed"),
    );
    return { webhookOk, webhookCount: list.length };
  } catch (e) {
    noteSwallowed("checkStripe.webhooks", e);
    return { webhookOk: false, webhookCount: 0 };
  }
}

/** Payout readiness. Single owner of the /v1/account call. */
async function probeStripePayouts(fetchFn, base, auth) {
  try {
    const ar = await fetchFn(`${base}/v1/account`, {
      headers: { Authorization: auth },
    });
    if (!ar.ok) return null;
    const aj = await ar.json();
    return aj && aj.payouts_enabled !== undefined
      ? Boolean(aj.payouts_enabled)
      : null;
  } catch (e) {
    noteSwallowed("checkStripe.payouts", e);
    return null;
  }
}

/** Result assembly. Single owner of the verdict/todo/detail shape. */
function assembleStripeCheck({
  amounts,
  ids,
  monthly,
  yearly,
  webhookOk,
  webhookCount,
  payoutsEnabled,
}) {
  const monthlyOk = isUsablePrice(monthly, amounts.monthly);
  const yearlyOk = isUsablePrice(yearly, amounts.yearly);
  const todos = [];
  let verdict = "ready";
  if (!monthlyOk) {
    todos.push(
      `Monthly price ${ids.monthlyId} is not active USD ${amounts.monthly}¢ recurring — check the Stripe dashboard`,
    );
    verdict = "blocked";
  }
  if (!yearlyOk) {
    todos.push(
      `Yearly price ${ids.yearlyId} is not active USD ${amounts.yearly}¢ recurring — check the Stripe dashboard`,
    );
    verdict = "blocked";
  }
  if (!webhookOk) {
    todos.push(
      "No enabled Stripe webhook listening for invoice.payment_failed — failed payments will be silent",
    );
    if (verdict === "ready") verdict = "warning";
  }
  if (payoutsEnabled === false) {
    todos.push(
      "Stripe payouts_enabled is FALSE — money arrives but cannot reach the bank; complete business verification",
    );
    if (verdict === "ready") verdict = "warning";
  }
  return {
    id: "stripe",
    verdict,
    todos,
    detail: {
      hasSecretKey: true,
      monthlyId: ids.monthlyId,
      yearlyId: ids.yearlyId,
      monthlyOk,
      yearlyOk,
      monthlyCents: amounts.monthly,
      yearlyCents: amounts.yearly,
      webhookListening: webhookOk,
      webhookCount,
      payoutsEnabled,
    },
  };
}

/**
 * Stripe check. Duck-typed client so tests can inject a fake; fail-open.
 * Verifies: prices real + active + USD + correct cents + recurring, webhook
 * listening for payment failures, payouts enabled. Every failure gets a todo.
 */
async function checkStripe(deps = {}) {
  const env = deps.env || envWithFileFallback();
  const picked = pickEnv(env, STRIPE_SECRET_ALIASES);
  const secretKey = picked.value;
  if (!secretKey) {
    return {
      id: "stripe",
      verdict: "blocked",
      todos: [`Set ${STRIPE_SECRET_ENV} — without it checkout cannot run at all`],
      detail: { hasSecretKey: false },
    };
  }

  try {
    const fetchFn = deps.fetchFn || global.fetch;
    if (typeof fetchFn !== "function") throw new Error("fetch unavailable");
    const auth = "Basic " + Buffer.from(secretKey + ":").toString("base64");
    const base = deps.stripeApiBase || "https://api.stripe.com";

    const { catalogEnvNames, catalogAmounts } = readPlanCatalogIds();
    const ids = resolveStripePriceIds(env, catalogEnvNames);
    if (!ids.monthlyId || !ids.yearlyId) {
      return blockedStripePriceIds(catalogEnvNames, ids.monthlyId, ids.yearlyId);
    }

    const [monthly, yearly] = await Promise.all([
      fetchStripePrice(fetchFn, base, auth, ids.monthlyId),
      fetchStripePrice(fetchFn, base, auth, ids.yearlyId),
    ]);
    const { webhookOk, webhookCount } = await probeStripeWebhook(
      fetchFn,
      base,
      auth,
    );
    const payoutsEnabled = await probeStripePayouts(fetchFn, base, auth);

    return assembleStripeCheck({
      amounts: catalogAmounts,
      ids,
      monthly,
      yearly,
      webhookOk,
      webhookCount,
      payoutsEnabled,
    });
  } catch (e) {
    return {
      id: "stripe",
      verdict: "warning",
      todos: [`Stripe probe failed (network or API): ${e.message}`],
      detail: { hasSecretKey: true, probeError: e.message },
    };
  }
}

/**
 * Entitlement gate check — local, synchronous, pure. Verifies the locked
 * constants and the $29/$290-only checkout rule are still intact.
 */
function checkEntitlements(deps = {}) {
  const ent = deps.entitlements || require("./entitlements.js");
  const catalog = deps.planCatalog || require("./plan-catalog.js");
  const todos = [];
  let verdict = "ready";

  const checks = [
    ["FULL_TRIAL_DAYS === 14", ent.FULL_TRIAL_DAYS === 14],
    ["FREE_DAILY_DEEP_TASK_LIMIT === 5", ent.FREE_DAILY_DEEP_TASK_LIMIT === 5],
    ["PROMO_TRIAL_DAYS === 30", ent.PROMO_TRIAL_DAYS === 30],
    ["REFERRAL_BONUS_DAYS === 14", ent.REFERRAL_BONUS_DAYS === 14],
  ];
  for (const [label, ok] of checks) {
    if (!ok) {
      todos.push(`Locked constant drifted: ${label}`);
      verdict = "blocked";
    }
  }

  try {
    if (typeof catalog.assertPricingLock === "function") catalog.assertPricingLock();
  } catch (e) {
    // Intentional and surfaced: lands in todos[] (rendered on the admin page) and sets verdict=blocked.
    todos.push(`Pricing lock assertion failed: ${e.message}`);
    verdict = "blocked";
  }

  // The $29/$290 only rule: a legacy/unknown price must be rejected.
  try {
    if (typeof catalog.checkoutDecision === "function") {
      const d = catalog.checkoutDecision("price_legacy_should_be_rejected");
      if (d && d.allow === true) {
        todos.push("checkoutDecision allowed an unknown/legacy price — the $29/$290-only rule is broken");
        verdict = "blocked";
      }
    }
  } catch (e) {
    // Bible §9 (same convention as the signup probe below): never silent. A
    // probe that crashes leaves the money rule UNPROVEN — report it as a
    // warning todo instead of reporting "ready" over an unverified gate.
    // Intentional and surfaced: lands in todos[] with verdict=warning (Bible §9 note above).
    todos.push(`checkoutDecision probe crashed — the $29/$290-only rule is unproven: ${e.message}`);
    if (verdict === "ready") verdict = "warning";
  }

  return {
    id: "entitlements",
    verdict,
    todos,
    detail: {
      fullTrialDays: ent.FULL_TRIAL_DAYS,
      freeDailyDeepTasks: ent.FREE_DAILY_DEEP_TASK_LIMIT,
      promoTrialDays: ent.PROMO_TRIAL_DAYS,
      referralBonusDays: ent.REFERRAL_BONUS_DAYS,
    },
  };
}

/**
 * Referral chain check — the referrer side must be fully wired: completion
 * bridge API present, status IPC attach point present, and (with a live
 * gate) the status actually readable.
 */
function checkReferral(deps = {}) {
  const bridgeMod = require("./referral-completion-bridge.js");
  const bridge =
    deps.completionBridge ||
    resolveLive(bridgeMod, "reportFirstDeepTask", {
      ctor: "ReferralCompletionBridge",
    });
  const wiring = deps.bridgeWiring || require("./referral-bridge-wiring.js");
  const gate = deps.gate || null;
  const todos = [];
  let verdict = "ready";

  if (!bridge || typeof bridge.reportFirstDeepTask !== "function") {
    todos.push("referral-completion-bridge is missing reportFirstDeepTask — referrer can never be paid");
    verdict = "blocked";
  }
  if (typeof wiring.attachReferralBridge !== "function") {
    todos.push("referral-bridge-wiring.attachReferralBridge missing — status IPC dead");
    verdict = "blocked";
  }

  let gateStatus = null;
  if (gate && typeof gate.getReferralBridgeStatus === "function") {
    try {
      gateStatus = gate.getReferralBridgeStatus();
    } catch (e) {
      noteSwallowed("checkReferral.gateStatus", e);
    }
  }
  if (gate && !gateStatus) {
    todos.push("Live gate did not expose referral bridge status — check W109 wiring");
    if (verdict === "ready") verdict = "warning";
  }

  return {
    id: "referral",
    verdict,
    todos,
    detail: { gateStatus },
  };
}

/**
 * Supabase mirror check — purely local (never network here): is the
 * service-role credential present, and what mode is the store in?
 */
function checkSupabase(deps = {}) {
  const env = deps.env || envWithFileFallback();
  const key = pickEnv(env, SUPABASE_SERVICE_ALIASES).value;
  const pricingStore = deps.pricingStore || null;
  const todos = [];
  let verdict = "ready";

  if (!key) {
    todos.push(
      `Set ${SUPABASE_SERVICE_ENV} (service-role key) — until then anti re-trial, yearly cap 6, same-IP fraud checks and webhook idempotency stay LOCAL-ONLY`,
    );
    verdict = "warning";
  }

  let storeStatus = null;
  try {
    if (pricingStore && typeof pricingStore.getStatus === "function") {
      storeStatus = pricingStore.getStatus();
    }
  } catch (e) {
    // Same convention as the referral gate probe above: a crash means the
    // store mode is UNKNOWN, not "fine" — say so instead of reporting a bare
    // null nobody can distinguish from "no store provided".
    // Intentional and surfaced: lands in todos[] with verdict=warning.
    todos.push(`pricing-store status unavailable (advisory): ${e.message}`);
    if (verdict === "ready") verdict = "warning";
  }

  return {
    id: "supabase",
    verdict,
    todos,
    detail: {
      hasServiceKey: Boolean(key),
      storeMode: storeStatus ? storeStatus.mode : null,
    },
  };
}

/**
 * Signup funnel check — "registration is an offer, not a wall" must hold.
 * shouldBlock() returning true in ANY state is a launch blocker.
 */
function checkSignup(deps = {}) {
  const funnelMod = require("./signup-funnel.js");
  const funnel =
    deps.signupFunnel ||
    resolveLive(funnelMod, "shouldBlock", {
      ctor: "SignupFunnel",
      getter: () => (typeof funnelMod.getSharedFunnel === "function" ? funnelMod.getSharedFunnel() : null),
    });
  const todos = [];
  let verdict = "ready";

  if (!funnel || typeof funnel.shouldBlock !== "function") {
    return {
      id: "signup",
      verdict: "warning",
      todos: ["signup-funnel module does not expose shouldBlock — invariant unprovable"],
      detail: {},
    };
  }

  try {
    const states = [
      {},
      { hasEmail: true, verified: false },
      { hasEmail: true, verified: true },
      { trialExpired: true },
    ];
    for (const s of states) {
      if (funnel.shouldBlock(s) === true) {
        todos.push(
          "signup-funnel.shouldBlock returned TRUE — registration became a wall (Launch Bible §3 invariant broken)",
        );
        verdict = "blocked";
        break;
      }
    }
  } catch (e) {
    // Bible §9: never silent. An unprovable invariant is a warning + a todo.
    // Intentional and surfaced: lands in todos[] with verdict=warning.
    todos.push(`signup-funnel.shouldBlock probe crashed: ${e.message}`);
    if (verdict === "ready") verdict = "warning";
  }

  return { id: "signup", verdict, todos, detail: {} };
}

/** Overall verdict: worst of the parts; "ready" only when ALL parts are. */
/**
 * Activation gate (Bible §10) — the sixth check, and the only one that asks
 * whether users actually GET value instead of whether wiring exists.
 *
 * Delegated to activation-gate.js so the 30% threshold lives in exactly one
 * place. Fail-open: a missing data source becomes a todo item, never a crash, and never
 * a false "ready".
 */
async function checkActivation(deps = {}) {
  try {
    const mod = deps.activationGate || require("./activation-gate.js");

    // W135 — resolve the COUNTS before judging them. Until this existed the
    // gate had no data source at all, so every audit ended in
    // "data missing: ... cannot fire yet" and the Bible §10 marketing brake was
    // decorative. See activation-funnel-source.js (Supabase RPC first, this
    // machine's labelled sample of one second, never an invented number).
    // An explicit `activation` / `activationSource` still wins, so tests and
    // callers can inject a snapshot without touching the network.
    let resolved = deps.activation;
    let provenance = null;
    const sourceTodos = [];

    if (resolved === undefined && typeof deps.activationSource !== "function") {
      try {
        const funnel = deps.activationFunnelSource || require("./activation-funnel-source.js");
        const snapshot = await funnel.collectActivationCounts(deps.activationDeps || {});
        resolved = snapshot.counts;
        provenance = snapshot.provenance;
        if (Array.isArray(snapshot.todos)) sourceTodos.push(...snapshot.todos);
      } catch (srcErr) {
        // A broken data source weakens the gate, it never crashes the audit.
        // Intentional and surfaced: lands in sourceTodos[], which the return merges into todos.
        sourceTodos.push(`activation source unavailable (fail-open): ${srcErr.message}`);
      }
    }

    const result = mod.checkActivation({ ...deps, activation: resolved });

    return {
      id: "activation",
      verdict: result.verdict,
      // Never drop the data-source todo. An audit silent about WHY activation
      // is unmeasured is exactly the failure this check exists to prevent.
      todos: [...(result.todos || []), ...sourceTodos],
      detail: { ...result.detail, provenance: provenance || "injected" },
    };
  } catch (e) {
    return {
      id: "activation",
      verdict: "warning",
      todos: [`activation check unavailable (fail-open): ${e.message}`],
      detail: {},
    };
  }
}

function rollup(checks) {
  const order = { blocked: 3, warning: 2, ready: 1 };
  const worst = checks.reduce((acc, c) => (order[c.verdict] > order[acc] ? c.verdict : acc), "ready");
  return {
    verdict: worst,
    readyToLaunch: worst === "ready",
    blockedCount: checks.filter((c) => c.verdict === "blocked").length,
    warningCount: checks.filter((c) => c.verdict === "warning").length,
    generatedAt: new Date().toISOString(),
  };
}

/**
 * Main entry. Runs all six checks, each isolated so one broken subsystem
 * can never take the audit down.
 */
async function runLaunchReadiness(deps = {}) {
  const checks = [];
  const jobs = [
    ["stripe", checkStripe, true],
    ["entitlements", checkEntitlements, false],
    ["referral", checkReferral, false],
    ["supabase", checkSupabase, false],
    ["signup", checkSignup, false],
    ["activation", checkActivation, true],
  ];
  // Snapshot BEFORE the sweep: the ring is process-wide, so only entries written
  // during this audit describe this audit.
  const seqStart = swallowSeq;
  for (const [id, fn, isAsync] of jobs) {
    try {
      checks.push(isAsync ? await fn(deps) : fn(deps));
    } catch (e) {
      // Intentional and surfaced: the placeholder check carries a warning todo the operator sees.
      checks.push({
        id,
        verdict: "warning",
        todos: [`check crashed (fail-open): ${e.message}`],
        detail: {},
      });
    }
  }

  // READ the swallow ring. Before this, noteSwallowed() wrote to a ring whose
  // only readers were tests: a probe could fall back to a degraded path and the
  // report still said "ready" with no evidence anywhere an operator looks.
  const trail = getSwallowed().filter((s) => s.seq > seqStart);
  const byCheck = new Map();
  const unattributed = [];
  for (const item of trail) {
    const owner = checkIdForMechanism(item.mechanism);
    if (!owner) {
      unattributed.push(item.mechanism);
      continue;
    }
    if (!byCheck.has(owner)) byCheck.set(owner, []);
    byCheck.get(owner).push(item.mechanism);
  }
  for (const check of checks) {
    const hits = byCheck.get(check.id);
    if (!hits || !hits.length) continue;
    const mechanisms = [...new Set(hits)].slice(0, SWALLOW_TODO_MAX);
    check.todos = [...(check.todos || []), `probe degraded (fail-open): ${mechanisms.join(", ")}`];
    // Observation only: the trail NEVER moves a verdict. Flipping ready->warning
    // here would be a behaviour change shipped as telemetry — that decision
    // belongs to whoever owns the verdict policy, not to a logging fix.
    check.detail = { ...(check.detail || {}), degradedProbes: mechanisms };
  }

  const summary = rollup(checks);
  summary.degradedCount = trail.length;
  summary.degradedUnattributed = [...new Set(unattributed)].slice(0, SWALLOW_TODO_MAX);
  return { summary, checks };
}

/**
 * IPC registration — read-only channel only, registered per-ipcMain so a
 * second boot path can never silently skip handlers (the W109 lesson).
 */
function registerAdminHandlers(registered, deps = {}) {
  const set = registered instanceof Set ? registered : new Set();
  let ipcMain = deps.ipcMain || null;
  if (!ipcMain) {
    try {
      ({ ipcMain } = require("electron"));
    } catch (_e) {
      return { ok: false, reason: "electron unavailable (test/headless)" };
    }
  }
  if (!(ipcMain && typeof ipcMain.handle === "function")) {
    return { ok: false, reason: "ipcMain.handle unavailable" };
  }
  if (set.has(ipcMain)) return { ok: true, reason: "already-registered" };
  set.add(ipcMain);

  ipcMain.handle("admin-launch-readiness", async (_event, payload) => {
    try {
      const gate = payload?.gate;
      const report = await runLaunchReadiness({ ...deps, gate });
      return { success: true, data: report };
    } catch (e) {
      return { success: false, error: `launch-readiness audit failed: ${e.message}` };
    }
  });
  return { ok: true, reason: "registered" };
}

module.exports = {
  runLaunchReadiness,
  checkStripe,
  checkEntitlements,
  checkReferral,
  checkSupabase,
  checkSignup,
  checkActivation,
  rollup,
  registerAdminHandlers,
  envWithFileFallback,
  resolveLive,
  getSwallowed,
  _internals: {
    noteSwallowed,
    SWALLOW_MAX,
    readEnvFile,
    pickEnv,
    STRIPE_SECRET_ALIASES,
    SUPABASE_SERVICE_ALIASES,
    STRIPE_SECRET_ENV,
    SUPABASE_SERVICE_ENV,
  },
};
