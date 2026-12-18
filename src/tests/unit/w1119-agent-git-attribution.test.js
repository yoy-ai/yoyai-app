/**
 * Agent git attribution — every commit must name the agent that made it.
 *
 * WHY (2026-11-19): all agents on a host share one clone, so `git commit` inherited that clone's user.name. Measured
 * on main over 24h: 272 of ~350 commits were authored "mr173andy <andy@liteco.com.au>" — the Boss's own identity —
 * 17 were "Mac mini", and Fay committed under four different names. With attribution broken you cannot answer "is
 * this agent effective?" from git at all; the only remaining signal is self-reported ticket rows.
 *
 * The fix lives in the single owner of the child env (getChildEnv), so it applies to every shell an agent runs
 * without touching callers: the GIT_AUTHOR and GIT_COMMITTER variables are derived from YOY_AGENT_NAME, which each
 * instance already sets. An identity already present in the environment still wins.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { agentGitIdentity, resolveAgentName } = require("../../runtime/child-env.js");

describe("agentGitIdentity", () => {
  it("names the agent, not the shared clone", () => {
    const id = agentGitIdentity("David", {});
    expect(id.GIT_AUTHOR_NAME).toBe("David");
    expect(id.GIT_AUTHOR_EMAIL).toBe("david@yoy.local");
    expect(id.GIT_COMMITTER_NAME).toBe("David");
    expect(id.GIT_COMMITTER_EMAIL).toBe("david@yoy.local");
  });

  it("slugifies names with spaces and punctuation into a usable address", () => {
    expect(agentGitIdentity("Jason Wood", {}).GIT_AUTHOR_EMAIL).toBe("jason-wood@yoy.local");
    expect(agentGitIdentity("Hugo (debt beat)", {}).GIT_AUTHOR_EMAIL).toBe("hugo-debt-beat@yoy.local");
    expect(agentGitIdentity("Ivan Fox", {}).GIT_AUTHOR_NAME).toBe("Ivan Fox");
  });

  it("returns nothing when the agent has no name, so a human clone is untouched", () => {
    expect(agentGitIdentity("", {})).toEqual({});
    expect(agentGitIdentity(undefined, {})).toEqual({});
    expect(agentGitIdentity("   ", {})).toEqual({});
  });

  it("never overrides an identity that is already set", () => {
    const env = {
      GIT_AUTHOR_NAME: "Explicit Person",
      GIT_AUTHOR_EMAIL: "explicit@example.com",
    };
    const id = agentGitIdentity("David", env);
    expect(id.GIT_AUTHOR_NAME).toBeUndefined();
    expect(id.GIT_AUTHOR_EMAIL).toBeUndefined();
    // committer vars were not set, so they still get filled
    expect(id.GIT_COMMITTER_NAME).toBe("David");
  });

  it("gives every fleet agent a distinct address (the point of the exercise)", () => {
    const agents = ["Brian", "David", "Grace", "Hugo", "Fay", "Eric", "Ivan Fox", "Jason Wood"];
    const emails = agents.map((a) => agentGitIdentity(a, {}).GIT_AUTHOR_EMAIL);
    expect(new Set(emails).size).toBe(agents.length);
    // and none of them is the Boss's own identity
    expect(emails).not.toContain("andy@liteco.com.au");
  });
});

describe("resolveAgentName — the variable that actually carries identity in production", () => {
  it("reads YOY_AGENT_NAME when a host sets it", () => {
    expect(resolveAgentName({ YOY_AGENT_NAME: "Hugo" })).toBe("Hugo");
  });

  it("falls back to the build config — no launchd plist sets YOY_AGENT_NAME", () => {
    expect(resolveAgentName({ YOY_BUILD_CONFIG: "./build-configs/yoy-brian.config.json" })).toBe("Brian");
    expect(resolveAgentName({ YOY_BUILD_CONFIG: "./build-configs/yoy-david.config.json" })).toBe("David");
    expect(resolveAgentName({ YOY_BUILD_CONFIG: "..\\yoy-grace-win.config.json" })).toBe("Grace");
  });

  it("ignores the generic YOY fallback name", () => {
    expect(resolveAgentName({ YOY_AGENT_NAME: "YOY" })).toBe("");
  });

  it("returns empty when nothing identifies the process, so a human clone is untouched", () => {
    expect(resolveAgentName({})).toBe("");
    expect(agentGitIdentity("", {})).toEqual({});
  });

  it("derives identity from the build config end to end", () => {
    const id = agentGitIdentity("", { YOY_BUILD_CONFIG: "./build-configs/yoy-eric.config.json" });
    expect(id.GIT_AUTHOR_NAME).toBe("Eric");
    expect(id.GIT_AUTHOR_EMAIL).toBe("eric@yoy.local");
  });
});
