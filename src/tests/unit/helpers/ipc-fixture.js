/**
 * ipc-fixture.js — minimal ipcMain double for handler-registration contracts.
 *
 * Captures every `handle()` registration in an ordered Map so a test can both
 * assert on the registered channel surface AND invoke a channel exactly the way
 * Electron does (`fn(event, ...args)`), with no Electron runtime required.
 *
 * Deliberately dumb: no auto-reply, no permission model, no timers. If a test
 * needs more, it should build its own double rather than grow this one.
 */
function makeIpc() {
  const handlers = new Map();
  const listeners = new Map();

  return {
    handlers,
    listeners,
    handle(channel, fn) {
      if (handlers.has(channel)) {
        throw new Error(`duplicate ipcMain.handle registration: ${channel}`);
      }
      handlers.set(channel, fn);
    },
    removeHandler(channel) {
      handlers.delete(channel);
    },
    on(channel, fn) {
      listeners.set(channel, fn);
    },
    removeAllListeners(channel) {
      listeners.delete(channel);
    },
    channels() {
      return [...handlers.keys()];
    },
  };
}

/**
 * Invoke a registered channel the way Electron does: (event, ...args).
 * Throws a loud error when the channel was never registered — a silently
 * missing handler is exactly the class of bug this fixture exists to catch.
 */
async function call(ipc, channel, ...args) {
  const fn = ipc.handlers.get(channel);
  if (typeof fn !== "function") {
    throw new Error(
      `no handler registered for ${channel} (registered: ${ipc
        .channels()
        .join(", ") || "none"})`
    );
  }
  return fn({ sender: null }, ...args);
}

module.exports = { makeIpc, call };
