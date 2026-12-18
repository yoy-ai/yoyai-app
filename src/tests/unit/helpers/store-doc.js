/**
 * store-doc.js — single owner for the store-backed makeDoc() fake document.
 *
 * [hugo debt-1641 2026-11-20] Lifted VERBATIM from w148-email-link.test.js
 * (source of truth). The makeDoc body was byte-identical x3 (w148-email-link /
 * w126-signin-methods / w1110-account-email-link-degraded-trail, md5 census
 * 16:41 beat on 7ac7452fd) — dup_name debt. The body's `makeEl` free variable
 * is per-file local (siblings' makeEl bodies differ), so the owner takes it as
 * an argument: `const makeDoc = storeDoc(makeEl);` keeps call sites
 * byte-identical. Contract: plain-object store seeded from `seed`,
 * getElementById reads store[id], createElement delegates to the injected
 * makeEl. (NOT the fake-doc.js family — that one is Map-registry based.)
 */
function storeDoc(makeEl) {
  return function makeDoc(seed = {}) {
    const store = Object.assign({}, seed);
    return {
      store,
      getElementById(id) {
        return store[id] || null;
      },
      createElement(tag) {
        return makeEl(tag);
      },
    };
  };
}

module.exports = { storeDoc };
