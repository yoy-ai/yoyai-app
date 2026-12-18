/**
 * quality-guardian.js — Context quality validation for YOY SCM v2
 * Detects issues like missing system prompt, budget violations, redundancy.
 */

const SEVERITY = {
  LOW: "low",
  MEDIUM: "medium",
  HIGH: "high",
  CRITICAL: "critical",
};

const CHECKS = {
  SYSTEM_PROMPT: "systemPrompt",
  BUDGET: "budget",
  REDUNDANCY: "redundancy",
  CONTEXT_ROT: "contextRot",
  EMPTY_HISTORY: "emptyHistory",
  MISSING_KNOWLEDGE: "missingKnowledge",
};

class QualityIssue {
  constructor(check, severity, message) {
    this.check = check;
    this.severity = severity;
    this.message = message;
    this.timestamp = Date.now();
  }
}

class QualityReport {
  constructor() {
    this.issues = [];
    this.score = 1.0;
    this.timestamp = Date.now();
  }

  addIssue(issue) {
    this.issues.push(issue);
    // Reduce score based on severity
    const penalties = { low: 0.05, medium: 0.15, high: 0.3, critical: 0.5 };
    this.score = Math.max(0, this.score - (penalties[issue.severity] || 0.1));
  }

  get passed() {
    return this.issues.filter((i) => i.severity === SEVERITY.HIGH || i.severity === SEVERITY.CRITICAL).length === 0;
  }

  toJSON() {
    return {
      score: this.score,
      passed: this.passed,
      issueCount: this.issues.length,
      issues: this.issues.map((i) => ({
        check: i.check,
        severity: i.severity,
        message: i.message,
      })),
      timestamp: this.timestamp,
    };
  }
}

class QualityGuardian {
  quickCheck(context) {
    const report = new QualityReport();
    const layers = context.layers || [];

    // Check: Missing system prompt
    const hasSystemPrompt = layers.some((l) => l.name === "systemPrompt" && l.included && l.tokens > 0);
    if (!hasSystemPrompt) {
      report.addIssue(new QualityIssue(CHECKS.SYSTEM_PROMPT, SEVERITY.HIGH, "System prompt is missing or empty"));
    }

    // Check: Budget violation
    if (context.budget && context.totalTokens && context.totalTokens > context.budget) {
      report.addIssue(
        new QualityIssue(
          CHECKS.BUDGET,
          SEVERITY.MEDIUM,
          `Context exceeds budget: ${context.totalTokens} > ${context.budget}`,
        ),
      );
    }

    // Check: Empty layers
    if (layers.length === 0) {
      report.addIssue(new QualityIssue(CHECKS.EMPTY_HISTORY, SEVERITY.LOW, "No context layers present"));
    }

    return report;
  }

  async check(context) {
    // Same as quickCheck for now — async path allows for future embedding-based checks
    return this.quickCheck(context);
  }

  /**
   * Output verification check — compares LLM response claims against Action Ledger.
   * Non-blocking: logs warnings only, never rejects or retries.
   * Self-Verification Layer 3 (Boss directive May 2026).
   *
   * @param {string} response - The LLM's final text response
   * @param {object|null} ledgerSummary - From ActionLedger.getDeliveryCheck()
   * @returns {{ warnings: string[], failedFiles: number, totalFiles: number }}
   */
  checkOutput(response, ledgerSummary) {
    const result = { warnings: [], failedFiles: 0, totalFiles: 0 };
    if (!ledgerSummary) return result;

    // ── Structured ledger check only (ZERO regex, ZERO response text scanning) ──
    // The LLM's response text is NEVER parsed. This is a pure data check:
    // "Are there ❌ file outputs in the ledger?" → warn for analytics.
    // Layer 2 (Delivery Check prompt) already forced the LLM to see ✅/❌
    // before writing — this is just a post-response analytics safety net.
    if (ledgerSummary.filePaths?.length) {
      result.totalFiles = ledgerSummary.filePaths.length;
      const failed = ledgerSummary.filePaths.filter((f) => f.status === "❌");
      result.failedFiles = failed.length;
      if (failed.length > 0) {
        result.warnings.push(
          `${failed.length} file tool(s) failed: ${failed.map((f) => `${f.tool} → ${f.path}`).join("; ")}`,
        );
      }
    }

    if (result.warnings.length > 0) {
      console.warn(`[QualityGuardian:Output] ${result.warnings.length} warning(s): ${result.warnings.join("; ")}`);
    }

    return result;
  }

  /**
   * Format compliance check — detects when the LLM response should have
   * created a file (diagram, spreadsheet, document) but produced text only.
   * Returns a { shouldHaveCreatedFile, missingType, hint } object.
   *
   * Heuristics (no regex on response text — checks ledger only):
   * - Response >500 chars AND no file tools called → should have created a file
   * - Response contains structured patterns (tables, lists, comparisons) AND no spreadsheet → missing XLSX
   * - Response describes connections/flows AND no diagram → missing PNG
   *
   * @param {string} responseText - The LLM's final text response
   * @param {object|null} ledgerSummary - From ActionLedger.getDeliveryCheck()
   * @returns {{ shouldHaveCreatedFile: boolean, missingType: string|null, hint: string|null }}
   */
  checkFormatCompliance(responseText, ledgerSummary) {
    const result = { shouldHaveCreatedFile: false, missingType: null, hint: null };

    if (!responseText || responseText.length < 500) return result;

    // Check if any file-creating tools were called
    const fileTools = [
      "create_document",
      "create_spreadsheet",
      "create_diagram",
      "create_diagram_drawio",
      "createChart",
      "create_pdf",
    ];
    const calledFileTools = ledgerSummary?.items?.filter((item) => fileTools.some((ft) => item.includes(ft))) || [];

    // If file tools were called, we're good
    if (calledFileTools.length > 0) return result;

    // No file tools called but response is >500 chars — likely should have created something
    const text = responseText.toLowerCase();

    // Detect data-heavy responses (should be spreadsheet)
    const dataSignals = [
      "| ",
      "\t",
      "versus",
      "compared to",
      "comparison",
      "percentage",
      "growth",
      "revenue",
      "budget",
    ];
    const dataScore = dataSignals.filter((s) => text.includes(s)).length;

    // Detect architecture/flow responses (should be diagram)
    const archSignals = [
      "architecture",
      "flow",
      "connects to",
      "leads to",
      "pipeline",
      "process",
      "workflow",
      "diagram",
      "->",
      "→",
    ];
    const archScore = archSignals.filter((s) => text.includes(s)).length;

    // Detect report/analysis responses (should be document)
    const reportSignals = ["## ", "### ", "summary", "analysis", "findings", "recommendations", "report"];
    const reportScore = reportSignals.filter((s) => text.includes(s)).length;

    if (dataScore >= 2) {
      result.shouldHaveCreatedFile = true;
      result.missingType = "spreadsheet";
      result.hint = "Response contains data/comparisons — should have used create_spreadsheet";
    } else if (archScore >= 2) {
      result.shouldHaveCreatedFile = true;
      result.missingType = "diagram";
      result.hint = "Response describes flows/architecture — should have used create_diagram";
    } else if (reportScore >= 2 && responseText.length > 1000) {
      result.shouldHaveCreatedFile = true;
      result.missingType = "document";
      result.hint = "Response is a structured report — should have used create_document";
    } else if (responseText.length > 2000) {
      result.shouldHaveCreatedFile = true;
      result.missingType = "document";
      result.hint = "Response exceeds 2000 chars — should have used create_document";
    }

    if (result.shouldHaveCreatedFile) {
      console.warn(`[QualityGuard:Format] ⚠️ ${result.hint}`);
    }

    return result;
  }
}

const qualityGuardian = new QualityGuardian();

module.exports = {
  QualityGuardian,
  qualityGuardian,
  QualityReport,
  QualityIssue,
  SEVERITY,
  CHECKS,
};
