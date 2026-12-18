"use strict";
// [AME C417 @ 2fe90661] Task-card gate extracted VERBATIM from agent.js
// (zone sha1 4a7177cb584a61d0). 過程可見度 P1 2026-10-23 任務摘要卡閘門：
// 有意義嘅工具工作（>=3 工具 或 >=6 調用）→ 模板卡附加喺最終訊息。
// 零 LLM 成本；P2 里程碑/P3 直播塊會用同一個 ledger 數據源。
function buildTaskCardGate({ toolsUsed, ledger, t0, milestones, visibility, fullText }) {
  let taskCard = null;
  let outFullText = fullText;
  if (toolsUsed.length >= 3 || ledger.entries.size >= 6) {
    const cf = require("./task-summary-card-runner").buildTaskSummaryCard({
      ledger,
      toolsUsed,
      elapsedMs: Date.now() - t0,
      milestones,
      visibility,
    });
    if (cf) {
      taskCard = cf.card;
      if (cf.markdown !== null) outFullText = outFullText + cf.markdown;
    }
  }
  return { taskCard, fullText: outFullText };
}
module.exports = { buildTaskCardGate };
