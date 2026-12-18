/**
 * YOY Accessibility Tree Bridge
 * Wraps the native Swift a11y-tree helper for Node.js consumption.
 * Provides structured UI element access for desktop automation.
 *
 * Architecture:
 *   1. A11yBridge spawns a11y-tree Swift CLI as child process
 *   2. Parses JSON output into JS objects
 *   3. Caches snapshots for ref-based interactions
 *   4. Falls back to vision/screenshot if a11y fails
 *
 * Usage:
 *   const bridge = new A11yBridge({ helperPath: '/path/to/a11y-tree' });
 *   const tree = await bridge.snapshot({ app: 'Safari', interactive: true });
 *   await bridge.click('@e5');
 */

const { execFile } = require("child_process");
const path = require("path");
const fs = require("fs");

// [LaneB 2026-11-10] visibility: availability-probe failures must be observable
// (counter + warn-once; fail-open semantics unchanged — probe failure still returns false)
let _probeFailures = 0;
// [#1469 re-anchor 2026-11-10] PR-seam alias: single-source counter — main's
// _probeFailures stays canonical (warn-once + __laneBCounters export unchanged);
// PR tests read laneBProbeCounters.probeFailed. Fail-open semantics unchanged.
// [W1111 2026-11-11] Bounded degradation trail for this file's remaining silent
// catches (sense-hook prev handler, replay action, cache refresh, helper fs probe).
// Before this, a broken a11y helper reached the caller as the generic
// "No snapshot cached" message, which hid the real cause entirely. Contract:
// never throws, one warn per code, process-wide cap of 8 distinct codes so a hot
// retry loop cannot flood the log. Never prints err.message (it can embed
// absolute paths — D26-F001); name+errno is enough to triage.
const _a11yDegradedCodes = new Set();
const _A11Y_DEGRADED_MAX_CODES = 8;
function a11yDegradedTrail(code, err) {
  try {
    if (_a11yDegradedCodes.size >= _A11Y_DEGRADED_MAX_CODES) return;
    if (_a11yDegradedCodes.has(code)) return;
    _a11yDegradedCodes.add(code);
    const name = (err && (err.name || (err.constructor && err.constructor.name))) || "Error";
    const errno = (err && (err.code || err.errno)) || "n/a";
    console.warn("[A11yBridge] degraded code=" + code + " name=" + name + " errno=" + errno);
  } catch {
    /* non-fatal: the trail must never throw, by contract */
  }
}

const laneBProbeCounters = {
  get probeFailed() { return _probeFailures; },
  set probeFailed(v) { _probeFailures = v; },
};


// ── Desktop-sense invalidation: ONE installer, ONE dispatch target ────────────
// ROOT CAUSE of the shape this replaces: the install guard ended in `|| true`,
// so it was permanently true — every A11yBridge construction re-wrapped
// sense._onInvalidate and chained the previous closure into the new one. N
// bridges meant N stacked handlers, every instance pinned alive by its own
// closure, and one sense event fanning out N times. Install once, then route to
// whichever bridge is live.
let _senseHooked = false;
let _liveBridgeInvalidate = null;

function _installSenseHook(sense) {
  const prev = sense._onInvalidate;
  sense._onInvalidate = (evt) => {
    if (prev) {
      try {
        prev(evt);
      } catch (_e) {
        a11yDegradedTrail("SENSE_PREV_HANDLER", _e);
      }
    }
    const live = _liveBridgeInvalidate;
    if (live) {
      try {
        live(`sense:${evt && evt.type}`);
      } catch (e) {
        a11yDegradedTrail("SENSE_DISPATCH", e);
      }
    }
  };
  _senseHooked = true;
}

class A11yBridge {
  constructor(options = {}) {
    this.helperPath = options.helperPath !== undefined ? options.helperPath : this._findHelper();
    this._snapshotCache = null;
    this._cacheExpiry = 0;
    this._cacheTTL = options.cacheTTL || 2000; // 2s cache
    this._lastSnapshotOpts = null; // R3: stale-cache fix
    // [W26 2026-10-17 AX-DIFF-CACHE] Read-through diff cache: same app+depth
    // key within TTL returns the cached tree instead of re-spawning the Swift
    // helper. Agents that snapshot twice between actions (very common) were
    // paying a full tree re-scan each time for an unchanged screen.
    this._cacheKey = null;

    // [W29] Desktop Sense: subscribe to desktop mutations — any app/window
    // event invalidates the snapshot cache so the next a11y_snapshot is fresh.
    try {
      const { sense } = require('./desktop-sense');
      _liveBridgeInvalidate = (reason) => this._invalidateCache(reason);
      if (sense && !_senseHooked) _installSenseHook(sense);
    } catch (_) {
      // sense is optional — the bridge works standalone — but a hook that fails
      // to install must not vanish (bounded trail, once per code).
      a11yDegradedTrail("SENSE_HOOK", _);
    }
    this._cacheHits = 0;
    this._cacheMisses = 0;
    this._timeout = options.timeout || 5000; // 5s per command
    this._available = null;
    this.tccBlocked = false;
  }

  // ── [W26] Cache helpers ──────────────────────────────────────────────────

  /** Stable cache key from snapshot options — different app/depth/interactive
   *  combos are distinct cache entries. */
  _snapshotKey(opts = {}) {
    return `${opts.app || ""}|${opts.pid || ""}|${opts.depth || 5}|${opts.interactive ? 1 : 0}`;
  }

  /** Mark cache stale (after click/type mutated the UI). Keeps _snapshotCache
   *  itself so ref-based clicks on freshly-scanned trees still work, but the
   *  next snapshot() MUST re-scan — the screen has changed. */
  _invalidateCache(reason) {
    if (this._cacheExpiry > 0) {
      this._cacheExpiry = 0;
      console.log(`[A11yBridge] Cache invalidated (${reason || "mutation"}) — next snapshot re-scans`);
    }
  }

  /** Observability for W26: how effective the diff cache is. */
  getCacheStats() {
    return {
      hits: this._cacheHits,
      misses: this._cacheMisses,
      hitRate:
        this._cacheHits + this._cacheMisses === 0
          ? 0
          : +(this._cacheHits / (this._cacheHits + this._cacheMisses)).toFixed(3),
      key: this._cacheKey,
      ttlMs: this._cacheTTL,
    };
  }

  // ── Availability check ──────────────────────────────────────────────────

  async isAvailable() {
    if (this._available !== null) return this._available;
    if (!this.helperPath) {
      this._available = false;
      return false;
    }

    try {
      const result = await this._exec(["version"]);
      this._available = result.includes("a11y-tree v");
    } catch (err) {
      _probeFailures += 1;
      if (_probeFailures === 1) {
        console.warn(
          `[A11yBridge] availability probe failed — helper may be broken/unlaunchable (continuing as unavailable): ${String((err && err.message) || err).slice(0, 120)}`
        );
      }
      this._available = false;
    }
    return this._available;
  }

  // ── TCC permission detection (macOS) ─────────────────────────────────────

  /**
   * Detect whether the Accessibility TCC grant is active for the helper.
   * When blocked, the helper returns an empty window list while apps ARE running.
   * @returns {Promise<boolean>} true = blocked, false = granted or unknown
   */
  async _isTccBlocked() {
    try {
      const out = await this._exec(["windows", "--json"]);
      const data = JSON.parse(out);
      // Granted: non-empty list. Blocked: empty/null even though apps exist.
      return !Array.isArray(data) || data.length === 0;
    } catch {
      return false;
    }
  }

  /** Human-readable fix for a TCC-blocked helper. */
  getPermissionHint() {
    return (
      "YOY needs macOS Accessibility permission for desktop automation.\n" +
      "One-time fix (guided): run  npm run permissions\n" +
      "Or manually: System Settings → Privacy & Security → Accessibility → enable the YOY app and a11y-tree."
    );
  }

  // ── Snapshot: get UI element tree ───────────────────────────────────────

  /**
   * Get the accessibility tree of an application.
   * @param {Object} opts
   * @param {string} [opts.app] - App name (default: frontmost)
   * @param {number} [opts.pid] - Process ID
   * @param {number} [opts.depth] - Max tree depth (default: 5)
   * @param {boolean} [opts.interactive] - Only interactive elements
   * @returns {Promise<Object|null>} Tree root element
   */
  async snapshot(opts = {}) {
    // [W26 AX-DIFF-CACHE] Read-through: if we scanned this exact key recently
    // and nothing mutated the UI since, serve the cached tree. forceRefresh
    // (W21-perceive parity) bypasses the cache for agents that know the UI
    // just changed without our click/type seeing it.
    const key = this._snapshotKey(opts);
    const force = opts.forceRefresh === true;
    if (!force && this._cacheValid() && this._cacheKey === key) {
      this._cacheHits++;
      return this._snapshotCache;
    }
    this._cacheMisses++;

    const args = ["snapshot", "--json"];
    if (opts.app) args.push("--app", opts.app);
    if (opts.pid) args.push("--pid", String(opts.pid));
    if (opts.depth) args.push("--depth", String(opts.depth));
    if (opts.interactive) args.push("--interactive");

    try {
      const output = await this._exec(args);
      const tree = JSON.parse(output);
      if (tree === null) {
        // Distinguish TCC-blocked from genuinely empty trees
        if (await this._isTccBlocked()) {
          this.tccBlocked = true;
          console.error("[A11yBridge] Accessibility permission BLOCKED. " + this.getPermissionHint());
        }
      } else if (this.tccBlocked) {
        // D29-F001 (self-heal, card acceptance "TCC 一 block 即自癒"):
        // A non-null tree is direct proof the AX grant is live again. Release
        // the latch instead of leaving it stuck at true for the rest of the
        // session — otherwise a11y-tools.js:_a11yClick (which reads tccBlocked
        // UNCONDITIONALLY) keeps re-entering the permission-doctor path on a
        // machine that the user has already fixed.
        this.tccBlocked = false;
        console.log("[A11yBridge] Accessibility permission restored — TCC latch cleared.");
      }
      this._snapshotCache = tree;
      this._cacheKey = key; // [W26] remember which opts filled the cache
      this._lastSnapshotOpts = { ...opts }; // R3: stale-cache fix
      this._cacheExpiry = Date.now() + this._cacheTTL;
      return tree;
    } catch (e) {
      console.warn("[A11yBridge] Snapshot failed:", e.message);
      return null;
    }
  }

  // ── Find elements by criteria ───────────────────────────────────────────

  /**
   * Search for UI elements matching criteria.
   * @param {Object} opts
   * @param {string} [opts.app] - Target app
   * @param {string} [opts.role] - Element role (e.g., 'AXButton')
   * @param {string} [opts.label] - Element label (partial match)
   * @param {string} [opts.value] - Element value (partial match)
   * @returns {Promise<Array>} Matching elements
   */
  async find(opts = {}) {
    const args = ["find", "--json"];
    if (opts.app) args.push("--app", opts.app);
    if (opts.role) args.push("--role", opts.role);
    if (opts.label) args.push("--label", opts.label);
    if (opts.value) args.push("--value", opts.value);

    try {
      const output = await this._exec(args);
      if (output.includes('"found"')) {
        const parsed = JSON.parse(output);
        return parsed.elements || [];
      }
      // May return array directly
      return JSON.parse(output);
    } catch (e) {
      console.warn("[A11yBridge] Find failed:", e.message);
      return [];
    }
  }

  // ── Click element by ref ────────────────────────────────────────────────

  /**
   * Click a UI element using its ref from a snapshot.
   * Uses AXPress (native) first, then CGEvent fallback.
   * @param {string} ref - Element reference (e.g., '@e5')
   * @param {Object} [opts]
   * @param {string} [opts.app] - Target app
   * @returns {Promise<Object>} Result with success/error
   */
  async click(ref, opts = {}) {
    // Must have a snapshot for ref to be valid
    if (!this._cacheValid()) {
      // R3: was inverted — stale cache was silently used
      await this._ensureFreshCache();
      if (!this._cacheValid()) {
        return { success: false, error: "No snapshot cached (expired or missing). Run snapshot() first." };
      }
    }

    const args = ["click", "--ref", ref];
    if (opts.app) args.push("--app", opts.app);

    try {
      const output = await this._exec(args);
      const result = JSON.parse(output);
      // [W26] A click mutates the UI — stale tree refs/positions are now
      // unreliable. Invalidate so the next snapshot() re-scans.
      this._invalidateCache("click");
      return result;
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  // ── Type text into element ──────────────────────────────────────────────

  /**
   * Type text into a UI element using its ref.
   * Uses AXSetValue first, then CGEvent fallback.
   * @param {string} ref - Element reference
   * @param {string} text - Text to type
   * @param {Object} [opts]
   * @param {string} [opts.app] - Target app
   * @returns {Promise<Object>} Result
   */
  // W37: record user AX actions for N seconds (JSONL events on stdout)
  async record(seconds = 10) {
    const args = ["record", "--seconds", String(Math.min(Math.max(seconds, 1), 300))];
    const { stdout } = await this._exec(args, { timeoutMs: (seconds + 8) * 1000 });
    const events = String(stdout || "")
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    return { ok: true, events, count: events.length };
  }

  // W37: replay recorded events via find→click/type (best-effort, safety-filtered)
  async replay(events, opts = {}) {
    const DANGER = /delete|remove|trash|purchase|pay|subscribe|sign\s?out|log\s?out|reset|quit/i;
    const results = [];
    const interactive = events.filter((e) => e.type === "focus_element" && e.role);
    for (const e of interactive) {
      const label = e.title || e.desc || e.value || "";
      if (DANGER.test(label)) {
        results.push({ skipped: "danger-label", label });
        continue;
      }
      const find = await this.findElement({ role: e.role, label: label.slice(0, 60) }, { timeoutMs: 2000 });
      if (!find || !find.ref) {
        results.push({ skipped: "not-found", role: e.role, label: label.slice(0, 40) });
        continue;
      }
      try {
        const r =
          e.type === "value_changed" || (e.value && String(e.value).length > 0)
            ? await this.type(find.ref, String(e.value).slice(-120), { noEnter: true })
            : await this.click(find.ref, {});
        results.push({ replayed: true, role: e.role, label: label.slice(0, 40), ok: !!(r && r.ok !== false) });
      } catch (err) {
        a11yDegradedTrail("REPLAY_ACTION", err);
        results.push({ replayed: false, label: label.slice(0, 40), error: String(err).slice(0, 80) });
      }
    }
    return { ok: true, total: interactive.length, results };
  }

  async type(ref, text, opts = {}) {
    if (!this._cacheValid()) {
      // R3: was inverted — stale cache was silently used
      await this._ensureFreshCache();
      if (!this._cacheValid()) {
        return { success: false, error: "No snapshot cached (expired or missing). Run snapshot() first." };
      }
    }

    const args = ["type", "--ref", ref, "--text", text];
    if (opts.app) args.push("--app", opts.app);

    try {
      const output = await this._exec(args);
      const result = JSON.parse(output);
      // [W26] Typing mutates focused-field state — invalidate so the next
      // snapshot() sees the updated value in the tree.
      this._invalidateCache("type");
      return result;
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  // ── Get focused element ─────────────────────────────────────────────────

  /**
   * Get the currently focused UI element.
   * @returns {Promise<Object|null>} Focused element info
   */
  async getFocused() {
    try {
      const output = await this._exec(["focused", "--json"]);
      const result = JSON.parse(output);
      if (result.error) return null;
      return result;
    } catch {
      return null;
    }
  }

  // ── List windows ────────────────────────────────────────────────────────

  /**
   * List all running application windows.
   * @returns {Promise<Array>} Window info objects
   */
  async listWindows() {
    try {
      const output = await this._exec(["windows", "--json"]);
      return JSON.parse(output);
    } catch {
      return [];
    }
  }

  // ── Smart find: search for an element by human description ──────────────

  /**
   * High-level: find an element matching a human description.
   * Tries role+label matching, falls back to text search.
   * @param {string} description - What to find (e.g., "Save button", "email field")
   * @param {Object} [opts]
   * @returns {Promise<Object|null>} Best matching element with position
   */
  async findElement(description, opts = {}) {
    // Ensure fresh snapshot
    const tree = await this.snapshot({ ...opts, depth: 6, interactive: true });
    if (!tree) return null;

    const descLower = description.toLowerCase();

    // Strategy 1: Exact role + label match
    const roleMap = {
      button: "AXButton",
      btn: "AXButton",
      checkbox: "AXCheckBox",
      check: "AXCheckBox",
      radio: "AXRadioButton",
      dropdown: "AXPopUpButton",
      select: "AXPopUpButton",
      menu: "AXPopUpButton",
      textfield: "AXTextField",
      input: "AXTextField",
      field: "AXTextField",
      textarea: "AXTextArea",
      search: "AXSearchField",
      searchfield: "AXSearchField",
      slider: "AXSlider",
      link: "AXLink",
      tab: "AXTabGroup",
      text: "AXStaticText",
      label: "AXStaticText",
    };

    // Parse description for role hints
    let targetRole = null;
    let targetLabel = descLower;

    for (const [keyword, role] of Object.entries(roleMap)) {
      if (descLower.includes(keyword)) {
        targetRole = role;
        // Remove the role keyword to get the label part
        targetLabel = descLower.replace(keyword, "").replace(/\s+/g, " ").trim();
        break;
      }
    }

    // Search tree for matches
    const candidates = [];
    this._searchTree(tree, targetRole, targetLabel, candidates, 0);

    if (candidates.length === 0) {
      // Strategy 2: broad text search across all elements
      this._searchTree(tree, null, descLower, candidates, 0);
    }

    if (candidates.length === 0) return null;

    // Score candidates by relevance
    candidates.sort((a, b) => b.score - a.score);

    return candidates[0];
  }

  // ── P3-101 [2026-10-30 MEASURED-MISS] ───────────────────────────────────
  // A miss used to come back as the bare string `Element not found: "<guess>"`
  // plus "try a11y_snapshot first" — i.e. the agent had to spend a whole extra
  // round-trip just to learn which labels actually exist on screen. Fleet logs
  // show what that costs: GraceRoy burned five a11y_find calls in two minutes
  // on one payment form, re-guessing "Replace payment method" → "Add payment
  // method" → "payment method" → "Card number" → "Expiry". The tree the
  // failed match was computed from is ALREADY in hand, so measure it instead of
  // asking the caller to fetch it again.
  //
  // Returns up to `limit` real on-screen elements scored by query-token overlap
  // (CJK-aware via _normLabel). Never throws: this is a diagnostics path and
  // the caller's primary error must survive even if the snapshot does not.
  async suggestMatches(description, opts = {}) {
    const tokens = A11yBridge._queryTokens(description);
    if (!tokens.length) return [];
    const limit = Math.max(1, Math.min(parseInt(opts.limit, 10) || 3, 8));

    let tree = null;
    try {
      tree = await this.snapshot({ app: opts.app, depth: 6, interactive: true, forceRefresh: true });
    } catch (e) {
      console.warn("[A11yBridge] suggestMatches snapshot failed:", e?.message);
      return [];
    }
    if (!tree) return [];

    const nodes = [];
    this._collectEntries(tree, nodes, 0, 4000);

    const INTERACTIVE =
      /AXButton|AXTextField|AXTextArea|AXSearchField|AXLink|AXCheckBox|AXRadioButton|AXPopUpButton|AXMenuItem|AXTabGroup|AXSlider|AXComboBox/;
    const scored = [];
    for (const n of nodes) {
      const label = n.label || n.value || n.description;
      if (!label) continue;
      const hay =
        A11yBridge._normLabel(n.label) +
        "|" +
        A11yBridge._normLabel(n.value) +
        "|" +
        A11yBridge._normLabel(n.description);
      if (!hay.replace(/\|/g, "")) continue;
      let hits = 0;
      for (const t of tokens) if (hay.includes(t)) hits++;
      if (!hits) continue;
      scored.push({
        role: A11yBridge._shortRole(n.role),
        label: String(label).trim().slice(0, 60),
        hits,
        interactive: INTERACTIVE.test(n.role || "") ? 1 : 0,
        len: String(label).length,
      });
    }

    // Interactive elements first (those are what the agent can actually act
    // on), then most query tokens matched, then shortest label (a 4-word
    // button beats a paragraph that happens to contain the same word).
    scored.sort((a, b) => b.interactive - a.interactive || b.hits - a.hits || a.len - b.len);

    const out = [];
    const seen = new Set();
    for (const s of scored) {
      const key = s.role + ":" + A11yBridge._normLabel(s.label);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ role: s.role, label: s.label });
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Flatten a snapshot tree into {role,label,value,description} entries. */
  _collectEntries(node, out, depth, max) {
    if (!node || out.length >= max) return;
    if (node.role) out.push(node);
    if (node.children) {
      for (const child of node.children) {
        if (out.length >= max) return;
        this._collectEntries(child, out, depth + 1, max);
      }
    }
  }

  /** "AXButton" -> "button" for human/agent-readable diagnostics. */
  static _shortRole(role) {
    return String(role || "")
      .replace(/^AX/, "")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .trim();
  }

  /**
   * Query -> searchable tokens. UI-noise words are dropped so "Save button on
   * Partner Center packages page" keys on save/partner/center/packages rather
   * than matching every button and every "page". CJK survives whole (no word
   * boundaries to split on) and one-character CJK tokens are kept.
   */
  static _queryTokens(description) {
    const raw = String(description || "")
      .normalize("NFKC")
      .toLowerCase();
    // UI-noise words carry no identity: they are on every screen, so matching
    // on them ranks arbitrary elements. Kept as a space-joined literal so the
    // list stays one scannable block in the formatter.
    const STOP = new Set(
      (
        "the a an on in of to for at and or with my your this that it is " +
        "button btn field textfield text box input textarea link tab menu item list page " +
        "element screen window modal dialog section form value area control click"
      ).split(" "),
    );
    return raw
      .split(/[^a-z0-9\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]+/)
      .map((t) => t.trim())
      .filter((t) => t && !STOP.has(t) && (t.length >= 2 || /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(t)));
  }

  // ── Hybrid click: A11y first, then pixel fallback ───────────────────────

  /**
   * High-level: click an element by description.
   * 1. Find element via a11y tree
   * 2. Try AXPress (native click)
   * 3. If no ref, return position for pixel-based click fallback
   * @param {string} description - What to click
   * @param {Object} [opts]
   * @returns {Promise<Object>} Result with method used
   */
  async smartClick(description, opts = {}) {
    const element = await this.findElement(description, opts);

    if (!element) {
      // [P3-101] Same measured-miss treatment as a11y_find: a blind "not found"
      // costs the caller a full re-snapshot round-trip to learn what exists.
      const miss = await this.measuredMiss(description, opts);
      return {
        success: false,
        method: "a11y",
        error: `Element not found: "${description}"` + (miss.text ? `. On screen right now: ${miss.text}` : ""),
        hint: miss.hint || undefined,
        near: miss.near,
        fallback: "vision", // Signal caller to try vision approach
      };
    }

    // If element has a ref and is in the current snapshot, use native click
    if (element.ref && this._snapshotCache) {
      const result = await this.click(element.ref, opts);
      if (result.success) {
        return { ...result, method: "a11y-native", description };
      }
    }

    // If element has position, return coords for pixel-based click
    if (element.position && element.size) {
      const cx = Math.round(element.position[0] + element.size[0] / 2);
      const cy = Math.round(element.position[1] + element.size[1] / 2);
      return {
        success: true,
        method: "a11y-coords",
        description,
        ref: element.ref,
        x: cx,
        y: cy,
        element: {
          role: element.role,
          label: element.label,
          value: element.value,
        },
      };
    }

    return {
      success: false,
      method: "a11y",
      error: `Element found but no position: "${description}"`,
      fallback: "vision",
    };
  }

  /** P3-101: measured miss diagnostics shared by smartClick and a11y_find. */
  async measuredMiss(description, opts = {}) {
    let near = [];
    try {
      near = await this.suggestMatches(description, opts);
    } catch (e) {
      console.warn("[A11yBridge] measuredMiss failed:", e?.message);
    }
    if (!near.length) return { near, text: "", hint: "" };
    const text = near.map((n) => `${n.role} "${n.label}"`).join(", ");
    return {
      near,
      text,
      hint:
        "Those labels are MEASURED from the live accessibility tree (not guesses) — retry a11y_find with one of them verbatim, " +
        "or pass just the distinctive word. If nothing on screen is right, the element is not rendered yet: re-check state.",
    };
  }

  // ── Internal helpers ────────────────────────────────────────────────────

  // ── CJK/multilingual label normalization (2026-09-16) ──────────────────
  // Fixes: "顯示方式 > 開啟" style targets failing exact/substring match.
  // Strategy: NFKC (full-width→half-width), strip separators/quotes/punct,
  // collapse whitespace. "顯示方式 > 開啟" ≡ "顯示方式開啟" ≡ "顯示方式>開啟".
  static _normLabel(s) {
    return String(s || "")
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[>›»·|,，。:：;；'"「」『』()（）\s_-]+/g, "")
      .trim();
  }

  _searchTree(node, targetRole, targetLabel, results, depth) {
    if (!node) return;

    let score = 0;
    let match = true;

    // Role match
    if (targetRole) {
      if (node.role === targetRole) {
        score += 10;
      } else if (node.role?.toLowerCase().includes(targetRole.toLowerCase())) {
        score += 5;
      } else {
        match = false;
      }
    }

    // Label match
    if (targetLabel && targetLabel.length > 0) {
      const nodeLabel = (node.label || "").toLowerCase();
      const nodeValue = (node.value || "").toLowerCase();
      const nodeDesc = (node.description || "").toLowerCase();
      // Normalized forms (CJK-aware): separators/quotes/full-width stripped
      const nl = A11yBridge._normLabel(node.label);
      const tl = A11yBridge._normLabel(targetLabel);
      const tlHasCJK = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(targetLabel);

      if (nodeLabel === targetLabel) {
        score += 20;
      } else if (nodeLabel.includes(targetLabel)) {
        score += 15;
      } else if (nl && tl && (nl === tl || nl.includes(tl) || (tlHasCJK && tl.includes(nl) && nl.length >= 2))) {
        // Normalized CJK match — e.g. target "顯示方式 > 開啟" hits label "顯示方式：開啟"
        score += 14;
      } else if (nodeValue.includes(targetLabel)) {
        score += 10;
      } else if (nodeDesc.includes(targetLabel)) {
        score += 8;
      } else if (targetRole) {
        // Had role match but no label match — still include but low score
        score += 2;
      } else {
        match = false;
      }
    }

    if (match && score > 0) {
      results.push({ ...node, score });
    }

    // Recurse into children
    if (node.children) {
      for (const child of node.children) {
        this._searchTree(child, targetRole, targetLabel, results, depth + 1);
      }
    }
  }

  // ── R3: stale-cache guard — auto re-snapshot when cache expired ──
  async _ensureFreshCache() {
    const stale = !this._snapshotCache || Date.now() >= this._cacheExpiry;
    if (stale) {
      try {
        await this.snapshot(this._lastSnapshotOpts || {});
      } catch (_e) {
        a11yDegradedTrail("CACHE_REFRESH", _e);
      }
    }
  }

  _cacheValid() {
    return this._snapshotCache && Date.now() < this._cacheExpiry;
  }

  _exec(args) {
    return new Promise((resolve, reject) => {
      if (!this.helperPath) {
        reject(new Error("a11y-tree helper not found"));
        return;
      }

      const timer = setTimeout(() => {
        reject(new Error(`a11y-tree timed out: ${args.join(" ")}`));
      }, this._timeout);

      execFile(this.helperPath, args, { windowsHide: true, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
        clearTimeout(timer);
        if (err) {
          reject(new Error(stderr || err.message));
        } else {
          resolve(stdout.trim());
        }
      });
    });
  }

  _findHelper() {
    // Look for compiled a11y-tree binary relative to this file
    const locations = [
      path.join(__dirname, "a11y-helper", "a11y-tree"),
      path.join(__dirname, "..", "a11y-helper", "a11y-tree"),
      path.join(process.resourcesPath || "", "a11y-helper", "a11y-tree"),
      "/usr/local/bin/a11y-tree",
    ];

    for (const loc of locations) {
      try {
        if (fs.existsSync(loc)) return loc;
      } catch (_e) {
        a11yDegradedTrail("HELPER_FS_PROBE", _e);
      }
    }

    console.warn("[A11yBridge] a11y-tree helper not found in any expected location");
    return null;
  }

  // LaneB §5 test seam (additive) — no behaviour.
  __getLaneBProbeCounters() {
    return laneBProbeCounters;
  }
  __laneBResetForTest() {
    laneBProbeCounters.probeFailed = 0;
    globalThis.__yoyA11yBridgeLaneBWarned = false;
  }
}

module.exports = { A11yBridge, __laneBCounters: () => ({ probeFailures: _probeFailures }) };
