// D02-F001: ResearchOrchestrator worker concurrency limiter must actually bound concurrency.
// Fail-first: before fix, `queue.map(async …)` eagerly starts all workers, so with
// ultra tier (subQuestions 7, maxConcurrency 5) all 7 run at once → maxActive = 7 > 5.
const path = require("path");
const { ResearchOrchestrator } = require(path.join(__dirname, "../../runtime/research-orchestrator"));
const { ResearchEngine } = require(path.join(__dirname, "../../runtime/research-engine"));

test("D02-F001: ultra tier never exceeds maxConcurrency simultaneous workers", async () => {
  let active = 0;
  let maxActive = 0;
  const orig = ResearchEngine.prototype.research;

  ResearchEngine.prototype.research = async function () {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 25));
    active--;
    return { report: "", learnings: [], sources: [], stats: {} };
  };

  try {
    // Mock llmCall: decomposition returns 7 sub-questions (ultra); other phases return neutral.
    const llmCall = async (sys, prompt) => {
      if (/decompose|sub-questions/i.test(prompt)) {
        return {
          subQuestions: Array.from({ length: 7 }, (_, i) => ({
            question: "q" + i,
            researchGoal: "g",
            priority: "high",
          })),
        };
      }
      return { scores: [], gaps: [], contradictions: [], confidenceLevel: "medium", reportMarkdown: "" };
    };

    const orch = new ResearchOrchestrator({
      llmCall,
      webSearch: async () => [],
      webFetch: async () => "",
    });

    await orch.research("test topic", "ultra"); // maxConcurrency = 5

    expect(maxActive).toBeLessThanOrEqual(5);
  } finally {
    ResearchEngine.prototype.research = orig;
  }
});
