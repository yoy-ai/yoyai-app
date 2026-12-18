import { describe, it, expect } from "vitest";
import { getSituationInjection } from "../../runtime/sdk/situation-injection.js";
import { getSituationSenseEvents } from "../../runtime/sdk/situation-sense-events.js";

describe("P1-2 desktop-sense event injection", () => {
  it("injects a bounded recent event tail and ignores stale/heartbeat events", () => {
    const now = Date.now();
    const sense = { recentEvents: () => ({ events: [
      { type: "sense_heartbeat", at: new Date(now - 1000).toISOString() },
      { type: "app_focus", name: "Safari", at: new Date(now - 2000).toISOString() },
      { type: "window_title", title: "Old", at: new Date(now - 16 * 60 * 1000).toISOString() },
    ] }) };
    const out = getSituationSenseEvents({ sense });
    expect(out).toContain("app_focus Safari");
    expect(out).not.toContain("sense_heartbeat");
    expect(out).not.toContain("Old");
  });

  it("injects only the latest bounded meaningful event", () => {
    const sense = {
      status: () => ({ ok: true, state: { focusApp: "TextEdit", apps: [{ name: "TextEdit" }] } }),
      recentEvents: () => ({
        events: [
          { type: "sense_heartbeat" },
          { type: "ext_browser_tab_navigated", payload: { kind: "tab_navigated" } },
          { type: "app_focus", payload: {} },
        ],
      }),
    };
    const empty = { lastTabs: () => [] };
    const out = getSituationInjection({
      ax: { sense, watcher: empty, safariWatcher: empty, firefoxWatcher: empty, identityCard: { cardsFor: () => [] } },
    });
    expect(out).toContain("desktop-event: app_focus");
    expect(out).not.toContain("sense_heartbeat");
    expect(out).not.toContain("tab_navigated");
  });

  it("fails open when event reads throw", () => {
    const sense = {
      status: () => ({ ok: true, state: {} }),
      recentEvents: () => {
        throw new Error("read failed");
      },
    };
    const empty = { lastTabs: () => [] };
    expect(() =>
      getSituationInjection({
        ax: {
          sense,
          watcher: empty,
          safariWatcher: empty,
          firefoxWatcher: empty,
          identityCard: { cardsFor: () => [] },
        },
      }),
    ).not.toThrow();
  });
});
