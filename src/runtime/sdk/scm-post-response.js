// [AME Cycle 307] Extracted VERBATIM from agent.js Phase 4b SCM post-response.
// Fire-and-forget Quality Guardian + mission tracker check.
// Returns { formatNote } so the caller keeps ownership of the fullText mutation
// (the original code did `fullText += note` inside this closure).
async function fireScmPostResponse({ scm, ledger, effectiveSystemPrompt, fullText, logger }) {
  let formatNote = null;
  // Update mission tracker with AI response
  if (scm.missionTracker) {
    await scm.missionTracker.processMessage(fullText, { role: "assistant" });
  }
  // Quality Guardian — log warnings only (never blocks response)
  // Uses effectiveSystemPrompt (actual instructions sent to LLM) instead of dead scmEnrichment
  if (scm.qualityGuardian) {
    const qCheck = await scm.qualityGuardian.check({
      response: fullText,
      instructions: effectiveSystemPrompt || "",
      missionTitle: "",
    });
    if (qCheck.warnings && qCheck.warnings.length > 0) {
      logger.debug(`[SCM:Guardian] ${qCheck.warnings.length} warning(s): ${qCheck.warnings.join("; ")}`);
    }
  }
  // Self-Verification Layer 3: Structured ledger analytics (no response text scanning)
  if (scm.qualityGuardian) {
    const ledgerSummary = ledger.getDeliveryCheck();
    if (ledgerSummary && ledgerSummary.items.length > 0) {
      const outCheck = scm.qualityGuardian.checkOutput(fullText, ledgerSummary);
      if (outCheck.warnings.length > 0) {
        console.warn(
          `[SCM:Guardian:Output] \u26a0\ufe0f ${outCheck.warnings.length} ledger warning(s): ${outCheck.warnings.join("; ")}`,
        );
      } else {
        logger.debug(`[SCM:Guardian:Output] \u2705 All ${outCheck.totalFiles} file tool(s) verified in ledger`);
      }
    }

    // \u2500\u2500 Format Compliance Check \u2500\u2500 detects when LLM should have created a file but didn't
    if (scm.qualityGuardian?.checkFormatCompliance) {
      const fmtCheck = scm.qualityGuardian.checkFormatCompliance(fullText, ledgerSummary);
      if (fmtCheck.shouldHaveCreatedFile) {
        console.warn(`[SCM:Guardian:Format] Missing ${fmtCheck.missingType}: ${fmtCheck.hint}`);
        // Original appended to fullText here; now returned to the caller.
        // Statement only — never a question: a "Let me know…" footer contradicts
        // "NEVER ask mid-task" and makes a finished reply look unfinished.
        formatNote = `\n\n*Note: deliverable-type content detected (${fmtCheck.missingType}) — kept in chat.*`;
      }
    }
  }
  return { formatNote };
}

module.exports = { fireScmPostResponse };
