// [AME C279] Extracted verbatim from agent.js _runInner phase-1 (zero behaviour change).
// Topic cards injection — prepend closed topics as compact context.
// this._topicCards parameterised (C277 aco-reset pattern).
const { buildTopicCardsBlock } = require("./aco");

function mergeTopicContext(topicCards, contextSummary) {
  const topicCardsBlock = buildTopicCardsBlock(topicCards);
  return topicCardsBlock ? `${topicCardsBlock}\n${contextSummary}`.trim() : contextSummary;
}

module.exports = { mergeTopicContext };
