/**
 * YOY Loop Engine — World-Class Invisible Auto-Loop (Phase 4)
 *
 * Public API:
 *   const { RefineLoop, QualityGate, Verifier, Reflection, Checkpoint, SafetyGuard } = require('./loop-engine');
 *   const refineLoop = new RefineLoop({ yar, config, onStatus, onReplaceStream, dataDir, repoDir });
 *   const result = await refineLoop.run(params); // same interface as YAR.run()
 *
 * Phase 1: Quality Gate (heuristic + LLM-as-Judge)
 * Phase 2: + Verifier (objective syntax/file checks)
 *          + Reflection (learn from failures)
 *          + Checkpointing (crash recovery)
 *          + Stream replacement
 * Phase 4: + Safety Guard (token budget, convergence detection, git rollback, time budget)
 */



const RefineLoop = require("./refine-loop");
const { triage, preTriage, heuristicCheck, llmEvaluate, buildRefinementPrompt } = require("./quality-gate");
const { verify, extractCodeBlocks, verifyJavaScriptSyntax } = require("./verifier");
const reflection = require("./reflection");
const checkpoint = require("./checkpoint");
const { createSafetyGuard, TokenBudget, ConvergenceTracker, GitRollback, TimeBudget } = require("./safety-guard");

module.exports = {
  RefineLoop,
  QualityGate: {
    triage,
    preTriage,
    heuristicCheck,
    llmEvaluate,
    buildRefinementPrompt,
  },
  Verifier: {
    verify,
    extractCodeBlocks,
    verifyJavaScriptSyntax,
  },
  Reflection: reflection,
  Checkpoint: checkpoint,
  SafetyGuard: {
    createSafetyGuard,
    TokenBudget,
    ConvergenceTracker,
    GitRollback,
    TimeBudget,
  },
};
