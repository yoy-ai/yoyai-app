"use strict";

/**
 * dom-double — single owner for the minimal document double used by panel tests.
 *
 * Why this exists: the same ~55-line `makeDoc()` was hand-copied into 13 files
 * under src/tests/unit and had already drifted into 9 distinct variants. Each
 * copy re-derived the same three rules by hand:
 *
 *   1. `id` / `textContent` must be accessors, because the panels write
 *      `el.textContent = ...` and read it back through the same property; a
 *      plain field silently loses the null -> "" normalisation.
 *   2. Registering a node in the byId map is a SIDE EFFECT of setting its id
 *      (setAttribute("id") too), because renderers assign ids after creating
 *      the element, not at construction.
 *   3. `getElementById` must return null, never undefined, for a missing node —
 *      the panels branch on `if (!node)` and on `node === null`.
 *
 * A drifted copy of any of those rules makes a test pass for the wrong reason,
 * which is worse than no test. The rules therefore live here and nowhere else.
 *
 * Scope note: this double models only what the panels actually touch. It is not
 * a DOM implementation; do not grow it speculatively.
 */

function makeDoc() {
  const byId = new Map();

  function makeEl(tag) {
    const el = {
      tagName: String(tag).toUpperCase(),
      className: "",
      style: {},
      attrs: {},
      children: [],
      parentNode: null,
      onclick: null,
      _id: "",
      _text: "",
    };
    Object.defineProperty(el, "id", {
      get: () => el._id,
      set: (v) => {
        el._id = String(v);
        if (el._id) byId.set(el._id, el);
      },
      configurable: true,
    });
    Object.defineProperty(el, "textContent", {
      get: () => el._text,
      set: (v) => {
        el._text = v == null ? "" : String(v);
      },
      configurable: true,
    });
    el.setAttribute = (k, v) => {
      el.attrs[k] = String(v);
      if (k === "id") el.id = v;
    };
    el.getAttribute = (k) => (k in el.attrs ? el.attrs[k] : null);
    el.appendChild = (child) => {
      el.children.push(child);
      child.parentNode = el;
      if (child.id) byId.set(child.id, child);
      return child;
    };
    el.removeChild = (child) => {
      const i = el.children.indexOf(child);
      if (i >= 0) el.children.splice(i, 1);
      child.parentNode = null;
      return child;
    };
    return el;
  }

  const body = makeEl("body");
  return {
    body,
    readyState: "complete",
    createElement: (t) => makeEl(t),
    getElementById: (id) => byId.get(id) || null,
    addEventListener: () => {},
  };
}

module.exports = { makeDoc };
