"use strict";
// G16 wiring test — oauth-popup-steward MUST be executed by popup-dispatcher.sweep().
// Root cause guarded here: classify() marked oauth/credential_window as hitl but
// NOTHING ran the hitl contract -> the credential popup sat open, the parent tab was
// polled forever, and the flow silently stalled.
import { test, expect } from "vitest";

const d = require("../../tools/popup-dispatcher.js");
const steward = require("../../tools/oauth-popup-steward.js");
const cdpState = require("../../tools/cdp-state.js");

const page = (targetId, url, title = "") => ({ targetId, type: "page", url, title });
const fakeSession = (targets) => ({
  Target: { getTargets: async () => ({ targetInfos: targets }) },
});

test("oauth lane adopts a credential popup (hitl contract is executed, not silent stall)", async () => {
  steward.resetForTest();
  const targets = [page("T-oauth-1", "https://accounts.google.com/signin/oauth", "Sign in - Google Accounts")];
  const report = await d.sweep({ browserSession: fakeSession(targets), platform: "linux" });
  const f = report.findings.find((x) => x.lane === "oauth" && x.kind === "oauth_popup");
  expect(f).toBeTruthy();
  expect(f.adopted).toBe(true);
  expect(f.category).toBe("hitl");
  expect(steward.getAdoption("T-oauth-1")).toBeTruthy();
});

test("oauth lane is idempotent: same popup is not adopted twice", async () => {
  steward.resetForTest();
  const targets = [page("T-oauth-2", "https://accounts.google.com/signin/oauth")];
  await d.sweep({ browserSession: fakeSession(targets), platform: "linux" });
  const report2 = await d.sweep({ browserSession: fakeSession(targets), platform: "linux" });
  const adopted = report2.findings.filter((x) => x.lane === "oauth" && x.kind === "oauth_popup");
  expect(adopted.length).toBe(0);
  expect(steward.listAdoptions().length).toBe(1);
});

test("oauth lane completes and re-pins the parent tab when the popup closes", async () => {
  steward.resetForTest();
  cdpState.set("_activeTargetId", "T-parent");
  const targets = [page("T-oauth-3", "https://accounts.google.com/signin/oauth")];
  await d.sweep({ browserSession: fakeSession(targets), platform: "linux", parentTargetId: "T-parent" });
  expect(steward.getAdoption("T-oauth-3")).toBeTruthy();
  cdpState.set("_activeTargetId", "T-oauth-3");
  const report = await d.sweep({ browserSession: fakeSession([]), platform: "linux" });
  const poll = report.findings.find((x) => x.lane === "oauth" && x.kind === "oauth_poll");
  expect(poll).toBeTruthy();
  expect(poll.completed).toContain("T-oauth-3");
  expect(cdpState.get("_activeTargetId")).toBe("T-parent");
});

test("non-credential pages are NOT adopted", async () => {
  steward.resetForTest();
  const targets = [page("T-plain", "https://example.com/page")];
  const report = await d.sweep({ browserSession: fakeSession(targets), platform: "linux" });
  const adopted = report.findings.filter((x) => x.lane === "oauth" && x.kind === "oauth_popup");
  expect(adopted.length).toBe(0);
  expect(steward.listAdoptions().length).toBe(0);
});
