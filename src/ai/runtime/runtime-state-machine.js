const ALLOWED_TRANSITIONS = {
  created: ["classifying", "failed"],
  classifying: ["policy_gate", "failed"],
  policy_gate: ["running", "waiting_approval", "failed"],
  running: ["complete", "failed", "waiting_approval"],
  waiting_approval: ["running", "cancelled", "failed"],
  complete: [],
  failed: [],
  cancelled: [],
};

function canTransition(fromState, toState) {
  return Array.isArray(ALLOWED_TRANSITIONS[fromState]) && ALLOWED_TRANSITIONS[fromState].includes(toState);
}

function transitionTask(task, toState) {
  const fromState = task.state || "created";
  if (!canTransition(fromState, toState) && fromState !== toState) {
    throw new Error(`Invalid runtime transition: ${fromState} -> ${toState}`);
  }
  task.state = toState;
  task.status = toState;
  task.updatedAt = new Date().toISOString();
  return task;
}

module.exports = {
  transitionTask,
};
