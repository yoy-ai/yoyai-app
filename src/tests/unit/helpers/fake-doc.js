/**
 * fake-doc.js — shared minimal fake-DOM builder for renderer-UI unit tests.
 *
 * [hugo debt-c5 2026-11-13] Lifted VERBATIM from w91-entitlement-nudge.test.js
 * (source of truth). The same fakeDoc() body was copy-pasted (with drift) across
 * 7 test files — dup_name debt. Sibling copies (w90 / w127 / w140 / w351b /
 * w1110-notice-centre / r216) migrate one file per debt tick: delete the inline
 * copy and require this instead. Contract: Map-backed byId registry,
 * appendChild/removeChild parent+registry bookkeeping, id via defineProperty so
 * re-assigning an id re-registers the element.
 */

function fakeDoc() {
  const byId = new Map();

  function register(el) {
    if (el.id) byId.set(el.id, el);
  }

  function makeEl(tag) {
    let _id = "";
    const el = {
      tagName: String(tag).toUpperCase(),
      className: "",
      textContent: "",
      title: "",
      attrs: {},
      children: [],
      parentNode: null,
      onclick: null,
      setAttribute(k, v) {
        el.attrs[k] = String(v);
      },
      getAttribute(k) {
        return el.attrs[k];
      },
      appendChild(child) {
        child.parentNode = el;
        el.children.push(child);
        register(child);
        return child;
      },
      removeChild(child) {
        const i = el.children.indexOf(child);
        if (i >= 0) el.children.splice(i, 1);
        child.parentNode = null;
        if (child.id) byId.delete(child.id);
        return child;
      },
    };
    Object.defineProperty(el, "id", {
      get() {
        return _id;
      },
      set(v) {
        _id = String(v);
        byId.set(_id, el);
      },
    });
    Object.defineProperty(el, "firstChild", {
      get() {
        return el.children.length ? el.children[0] : null;
      },
    });
    return el;
  }

  const body = makeEl("body");
  return {
    body,
    _byId: byId,
    getElementById: (id) => byId.get(id) || null,
    createElement: makeEl,
  };
}

module.exports = { fakeDoc };
