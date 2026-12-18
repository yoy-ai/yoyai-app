/**
 * multi-angle-verifier.js
 * Multi-Angle Verification Engine — YOY's systematic quality verification system.
 *
 * Scales with Think Depth:
 *   Depth 0 (Standard): NO verification (fast)
 *   Depth 1 (Think):    2 angles — Completeness + Correctness
 *   Depth 2 (Deep):     4 angles — + Edge Cases + Pipeline Trace
 *   Depth 3 (Ultra):    6 angles — + Adversarial Review + Failure Injection
 *
 * Works for ANY task type: coding, research, documents, solutions, creative.
 */

const ANGLES = {
  // ── Always-on (Depth 1+) ──────────────────────────────
  completeness: {
    name: "Completeness",
    description: "Did you address EVERY part of the request?",
    prompt:
      "Review the response for completeness. List every part of the original request and check if each was fully addressed. Flag any missing items.",
    appliesTo: ["coding", "research", "documents", "solutions", "creative", "general"],
  },
  correctness: {
    name: "Correctness",
    description: "Are all facts, numbers, code logic, and claims accurate?",
    prompt:
      "Verify every fact, number, code reference, and claim in the response. Mark each as VERIFIED or UNVERIFIED. Flag any potential hallucinations.",
    appliesTo: ["coding", "research", "documents", "solutions", "creative", "general"],
  },

  // ── Deep (Depth 2+) ───────────────────────────────────
  edge_cases: {
    name: "Edge Cases",
    description: "What happens with empty input? null values? extreme sizes?",
    prompt:
      "Identify edge cases that could break this solution. Consider: empty/null inputs, extreme values, concurrent access, Unicode/special chars, error states.",
    appliesTo: ["coding", "solutions", "general", "research", "documents", "creative"],
  },
  pipeline_trace: {
    name: "Pipeline Trace",
    description: "Trace the data flow end-to-end: input to output.",
    prompt:
      "Trace the complete data flow from input to output. Identify any broken links, missing handlers, or data transformation errors in the pipeline.",
    appliesTo: ["coding", "research", "documents", "solutions", "general", "creative"],
  },

  // ── Ultra (Depth 3 only) ──────────────────────────────
  adversarial: {
    name: "Adversarial Review",
    description: "Be a ruthless critic. What's the WEAKEST point?",
    prompt:
      "Act as a ruthless senior reviewer. Find the WEAKEST point in this response. What would you reject? What assumption is most likely wrong? Be specific and harsh.",
    appliesTo: ["coding", "research", "documents", "solutions", "creative", "general"],
  },
  failure_injection: {
    name: "Failure Injection",
    description: "What if X fails? Does the system degrade gracefully?",
    prompt:
      "Imagine each external dependency fails one at a time (API down, file missing, network timeout, disk full). Does the system handle each gracefully? List any unhandled failures.",
    appliesTo: ["coding", "solutions", "general", "research", "documents", "creative"],
  },
};

const DEPTH_TO_ANGLES = {
  0: [],
  1: ["completeness", "correctness"],
  2: ["completeness", "correctness", "edge_cases", "pipeline_trace"],
  3: ["completeness", "correctness", "edge_cases", "pipeline_trace", "adversarial", "failure_injection"],
};

function getAnglesForDepth(depth) {
  return DEPTH_TO_ANGLES[depth] || DEPTH_TO_ANGLES[0];
}

function buildVerificationPrompt(depth, taskType) {
  const angleKeys = getAnglesForDepth(depth);
  if (angleKeys.length === 0) return "";

  const applicableAngles = angleKeys.filter((k) => {
    const angle = ANGLES[k];
    return !taskType || angle.appliesTo.includes(taskType) || angle.appliesTo.includes("general");
  });

  if (applicableAngles.length === 0) return "";

  let prompt = "\n\n## MULTI-ANGLE VERIFICATION (Auto-Verification Pass)\n";
  prompt += `Running ${applicableAngles.length} verification angles at Think Depth ${depth}:\n\n`;

  applicableAngles.forEach((key, i) => {
    const angle = ANGLES[key];
    prompt += `### Angle ${i + 1}: ${angle.name}\n`;
    prompt += `${angle.prompt}\n\n`;
  });

  prompt += "## VERIFICATION OUTPUT\n";
  prompt += "For each angle, output:\n";
  prompt += "- PASS: [brief reason]\n";
  prompt += "- ISSUE: [description + fix applied]\n";
  prompt += "- FAIL: [description + what needs manual attention]\n\n";
  prompt += "Fix any ISSUE immediately before responding. Report any FAIL to the user.\n";

  return prompt;
}

function estimateTokenCost(depth) {
  const costs = { 0: 0, 1: 2000, 2: 5000, 3: 12000 };
  return costs[depth] || 0;
}

function getVerificationDescription(depth) {
  const angleKeys = getAnglesForDepth(depth);
  if (angleKeys.length === 0) return "No verification (Standard mode)";
  const names = angleKeys.map((k) => ANGLES[k].name).join(", ");
  return `${angleKeys.length} angles: ${names} (~${estimateTokenCost(depth)} tokens)`;
}

module.exports = {
  buildVerificationPrompt,
  getVerificationDescription,
};
