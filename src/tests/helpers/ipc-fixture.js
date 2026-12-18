"use strict";

/**
 * ipc-fixture — single owner for the in-memory ipcMain double used by
 * *-ipc-smoke tests (house pattern: p3-ipc-zero-coverage-call-smoke).
 *
 * Why this exists: makeIpc() (a fresh in-memory ipcMain that records
 * handle()/on() registrations in order) and call() (invoke a registered
 * handler with a fake event) were hand-copied into 20+ files under
 * src/tests/unit and had already drifted: one copy wrapped
 * (ipc.handles || []), the others indexed bare; error strings differed
 * (template literal vs string concat); one file grew a private regOrder
 * variant of handle(). A fix to one copy never reached the others — the
 * dup_name signal debt-scan.py reports on every copying file.
 *
 * Owners exported: makeIpc / call. The recording shape
 * ({ handles: [{ ch, fn }], ons: [{ ch, fn }] }) is deliberately stable —
 * tests assert on it directly.
 */

/** Fresh in-memory ipcMain that records handle()/on() calls in order. */
function makeIpc() {
  const handles = [];
  const ons = [];
  return {
    handles,
    ons,
    handle: (ch, fn) => handles.push({ ch, fn }),
    on: (ch, fn) => ons.push({ ch, fn }),
  };
}

/** Call a registered handler with a fake event; any extra args are spread
 *  as the payload (0, 1 or N — matches every ipc-smoke call shape). */
async function call(ipc, ch, ...args) {
  const h = (ipc.handles || []).find((x) => x.ch === ch);
  if (!h) throw new Error(`channel not registered: ${ch}`);
  return h.fn({ sender: {} }, ...args);
}

/**
 * Fresh in-memory ipcMain double that ALSO exposes a direct channel->fn map
 * and registration-order arrays (handled / listened). Second recorded shape:
 * byte-identical hand copies lived in kb / integration-mcp / sc-handlers
 * *-ipc-smoke tests (L115 dup_name census, md5 65992d x3, 2026-11-20) —
 * folded here verbatim as the single owner. Tests assert on all four fields.
 */
function makeIpcDouble() {
  const handled = [];
  const listened = [];
  const handlers = Object.create(null);
  const ipcMain = {
    handle(channel, fn) {
      handled.push(channel);
      handlers[channel] = fn;
    },
    on(channel, fn) {
      listened.push(channel);
      handlers[channel] = fn;
    },
  };
  return { ipcMain, handled, listened, handlers };
}

/**
 * Map-based ipcMain double that records registration order and on() calls.
 * Third recorded shape: byte-identical hand copies lived in backup/qa
 * *-ipc-smoke tests (L115 dup_name census, md5 32c9366c x2, 2026-11-20) —
 * folded here verbatim as the single owner. Tests assert on handlers/order/
 * onCalls and rely on the duplicate-handler guard + removeHandler().
 */
function makeIpcMapOn() {
  const handlers = new Map();
  const order = [];
  const onCalls = [];
  return {
    handlers,
    order,
    onCalls,
    handle(channel, fn) {
      if (handlers.has(channel)) throw new Error("duplicate handler: " + channel);
      handlers.set(channel, fn);
      order.push(channel);
    },
    on(channel, fn) {
      onCalls.push({ channel, fn });
    },
    removeHandler(channel) {
      handlers.delete(channel);
    },
  };
}

/**
 * Handle-only Map-based ipcMain double with registration order (no on()).
 * Fourth recorded shape: byte-identical hand copies lived in
 * channel-connect/memory-session *-ipc-smoke tests (L115 dup_name census,
 * md5 c11efead x2, 2026-11-20) — folded here verbatim as the single owner.
 */
function makeIpcMap() {
  const handlers = new Map();
  const order = [];
  return {
    handlers,
    order,
    handle(channel, fn) {
      if (handlers.has(channel)) throw new Error(`duplicate handler: ${channel}`);
      handlers.set(channel, fn);
      order.push(channel);
    },
    removeHandler(channel) {
      handlers.delete(channel);
    },
  };
}

module.exports = { makeIpc, call, makeIpcDouble, makeIpcMapOn, makeIpcMap };
