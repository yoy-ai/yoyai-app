// setup-localstorage-shim.js
// [2026-12-13 W2] Measured with a probe: the vitest jsdom environment under
// vitest 4.1.5 + jsdom 29.1.1 + Node 25 installs `localStorage` as a
// method-less object — getItem / setItem / clear are all undefined, and the
// object's prototype is the plain Object prototype. The same is true with an
// explicit `@vitest-environment-options {"url":"http://localhost:3000"}`, so it
// is not an opaque-origin issue.
//
// Two behaviour contracts fail on that substrate before they can assert
// anything about the product:
//   src/tests/unit/a1-lang-modal-reopens-rootcause.test.js
//   src/tests/unit/a6-restart-during-onboarding.test.js
//
// This shim is INERT whenever the environment's Storage already works: it only
// defines a Storage-shaped localStorage when the one present has no methods.
// It restores a real in-memory Storage so those contracts measure the wizard,
// not the runner. No product code is touched and no assertion is weakened.

function storageIsWorking(candidate) {
  if (!candidate || typeof candidate !== "object") return false;
  return (
    typeof candidate.getItem === "function" &&
    typeof candidate.setItem === "function" &&
    typeof candidate.removeItem === "function" &&
    typeof candidate.clear === "function"
  );
}

function makeStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key(index) {
      const keys = Array.from(map.keys());
      return index >= 0 && index < keys.length ? keys[index] : null;
    },
    getItem(key) {
      const k = String(key);
      return map.has(k) ? map.get(k) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(String(key));
    },
    clear() {
      map.clear();
    },
  };
}

function collectTargets() {
  const targets = [];
  try {
    if (typeof globalThis !== "undefined") targets.push(globalThis);
  } catch {}
  try {
    if (typeof globalThis !== "undefined" && globalThis.window) targets.push(globalThis.window);
  } catch {}
  return targets;
}

(function installLocalStorageShim() {
  const targets = collectTargets();
  if (targets.length === 0) return;

  const broken = targets.some((t) => {
    let candidate;
    try {
      candidate = t.localStorage;
    } catch {
      candidate = undefined;
    }
    return !storageIsWorking(candidate);
  });
  if (!broken) return;

  const storage = makeStorage();
  for (const target of targets) {
    try {
      Object.defineProperty(target, "localStorage", {
        value: storage,
        writable: true,
        configurable: true,
        enumerable: true,
      });
    } catch {
      try {
        target.localStorage = storage;
      } catch {}
    }
  }
})();
