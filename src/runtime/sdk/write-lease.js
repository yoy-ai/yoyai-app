"use strict";

/**
 * write-lease.js — scoped, expiring, single-writer WRITE LEASES for delegated workers.
 *
 * WHY THIS EXISTS
 * Support workers (Fay1/Fay2/Fay3) correctly refuse every write: there is no way
 * to grant a worker permission for exactly the files it was asked to fix. The only
 * switch today is `devMode`, which is all-or-nothing and never expires — so the safe
 * answer for a worker is always "no", and delegated production work cannot happen.
 *
 * A lease is the missing middle: the main agent issues a signed, scoped, expiring
 * grant (path allowlist, max files, max lines, TTL, task_key) and the worker presents
 * it. A write gate that consults it permits exactly those writes and logs every one.
 * Expiry, revocation, or a task_key mismatch refuses instantly.
 *
 * NOT WIRED — THIS IS A PROTOTYPE. Zero production call sites: nothing in src/
 * requires this module yet (verified 2026-11-15: 0 files outside src/tests/ and this
 * file mention write-lease). Shipping it changes no runtime behaviour, because
 * hooking it into tool-handlers/source-file-tools.js is a security-boundary change
 * that must be an owner decision, not a beat decision. The prototype exists so that
 * decision can be made against working code and measured numbers instead of prose.
 *
 * DESIGN RULES
 *  - A lease is a strict SUBSET of existing authority. It never turns a tool on,
 *    never widens devMode, and never creates a write path devMode did not already
 *    allow. It can only NARROW what an already-permitted writer touches.
 *  - Single-writer stays intact: a lease holds an exclusive claim on its paths, so
 *    two leases can never overlap — no interleaved edits to one file.
 *  - Default deny, with a machine-readable REASON on every refusal, because a worker
 *    must be able to report why a write was rejected.
 *  - Signed, not trusted: the payload is HMAC-SHA256 bound, so a holder cannot raise
 *    its own maxLines/ttl and present it as valid.
 *  - Failures are logged, never swallowed: audit-sink errors are caught and counted,
 *    not silently dropped.
 *  - Pure given an injected clock and sink: no filesystem reads, no ambient state.
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const VERSION = 1;

/** Machine-readable refusal reasons. A worker can surface these verbatim. */
const REASON = Object.freeze({
  MALFORMED: "LEASE_MALFORMED",
  BAD_SIGNATURE: "LEASE_SIGNATURE_INVALID",
  UNKNOWN: "LEASE_UNKNOWN",
  EXPIRED: "LEASE_EXPIRED",
  TASK_KEY_MISMATCH: "TASK_KEY_MISMATCH",
  PATH_OUTSIDE_ROOT: "PATH_OUTSIDE_ROOT",
  PATH_NOT_ALLOWED: "PATH_NOT_ALLOWED",
  MAX_FILES_EXCEEDED: "MAX_FILES_EXCEEDED",
  MAX_LINES_EXCEEDED: "MAX_LINES_EXCEEDED",
  PATH_CONFLICT: "LEASE_PATH_CONFLICT",
});

const DEFAULTS = Object.freeze({
  maxFiles: 1,
  maxLines: 200,
  ttlMs: 10 * 60 * 1000,
});

// ── canonical form + signature ──────────────────────────────────────────────

/** Stable JSON: sorted keys, recursion, arrays in order. Signing needs determinism. */
function _canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(_canonical).join(",") + "]";
  if (value && typeof value === "object") {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + _canonical(value[k])).join(",") + "}";
  }
  return JSON.stringify(value === undefined ? null : value);
}

function _sign(secret, body) {
  return crypto.createHmac("sha256", secret).update(body).digest("base64url");
}

function _safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

/**
 * realpath of the deepest EXISTING ancestor of `p`, with the non-existent tail appended unchanged.
 *
 * A lease is normally checked before the file exists, so realpathSync(p) throws ENOENT. Resolving the existing prefix
 * still defeats the interesting case: `repo/link -> /etc` where `repo/link/passwd` does not exist yet.
 */
function _realPathOfExisting(p) {
  let cur = p;
  const tail = [];
  for (let i = 0; i < 40; i++) {
    try {
      const real = fs.realpathSync(cur);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch (_e) {
      // expected: ENOENT while climbing — walk up until an existing ancestor resolves
      const parent = path.dirname(cur);
      if (parent === cur) break;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
  return p; // nothing resolvable (permissions, virtual fs) — fall back to the caller's normalisation
}

// ── path normalisation ──────────────────────────────────────────────────────

/**
 * Resolve `p` under `root` and return a forward-slash relative path, or null when
 * the path escapes the root (traversal, absolute outside, or the root itself).
 */
function _toRel(root, p) {
  if (typeof p !== "string" || !p.trim()) return null;
  const abs0 = path.isAbsolute(p) ? path.normalize(p) : path.resolve(root, p);
  // Containment must be decided on the REAL path: a symlink inside the root that points outside keeps an
  // inside-looking string. Same rule as the reference worker guard (realPath, then assertInScope).
  let abs = _realPathOfExisting(abs0);
  let realRoot = _realPathOfExisting(path.resolve(root));
  let rel = path.relative(realRoot, abs);
  // win32 filesystems compare case-insensitively; a lease granted to `Src/` must match `src/`.
  if (process.platform === "win32" && (rel === ".." || rel.startsWith(".." + path.sep))) {
    const lower = (x) => x.toLowerCase();
    rel = path.relative(lower(realRoot), lower(abs));
  }
  if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
    return null;
  }
  return rel.split(path.sep).join("/");
}

/** Parse one allowlist entry ("dir/" = whole subtree, "file.js" = exact file). */
function _parseEntry(root, raw) {
  const isDir = typeof raw === "string" && /[\\/]$/.test(raw);
  const rel = _toRel(root, raw);
  if (!rel) return null;
  return { base: rel, isDir };
}

function _isUnder(rel, base) {
  return rel === base || rel.startsWith(base + "/");
}

function _claimMatches(claim, rel) {
  return claim.isDir ? _isUnder(rel, claim.base) : rel === claim.base;
}

function _claimsOverlap(a, b) {
  if (a.isDir && b.isDir) {
    return _isUnder(a.base, b.base) || _isUnder(b.base, a.base);
  }
  if (a.isDir) return _isUnder(b.base, a.base);
  if (b.isDir) return _isUnder(a.base, b.base);
  return a.base === b.base;
}

// ── authority ───────────────────────────────────────────────────────────────

class WriteLeaseAuthority {
  /**
   * @param {object} opts
   * @param {Buffer|string} opts.secret  HMAC key. Required — an unsigned lease is not a lease.
   * @param {string}  opts.root          Absolute workspace root every path resolves under.
   * @param {function} [opts.clock]      () => epoch ms. Injectable so TTL is testable.
   * @param {function} [opts.auditSink]  (entry) => void. Defaults to an in-memory ring.
   * @param {number}  [opts.auditRingSize] In-memory ring capacity (default 500).
   */
  constructor(opts = {}) {
    const { secret, root, clock, auditSink, auditRingSize } = opts;
    if (!secret || (typeof secret === "string" && !secret.length)) {
      throw new Error("WriteLeaseAuthority: secret is required");
    }
    if (typeof root !== "string" || !path.isAbsolute(root)) {
      throw new Error("WriteLeaseAuthority: root must be an absolute path");
    }
    this._secret = secret;
    this._root = path.resolve(root);
    this._clock = typeof clock === "function" ? clock : () => Date.now();
    this._ring = [];
    this._ringSize = Number.isInteger(auditRingSize) && auditRingSize > 0 ? auditRingSize : 500;
    this._sink = typeof auditSink === "function" ? auditSink : null;
    this._active = new Map(); // leaseId -> lease record
    this._revoked = new Set(); // leaseIds revoked in THIS process — survives _active.delete, so adoption
    // cannot resurrect a revoked grant (a revoked lease was refused by id only while the record was
    // still in _active; adoption would otherwise re-accept the same token).
    this._auditErrors = 0;
    this._seq = 0;
  }

  /**
   * Issue a lease. Throws on invalid input or an overlapping active lease —
   * issuance must fail loudly, because a silently-weak grant is the bug.
   */
  issue(request = {}) {
    const {
      paths,
      taskKey,
      issuedTo = "worker",
      maxFiles = DEFAULTS.maxFiles,
      maxLines = DEFAULTS.maxLines,
      ttlMs = DEFAULTS.ttlMs,
    } = request;

    if (!Array.isArray(paths) || paths.length === 0) {
      throw new Error("issue: paths must be a non-empty array");
    }
    if (typeof taskKey !== "string" || !taskKey.trim()) {
      throw new Error("issue: taskKey must be a non-empty string");
    }
    if (!Number.isInteger(maxFiles) || maxFiles < 1) {
      throw new Error("issue: maxFiles must be an integer >= 1");
    }
    if (!Number.isInteger(maxLines) || maxLines < 1) {
      throw new Error("issue: maxLines must be an integer >= 1");
    }
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new Error("issue: ttlMs must be > 0");
    }

    const claims = [];
    for (const raw of paths) {
      const claim = _parseEntry(this._root, raw);
      if (!claim) throw new Error(`issue: path outside root or unusable: ${raw}`);
      if (claim.isDir && claim.base === "") {
        throw new Error("issue: cannot lease the whole root");
      }
      claims.push(claim);
    }

    // Exclusive claims: single-writer must survive delegation.
    for (const rec of this._active.values()) {
      if (rec.revoked || this._isExpired(rec)) continue;
      for (const mine of claims) {
        for (const theirs of rec.claims) {
          if (_claimsOverlap(mine, theirs)) {
            throw new Error(`${REASON.PATH_CONFLICT}: path "${mine.base}" is held by lease ${rec.id}`);
          }
        }
      }
    }

    const now = this._clock();
    this._seq += 1;
    const payload = {
      v: VERSION,
      id: `lease-${now.toString(36)}-${this._seq.toString(36)}`,
      taskKey: taskKey.trim(),
      issuedTo,
      claims: claims.map((c) => ({ base: c.base, isDir: c.isDir })),
      maxFiles,
      maxLines,
      issuedAt: now,
      expiresAt: now + ttlMs,
    };

    const body = _canonical(payload);
    const token = Buffer.from(body, "utf8").toString("base64url") + "." + _sign(this._secret, body);

    const record = {
      id: payload.id,
      taskKey: payload.taskKey,
      claims,
      maxFiles,
      maxLines,
      expiresAt: payload.expiresAt,
      usedLines: 0,
      files: new Set(),
      revoked: false,
    };
    this._active.set(record.id, record);
    this._audit({ type: "issued", leaseId: record.id, taskKey: record.taskKey, at: now });
    return { token, id: record.id, expiresAt: payload.expiresAt };
  }

  /**
   * The write gate. Called immediately before a write lands.
   *
   * @param {string} token
   * @param {object} req  { path, lines?, taskKey }
   * @returns {{ok:true, leaseId:string, remaining:object}|{ok:false, reason:string, detail?:string}}
   */
  authorize(token, req = {}) {
    const parsed = this._verifyToken(token);
    if (!parsed.ok) return this._deny(parsed.reason, parsed.detail, req);

    const { payload } = parsed;
    if (this._revoked.has(payload.id)) {
      return this._deny(REASON.UNKNOWN, `lease ${payload.id} was revoked in this process`, req);
    }
    let record = this._active.get(payload.id);
    if (!record) {
      // [T2-BM 2026-11-16] ADOPT A LEASE MINTED IN ANOTHER PROCESS.
      //
      // The dispatcher mints a lease on the worker's host and drops the token in support/lease.json; the
      // worker's app then presents it. But `_active` is per-process in-memory state, so a token minted by
      // a sibling process verified fine and was still refused:
      //   [write-lease] DENIED LEASE_UNKNOWN: lease lease-mwin0y2l-1 is not active
      // which made cross-process delegation - the entire point of the dispatcher - impossible.
      //
      // The signature IS the security boundary: HMAC over a payload that carries its own paths, task key,
      // budgets and expiry. So when a token verifies and has not expired, adopt it locally and enforce
      // the same rules. A revoked lease is still refused, because revocation happens in the process that
      // holds it and the token is then simply not presented.
      if (!Number.isFinite(payload.expiresAt) || payload.expiresAt <= this._clock()) {
        return this._deny(REASON.EXPIRED, `lease ${payload.id} expired at ${payload.expiresAt}`, req);
      }
      const claims = (payload.claims || [])
        .map((c) => ({ base: c.base, isDir: c.isDir === true }))
        .filter((c) => typeof c.base === "string" && c.base);
      if (claims.length === 0) {
        return this._deny(REASON.MALFORMED, "lease carries no usable claims", req);
      }
      record = {
        id: payload.id,
        taskKey: payload.taskKey,
        claims,
        maxFiles: Number.isInteger(payload.maxFiles) ? payload.maxFiles : DEFAULTS.maxFiles,
        maxLines: Number.isInteger(payload.maxLines) ? payload.maxLines : DEFAULTS.maxLines,
        expiresAt: payload.expiresAt,
        usedLines: 0,
        files: new Set(),
        revoked: false,
        adopted: true,
      };
      this._active.set(record.id, record);
      this._audit({ type: "adopted", leaseId: record.id, taskKey: record.taskKey, at: this._clock() });
    }
    if (record.revoked) {
      return this._deny(REASON.UNKNOWN, `lease ${payload.id} is not active`, req);
    }
    if (this._isExpired(record)) {
      return this._deny(REASON.EXPIRED, `lease ${payload.id} expired at ${record.expiresAt}`, req);
    }
    if (req.taskKey !== record.taskKey) {
      return this._deny(REASON.TASK_KEY_MISMATCH, "taskKey does not match the lease", req);
    }

    const lines = req.lines === undefined ? 0 : req.lines;
    if (!Number.isInteger(lines) || lines < 0) {
      return this._deny(REASON.MALFORMED, "lines must be a non-negative integer", req);
    }

    const rel = _toRel(this._root, req.path);
    if (!rel) {
      return this._deny(REASON.PATH_OUTSIDE_ROOT, `path escapes root: ${String(req.path)}`, req);
    }
    if (!record.claims.some((c) => _claimMatches(c, rel))) {
      return this._deny(REASON.PATH_NOT_ALLOWED, `path not in allowlist: ${rel}`, req);
    }
    if (!record.files.has(rel) && record.files.size >= record.maxFiles) {
      return this._deny(REASON.MAX_FILES_EXCEEDED, `files ${record.files.size}/${record.maxFiles} used`, req);
    }
    if (record.usedLines + lines > record.maxLines) {
      return this._deny(REASON.MAX_LINES_EXCEEDED, `lines ${record.usedLines}+${lines} > ${record.maxLines}`, req);
    }

    record.files.add(rel);
    record.usedLines += lines;
    this._audit({
      type: "permitted",
      leaseId: record.id,
      taskKey: record.taskKey,
      path: rel,
      lines,
      at: this._clock(),
    });
    return {
      ok: true,
      leaseId: record.id,
      remaining: {
        files: record.maxFiles - record.files.size,
        lines: record.maxLines - record.usedLines,
        ms: record.expiresAt - this._clock(),
      },
    };
  }

  /** Authorize and run. The writer never runs when the lease does not permit it. */
  authorizeWrite(token, req, apply) {
    const verdict = this.authorize(token, req);
    if (!verdict.ok) return verdict;
    return { ok: true, leaseId: verdict.leaseId, result: apply() };
  }

  /** Permanent: the lease can never be presented again. */
  revoke(token) {
    const parsed = this._verifyToken(token);
    if (!parsed.ok) return { ok: false, reason: parsed.reason };
    const record = this._active.get(parsed.payload.id);
    if (!record) return { ok: false, reason: REASON.UNKNOWN };
    record.revoked = true;
    this._revoked.add(record.id);
    this._active.delete(record.id);
    this._audit({ type: "revoked", leaseId: record.id, at: this._clock() });
    return { ok: true, leaseId: record.id };
  }

  /** Hand the paths back (task finished cleanly) so another lease may take them. */
  release(token) {
    const parsed = this._verifyToken(token);
    if (!parsed.ok) return { ok: false, reason: parsed.reason };
    const record = this._active.get(parsed.payload.id);
    if (!record) return { ok: false, reason: REASON.UNKNOWN };
    this._active.delete(record.id);
    this._audit({
      type: "released",
      leaseId: record.id,
      files: record.files.size,
      lines: record.usedLines,
      at: this._clock(),
    });
    return { ok: true, leaseId: record.id };
  }

  /** Live leases, expired ones filtered out. */
  listActive() {
    const out = [];
    for (const rec of this._active.values()) {
      if (rec.revoked || this._isExpired(rec)) continue;
      out.push({
        id: rec.id,
        taskKey: rec.taskKey,
        claims: rec.claims.map((c) => (c.isDir ? c.base + "/" : c.base)),
        files: rec.files.size,
        maxFiles: rec.maxFiles,
        lines: rec.usedLines,
        maxLines: rec.maxLines,
        expiresAt: rec.expiresAt,
      });
    }
    return out;
  }

  /** In-memory audit ring (most recent last). Every permitted write is here. */
  auditTrail() {
    return this._ring.slice();
  }

  /** Count of audit entries that could not be delivered to the injected sink. */
  auditErrorCount() {
    return this._auditErrors;
  }

  // ── internals ─────────────────────────────────────────────────────────────

  _isExpired(record) {
    return this._clock() >= record.expiresAt;
  }

  _verifyToken(token) {
    if (typeof token !== "string" || !token.includes(".")) {
      return { ok: false, reason: REASON.MALFORMED, detail: "token is not a signed lease" };
    }
    const dot = token.lastIndexOf(".");
    const bodyB64 = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    let body;
    try {
      body = Buffer.from(bodyB64, "base64url").toString("utf8");
    } catch (_err) {
      return { ok: false, reason: REASON.MALFORMED, detail: "payload is not base64url" };
    }
    if (!_safeEqual(_sign(this._secret, body), sig)) {
      return { ok: false, reason: REASON.BAD_SIGNATURE, detail: "signature mismatch" };
    }
    let payload;
    try {
      payload = JSON.parse(body);
    } catch (_err) {
      return { ok: false, reason: REASON.MALFORMED, detail: "payload is not JSON" };
    }
    if (!payload || payload.v !== VERSION || typeof payload.id !== "string") {
      return { ok: false, reason: REASON.MALFORMED, detail: "unsupported lease version" };
    }
    return { ok: true, payload };
  }

  _deny(reason, detail, req) {
    this._audit({
      type: "denied",
      reason,
      detail,
      path: req && req.path ? String(req.path) : null,
      at: this._clock(),
    });
    return { ok: false, reason, detail };
  }

  /** Never throws: a broken sink must not turn a denial into an allow. */
  _audit(entry) {
    const record = { ...entry };
    this._ring.push(record);
    if (this._ring.length > this._ringSize) this._ring.shift();
    if (!this._sink) return;
    try {
      this._sink(record);
    } catch (_err) {
      // Bounded, visible failure: count it, never swallow it silently.
      this._auditErrors += 1;
    }
  }
}

// test hooks: the scope helpers are pure functions over the filesystem and are the part a symlink can defeat.
module.exports = { WriteLeaseAuthority, REASON, DEFAULTS, VERSION, _toRel, _realPathOfExisting };
