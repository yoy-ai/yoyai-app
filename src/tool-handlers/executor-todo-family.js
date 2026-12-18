"use strict";
/**
 * executor-todo-family.js — [w1131a, Boss 27417 2026-11-30, WorkBuddy learn-list #5]
 * Model-facing task list (todo_write / todo_read) + per-turn prompt injection.
 *
 * Why: plan_project/track_progress are WAVES-based project plans; there was no
 * lightweight, model-drivable todo list, so long multi-step runs had no
 * auditable progress surface the user could follow (WorkBuddy's TaskCreate/
 * TaskUpdate/TaskList + system-reminder-todo-list, adapted).
 *
 * Contract:
 *   - todo_write({ todos: [{ content, status?, priority? }] }) = FULL-LIST
 *     REPLACE (atomic, no partial-update ambiguity; [] clears the list).
 *   - todo_read() returns the current list.
 *   - The list is persisted per dataRoot (projects/session-todos.json, same
 *     directory as active-plan.json) and injected into the system prompt as a
 *     per-turn tail section (## TASK LIST) by relay-prompt-methods.js.
 *   - Plan mode may write the todo list: it is the plan artifact, not user state.
 *   - Validation fails LOUD to the model (structured error), never throws.
 */

let logger;
try {
  logger = require("../runtime/logger");
} catch (e) {
  // expected: logger is optional in unit tests — falling back to console keeps the family usable; the only
  // messages this family emits are warnings about skipped prompt sections, which console already surfaces.
  logger = console;
}

let getPath = null;
try {
  ({ getPath } = require("../runtime/paths"));
} catch (e) {
  // expected: optional module — call sites null-check getPath and degrade to a cwd-joined path (best-effort,
  // non-fatal), so a missing paths module cannot make the task list unusable.
  if (global.YOY_DEBUG) console.warn("[todo-family] runtime/paths unavailable:", e?.message || e);
}

const fs = require("node:fs");
const path = require("node:path");

const MAX_TODOS = 20;
const MAX_CONTENT = 200;
const STATUSES = ["pending", "in_progress", "completed"];
const PRIORITIES = ["low", "medium", "high"];
const STATUS_MARK = { pending: "[ ]", in_progress: "[>]", completed: "[x]" };

function _todoFile(dataDir) {
  const base = getPath ? getPath("projects", dataDir || "") : path.join(dataDir || ".", "projects");
  fs.mkdirSync(base, { recursive: true });
  return path.join(base, "session-todos.json");
}

function _validate(todos) {
  const errors = [];
  if (!Array.isArray(todos)) return { errors: ["todos must be an array of {content, status, priority?}"] };
  if (todos.length > MAX_TODOS) errors.push(`too many todos: ${todos.length} > ${MAX_TODOS}`);
  const clean = [];
  todos.forEach((t, i) => {
    if (!t || typeof t !== "object") {
      errors.push(`todos[${i}] must be an object`);
      return;
    }
    const content = String(t.content || "").trim();
    if (!content) errors.push(`todos[${i}].content is required`);
    if (content.length > MAX_CONTENT) errors.push(`todos[${i}].content longer than ${MAX_CONTENT} chars`);
    const status = t.status === undefined ? "pending" : String(t.status);
    if (!STATUSES.includes(status)) errors.push(`todos[${i}].status must be one of ${STATUSES.join("|")}`);
    let priority;
    if (t.priority !== undefined) {
      priority = String(t.priority);
      if (!PRIORITIES.includes(priority)) errors.push(`todos[${i}].priority must be one of ${PRIORITIES.join("|")}`);
    }
    if (content && STATUSES.includes(status)) {
      clean.push({ id: i + 1, content: content.slice(0, MAX_CONTENT), status, ...(priority ? { priority } : {}) });
    }
  });
  return { errors, clean: errors.length ? null : clean };
}

function renderList(todos) {
  if (!todos?.length) return "(empty)";
  return todos
    .map((t) => `${STATUS_MARK[t.status] || "[ ]"} ${t.content}${t.priority ? ` (${t.priority})` : ""}`)
    .join("\n");
}

function counts(todos) {
  const c = { pending: 0, inProgress: 0, completed: 0, total: todos.length };
  for (const t of todos) {
    if (t.status === "in_progress") c.inProgress++;
    else if (t.status === "completed") c.completed++;
    else c.pending++;
  }
  return c;
}

function applyTodoFamily(ToolExecutor) {
  ToolExecutor.prototype._todoWrite = async function (args = {}) {
    try {
      const { errors, clean } = _validate(args?.todos);
      if (errors.length) {
        return {
          success: false,
          error: "Invalid task list: " + errors.join("; "),
          expected_shape: '{ "todos": [{ "content": "…", "status": "pending|in_progress|completed", "priority?": "low|medium|high" }] }',
          note: "todo_write replaces the ENTIRE list; pass [] to clear it.",
        };
      }
      const file = _todoFile(this.dataDir);
      fs.writeFileSync(file, JSON.stringify({ updatedAt: new Date().toISOString(), todos: clean }, null, 2), "utf8");
      const c = counts(clean);
      return {
        success: true,
        todos: clean,
        counts: c,
        message:
          `TASK LIST UPDATED — ${c.pending} pending, ${c.inProgress} in progress, ${c.completed} done (${c.total} total).\n` +
          renderList(clean) +
          (clean.length ? "\nKeep this current: todo_write on every start/finish so the user can follow progress." : ""),
      };
    } catch (e) {
      return { success: false, error: "todo_write error: " + (e?.message || String(e)) };
    }
  };

  ToolExecutor.prototype._todoRead = async function () {
    try {
      const file = _todoFile(this.dataDir);
      if (!fs.existsSync(file)) return { success: true, todos: [], counts: counts([]), message: "No task list yet." };
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      const todos = Array.isArray(data?.todos) ? data.todos : [];
      return { success: true, todos, counts: counts(todos), updatedAt: data?.updatedAt || null, message: renderList(todos) };
    } catch (e) {
      return { success: false, error: "todo_read error: " + (e?.message || String(e)) };
    }
  };

  /**
   * Per-turn prompt section (## TASK LIST — a recognised dynamic heading, see
   * ai/prompt-cache-split.js). Returns "" when there is nothing to show, so the
   * prompt is byte-stable when the feature is unused (cache-safe).
   */
  ToolExecutor.prototype.getTodoPromptSection = async function () {
    try {
      const file = _todoFile(this.dataDir);
      if (!fs.existsSync(file)) return "";
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      const todos = Array.isArray(data?.todos) ? data.todos : [];
      if (!todos.length) return "";
      const c = counts(todos);
      return (
        "## TASK LIST\n" +
        renderList(todos.slice(0, MAX_TODOS)) +
        `\n(${c.completed}/${c.total} done${c.inProgress ? `, ${c.inProgress} in progress` : ""})\n` +
        "Keep the list current with todo_write as you work — it is how the user follows progress. " +
        "Do not mention this list mechanically in replies; just keep it true."
      );
    } catch (e) {
      logger.warn(`[TodoFamily] prompt section skipped: ${e?.message || e}`);
      return "";
    }
  };
}

module.exports = { applyTodoFamily, renderList, counts, MAX_TODOS };
