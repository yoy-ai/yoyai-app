/**
 * status-vocabulary-terminal-set.test.js — pin the terminal-status set to the ledger writer.
 *
 * WHY (row OPS/status-vocabulary-split-terminal-set): the AME unit vocabulary is SPLIT.
 *   • src/runtime/ame/mission-store.js          owns UNIT_STATUS (6 values)
 *   • src/runtime/ame/working-set-compiler.js   carried a byte-identical literal COPY (drift-ready)
 *   • src/runtime/ame/unit-executor.js          invents a 7th value "failed" that UNIT_STATUS never had
 *   • src/runtime/ame/mission-scheduler.js      holds its own TERMINAL_BLOCK set
 * Nothing tied any of that to the sanctioned coverage-ledger writer (~/YOY/ops/ledger-append.sh), which
 * accepts exactly DONE|FAIL|ENV|BLOCKED. So a unit that ended "parked" — the single most common AME
 * terminal outcome — had no honest token and could only be recorded by lying about it.
 *
 * This test SOURCE-EXTRACTS the shipped set (it never reimplements it) and pins it to the writer's
 * vocabulary, so a future edit to either side fails here instead of silently diverging.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const VOCAB_REL = "src/runtime/ame/status-vocabulary.js";

/** Read a repo file; empty string when absent so a missing owner fails an assertion, not the collection. */
function safeRead(rel) {
  try {
    return fs.readFileSync(path.join(REPO, rel), "utf8");
  } catch {
    return "";
  }
}

/**
 * Extract every string literal inside the Object.freeze({...}) block that follows `marker`.
 * Deliberately textual: the point is to read what SHIPPED, not what the module exports.
 */
function extractFreezeBlock(src, marker) {
  const start = src.indexOf(marker);
  if (start < 0) return [];
  const open = src.indexOf("Object.freeze({", start);
  if (open < 0) return [];
  const close = src.indexOf("});", open);
  if (close < 0) return [];
  const body = src.slice(open, close);
  const out = [];
  const re = /:\s*"([a-z][a-z-]*)"/g;
  let m;
  while ((m = re.exec(body)) !== null) out.push(m[1]);
  return out;
}

/** Extract the status tokens the sanctioned ledger writer accepts, straight from its case pattern. */
function extractLedgerTokens() {
  // Single source of truth since 2026-11-26 [row defect:status-vocabulary-host-pin]:
  // ops/status-vocabulary.sh is VERSIONED IN THE REPO. The pin reads repo state first,
  // so the verdict cannot flip on host-machine file presence — the root cause of the
  // phantom red on the #4679 gate (same sha read 1 failed at 14:23 and 0 failed at
  // 14:24 because a host-only copy of this file appeared in between). The host copy
  // stays as a degraded fallback for runs outside a checkout, and a failed extraction
  // degrades to null ("not measurable") — NEVER [], because an empty array is a false
  // red that looks exactly like vocabulary drift.
  const sources = [
    path.join(REPO, "ops/status-vocabulary.sh"), // primary: versioned with the code it pins
    path.join(os.homedir(), "YOY/ops/status-vocabulary.sh"), // fallback: host ops dir
  ];
  for (const vocabSh of sources) {
    try {
      const vsrc = fs.readFileSync(vocabSh, "utf8");
      const vm = /YOY_TERMINAL_STATUSES="([A-Z ]+)"/.exec(vsrc);
      if (vm) return vm[1].trim().split(/\s+/);
    } catch {
      /* try the next source */
    }
  }
  return null; // vocabulary not present — the pin degrades to "not measurable"
}

const vocabSrc = safeRead(VOCAB_REL);
const terminalSet = extractFreezeBlock(vocabSrc, "const TERMINAL_UNIT_STATUS");
const ledgerTokens = extractLedgerTokens();

let vocab = {};
try {
  // eslint-disable-next-line global-require
  vocab = require(path.join(REPO, VOCAB_REL));
} catch {
  vocab = {};
}

describe("AME status vocabulary — one terminal set, pinned to the ledger writer", () => {
  it("ships a canonical vocabulary module (no split ownership)", () => {
    expect(vocabSrc, `${VOCAB_REL} must exist and own the unit vocabulary`).not.toBe("");
    expect(typeof vocab.isTerminalUnitStatus).toBe("function");
    expect(typeof vocab.toLedgerToken).toBe("function");
  });

  it("source-extracts a non-empty terminal set", () => {
    expect(terminalSet.length).toBeGreaterThan(0);
    // every terminal status must be a real unit status, not an invented one
    const allStatuses = extractFreezeBlock(vocabSrc, "const UNIT_STATUS");
    for (const s of terminalSet) expect(allStatuses).toContain(s);
  });

  it("(1) accepts every source-extracted terminal status", () => {
    for (const s of terminalSet) {
      expect(vocab.isTerminalUnitStatus(s), `terminal status "${s}" must be accepted`).toBe(true);
    }
  });

  it("(2) rejects non-terminal and unknown statuses", () => {
    for (const s of ["pending", "running"]) {
      expect(vocab.isTerminalUnitStatus(s), `non-terminal "${s}" must be rejected`).toBe(false);
    }
    for (const s of ["failed", "success", "ok", "", undefined, null, "PARKED"]) {
      expect(vocab.isTerminalUnitStatus(s), `unknown "${String(s)}" must be rejected`).toBe(false);
    }
  });

  it("(3) the terminal set and the ledger writer vocabulary cannot drift", () => {
    // (a) every terminal status has an explicit ledger decision — null token is a DECISION, silence is drift
    const decisions = vocab.LEDGER_TOKEN_BY_STATUS || {};
    for (const s of terminalSet) {
      expect(Object.keys(decisions), `terminal status "${s}" has no ledger mapping`).toContain(s);
    }
    expect(Object.keys(decisions).sort()).toEqual([...terminalSet].sort());

    // (b) no decision may invent a token the writer refuses
    if (ledgerTokens === null) {
      expect(ledgerTokens, "ops/ledger-append.sh absent — pin not measurable on this host").toBeNull();
    } else {
      for (const [status, decision] of Object.entries(decisions)) {
        const token = decision && decision.token;
        if (token === null) continue;
        expect(ledgerTokens, `token "${token}" for "${status}" is not accepted by the ledger writer`).toContain(token);
      }
    }

    // (c) toLedgerToken() must agree with the declared map, and refuse non-terminal input
    for (const s of terminalSet) {
      expect(vocab.toLedgerToken(s)).toBe(decisions[s].token);
    }
    expect(vocab.toLedgerToken("pending")).toBe(null);
    expect(vocab.toLedgerToken("running")).toBe(null);
  });

  it("no module keeps a private copy of the unit vocabulary", () => {
    const compiler = safeRead("src/runtime/ame/working-set-compiler.js");
    expect(compiler).not.toBe("");
    // a literal re-declaration of the 6 status strings is the drift vector this row exists for
    expect(
      /const\s+UNIT_STATUS\s*=\s*Object\.freeze\(\{/.test(compiler),
      "working-set-compiler.js must require the canonical UNIT_STATUS, not re-declare it",
    ).toBe(false);

    // the scheduler's terminal set must derive from named statuses, never from bare string literals
    const scheduler = safeRead("src/runtime/ame/mission-scheduler.js");
    const block = /const\s+TERMINAL_BLOCK\s*=\s*new Set\(\[([^\]]*)\]\)/.exec(scheduler);
    if (block) {
      expect(block[1]).not.toMatch(/"[a-z]+"/);
      expect(block[1]).toMatch(/UNIT_STATUS\./);
    }
  });
});
