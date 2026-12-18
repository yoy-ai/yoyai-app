/**
 * priority-list-resolver — SINGLE SOURCE OF TRUTH for routing.priorityList entries.
 *
 * DEFECT THIS FIXES (measured 2026-11-30 14:55 on Brian's live config):
 *   apiKeys:       0..5 = zai-coding, 6 = deepseek, 7 = openai
 *   priorityList:  ["zai-coding:0", ..., "deepseek:4", "openai:5"]
 *
 * The entry was read as NUMBERS ONLY — the provider name in it was decoration:
 *   src/chatroom/smart-router.js:127                    parseInt(entry.split(":")[1], 10)
 *   src/renderer/js/channel-tools-integrations.js:377   identical parse
 *
 * So `deepseek:4` resolved to apiKeys[4] — a zai-coding key — and `openai:5` to apiKeys[5], also
 * zai-coding. A user who believed DeepSeek was their fallback did not have one in the ranked order:
 * six zai keys were tried first and the real DeepSeek key only arrived at the TAIL. On 2026-11-30 one
 * zai key hit its 7-day cap and got parked, and both David and Hugo ended long turns with zero output
 * ("Skipping 1 parked key(s) — plan exhausted, circuit breaker open"). The declared order promised a
 * different provider; the runtime delivered the same one, six times.
 *
 * SEMANTICS (frozen):
 *   An entry "provider:N" means **the Nth key belonging to THAT provider**, not a global array index.
 *   Resolution ladder — the declared provider name is authoritative:
 *     1. provider has NO keys at all          -> SKIP the entry (visible debug line). Never another provider's key.
 *     2. N is within that provider's own keys -> that key            (provider-ordinal)
 *     3. N is a global index that lands on a key of the SAME
 *        declared provider                    -> that key            (legacy global index, still the named provider)
 *     4a. N is out of range entirely       -> SKIP (nothing was substituted; pre-existing contract)
 *     4b. N is in range but lands on a DIFFERENT provider
 *                                              -> that provider's FIRST key (visible debug line)
 *   Rule 4b is what makes a stale list safe: `deepseek:4` still resolves to DeepSeek. It never silently
 *   hands the turn to a different provider — which is the whole defect. 4a is kept distinct from 4b on
 *   purpose: an out-of-range number substituted nothing, so there is nothing to repair and skipping it
 *   keeps the long-standing "missing key index" contract (chatroom-scheduler.test.js pins it).
 *
 * Both sides MUST consume this file: the runtime requires it, the renderer loads it as a script tag
 * (index.html, before channel-tools-integrations.js). A renderer that parses the list its own way is
 * how the two drifted apart in the first place.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    // Renderer (file:// script tag, no bundler)
    root.YoyPriorityList = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /** Provider half of "provider:N" (last colon wins so a provider id containing ':' cannot mis-split). */
  function providerName(entry) {
    const s = String(entry == null ? "" : entry);
    const i = s.lastIndexOf(":");
    return (i === -1 ? s : s.slice(0, i)).trim().toLowerCase();
  }

  /** Numeric half of "provider:N"; NaN when the entry carries no number. */
  function entryOrdinal(entry) {
    const s = String(entry == null ? "" : entry);
    const i = s.lastIndexOf(":");
    if (i === -1) return NaN;
    const n = parseInt(s.slice(i + 1), 10);
    return Number.isFinite(n) ? n : NaN;
  }

  function hasNumber(entry) {
    return String(entry == null ? "" : entry).indexOf(":") !== -1;
  }

  function keyProvider(key) {
    return key && typeof key.provider === "string" ? key.provider.trim().toLowerCase() : "";
  }

  /** Global indices (into apiKeys) of every key belonging to the named provider. */
  function indicesFor(apiKeys, name) {
    const out = [];
    for (let i = 0; i < apiKeys.length; i++) if (keyProvider(apiKeys[i]) === name) out.push(i);
    return out;
  }

  function skip(entry, provider, reason, debug) {
    return { index: -1, key: null, provider: provider || "", ordinal: -1, reason: reason, debug: debug || null };
  }

  function _sameSet(a, b) {
    return a.size === b.size && Array.from(a).every((v) => b.has(v));
  }

  /**
   * Which convention does THIS list use for each provider — decided from the evidence of the whole
   * list, never guessed per entry.
   *
   * DEFECT (Grace's live config, 2026-12-07): the builders all write "provider:GLOBAL_INDEX", but
   * resolveEntry reads N as the Nth key OF THAT PROVIDER first. While a provider's keys start at
   * global 0 the two readings coincide, so nobody noticed. Grace's zai keys sit at globals 1..6:
   * "zai-coding:1" meant the 2nd zai key, ..., and the last entry "zai-coding:6" fell through to the
   * legacy ladder and named the SAME key again. Result: one key was tried twice and the first zai key
   * was never routed at all — one fallback silently missing. A per-entry patch cannot see this (the
   * first misread resolves to a key nobody has claimed yet); the format is a property of the list.
   *
   * For provider P whose keys sit at global indices G (count c):
   *   numbers used for P == G            -> "global"  (the builders' legacy form)
   *   numbers used for P == {0..c-1}     -> "ordinal" (canonical; identical to global when G starts at 0)
   *   anything else (partial/odd lists)  -> undefined  (per-entry ladder, unchanged)
   */
  function classifyListFormats(priorityList, apiKeys) {
    const list = Array.isArray(apiKeys) ? apiKeys : [];
    const byProvider = new Map();
    for (let i = 0; i < list.length; i++) {
      const name = keyProvider(list[i]);
      if (!name) continue;
      const rec = byProvider.get(name) || { nums: new Set(), globals: new Set() };
      rec.globals.add(i);
      byProvider.set(name, rec);
    }
    const entries = Array.isArray(priorityList) ? priorityList : [];
    for (const entry of entries) {
      if (!hasNumber(entry)) continue;
      const rec = byProvider.get(providerName(entry));
      if (!rec) continue;
      const n = entryOrdinal(entry);
      if (Number.isFinite(n)) rec.nums.add(n);
    }
    const formats = new Map();
    for (const [name, rec] of byProvider) {
      if (rec.nums.size === 0) continue;
      const ordinals = new Set();
      for (let k = 0; k < rec.globals.size; k++) ordinals.add(k);
      if (_sameSet(rec.nums, rec.globals) && !_sameSet(rec.nums, ordinals)) formats.set(name, "global");
      else if (_sameSet(rec.nums, ordinals)) formats.set(name, "ordinal");
    }
    return formats;
  }

  /**
   * Resolve ONE priorityList entry against apiKeys.
   * @param {object} [opts]  opts.format: "global" | "ordinal" — the list-level verdict from
   *                        classifyListFormats. Without it the frozen per-entry ladder applies
   *                        (unchanged, and what every pre-existing test pins).
   * @returns {{index:number,key:object|null,provider:string,ordinal:number,reason:string,debug:string|null}}
   *          index === -1 means "no route for this entry" (provider absent) — caller skips it.
   */
  function resolveEntry(entry, apiKeys, opts) {
    const list = Array.isArray(apiKeys) ? apiKeys : [];

    // A bare number ("4") is the pre-provider legacy form: nothing but a global index to honour.
    if (!hasNumber(entry)) {
      const bare = String(entry == null ? "" : entry).trim();
      const n = parseInt(bare, 10);
      if (Number.isFinite(n) && n >= 0 && n < list.length) {
        return { index: n, key: list[n], provider: keyProvider(list[n]), ordinal: n, reason: "legacy-bare-index", debug: null };
      }
      return skip(entry, "", "not-resolvable", `[PriorityList] "${entry}" carries no provider and no usable index — skipped`);
    }

    const name = providerName(entry);
    const num = entryOrdinal(entry);
    const own = name ? indicesFor(list, name) : [];

    // 1. Provider absent from apiKeys at all -> skip (never borrow another provider's key).
    if (own.length === 0) {
      return skip(
        entry,
        name,
        "provider-has-no-keys",
        `[PriorityList] "${entry}" names provider "${name}" which has no keys in apiKeys — skipped (no cross-provider fallback)`,
      );
    }

    // 1b. The list itself says this provider is written as GLOBAL indices (see classifyListFormats):
    //     honour that reading first, and only when it lands on a key of the declared provider.
    if (opts && opts.format === "global" && Number.isFinite(num) && num >= 0 && num < list.length && own.indexOf(num) !== -1) {
      const ord = own.indexOf(num);
      return {
        index: num,
        key: list[num],
        provider: name,
        ordinal: ord,
        reason: "legacy-global-index-same-provider",
        debug: `[PriorityList] "${entry}" read as a global index (this list writes global indices for "${name}") — ${name} #${ord}`,
      };
    }

    // 2. The Nth key belonging to THIS provider.
    if (Number.isFinite(num) && num >= 0 && num < own.length) {
      const idx = own[num];
      return { index: idx, key: list[idx], provider: name, ordinal: num, reason: "provider-ordinal", debug: null };
    }

    // 3. Legacy global index that still lands on a key of the SAME declared provider (old lists that
    //    happened to be written as global indices stay byte-identical in behaviour).
    if (Number.isFinite(num) && num >= 0 && num < list.length && own.indexOf(num) !== -1) {
      return {
        index: num,
        key: list[num],
        provider: name,
        ordinal: own.indexOf(num),
        reason: "legacy-global-index-same-provider",
        debug: `[PriorityList] "${entry}" is a global index that lands on its own provider — kept as ${name} #${own.indexOf(num)}`,
      };
    }

    // 4a. Out of range entirely (e.g. "openai:99" against a 3-key array): NOTHING was substituted, so
    //     there is no cross-provider hijack to fix. Skipping is the pre-existing contract and stays.
    const inRange = Number.isFinite(num) && num >= 0 && num < list.length;
    if (!inRange) {
      return skip(
        entry,
        name,
        "index-out-of-range",
        `[PriorityList] "${entry}" skipped: index ${num} is outside apiKeys (0..${list.length - 1}) — nothing was substituted`,
      );
    }

    // 4b. THE DEFECT (measured 14:55). The number IS a valid index and it lands on a key that belongs to
    //     a DIFFERENT provider — "deepseek:4" hitting a zai-coding key. The declared provider wins; the
    //     entry must never resolve to whatever happens to sit at that index.
    const landedOn = keyProvider(list[num]);
    return {
      index: own[0],
      key: list[own[0]],
      provider: name,
      ordinal: 0,
      reason: "declared-provider-first-key",
      debug: `[PriorityList] "${entry}" -> ${name} #0: index ${num} belongs to "${landedOn || "an unnamed provider"}" instead — using the declared provider's first key, never another provider's`,
    };
  }

  /** Resolve a whole list in declared order; skipped and duplicate entries are omitted (see resolveListDetailed). */
  function resolveList(priorityList, apiKeys) {
    const out = [];
    for (const row of resolveListDetailed(priorityList, apiKeys)) {
      if (row.hit.index >= 0) out.push(row.hit);
    }
    return out;
  }

  /**
   * Every entry with its verdict — used for debug trails and the migration notes.
   * List-aware: the format of each provider is decided once for the whole list, and a key an earlier
   * entry already named is never handed out twice (Grace: one key tried twice, one never routed).
   */
  function resolveListDetailed(priorityList, apiKeys) {
    const entries = Array.isArray(priorityList) ? priorityList : [];
    const formats = classifyListFormats(entries, apiKeys);
    const claimed = new Set();
    return entries.map((entry) => {
      let hit = resolveEntry(entry, apiKeys, { format: formats.get(providerName(entry)) });
      if (hit.index >= 0 && claimed.has(hit.index)) {
        hit = skip(
          entry,
          hit.provider,
          "duplicate-of-earlier-entry",
          `[PriorityList] "${entry}" names a key an earlier entry already named (${hit.provider} #${hit.ordinal}) — skipped: no key is tried twice and none is pushed out of the order`,
        );
      }
      if (hit.index >= 0) claimed.add(hit.index);
      return { entry: entry, hit: hit };
    });
  }

  /** The list's first entry, read with the whole list's format — for "current key" readers. */
  function resolveFirst(priorityList, apiKeys) {
    const entries = Array.isArray(priorityList) ? priorityList : [];
    if (entries.length === 0) return skip("", "", "empty-list", null);
    const formats = classifyListFormats(entries, apiKeys);
    return resolveEntry(entries[0], apiKeys, { format: formats.get(providerName(entries[0])) });
  }

  /**
   * CANONICAL BUILDER — the only way a priorityList should be written.
   * Emits "provider:ordinal" (the Nth key of that provider), in the order the user chose:
   * preferredIndex (when given and valid) first, then every other key in array order.
   * Every builder used to inline `${provider}:${i}` with the GLOBAL index — the mismatch that
   * classifyListFormats now has to heal on every read. Stop producing it.
   */
  function buildPriorityList(apiKeys, preferredIndex) {
    const list = Array.isArray(apiKeys) ? apiKeys : [];
    // Ordinals are a property of ARRAY POSITION (the Nth key of that provider in apiKeys), never of
    // output order — the preferred key keeps its own ordinal even though it is written first.
    const entryAt = new Map();
    const seen = new Map();
    for (let i = 0; i < list.length; i++) {
      const k = list[i];
      const name = keyProvider(k);
      if (!name || !k || !k.key) continue;
      const n = seen.get(name) || 0;
      seen.set(name, n + 1);
      entryAt.set(i, name + ":" + n);
    }
    const pref = Number(preferredIndex);
    const hasPref = Number.isInteger(pref) && pref >= 0 && pref < list.length;
    const out = [];
    if (hasPref && entryAt.has(pref)) out.push(entryAt.get(pref));
    for (let i = 0; i < list.length; i++) {
      if (hasPref && i === pref) continue;
      const e = entryAt.get(i);
      if (e) out.push(e);
    }
    return out;
  }

  /** Canonical "provider:ordinal" form for one entry, or null when it cannot be resolved. */
  function canonicaliseEntry(entry, apiKeys) {
    const hit = resolveEntry(entry, apiKeys);
    if (hit.index < 0) return null;
    const list = Array.isArray(apiKeys) ? apiKeys : [];
    const name = keyProvider(list[hit.index]);
    const own = indicesFor(list, name);
    const ordinal = own.indexOf(hit.index);
    if (!name || ordinal < 0) return null;
    return name + ":" + ordinal;
  }

  /**
   * One-time migration of an existing priorityList into canonical provider:ordinal form using the
   * CURRENT apiKeys. Idempotent: a list already in canonical form comes back unchanged (changed:false).
   * Entries whose provider is absent are left BYTE-IDENTICAL (the user's intent is kept for the day that
   * key comes back) and reported in `kept`.
   */
  function migrate(priorityList, apiKeys) {
    const list = Array.isArray(priorityList) ? priorityList : [];
    const next = [];
    const changes = [];
    const kept = [];

    for (const entry of list) {
      const canonical = canonicaliseEntry(entry, apiKeys);
      if (canonical === null) {
        next.push(entry);
        kept.push(entry);
        continue;
      }
      next.push(canonical);
      if (canonical !== entry) changes.push({ from: entry, to: canonical });
    }

    const changed = changes.length > 0;
    return { list: changed ? next : list, changed: changed, changes: changes, kept: kept };
  }

  return {
    providerName: providerName,
    entryOrdinal: entryOrdinal,
    resolveEntry: resolveEntry,
    resolveList: resolveList,
    resolveListDetailed: resolveListDetailed,
    resolveFirst: resolveFirst,
    classifyListFormats: classifyListFormats,
    buildPriorityList: buildPriorityList,
    canonicaliseEntry: canonicaliseEntry,
    migrate: migrate,
  };
});
