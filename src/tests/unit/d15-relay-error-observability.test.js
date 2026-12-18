/**
 * D15 — Relay error observability (silent-swallow fix).
 * Fail-first guard: these three data/UI paths previously swallowed errors
 * with a bare `catch {}`. After the fix they must emit logger.warn so the
 * failure is observable (D-series contract: honest, observable failures).
 */
const fs = require("fs");
const path = require("path");

const REPO_ROOT = path.resolve(__dirname, "../../..");
const RELAY = path.join(REPO_ROOT, "src/chatroom/relay.js");
const RELAY_PM_PIPELINE = path.join(REPO_ROOT, "src/chatroom/relay-pm-pipeline.js"); // C60: persist zone migrated
const RELAY_RECV_PART = path.join(REPO_ROOT, "src/chatroom/relay-receivemessage-methods.js"); // C85: receiveMessage family migrated
const RELAY_PM_PRESENCE = path.join(REPO_ROOT, "src/chatroom/relay-pm-presence.js"); // C65: desktop-presence band migrated

describe("D15 relay silent-swallow observability", () => {
  let src;
  beforeAll(() => {
    src = fs.readFileSync(RELAY, "utf8");
  });

  test("topic-history persist failure logs a warning (D15-F001 P2)", () => {
    // W50 (62b5cb0f) reformatted relay.js via prettier: logger.warn( now wraps
    // onto its own line before the template literal. \s* bridges that linebreak
    // — guard intent unchanged (warn with this message must follow the catch).
    // C60 (AME tail-cut): the persist catch migrated byte-verbatim into
    // relay-pm-pipeline.js — guard follows the code (C50 precedent), reads the
    // pm family: host OR part must carry the observable-warn shape.
    const family = src + "\n" + fs.readFileSync(RELAY_PM_PIPELINE, "utf8");
    expect(family).toMatch(
      /catch \(_e\) \{\s*\n\s*logger\.warn\(\s*`\[Topics\] Failed to persist history for request topic/,
    );
  });

  test("user-message desktop broadcast failure logs a warning", () => {
    // C65 (2026-11-18): the desktop-presence band (typing indicator + inbound
    // user-message echo) migrated byte-verbatim into relay-pm-presence.js —
    // guard reads host OR part (C50 precedent). Assertion shape unchanged:
    // a user-message desktop broadcast failure must still emit this exact warn.
    const family = src + "\n" + fs.readFileSync(RELAY_PM_PRESENCE, "utf8");
    expect(family).toMatch(/logger\.warn\("\[Relay\] Failed to broadcast user message to desktop chatroom"\)/);
  });

  test("smart-merge supplement broadcast failure logs a warning", () => {
    // C85: the SmartMerge broadcast moved with receiveMessage into
    // relay-receivemessage-methods.js — guard reads host OR part.
    const family = src + "\n" + fs.readFileSync(RELAY_RECV_PART, "utf8");
    expect(family).toMatch(/logger\.warn\("\[SmartMerge\] Failed to broadcast supplement to desktop/);
  });

  test("no bare silent catch remains on the topic-history persist path", () => {
    expect(src).not.toMatch(/saveTopicHistory\(_requestTopicId, _requestHistoryRef\);\s*\n\s*\} catch \(_e\) \{\}/);
  });
});
