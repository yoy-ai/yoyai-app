"use strict";
/**
 * YOY Custom ESLint Rule: no-stale-dir-names
 *
 * Bans pre-v3 (pre-3-zone) directory name strings inside path.join() calls.
 * These folders no longer exist after PR #120 migration.
 *
 * Stale name       → correct replacement
 * "user_memories"  → getPath("memories",       dataDir)  → profile/memories/
 * "user_works"     → getPath("projects",        dataDir)  → workspace/projects/
 * "knowledge-input"→ getPath("knowledgeSource", dataDir)  → profile/knowledge/source/
 * "generated_images"→getPath("generatedImages", dataDir)  → workspace/generated/images/
 * "agent-traces"   → getPath("agentTraces",     dataDir)  → system/agent-traces/
 */

const STALE = new Map([
  ["user_memories",    'getPath("memories", dataDir)'],
  ["user_works",       'getPath("projects", dataDir)'],
  ["knowledge-input",  'getPath("knowledgeSource", dataDir)'],
  ["generated_images", 'getPath("generatedImages", dataDir)'],
  ["agent-traces",     'getPath("agentTraces", dataDir)'],
]);

module.exports = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow pre-v3 stale directory names in path.join() — these folders no longer exist",
    },
    messages: {
      staleDir:
        "Stale directory '{{name}}' in path.join(). Use {{fix}} instead (src/runtime/paths.js).",
    },
    schema: [],
  },

  create(context) {
    return {
      CallExpression(node) {
        if (
          node.callee.type !== "MemberExpression" ||
          node.callee.object.name !== "path" ||
          node.callee.property.name !== "join"
        ) return;

        for (const arg of node.arguments) {
          if (arg.type !== "Literal" || typeof arg.value !== "string") continue;
          if (STALE.has(arg.value)) {
            context.report({
              node: arg,
              messageId: "staleDir",
              data: { name: arg.value, fix: STALE.get(arg.value) },
            });
          }
        }
      },
    };
  },
};
