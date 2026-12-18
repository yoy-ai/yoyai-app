const { transitionTask } = require("../runtime-state-machine");

class DirectAssistMode {
  constructor(deps = {}) {
    this.aiProcessor = deps.aiProcessor;
    this.memorySystem = deps.memorySystem || null;
  }

  async run(task, context = {}) {
    transitionTask(task, "running");

    let systemPrompt = "";
    if (this.memorySystem && typeof this.memorySystem.generateSystemPrompt === "function") {
      systemPrompt = this.memorySystem.generateSystemPrompt();
    }

    const response = await this.aiProcessor({
      text: task.goal,
      systemPrompt,
      context,
      task,
    });

    task.outputs.push({
      type: "text",
      value: response,
      createdAt: new Date().toISOString(),
    });
    task.trace.push({ type: "runtime", message: "Direct assist response generated", at: new Date().toISOString() });
    transitionTask(task, "complete");
    return { task, response };
  }
}

module.exports = { DirectAssistMode };
