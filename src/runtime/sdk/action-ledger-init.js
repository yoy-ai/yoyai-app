// [AME C305 2026-10-25] ActionLedger construction extracted verbatim from agent.js run() setup.
// Factory-return-handle (C302/C303 precedent) - agent.js seam re-binds:
//   const _actionLedger = require("./action-ledger-init").createActionLedger({ dataDir: this.dataDir }).ledger
// _traceSessionId generation moved in here: its only consumer was the constructor call.
"use strict";

const { ActionLedger } = require("./agent-helpers");

function createActionLedger({ dataDir }) {
  // [Wave 4B] Trace persist: JSONL per agentic run under <dataDir>/system/agent-traces/
  // Zero overhead: natural chat (no tools) never creates a file — _persist defers
  // mkdir+first write until the first actual tool call.
  const _traceSessionId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const ledger = dataDir
    ? new ActionLedger({
        traceDir: require("../paths").getPath("agentTraces", dataDir),
        sessionId: _traceSessionId,
      })
    : new ActionLedger(); // Self-verification: tracks tool calls + results (no persist without dataDir)
  return { ledger };
}

module.exports = { createActionLedger };
