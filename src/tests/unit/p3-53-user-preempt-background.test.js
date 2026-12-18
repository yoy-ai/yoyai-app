// P3-53 — [E2 USER-PREEMPT 2026-10-29] A human message outranks background work.
//
// Root cause this pins: background runs (AME mission units / scheduled tasks,
// source: "scheduled") held the engine for minutes while the user's message sat
// in the per-topic serial queue — reported by Boss as "agent 冇反應".
//
// Contract under test:
//   1. abortBackgroundRuns kills ONLY source:"scheduled" runs.
//   2. Human turns (and unregistered/legacy controllers) are never swept.
//   3. abortRun scoped to a topic still works, and cleans its metadata.
//   4. isBackgroundTopic reflects the registered source.
//   5. A throw inside abort() cannot break the sweep (always returns a count).
"use strict";

const { abortRun, registerTopicAbort, abortBackgroundRuns, isBackgroundTopic } = require("../../runtime/sdk/scoped-abort");

// agent.js pulls the whole SDK; load it lazily and ONLY for the prototype methods
// under test so this suite never depends on Electron/provider wiring.
function loadAgentProto() {
  return require("../../runtime/sdk/agent").SDKAgent.prototype;
}
function makeAgent() {
  return { _abortControllersByTopic: new Map(), _abortMetaByTopic: new Map() };
}
function fakeController() {
  const c = { aborted: false, reason: null };
  c.abort = (r) => {
    c.aborted = true;
    c.reason = r;
  };
  return c;
}

describe("P3-53 user preemption over background runs", () => {
  it("aborts only the scheduled run, leaves the human turn untouched", () => {
    const agent = makeAgent();
    const human = fakeController();
    const background = fakeController();
    registerTopicAbort(agent, "home", human, { source: "desktop" });
    registerTopicAbort(agent, "mission-1", background, { source: "scheduled" });

    const killed = abortBackgroundRuns(agent, "user-preempt");

    expect(killed).toBe(1);
    expect(background.aborted).toBe(true);
    expect(background.reason).toBe("user-preempt");
    expect(human.aborted).toBe(false);
    expect(agent._abortControllersByTopic.has("home")).toBe(true);
    expect(agent._abortControllersByTopic.has("mission-1")).toBe(false);
  });

  it("sweeps the _global scheduled controller (topic-less background run)", () => {
    const agent = makeAgent();
    const bg = fakeController();
    registerTopicAbort(agent, null, bg, { source: "scheduled" });

    expect(abortBackgroundRuns(agent)).toBe(1);
    expect(bg.aborted).toBe(true);
  });

  it("leaves a legacy controller (registered without meta) alone", () => {
    const agent = makeAgent();
    const legacy = fakeController();
    registerTopicAbort(agent, "home", legacy); // no meta → unknown provenance

    expect(abortBackgroundRuns(agent)).toBe(0);
    expect(legacy.aborted).toBe(false);
  });

  it("isBackgroundTopic reports the registered source", () => {
    const agent = makeAgent();
    registerTopicAbort(agent, "m", fakeController(), { source: "scheduled" });
    registerTopicAbort(agent, "home", fakeController(), { source: "desktop" });

    expect(isBackgroundTopic(agent, "m")).toBe(true);
    expect(isBackgroundTopic(agent, "home")).toBe(false);
    expect(isBackgroundTopic(agent, "nope")).toBe(false);
  });

  it("survives a controller whose abort() throws and still sweeps the rest", () => {
    const agent = makeAgent();
    const bad = {
      abort() {
        throw new Error("boom");
      },
    };
    const good = fakeController();
    registerTopicAbort(agent, "m1", bad, { source: "scheduled" });
    registerTopicAbort(agent, "m2", good, { source: "scheduled" });

    expect(abortBackgroundRuns(agent)).toBe(1);
    expect(good.aborted).toBe(true);
    expect(agent._abortControllersByTopic.size).toBe(0);
  });

  it("scoped abortRun still kills one topic and clears its metadata", () => {
    const agent = makeAgent();
    const c = fakeController();
    registerTopicAbort(agent, "home", c, { source: "desktop" });

    expect(abortRun(agent, { reason: "smart-merge", topicId: "home" })).toBe(true);
    expect(c.aborted).toBe(true);
    expect(c.reason).toBe("smart-merge");
    expect(agent._abortMetaByTopic.has("home")).toBe(false);
  });

  it("agent.noteUserActivity opens a window that expires", () => {
    const agent = Object.create(loadAgentProto());
    expect(agent.isUserActive()).toBe(false);
    agent.noteUserActivity(120000);
    expect(agent.isUserActive()).toBe(true);
    agent.noteUserActivity(-1); // force expiry deterministically (no fake timers)
    expect(agent.isUserActive()).toBe(false);
  });
});
