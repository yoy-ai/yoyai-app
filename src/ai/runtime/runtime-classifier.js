class RuntimeClassifier {
  classify(envelope = {}) {
    const text = String(envelope.normalizedInput || envelope.rawUserInput || "").toLowerCase();
    const attachments = Array.isArray(envelope.attachments) ? envelope.attachments : [];

    const hasAttachments = attachments.length > 0;
    const highRiskTerms = [
      "delete",
      "remove",
      "send",
      "email",
      "message",
      "click",
      "type",
      "run command",
      "shell",
      "execute",
    ];
    const planningTerms = [
      "compare",
      "research",
      "analyze",
      "analyse",
      "prepare",
      "draft",
      "build",
      "create",
      "summarize",
      "summarise",
    ];

    let risk = "low";
    if (highRiskTerms.some((term) => text.includes(term))) risk = "medium";
    if (
      ["delete", "remove", "send", "email", "message", "click", "type", "shell", "execute"].some((term) =>
        text.includes(term),
      )
    ) {
      risk = "high";
    }

    let complexity = "simple";
    if (hasAttachments || planningTerms.some((term) => text.includes(term)) || text.length > 180) {
      complexity = "medium";
    }
    if (attachments.length > 1 || /\b(step|plan|workflow|multiple|several)\b/.test(text)) {
      complexity = "complex";
    }

    let modality = "chat";
    if (hasAttachments) modality = "mixed";
    if (/\b(image|photo|pdf|document|attachment)\b/.test(text)) modality = "mixed";
    if (/\b(click|screen|window|desktop|type)\b/.test(text)) modality = "desktop";

    const requiresPlan = complexity !== "simple";
    const requiresApproval = risk === "high" || modality === "desktop";
    const autonomyMode = requiresApproval ? "supervised" : requiresPlan ? "guided" : "direct";

    return {
      ...envelope,
      complexity,
      risk,
      modality,
      requiresPlan,
      requiresApproval,
      autonomyMode,
      inferredIntent: envelope.inferredIntent || "general_assistance",
    };
  }
}

module.exports = { RuntimeClassifier };
