const { applySectionWipeGuard } = require("./runtime/config-wipe-guard.js");
const { noteOnce } = require("./runtime/once-log");
// [2026-11-30 dispatch] priorityList = provider:ordinal (shared resolver, also used by the renderer).
const PriorityList = require("./shared/priority-list-resolver.js"); // bounded, once-per-site: a comment is not an observation
const logger = require("./runtime/logger.js");
// AME C72 — config-family split (pin d928ef84)
// Zone: main.js config family (_decryptKeys + loadConfig + saveConfig), byte-verbatim
//        modulo AST identifier swaps -> ctx.* (DATA_DIR/CONFIG_FILE/fs/fileKeyring/safeStorage)
// ctx contract: { DATA_DIR, CONFIG_FILE, fs, fileKeyring, safeStorage } — late-bound
// (main.js: configCtx at module level; setupPaths() syncs real values in)
//
// 2026-10-19 Charles — CLOSURE FIX: the functions below are MODULE-TOP-LEVEL,
// so the original `module.exports = (ctx) => ({ ... })` factory only returned
// references to them — they did NOT close over the factory parameter. Every
// loadConfig()/saveConfig() call threw `ctx is not defined` (caught silently
// in loadConfig → app fell back to first-install defaults; saveConfig threw).
// The late-bound contract now actually works: factory assigns the module-scope
// `ctx` before any call. On-disk configs were never wiped (save threw first).
let ctx = null; // late-bound by the factory below (single consumer: main.js)
// [P0 2026-11-01] module-scope require — b85f94c8e parked this line INSIDE the
// seal-secrets try{} in saveConfig, so the identifier was block-scoped there
// while line ~349 used it in the OUTER scope. Every saveConfig() then threw
// `writeFileAtomicSync is not defined` — ALL config saves (API keys, routing,
// preferences, skills) failed silently fleet-wide since Oct 29. Boss saw it as
// red banners + reordered keys reverting after reopen. Classic TDZ/scope trap
// (rule: declare BEFORE/outside try blocks).
const { writeFileAtomicSync } = require("./runtime/util/atomic-write");

// ── Single owner: apiKeys entry decrypt (safeStorage → file-keyring probe → lock) — verbatim move from _decryptKeys (mechanical CC refactor, row 5.0 src::complexity::src/config-store.js::25). Kept a DISTINCT owner from _decryptKeyedEntry: this branch double-probes the file-keyring and gates success on String(_plain).length > 0 — merging would change behaviour. ──
function _decryptApiKeyEntry(k) {
  // 2026-09-11: on decrypt failure or missing keychain (SSH-launched
  // process), lock the key and blank it — ciphertext must NEVER leak to
  // the UI or be used as an API key (the "djEw..." bug).
  if (k._encrypted && k.key) {
    // 2026-09-12: SSH agents have no Keychain — BEFORE locking the key,
    // try the file-keyring fallback (same-machine keystore). Keys saved by
    // a desktop session then relaunched over SSH stay usable instead of
    // brain-deading the agent (the 9-12 outage: e7930dd8 locked every key,
    // router filtered them all out → zero providers).
    let _plain = null;
    if (ctx.safeStorage?.isEncryptionAvailable()) {
      try {
        const buf = Buffer.from(k.key, "base64");
        _plain = ctx.safeStorage.decryptString(buf);
      } catch (e) {
        // expected-path: safeStorage decrypt failed → _plain stays null →
        // file-keyring fallback below takes over (SSH/headless sessions).
        _plain = null;
      }
    }
    if (_plain === null && ctx.fileKeyring.decryptString(k.key, ctx.DATA_DIR)) {
      // file-keyring blob (desktop saved via fallback OR migrated)
      _plain = ctx.fileKeyring.decryptString(k.key, ctx.DATA_DIR);
    }
    if (_plain !== null && _plain !== undefined && String(_plain).length > 0) {
      k.key = _plain;
      delete k._encrypted;
    } else {
      k._cipher = k.key;
      k.key = "";
      k._locked = true;
    }
  }
  return k;
}

// ── Single owner: keyed-entry decrypt for security.enhancements (field "apiKey") AND skills (field "key") — the two loop bodies in _decryptKeys were byte-identical modulo the field name; verbatim merge (mechanical CC refactor, row 5.0 src::complexity::src/config-store.js::25) ──
function _decryptKeyedEntry(cfg, field) {
  if (cfg._encrypted && cfg[field]) {
    let _p = null;
    if (ctx.safeStorage?.isEncryptionAvailable()) {
      try {
        _p = ctx.safeStorage.decryptString(Buffer.from(cfg[field], "base64"));
      } catch (e) {
        // expected-path: safeStorage decrypt failed → _p stays null →
        // file-keyring fallback below takes over (SSH/headless sessions).
        _p = null;
      }
    }
    if (_p === null) _p = ctx.fileKeyring.decryptString(cfg[field], ctx.DATA_DIR);
    if (_p) {
      cfg[field] = _p;
      delete cfg._encrypted;
    } else {
      cfg._cipher = cfg[field];
      cfg[field] = "";
      cfg._locked = true;
    }
  }
}

// ── Single owner: Advanced Custom Endpoint key decrypt — verbatim move from _decryptKeys (mechanical CC refactor, row 5.0 src::complexity::src/config-store.js::25) ──
function _decryptCustomEndpoint(clone) {
  // Decrypt Advanced tab → Custom Endpoint API key (2026-08-23: companion to
  // the saveConfig encryption added the same day)
  try {
    const _ce = clone.advanced?.localAI?.customEndpoint;
    if (_ce?._encrypted && _ce.key && ctx.safeStorage?.isEncryptionAvailable()) {
      const buf = Buffer.from(_ce.key, "base64");
      _ce.key = ctx.safeStorage.decryptString(buf);
      delete _ce._encrypted;
    }
  } catch (e) {
    // degradation trail: decrypt failure leaves the encrypted blob in place —
    // callers treat _encrypted as locked (same contract as apiKeys/_locked).
    // Never blank/leak the cipher here; warn so the lock is diagnosable.
    console.warn("[CONFIG] customEndpoint key decrypt failed — left locked (cipher retained):", e?.message || e);
  }
}

// [2026-11-22 23:58 Charles, ported from window-sandbox 46555f495] Legacy map-shaped collections. Older builds and
// hand-edited configs left `apiKeys` / `trustedSources` as empty or map-shaped OBJECTS while every consumer iterates them
// as arrays. That one mismatch took chat down completely — "allKeys.map is not a function" on every turn — and broke the
// Test-all button ("keys is not iterable") and auto-trust ("config.trustedSources.filter is not a function").
// Normalise ONCE at the config boundary so no consumer has to care. Chat trust that used to live inside trustedSources is
// migrated to `chatTrust` first, so no trust data is lost.
function _asKeyArray(value) {
  if (Array.isArray(value)) return value.filter((k) => k && typeof k === "object");
  if (value && typeof value === "object") {
    return Object.entries(value).map(([provider, entry]) =>
      entry && typeof entry === "object" ? { provider, ...entry } : { provider, key: entry },
    );
  }
  return [];
}

function _normalizeCollectionShapes(cfg) {
  if (!cfg || typeof cfg !== "object") return cfg;
  cfg.apiKeys = _asKeyArray(cfg.apiKeys);
  if (!Array.isArray(cfg.trustedSources)) {
    const legacy = cfg.trustedSources;
    if (legacy && typeof legacy === "object" && !cfg.chatTrust) {
      const chatKeys = ["owners", "ownerChatId", "trustedIds", "chatIds", "trustedByChannel"];
      if (chatKeys.some((k) => legacy[k] !== undefined)) cfg.chatTrust = { ...legacy };
    }
    cfg.trustedSources = [];
  }
  return cfg;
}

function _decryptKeys(obj) {
  // S4 companion: decrypt any encrypted API keys in config object.
  // Thin orchestrator — per-family owners above (identical enhancements/
  // skills bodies merged into _decryptKeyedEntry; apiKeys + customEndpoint
  // stay distinct owners, see their headers).
  if (!obj) return obj;
  const clone = JSON.parse(JSON.stringify(obj));
  // Shape fix must run BEFORE the decrypt map, so a legacy map's values still get the _encrypted handling below
  // (otherwise ciphertext would reach the router as if it were a plaintext key).
  _normalizeCollectionShapes(clone);
  if (Array.isArray(clone.apiKeys)) {
    clone.apiKeys = clone.apiKeys.map((k) => _decryptApiKeyEntry(k));
  }
  if (clone.security?.enhancements) {
    for (const cfg of Object.values(clone.security.enhancements)) {
      _decryptKeyedEntry(cfg, "apiKey");
    }
  }
  // Decrypt skills API keys
  if (clone.skills) {
    for (const cfg of Object.values(clone.skills)) {
      _decryptKeyedEntry(cfg, "key");
    }
  }
  _decryptCustomEndpoint(clone);
  return clone;
}

// ── Single owner: one-time routing.priorityList migration (2026-11-30 dispatch) ──
// priorityList entries used to be read as raw apiKeys indices, so a list written against an older key
// array silently routed to whatever provider now sat at that index ("deepseek:4" -> a zai-coding key,
// six times, until the parked-key circuit breaker ended the turn with zero output).
//
// The resolver now reads an entry as "the Nth key of the NAMED provider"; this rewrites an existing
// list into that canonical form using the CURRENT apiKeys. Idempotent by construction: a list already
// in canonical form produces changed:false and is not written. Runs once per process, no-ops when
// there is nothing to do.
//
// BLAST RADIUS: only routing.priorityList is patched on disk. The file is re-read and re-serialised
// with that one field replaced, so apiKeys (and their _encrypted blobs) and every other section stay
// byte-identical — this path never decrypts or re-encrypts key material.
let _priorityListMigrated = false;
function _migratePriorityListOnLoad(cfg) {
  if (_priorityListMigrated) return;
  _priorityListMigrated = true;
  try {
    if (!cfg || !cfg.routing || !Array.isArray(cfg.routing.priorityList)) return;
    const mig = PriorityList.migrate(cfg.routing.priorityList, cfg.apiKeys);
    if (!mig.changed) return;
    for (const c of mig.changes) {
      logger.debug(`[MAIN] routing.priorityList migration: "${c.from}" -> "${c.to}"`);
    }
    cfg.routing.priorityList = mig.list;
    try {
      let txt = ctx.fs.readFileSync(ctx.CONFIG_FILE, "utf8");
      if (txt.charCodeAt(0) === 0xfeff) txt = txt.slice(1);
      const disk = JSON.parse(txt);
      disk.routing = Object.assign({}, disk.routing, { priorityList: mig.list });
      writeFileAtomicSync(ctx.CONFIG_FILE, JSON.stringify(disk, null, 2));
      logger.warn(
        `[MAIN] routing.priorityList migrated to provider:ordinal form (${mig.changes.length} entr${
          mig.changes.length === 1 ? "y" : "ies"
        } rewritten) — a declared provider now wins over a stale index`,
      );
    } catch (writeErr) {
      // in-memory value is already correct; a failed disk rewrite must not block the load
      logger.debug(`[MAIN] routing.priorityList migration: in-memory only, disk rewrite skipped (${writeErr.message})`);
    }
  } catch (e) {
    logger.debug(`[MAIN] routing.priorityList migration skipped: ${e.message}`);
  }
}

// ── #221 external-edit merge: ONE load-time snapshot of the on-disk config ──
// Rule (Charles 2026-12-07). saveConfig() overwrites the whole file with the in-memory
// payload, so anything an external editor (or another process) put into config.json
// while the app was running disappeared on the next save. At save, for each on-disk
// key the payload did not send:
//   - absent from BOTH the load snapshot and the payload -> externally added  -> KEEP
//   - present in the load snapshot but absent from the payload -> the app deleted it -> stays deleted
//   - edited on both sides                               -> in-memory wins (by design)
// The snapshot is what makes the first two distinguishable: plain "keep every on-disk
// key the payload lacks" would RESURRECT a key the app deliberately deleted.
// The snapshot is the RAW on-disk file (sealed form), never the decrypted payload, so it
// can be diffed against the raw file again at save time. It is keyed to the config path:
// ctx is late-bound, so a snapshot taken for one data root must never judge another.
let _loadSnapshot = { path: null, cfg: null };

function _readRawDiskConfig() {
  let txt = ctx.fs.readFileSync(ctx.CONFIG_FILE, "utf8");
  if (txt.charCodeAt(0) === 0xfeff) txt = txt.slice(1);
  const cfg = JSON.parse(txt);
  return cfg && typeof cfg === "object" && !Array.isArray(cfg) ? cfg : null;
}

function _snapshotOnLoad() {
  try {
    _loadSnapshot = { path: ctx.CONFIG_FILE, cfg: _readRawDiskConfig() };
  } catch (_snapErr) {
    // unreadable / unparsable file: no snapshot, so the save-time merge has nothing to
    // compare against and is skipped (it never blocks a save).
    _loadSnapshot = { path: null, cfg: null };
    logger.debug(`[MAIN] config load snapshot skipped: ${_snapErr.message}`);
  }
}

// Three-way merge, applied only to keys the payload does NOT carry OR did not change.
//   base = config as it was on disk when the app loaded it (the load snapshot)
//   disk = config as it is on disk now
//   mem  = the payload about to be written
//   out  = the object actually written (starts as a copy of mem)
// Per key, the first rule that applies wins:
//   1. not in base, not in mem                       -> externally added        -> keep disk value
//   2. in base, not in mem                           -> the app deleted it      -> stays deleted
//   3. disk value unchanged since load               -> external side untouched -> memory wins
//   4. all three are plain objects                   -> recurse
//   5. memory value unchanged since load             -> the app did not touch it -> external edit wins
//   6. both sides changed the same key               -> memory wins (documented trade-off)
//      6b. ...except a LIST the external side only appended to: the new entries are kept.
// Not detected (memory wins, by design): an external edit to an entry INSIDE a list, and an
// external delete of a key the app still holds.
function _canonical(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(_canonical).join(",") + "]";
  return (
    "{" +
    Object.keys(v)
      .sort()
      .map((k) => JSON.stringify(k) + ":" + _canonical(v[k]))
      .join(",") +
    "}"
  );
}

function _isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

// ── 2026-12-12 #221 REGRESSION (Boss: "edit a key, save, it saves again, and the same key is added once more at the bottom") ──
// Rule 6b decides "the external side APPENDED this entry" by comparing list entries with the snapshot.
// That comparison must not look at the fields that change every time THIS APP re-seals a secret: safeStorage
// and the keystore use a fresh IV per call, so the same key saved twice differs in `key` (and in the seal-state
// fields) and in nothing else. The old set-difference therefore read the app's OWN previous write as N external
// appends and glued a second copy of the list underneath (4 keys after one edit + one stale save; it grew from
// there). Identity = every field except the secret and the seal-state fields; count-aware, so a genuine external
// append of a same-shaped entry (a second key for the same provider + model) is still kept.
const _SEAL_VOLATILE_FIELDS = new Set([
  "key",
  "apiKey",
  "_encrypted",
  "_cipher",
  "_locked",
  "_sealedFailed",
  "_sealFailed",
  "stripFailed",
]);
// Seal-STATE fields only. The secret itself stays part of the identity when a decrypted key is compared.
const _SEAL_STATE_FIELDS = new Set(["_encrypted", "_cipher", "_locked", "_sealedFailed", "_sealFailed"]);

function _entryIdentity(entry, excluded) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return _canonical(entry);
  const stable = {};
  for (const f of Object.keys(entry)) {
    if (!excluded.has(f)) stable[f] = entry[f];
  }
  return _canonical(stable);
}

function _appendedSinceBase(baseList, diskList) {
  // Order-aware (2026-12-13, independent review): a count-only match attributed a PREPENDED or middle-INSERTED
  // same-shaped entry to the base position and then reported the app's own older entry as "appended" — the
  // duplicate came back from the other side. Entries of disk that align to base in order are the ones we already
  // had; everything else was added/inserted by the external side. Lists here are tiny (a handful of keys), so the
  // LCS table is cheap.
  // Known limit (documented, not hidden): identity excludes the secret, so two entries that differ ONLY by the
  // secret (same provider + same model + same route) are indistinguishable here; if an external editor PREPENDS
  // such an entry while a stale payload is in flight, the alignment may attribute it to the base slot. Adding a
  // second key for one provider through an external editor mid-save is not a supported flow; the in-app path
  // updates in place and the load-time heal collapses proven duplicates.
  const b = baseList.map((e) => _entryIdentity(e, _SEAL_VOLATILE_FIELDS));
  const d = diskList.map((e) => _entryIdentity(e, _SEAL_VOLATILE_FIELDS));
  const n = b.length;
  const m = d.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = b[i] === d[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const aligned = new Array(m).fill(false);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (b[i] === d[j]) {
      aligned[j] = true;
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return diskList.filter((_, idx) => !aligned[idx]);
}

// ── 2026-12-12 heal: collapse identical repeated apiKeys entries ──
// Configs written while the regression above was live (2026-12-07 → 12) carry repeated key entries. Only
// entries PROVEN identical after decryption are collapsed (same provider, model, label, route and the same
// secret): the first occurrence wins, the order of the rest is kept. Two entries for one key with different
// models are a legitimate setup and are never touched. A locked entry (no decrypted secret) is never compared —
// two locked entries cannot be told apart.
let _repeatedKeysWarnedFor = -1;
function _collapseRepeatedApiKeys(cfg) {
  const keys = cfg && cfg.apiKeys;
  if (!Array.isArray(keys) || keys.length < 2) return 0;
  const seen = new Set();
  const out = [];
  let removed = 0;
  for (const k of keys) {
    const comparable = k && typeof k === "object" && typeof k.key === "string" && k.key.length > 0 && !k._locked;
    if (!comparable) {
      out.push(k);
      continue;
    }
    const id = _entryIdentity(k, _SEAL_STATE_FIELDS);
    if (seen.has(id)) {
      removed++;
      continue;
    }
    seen.add(id);
    out.push(k);
  }
  if (removed > 0) {
    cfg.apiKeys = out;
    if (_repeatedKeysWarnedFor !== removed) {
      _repeatedKeysWarnedFor = removed;
      logger.warn(
        `[MAIN] config: removed ${removed} repeated API key ${removed === 1 ? "entry" : "entries"} (identical copies; the next save keeps them removed)`,
      );
    }
  }
  return removed;
}

function _mergeExternalEdits(base, disk, mem, out) {
  const has = (o, k) => o !== null && typeof o === "object" && Object.hasOwn(o, k);
  for (const key of Object.keys(disk)) {
    const inBase = has(base, key);
    const inMem = has(mem, key);
    if (!inBase && !inMem) {
      out[key] = disk[key]; // 1. externally added
      continue;
    }
    if (!inMem) continue; // 2. the app deleted it
    const b = inBase ? base[key] : undefined;
    const d = disk[key];
    const m = mem[key];
    if (_canonical(d) === _canonical(b)) continue; // 3. external side untouched -> memory wins
    if (_isPlainObject(b) && _isPlainObject(d) && _isPlainObject(m)) {
      const merged = { ...m };
      out[key] = merged;
      _mergeExternalEdits(b, d, m, merged); // 4. recurse
      continue;
    }
    if (_canonical(m) === _canonical(b)) {
      out[key] = d; // 5. the app did not touch it -> external edit wins
      continue;
    }
    // 6. both changed -> memory wins, but keep entries the external side appended to a list.
    if (Array.isArray(d) && Array.isArray(b) && Array.isArray(m)) {
      const added = _appendedSinceBase(b, d);
      if (added.length > 0) out[key] = [...m, ...added];
    }
  }
  return out;
}

// #221 residual (R2): the merge (and the wipe-guard above it) copy entries straight off the disk
// config into `safe`, AFTER every seal pass in saveConfig has already run. An editor that adds a
// key while the app runs writes plaintext (it knows nothing about our seal), so the copied entry
// would reach config.json unsealed. Re-run ONLY the apiKeys seal over the merged list: an entry
// that is already sealed carries _encrypted:true and is skipped byte-for-byte, so this cannot
// double-wrap anything the passes above produced.
function _resealMergedApiKeys(safe) {
  if (!Array.isArray(safe.apiKeys)) return;
  const sealedCount = safe.apiKeys.filter((k) => k && typeof k === "object" && k._encrypted).length;
  if (sealedCount === safe.apiKeys.length) return; // nothing merged in, or all already sealed
  _sealSecretsWithKeystore(safe);
}

function _applyExternalEditMerge(safe) {
  try {
    if (!_loadSnapshot.cfg || _loadSnapshot.path !== ctx.CONFIG_FILE) return;
    const disk = _readRawDiskConfig();
    const before = _canonical(safe);
    _mergeExternalEdits(_loadSnapshot.cfg, disk, safe, safe);
    if (_canonical(safe) !== before) {
      logger.debug("[MAIN] saveConfig: kept key(s) added to config.json outside the app since load");
      _resealMergedApiKeys(safe); // #221 R2: keep it, SEALED — never write an externally-added key back in the clear
    }
  } catch (_mergeErr) {
    // fail-open, same contract as the wipe-guard: the merge must never block a save.
    console.warn("[MAIN] saveConfig: external-edit merge skipped:", _mergeErr?.message || _mergeErr);
  }
}

function loadConfig() {
  try {
    if (ctx.fs.existsSync(ctx.CONFIG_FILE)) {
      let rawTxt = ctx.fs.readFileSync(ctx.CONFIG_FILE, "utf8");
      // BOM tolerance (2026-09-23): PowerShell 5.1 `Set-Content -Encoding UTF8`
      // and some editors prepend a UTF-8 BOM (EF BB BF). JSON.parse chokes on
      // it, the app silently fell back to defaults, and the next save then
      // WIPED apiKeys/personality/routing/ui on disk. Strip it here so a BOM
      // can never nuke user config again.
      if (rawTxt.charCodeAt(0) === 0xfeff) rawTxt = rawTxt.slice(1);
      const raw = JSON.parse(rawTxt);
      const cfg = _decryptKeys(raw);
      _collapseRepeatedApiKeys(cfg); // 2026-12-12 heal, before the priorityList migration reads the list
      _migratePriorityListOnLoad(cfg);
      _snapshotOnLoad(); // after the migration rewrite, so the snapshot is the file as it now stands
      return cfg;
    }
  } catch (e) {
    console.log("Config load error:", e.message);
  }
  // ── First-install defaults: TTS ON, English, Kokoro Bella voice ──
  return {
    models: [],
    settings: {},
    channels: {},
    voice: { enabled: true, id: "kokoro::af_bella", lang: "en" },
  };
}

// ── Single owner: MS-STORE-CERT encrypt + round-trip verify (2026-11-14) ──
// Was three hand-copied probes in saveConfig (apiKeys / security.enhancements
// / skills) with drifted log wording. Contract: return the base64 blob only
// when encrypt→decrypt verifies; otherwise return null so the caller keeps
// the key plaintext — a blob that cannot be READ BACK locks the user out
// ("No AI provider configured", Microsoft cert fail 10.1.2.10), and the
// sealSecretsForDisk pass below still seals plaintext with the keystore.
let _rtTrailShown = false; // bounded trail: one line per session, not per key
function __safeBlobOrKeepPlain(plain) {
  try {
    const _blob = ctx.safeStorage.encryptString(plain).toString("base64");
    let _rt = null;
    try {
      _rt = ctx.safeStorage.decryptString(Buffer.from(_blob, "base64"));
    } catch (_rtErr) {
      // expected-path probe: a throw here fails the verify below → plaintext
      // kept (usable) and the keystore seal pass takes over (headless sessions)
      _rt = null;
    }
    if (_rt === plain) return _blob;
    if (!_rtTrailShown) {
      _rtTrailShown = true;
      console.log("[MAIN] saveConfig: safeStorage round-trip FAILED — storing key unencrypted so it stays usable");
    }
    return null;
  } catch (_encErr) {
    logger.debug("[MAIN] saveConfig: safeStorage encrypt threw — storing key unencrypted:", _encErr.message);
    return null;
  }
}

// ── Single owner: Skills <-> Enhancements bidirectional sync — verbatim move from saveConfig (mechanical CC refactor, task fay1-configstore-cc-1118) ──
function _syncSkillsWithEnhancements(config) {
  // ── Skills ↔ Enhanced sync (Capabilities tab saves to cfg.skills.*; the
  // backend reads cfg.security.enhancements.*). Without this, every Save in
  // the Capabilities tab (Image Studio, Music, Web Search, Video Studio…)
  // wrote config that no backend module ever read — the UI showed "✓ Saved"
  // but the selection was silently ignored. (2026-08-23 honesty fix)
  const _SYNC_CAPS = {
    imagegen: "imagegen",
    musicgen: "musicgen",
    videogen: "videogen",
    search: "search",
    tts: "tts",
    stt: "stt",
  };
  try {
    if (config && typeof config === "object") {
      config.security = config.security || {};
      config.security.enhancements = config.security.enhancements || {};
      config.skills = config.skills || {};
      for (const [capKey, enhKey] of Object.entries(_SYNC_CAPS)) {
        const sk = config.skills[capKey];
        const enh = config.security.enhancements[enhKey];
        const skHas = sk && (sk.provider || sk.key || sk.model);
        const enhHas = enh && (enh.provider || enh.apiKey);
        if (skHas) {
          config.security.enhancements[enhKey] = {
            ...(enh || {}),
            provider: sk.provider || enh?.provider || "",
            model: sk.model || enh?.model || "",
            apiKey: sk.key || enh?.apiKey || "",
          };
        } else if (enhHas) {
          config.skills[capKey] = {
            ...(sk || {}),
            auto: sk?.auto ?? true,
            provider: enh.provider || sk?.provider || "",
            model: enh.model || sk?.model || "",
            key: enh.apiKey || sk?.key || "",
          };
        }
      }
    }
  } catch (_syncErr) {
    // fail-open by design: capabilities sync must never block a save —
    // but leave a trail so a corrupted config shape stays diagnosable.
    console.warn("[MAIN] saveConfig: skills↔enhancements sync skipped:", _syncErr?.message || _syncErr);
  }
}

// ── Single owner: apiKeys encryption (cipher-restore + round-trip verified) — verbatim move from saveConfig (mechanical CC refactor, task fay1-configstore-cc-1118) ──
function _encryptApiKeysBeforeDisk(safe) {
  // 2026-09-11 fix: restore locked keys' original ciphertext before writing.
  // Prevents (a) double-encrypting undecrypted ciphertext — which permanently
  // destroys the key — and (b) wiping keys that were blanked by a
  // keychain-less (SSH) session. Written back exactly as stored so the next
  // desktop-session launch can decrypt them.
  if (Array.isArray(safe.apiKeys)) {
    safe.apiKeys = safe.apiKeys.map((k) => {
      if (k._cipher) {
        const { _cipher, _locked, ...rest } = k;
        return { ...rest, key: _cipher, _encrypted: true };
      }
      if (k.key && !k._encrypted && ctx.safeStorage?.isEncryptionAvailable()) {
        // MS-STORE-CERT (2026-10-13): round-trip-verified by the single owner
        // __safeBlobOrKeepPlain — an unreadable blob is never persisted.
        const _blob = __safeBlobOrKeepPlain(k.key);
        return _blob ? { ...k, key: _blob, _encrypted: true } : { ...k, _encrypted: false };
      }
      return k;
    });
  }
}

// ── Single owner: security.enhancements API-key encryption — verbatim move from saveConfig (mechanical CC refactor, task fay1-configstore-cc-1118) ──
function _encryptEnhancementKeys(safe) {
  // Encrypt enhancement API keys
  if (safe.security?.enhancements) {
    for (const [cat, cfg] of Object.entries(safe.security.enhancements)) {
      if (cfg._cipher) {
        cfg.apiKey = cfg._cipher;
        cfg._encrypted = true;
        delete cfg._cipher;
        delete cfg._locked;
      } else if (cfg.apiKey && !cfg._encrypted && ctx.safeStorage?.isEncryptionAvailable()) {
        // 2026-10-17: single owner handles both throw + failed verify (a bare
        // encryptString() throw once aborted the ENTIRE saveConfig).
        const _blob = __safeBlobOrKeepPlain(cfg.apiKey);
        if (_blob) {
          cfg.apiKey = _blob;
          cfg._encrypted = true;
        } else {
          cfg._encrypted = false;
        }
      }
    }
  }
}

// ── Single owner: skills API-key encryption — verbatim move from saveConfig (mechanical CC refactor, task fay1-configstore-cc-1118) ──
function _encryptSkillKeys(safe) {
  // Encrypt skills API keys
  if (safe.skills) {
    for (const [cap, cfg] of Object.entries(safe.skills)) {
      if (cfg._cipher) {
        cfg.key = cfg._cipher;
        cfg._encrypted = true;
        delete cfg._cipher;
        delete cfg._locked;
      } else if (cfg.key && !cfg._encrypted && ctx.safeStorage?.isEncryptionAvailable()) {
        // 2026-10-17: same single owner as the branches above.
        const _blob = __safeBlobOrKeepPlain(cfg.key);
        if (_blob) {
          cfg.key = _blob;
          cfg._encrypted = true;
        } else {
          cfg._encrypted = false;
        }
      }
    }
  }
}

// ── Single owner: Advanced Custom Endpoint key encryption — verbatim move from saveConfig (mechanical CC refactor, task fay1-configstore-cc-1118) ──
function _encryptCustomEndpointKey(safe) {
  // Encrypt Advanced tab → Custom Endpoint API key (2026-08-23: was written
  // to disk as plaintext — same pattern as skills/improvements above)
  try {
    const _ce = safe.advanced?.localAI?.customEndpoint;
    if (_ce?.key && ctx.safeStorage?.isEncryptionAvailable()) {
      const enc = ctx.safeStorage.encryptString(_ce.key);
      _ce.key = enc.toString("base64");
      _ce._encrypted = true;
    }
  } catch (e) {
    // degradation trail: encryption failure falls through to the
    // sealSecretsForDisk keystore pass below (Keychain-less sessions).
    console.warn("[MAIN] saveConfig: customEndpoint encrypt failed — falling back to keystore seal:", e?.message || e);
  }
}

// ── Single owner: R06-F001 keystore fallback seal pass — verbatim move from saveConfig (mechanical CC refactor, task fay1-configstore-cc-1118) ──
function _sealSecretsWithKeystore(safe) {
  // ── R06-F001 (2026-10-11): KEYSTORE FALLBACK ON SAVE ───────────────
  // Every branch above encrypts ONLY when safeStorage (macOS Keychain) is
  // available. On a Keychain-less session (SSH / headless — the exact case
  // file-keyring.js exists for) a newly entered key was therefore written to
  // config.json as PLAINTEXT, even though the read path already supported the
  // keystore fallback. This pass seals whatever is still plaintext.
  try {
    const { sealSecretsForDisk } = require("./runtime/secret-at-rest");
    const _sealStats = sealSecretsForDisk(safe, {
      safeStorageAvailable: !!(
        ctx.safeStorage &&
        ctx.safeStorage.isEncryptionAvailable &&
        ctx.safeStorage.isEncryptionAvailable()
      ),
      safeStorageEncrypt:
        ctx.safeStorage && ctx.safeStorage.encryptString ? (v) => ctx.safeStorage.encryptString(v) : null,
      keystoreEncrypt:
        ctx.fileKeyring && ctx.fileKeyring.encryptString ? (v, dir) => ctx.fileKeyring.encryptString(v, dir) : null,
      dataDir: ctx.DATA_DIR,
    });
    if (_sealStats.sealedWithKeystore > 0) {
      console.log(
        `[Keychain] sealed ${_sealStats.sealedWithKeystore} secret(s) with the machine keystore (OS keychain unavailable)`,
      );
    }
    if (_sealStats.unsealed.length > 0) {
      console.warn("[Keychain] unable to seal secret(s):", _sealStats.unsealed.join(", "));
    }
  } catch (e) {
    console.warn("[Keychain] seal pass failed:", e.message);
  }
}

// ── Single owner: SECTION-WIPE guard (preserve omitted sections from disk) — verbatim move from saveConfig (mechanical CC refactor, task fay1-configstore-cc-1118) ──
function _preserveWipedSectionsFromDisk(safe) {
  // ── SECTION-WIPE GUARD (2026-09-23) ────────────────────────────────
  // Root cause: duplicate instances fighting over the InstanceLock each
  // rewrote config.json with a PARTIAL object (only models/settings/
  // channels/voice/think/security/skills/research/context survived —
  // apiKeys, personality, routing, ui were wiped to undefined and the
  // whole-file overwrite below then destroyed them on disk.
  // Guard: when an incoming save is missing a critical section entirely,
  // preserve that section from the current on-disk config. A save that
  // genuinely wants to clear a section passes an explicit empty array or
  // object (e.g. apiKeys: []), which still works.
  try {
    // [2026-11-22 23:55 Charles, ported from window-sandbox 46555f495] The old guard only caught OMITTED sections, so a
    // payload carrying `apiKeys: {}` still wiped every key on disk (Ivan 7168 B -> 1316 B, Jason and May too; chat then
    // died on "allKeys.map is not a function"). An empty value over a non-empty on-disk section is now a wipe as well, and
    // a caller that genuinely wants to clear a section must say so explicitly with config._explicitClear = ["apiKeys"].
    // The decision lives in runtime/config-wipe-guard.js so it is unit-tested instead of only exercised at boot.
    const _disk = JSON.parse(ctx.fs.readFileSync(ctx.CONFIG_FILE, "utf8") || "{}");
    const _allowClear = Array.isArray(safe._explicitClear) ? safe._explicitClear : [];
    // never persist the instruction itself
    if (safe._explicitClear !== undefined) delete safe._explicitClear;
    const { preserved } = applySectionWipeGuard(safe, _disk, { allowClear: _allowClear });
    for (const _sec of preserved) {
      logger.debug(
        `[MAIN] saveConfig wipe-guard: preserved section "${_sec}" from disk (incoming save omitted or emptied it)`,
      );
    }
  } catch (_wipeErr) {
    // fail-open by design: the section-wipe guard must never block saving —
    // trail only (guard skipped ≠ user data loss; atomic write still runs).
    console.warn("[MAIN] saveConfig: wipe-guard skipped:", _wipeErr?.message || _wipeErr);
  }
}

function saveConfig(config) {
  try {
    _syncSkillsWithEnhancements(config);
    // S4: Encrypt API keys before writing to disk
    const safe = JSON.parse(JSON.stringify(config));
    _encryptApiKeysBeforeDisk(safe);
    _encryptEnhancementKeys(safe);
    _encryptSkillKeys(safe);
    _encryptCustomEndpointKey(safe);
    _sealSecretsWithKeystore(safe);
    _preserveWipedSectionsFromDisk(safe);
    _applyExternalEditMerge(safe); // #221: keep keys added to the file outside the app since load
    writeFileAtomicSync(ctx.CONFIG_FILE, JSON.stringify(safe, null, 2)); // AME: atomic config write (was direct writeFileSync -> torn config on crash)
    return { success: true };
  } catch (e) {
    // [2026-11-23 10:40 code review, Boss: find real defects] Every one of the ~50 call sites does `saveConfig(cfg);`
    // and ignores the return, so a failed write (read-only data dir, locked keyring, full disk) was silent EVERYWHERE:
    // the toggle looks set, the app keeps its in-memory copy, and the value is gone after restart - the user reads it as
    // "this app doesn't save my settings" and nothing in the product says otherwise. Rather than edit fifty callers, the
    // failure now surfaces once, from the single owner: one bounded warn line plus a best-effort renderer event so the
    // UI can say it. Failure to notify must never mask the failure to save, so the notify is fully guarded.
    try {
      logger.warn(`[MAIN] saveConfig FAILED - settings were NOT written to disk: ${e.message}`);
    } catch (logErr) {
      noteOnce("config-store:save-failed-warn", logErr); // logging must never throw, but it must be observable
    }
    try {
      const { BrowserWindow } = require("electron");
      const wins = (BrowserWindow.getAllWindows && BrowserWindow.getAllWindows()) || [];
      for (const w of wins) {
        try {
          w.webContents.send("config-save-failed", { error: e.message });
        } catch (sendErr) {
          noteOnce("config-store:send-failed", sendErr); // one dead window must not stop the others
        }
      }
    } catch (envErr) {
      noteOnce("config-store:no-electron", envErr); // unit tests / CLI: the warn line above is the whole trail
    }
    return { success: false, error: e.message };
  }
}

module.exports = (_ctx) => {
  // Late-bind the module-scope ctx (closure fix — see header note)
  if (_ctx) ctx = _ctx;
  return { _decryptKeys, loadConfig, saveConfig };
};
