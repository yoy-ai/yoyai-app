"use strict";
/**
 * Aho-Corasick multi-pattern substring matcher — T2-Q (2026-11-15).
 *
 * Replaces the grep() scoring fallback's per-entry loop
 *   terms.filter((t) => fullText.includes(t))          // O(terms × textLen)
 * with one automaton build per query plus one linear scan per entry
 *   scan(fullText) -> Set                               // O(textLen + matches)
 *
 * EQUIVALENCE CONTRACT (the reason this is a drop-in for includes()):
 *   scan(text).has(t)  ⟺  text.includes(t)
 *
 * Why it holds — the standard Aho-Corasick invariant: after consuming
 * text[0..i], `node` is the LONGEST suffix of text[0..i] that is a proper
 * prefix of some pattern (or the root when none exists); the fail-walk in
 * scan() maintains exactly that invariant, and `node.out` holds every pattern
 * that is a suffix of text[0..i]. A pattern t is a suffix of some text[0..i]
 * ⟺ t occurs in text ⟺ text.includes(t). The fail-walk always terminates at
 * the root (root.fail is null and never followed; root.next miss falls back to
 * root), so scan is guaranteed linear.
 *
 * Matching is UTF-16 CODE-UNIT based — the exact granularity of
 * String.prototype.includes — so surrogate pairs and lone surrogates behave
 * identically to the old loop. All inputs must already be lowercase when case
 * -insensitivity is wanted (grep() lowercases both sides before calling).
 */
class AhoCorasick {
  /** @param {string[]} terms non-empty lowercase patterns (falsy entries skipped) */
  constructor(terms) {
    const root = { next: new Map(), fail: null, out: null };
    this._root = root;
    for (const term of terms) {
      if (!term) continue;
      let node = root;
      for (let i = 0; i < term.length; i++) {
        const ch = term[i];
        let child = node.next.get(ch);
        if (!child) {
          child = { next: new Map(), fail: null, out: null };
          node.next.set(ch, child);
        }
        node = child;
      }
      (node.out || (node.out = [])).push(term);
    }
    // BFS wiring of fail links + output folding. Children enqueue before their
    // own children, so child.fail's out list is always folded first — the
    // concat below sees a complete suffix chain.
    const queue = [];
    for (const child of root.next.values()) {
      child.fail = root;
      queue.push(child);
    }
    for (let qi = 0; qi < queue.length; qi++) {
      const node = queue[qi];
      for (const [ch, child] of node.next) {
        queue.push(child);
        let f = node.fail;
        while (f !== null && !f.next.has(ch)) f = f.fail;
        child.fail = f ? f.next.get(ch) : root;
        child.out = child.out ? child.out.concat(child.fail.out || []) : child.fail.out;
      }
    }
  }

  /** @returns {Set<string>} every term t with text.includes(t) — nothing more, nothing less */
  scan(text) {
    const hits = new Set();
    const root = this._root;
    let node = root;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      while (node !== root && !node.next.has(ch)) node = node.fail;
      const next = node.next.get(ch);
      node = next || root;
      if (node.out) for (const t of node.out) hits.add(t);
    }
    return hits;
  }
}

module.exports = { AhoCorasick };
