"use strict";
/* eslint-disable security/detect-unsafe-regex --
 * TREE_LINE parses one line at a time from an accessibility tree the caller already truncated; there is no nested
quantifier over user text, only an optional quoted name.
 */
/**
 * Desktop element grounding — the `d`-refs half of the shared UI contract.
 *
 * Built against the REAL tool output, measured 2026-11-18 from a live agent:
 *
 *   {"success":true,"elements":6,"tree":"@e0 AXApplication \"loginwindow\"\n  @e1 AXApplication ...",
 *    "message":"Got 6 UI elements from frontmost app..."}
 *
 * So the accessibility layer already emits a text tree with native refs (`@eN`), a role and a label, and `a11y_click`
 * already accepts a ref. The only thing missing for orchestration was a SHARED namespace across browser and desktop, so
 * `d12` and `b3` can appear in one list without the model holding two vocabularies.
 *
 * This module therefore parses that tree into `d`-refs and resolves them back to the native `@eN` — it does not create a
 * second bridge, and it adds no new execution path.
 *
 * Staleness is explicit: the desktop mutates constantly, so each observation is a generation and a ref from an older
 * generation is refused rather than clicked at whatever now occupies that position.
 */

let _generation = 0;
let _nextId = 1;
const _byId = new Map(); // d-id -> { native, role, name, generation }

// Roles worth acting on. Kept as a regex on the AX role text the tree carries (AXButton, AXTextField, …).
const INTERACTIVE = /AXButton|AXTextField|AXTextArea|AXSearchField|AXLink|AXCheckBox|AXRadioButton|AXPopUpButton|AXMenuItem|AXTabGroup|AXSlider|AXComboBox|AXMenuButton|AXPopover/i;
const MAX_ELEMENTS = 120;
// `[^"]*` instead of `(.*)`: the greedy group inside an optional quoted part was ambiguous with the trailing
// `\s*$`, which is the shape security/detect-unsafe-regex flags. It parses the same tree lines.
const TREE_LINE = /^(\s*)(@e\d+)\s+(\S+)(?:\s+"([^"]*)")?$/;

/**
 * Parse the `tree` string from a11y_snapshot into nodes.
 * A line that does not match the known shape is skipped rather than guessed at — the tree is 4-space-indented text and a
 * mangled parse would point the model at the wrong element.
 */
function parseSnapshotTree(tree) {
  const nodes = [];
  for (const line of String(tree || "").split("\n")) {
    if (!line.trim()) continue;
    const m = TREE_LINE.exec(line);
    if (!m) continue;
    nodes.push({
      depth: Math.floor(m[1].replace(/\t/g, "    ").length / 2),
      native: m[2],
      role: m[3],
      name: (m[4] || "").trim(),
    });
  }
  return nodes;
}

/**
 * Turn one a11y_snapshot result into `d`-refs.
 * @param {object|string} raw the tool result (object with `.tree`, or the tree string itself)
 * @param {{interactiveOnly?:boolean, limit?:number, app?:string}} [opts]
 */
function observeFromSnapshot(raw, opts = {}) {
  const tree = typeof raw === "string" ? raw : raw && raw.tree;
  if (!tree) {
    const why = raw && raw.success === false ? raw.error || "snapshot failed" : "snapshot carried no tree";
    return { ok: false, error: why };
  }
  const limit = Number.isFinite(opts.limit) ? opts.limit : MAX_ELEMENTS;
  const nodes = parseSnapshotTree(tree);

  _generation += 1;
  const elements = [];
  for (const node of nodes) {
    if (elements.length >= limit) break;
    if (opts.interactiveOnly !== false && !INTERACTIVE.test(node.role)) continue;
    const id = _nextId++;
    _byId.set(id, { native: node.native, role: node.role, name: node.name, generation: _generation });
    elements.push({ id, role: node.role.replace(/^AX/, ""), name: node.name || node.native, native: node.native });
  }

  if (!elements.length) {
    return {
      ok: false,
      // The measured failure mode: the frontmost "app" was `loginwindow` (the machine was locked), and the tree was the
      // same application nested six times. That is not "nothing to click" — it is "look at the wrong screen".
      error:
        nodes.length && /loginwindow|screensaver/i.test(tree)
          ? "the frontmost app is loginwindow — the machine is locked or at the login screen; unlock it before driving the desktop"
          : "no interactive elements in the current accessibility tree",
    };
  }

  return { ok: true, generation: _generation, elements, count: elements.length };
}

/** @returns {{ok:boolean, native?:string, error?:string}} */
function resolveRef(id) {
  const entry = _byId.get(Number(id));
  if (!entry) return { ok: false, error: `d${id} is not a known desktop ref — observe first` };
  if (entry.generation !== _generation) {
    return { ok: false, error: `d${id} is stale: the desktop changed after the observation — observe again` };
  }
  return { ok: true, native: entry.native, name: entry.name };
}

/** A click mutates the desktop, so every existing ref becomes stale by definition. */
function invalidate() {
  _generation += 1;
}

function _reset() {
  _generation = 0;
  _nextId = 1;
  _byId.clear();
}

module.exports = {
  parseSnapshotTree,
  observeFromSnapshot,
  resolveRef,
  invalidate,
  INTERACTIVE,
  MAX_ELEMENTS,
  _reset,
};
