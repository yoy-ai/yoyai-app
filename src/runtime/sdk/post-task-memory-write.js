// post-task-memory-write.js — [AME Cycle 323] extracted verbatim from agent.js
// Post-task memory write (fire-and-forget): for complex tasks with actual tool
// use, auto-write to daily memory file (autoConsolidate) + capture durable
// research conclusions (recordOutcome). Gate + setImmediate body verbatim.
// Zero-this module per C302/C303 precedent — seam passes {text, fullText,
// toolsUsed, plan}; returns nothing (pure non-blocking side-effect).

const logger = require("../logger");
const { autoConsolidate, recordOutcome } = require("./specialists/memory-keeper");

function firePostTaskMemoryWrite({ text, fullText, toolsUsed, plan }) {
  // For complex tasks with actual tool use: auto-write to daily memory file
  // and extract any lessons worth keeping in KNOWLEDGE.md.
  // Non-blocking — doesn't delay the response to the user.
  if (plan?.complexity === "complex" && toolsUsed.length > 0 && fullText.trim().length > 50) {
    setImmediate(() => {
      autoConsolidate(text, fullText, toolsUsed).catch((e) =>
        logger.debug("[SDK:Agent] autoConsolidate error:", e.message),
      );
      // P1: Outcome Learning — capture durable research conclusions too
      recordOutcome(text, fullText, toolsUsed).catch((e) =>
        logger.debug("[SDK:Agent] recordOutcome error:", e.message),
      );
    });
  }
}

module.exports = { firePostTaskMemoryWrite };
