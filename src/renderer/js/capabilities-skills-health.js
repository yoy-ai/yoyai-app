/**
 * capabilities-skills-health.js — health-aware ordering for the Capabilities tab.
 *
 * Seam 2 of the capabilities-skills split (2026-11-17): the host grew past its
 * 800-line ceiling when #3128/#3130/#3131 landed the health-ordering helpers, so
 * they live here as their own owner file. index.html loads this BETWEEN
 * capabilities-skills-data.js and the host, so all three scripts share one
 * lexical scope and the host consumes these helpers like the data tables.
 */
/**
 * Provider health, as the app already tracks it.
 *
 * A saved key is not a working key — tonight's own fleet produced four keys that existed and could
 * not answer. The health monitor already knows which keys actually respond, so capability selection
 * uses that instead of trusting presence.
 *
 * @returns {Promise<Object<string, number>>} provider -> 0 healthy, 1 unknown, 2 degraded/dead
 */
async function skHealthRanks() {
  const ranks = {};
  try {
    const st = await window.YOY?.apiHealthGetStatus?.();
    for (const k of st?.keys || []) {
      const prov = String(k.keyId || "").split(":")[0];
      if (!prov) continue;
      const s = String(k.status || k.state || "").toLowerCase();
      const rank = s === "healthy" ? 0 : s === "dead" || s === "failed" || s === "degraded" ? 2 : 1;
      ranks[prov] = Math.min(ranks[prov] === undefined ? 1 : ranks[prov], rank);
    }
  } catch (e) {
    // Expected: monitor not up yet (or has no keys). Providers keep the honest "unknown" default,
    // so a capability still works before health data exists. BOUNDED: selection runs on every
    // lookup and this can fail every time, so log ONCE per session — see the single line below.
    if (!window.__yoyCapHealthLogged) { window.__yoyCapHealthLogged = 1; console.warn("[renderer:capabilities-skills:health-unavailable]", "health unavailable — everything is 'unknown'", e); }
  }
  return ranks;
}

/**
 * Order candidate providers: the user's chat provider first, then healthy, then unknown, then dead.
 *
 * The chat provider keeps its place even when its health is unknown — it is the key the user chose,
 * and the runtime failover handles a bad answer. Providers the monitor has already seen fail sink
 * below ones that work, so a capability does not keep knocking on a dead door.
 */
function skOrderByHealth(priority, chatProvider, ranks) {
  const rankOf = (pid) => (ranks[pid] === undefined ? 1 : ranks[pid]);
  const ordered = [...priority].sort((a, b) => rankOf(a) - rankOf(b));
  if (chatProvider && ordered.includes(chatProvider)) {
    return [chatProvider, ...ordered.filter((p) => p !== chatProvider)];
  }
  return ordered;
}

/**
 * Detect a manual-only capability strictly within purpose-built providers, health-ordered.
 *
 * No chat provider can reach this path, so the "green badge that always fails" the original guard
 * was written to prevent remains impossible — while a saved fal/runway/kling key is recognised for
 * what it is, and a dead one sinks below a working alternative.
 */
async function skDetectProductOnly(cap) {
  const allowed = SK_PRODUCT_ONLY[cap] || [];
  if (!allowed.length) return null;
  const keys = await skGetSavedKeys();
  for (const pid of skOrderByHealth(allowed, null, await skHealthRanks())) {
    const k = skFindKey(keys, pid);
    if (k) return { provider: pid, key: k };
  }
  return null;
}

// [AME C582] Auto-detect guard — refined 2026-11-16 rather than removed.
//
// The guard existed because the badge lit up green from a plain chat key that video generation
// never touches. That risk is real: google and openai DO sell video on separate product lines, so a
// chat key proves nothing about video entitlement.
//
// But a blanket refusal also blocked the safe case — a saved fal key is a video-generation key by
// definition. So the rule is now per provider: for manual-only capabilities, auto-detect ONLY among
// providers whose entire product is that capability (SK_PRODUCT_ONLY).
