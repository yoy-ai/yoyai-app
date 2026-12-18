const { RuntimeClassifier } = require("./runtime-classifier");
const { PolicyEngine } = require("./policy-engine");
const { TaskStore } = require("./task-store");
const { normalizeTurnInput } = require("./task-normalizer");
const { createTaskFromEnvelope } = require("./task-factory");
const { transitionTask } = require("./runtime-state-machine");
const { DirectAssistMode } = require("./modes/direct-assist");

class AgentRuntime {
  constructor(options = {}) {
    this.memorySystem = options.memorySystem || null;
    this.toolExecutor = options.toolExecutor || null;
    this.dataDir = options.dataDir || ".";
    this.classifier = new RuntimeClassifier();
    this.policyEngine = new PolicyEngine();
    this.taskStore = new TaskStore({ dataDir: this.dataDir });
    this.aiProcessor = options.aiProcessor;
    this.directAssistMode = new DirectAssistMode({
      aiProcessor: this.aiProcessor,
      memorySystem: this.memorySystem,
    });
  }

  async runTurn(input = {}) {
    const envelope = normalizeTurnInput(input);
    const classified = this.classifier.classify(envelope);
    const policy = this.policyEngine.evaluate(classified);
    const task = createTaskFromEnvelope(classified, policy);

    transitionTask(task, "classifying");
    this.taskStore.save(task);

    transitionTask(task, "policy_gate");
    this.taskStore.save(task);

    if (policy.requiresApproval && classified.autonomyMode === "supervised") {
      transitionTask(task, "waiting_approval");
      task.trace.push({
        type: "policy",
        message: "Task requires approval before execution",
        at: new Date().toISOString(),
      });
      this.taskStore.save(task);
      return {
        task,
        response: "This task requires approval before YOY can execute it.",
        requiresApproval: true,
      };
    }

    const result = await this.directAssistMode.run(task, { envelope: classified, policy });
    this.taskStore.save(result.task);
    return {
      task: result.task,
      response: result.response,
      requiresApproval: false,
    };
  }
}

module.exports = { AgentRuntime };
