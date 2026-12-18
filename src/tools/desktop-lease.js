// [2026-11-21] Desktop single-owner lease.
//
// Problems this solves (Boss audit: "desktop automation only one person can do it"):
//   * YOY can now run several topics in parallel (P3 per-topic registry). Every one of those runs
//     shares ONE physical mouse, ONE keyboard, ONE focused window and ONE screen. Two runs driving
//     the cursor at the same time do not "share" it - they fight, and both fail.
//   * Until now nothing serialised them. DesktopSafetyManager has mouse-fight *detection* and an
//     ESC kill switch, but detection is a symptom alarm, not ownership: run A still moves the
//     cursor while run B is mid-drag.
//   * file/clipboard state (window focus, active document) is also part of the same single owner.
//
// Contract: at most ONE desktop tool call is in flight process-wide. Everyone else waits in FIFO
// order for a bounded time, then receives a clean `desktop_busy` answer instead of corrupting the
// other run. A lease that is never released (crash, hung driver) expires on its own so a stuck run
// can never wedge the fleet forever.
//
// Scope: only PHYSICAL actions take the lease. Plain file IO stays parallel (it is already governed
// per-file by the write lease), so multi-topic work keeps its concurrency where it is safe.

const DEFAULT_WAIT_MS = 45_000; // how long a queued call may wait for the cursor
const DEFAULT_HOLD_MS = 180_000; // hard ceiling on one tool call holding the desktop
const MAX_QUEUE = 32;

const _state = {
  holder: null, // { owner, tool, token, acquiredAt, expiresAt, timer }
  queue: [], // [{ owner, tool, resolve, reject, timer }]
  seq: 0,
  lastDenial: null,
};

function _now() {
  return Date.now();
}

function _settleExpiry() {
  const h = _state.holder;
  if (!h) return;
  if (h.expiresAt > _now()) return;
  // A held lease that outlived its ceiling is treated as a crashed run: free the desktop.
  _releaseHolder("expired", { owner: h.owner, tool: h.tool });
}

function _releaseHolder(reason, meta) {
  const h = _state.holder;
  if (!h) return null;
  if (h.timer) clearTimeout(h.timer);
  _state.holder = null;
  _grantNext();
  return { released: h.token, reason, ...meta };
}

function _grantNext() {
  _settleExpiry();
  if (_state.holder) return;
  const next = _state.queue.shift();
  if (!next) return;
  if (next.timer) clearTimeout(next.timer);
  next.resolve(_take(next.owner, next.tool));
}

function _take(owner, tool) {
  const token = `dl-${++_state.seq}-${_now()}`;
  const h = {
    owner: owner || "unknown",
    tool: tool || "unknown",
    token,
    acquiredAt: _now(),
    expiresAt: _now() + DEFAULT_HOLD_MS,
    timer: null,
  };
  h.timer = setTimeout(() => {
    if (_state.holder && _state.holder.token === token) {
      _releaseHolder("expired", { owner: h.owner, tool: h.tool });
    }
  }, DEFAULT_HOLD_MS);
  if (h.timer.unref) h.timer.unref();
  _state.holder = h;
  return token;
}

/**
 * Take the desktop for this run. Resolves with a token, or with null when the wait timed out.
 * @returns {Promise<string|null>}
 */
function acquire({ owner, tool, waitMs = DEFAULT_WAIT_MS, holdMs } = {}) {
  _settleExpiry();
  if (!_state.holder) {
    const token = _take(owner, tool);
    if (holdMs && Number.isFinite(holdMs)) _state.holder.expiresAt = _now() + holdMs;
    return Promise.resolve(token);
  }
  if (_state.queue.length >= MAX_QUEUE) {
    _state.lastDenial = { reason: "queue_full", owner, tool, at: _now() };
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const waiter = { owner, tool, resolve, timer: null };
    waiter.timer = setTimeout(() => {
      const i = _state.queue.indexOf(waiter);
      if (i >= 0) _state.queue.splice(i, 1);
      _state.lastDenial = { reason: "timeout", owner, tool, at: _now() };
      resolve(null);
    }, waitMs);
    if (waiter.timer.unref) waiter.timer.unref();
    _state.queue.push(waiter);
  });
}

function release(token) {
  const h = _state.holder;
  if (!h || h.token !== token) return false;
  _releaseHolder("released", { owner: h.owner, tool: h.tool });
  return true;
}

/**
 * Run a desktop tool under the single-owner lease.
 * Returns { ok:false, error:'desktop_busy', ... } instead of throwing so the caller can tell the
 * model "another task owns the desktop right now" and let it retry or work on something else.
 */
async function withDesktopLease(opts, fn) {
  const token = await acquire(opts);
  if (!token) {
    return {
      ok: false,
      error: "desktop_busy",
      reason: `desktop is owned by ${_state.holder ? _state.holder.owner : "another task"}`,
      retryAfterMs: 5000,
      message:
        "Another task is using the desktop right now (there is one mouse and one screen). " +
        "Nothing was executed. Retry in a few seconds, or do the non-desktop part first.",
    };
  }
  try {
    return await fn(token);
  } finally {
    release(token);
  }
}

function state() {
  _settleExpiry();
  return {
    busy: Boolean(_state.holder),
    holder: _state.holder
      ? { owner: _state.holder.owner, tool: _state.holder.tool, ageMs: _now() - _state.holder.acquiredAt }
      : null,
    queued: _state.queue.map((q) => ({ owner: q.owner, tool: q.tool })),
    lastDenial: _state.lastDenial,
  };
}

function _resetForTests() {
  if (_state.holder?.timer) clearTimeout(_state.holder.timer);
  for (const q of _state.queue) if (q.timer) clearTimeout(q.timer);
  _state.holder = null;
  _state.queue = [];
  _state.seq = 0;
  _state.lastDenial = null;
}

module.exports = {
  acquire,
  release,
  withDesktopLease,
  state,
  _resetForTests,
  DEFAULT_WAIT_MS,
  DEFAULT_HOLD_MS,
};
