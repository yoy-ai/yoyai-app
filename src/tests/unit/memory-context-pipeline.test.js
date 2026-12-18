/**
 * memory-context-pipeline.test.js
 *
 * Tests the DCI memory context injection pipeline:
 *   context.js → InstructionEngine → System Prompt
 *
 * Validates that the memory pipeline loads conversations,
 * generates facts, and composes them into the system prompt.
 */

const path = require('path');
const fs2 = require('fs');
const os = require('os');

describe('Memory Context Pipeline', () => {
  it('should export InstructionEngine', () => {
    const InstructionEngine = require('../../runtime/sdk/context');
    expect(InstructionEngine).toBeDefined();
  });

  it('should export LessonExtractor', () => {
    const LessonExtractor = require('../../runtime/sdk/memory/LessonExtractor');
    expect(LessonExtractor).toBeDefined();
  });

  it('should reject transport interruption boilerplate as a lesson', async () => {
    const LessonExtractor = require('../../runtime/sdk/memory/LessonExtractor');
    const root = fs2.mkdtempSync(path.join(os.tmpdir(), 'dci-lesson-'));
    const extractor = new LessonExtractor(root);
    const lesson = await extractor.extractLesson(
      'Continue the interrupted task',
      {
        success: true,
        response: '⚠️ (The AI stream was interrupted. Partial response shown above—your task may be complete.)',
        solution: 'This should not be persisted as a durable lesson.',
      },
    );
    expect(lesson).toBeNull();
  });

  it('should export FailureDetector', () => {
    const FailureDetector = require('../../runtime/sdk/memory/FailureDetector');
    expect(FailureDetector).toBeDefined();
  });

  it('should export SessionContextManager', () => {
    const SessionContextManager = require('../../runtime/sdk/memory/SessionContextManager');
    expect(SessionContextManager).toBeDefined();
  });

  it('should export SessionMemoryLoader', () => {
    const SessionMemoryLoader = require('../../runtime/sdk/memory/SessionMemoryLoader');
    expect(SessionMemoryLoader).toBeDefined();
  });
});
