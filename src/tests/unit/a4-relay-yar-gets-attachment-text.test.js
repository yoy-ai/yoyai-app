/**
 * a4-relay-yar-gets-attachment-text.test.js (2026-12-11, A4 read-verify-m4a)
 *
 * Root cause it pins (ledger row 1605, ev-a4-m4a-live-ui-root-cause-20261211.json):
 * relay.js runs _pmHistoryIntake BEFORE the attachment pre-processor. Intake
 * binds ctx._cleanedUserText from the bare question. The pre-processor then
 * rewrites messageData.text to "--- name (transcript) --- ... [User asks]: q"
 * and empties attachments. The run zone and the YAR fallback lane build their
 * YAR prompt from the STALE ctx._cleanedUserText, so the model never sees the
 * transcript of what the user attached (measured on the fixed build L5-L8).
 *
 * The dispatch / AI pipeline lanes read the FRESH messageData.text, which is
 * why they were never on the failing path.
 *
 * What runs real here: the host order helper exported by relay.js
 * (deriveLaneTextAfterPreprocess (relay-lane-text.js)) + _pmHistoryIntake (relay-pm-history.js)
 * + _pmRunZone (relay-pm-run.js + zone-steps). Stubbed: YAR (records the prompt
 * it is handed). The pre-processor is NOT called here; its output is supplied
 * in the exact shape the product returns (see fakePreprocessed()).
 */
import { describe, test, expect, vi } from "vitest";
import { applyPmHistoryMethods } from "../../chatroom/relay-pm-history.js";
import { applyPmRunMethods } from "../../chatroom/relay-pm-run.js";
import { deriveLaneTextAfterPreprocess } from "../../chatroom/relay-lane-text.js";

const QUESTION = "what number is read out in this recording";
const TRANSCRIPT = "Fixtur Audio Secret #7749";
const PREPROCESSED_TEXT = `--- voice-a4.m4a (transcript) ---\n${TRANSCRIPT}\n\n[User asks]: ${QUESTION}`;

/** Same shape the product's _preprocessAttachments returns for an AV attachment. */
function fakePreprocessed() {
  return {
    text: PREPROCESSED_TEXT,
    attachments: [],
    attachmentProcessing: { status: "complete", extractedCount: 1, failed: [], requiresReview: false },
  };
}

function mkRelay() {
  const yarCalls = [];
  const relay = {
    _activeTopicId: "home",
    history: [],
    topicManager: { saveTopicHistory: () => {} },
    _loadSecurityConfig: () => ({}),
    _clampThinkDepth: (d) => d || 0,
    yar: {
      updateConfig() {},
      run: vi.fn(async (req) => {
        yarCalls.push(req);
        return { success: false, content: "" };
      }),
    },
  };
  applyPmHistoryMethods(relay);
  applyPmRunMethods(relay);
  return { relay, yarCalls };
}

/** Drives the real intake, then the host order helper, then the real run zone. */
async function driveTurn({ withAttachment, useOrderHelper }) {
  const { relay, yarCalls } = mkRelay();
  const ref = [];
  const messageData = {
    text: QUESTION,
    attachments: withAttachment ? [{ name: "voice-a4.m4a", mimeType: "audio/x-m4a", type: "audio" }] : [],
  };

  // 1. intake (real) — runs FIRST and binds _cleanedUserText from the bare question
  const histCtx = { channelName: "desktop", messageData, _requestHistoryRef: ref, _requestTopicId: "home" };
  relay._pmHistoryIntake(histCtx);
  let laneText = histCtx._cleanedUserText;

  // 2. attachment pre-processor — stubbed to the product's return shape
  if (withAttachment) Object.assign(messageData, fakePreprocessed());

  // 3. the host step under test: re-derive the lane text AFTER pre-processing.
  //    useOrderHelper=false reproduces the pre-fix host (stale intake text).
  if (useOrderHelper) {
    laneText = deriveLaneTextAfterPreprocess(laneText, messageData, histCtx.msgEntry);
  }

  // 4. run zone (real) — falls through to the YAR lane exactly as on the live UI (L8)
  const runCtx = {
    _cleanedUserText: laneText,
    _hasAttachments: false,
    _requestHistoryRef: ref,
    _requestTopicContext: { id: "home" },
    _requestTopicId: "home",
    _yarConfig: {},
    _yarContextTier: "tier1",
    _yarOnStream: null,
    _yarOnStep: null,
    _yarResponseId: "r1",
    _yarStreamId: "s1",
    _yarT0: Date.now(),
    runtimeResult: null,
    _yarContextPct: 0,
    get _yarEverStreamed() {
      return false;
    },
    get _yarStreamDone() {
      return true;
    },
    get _yarStreamSent() {
      return false;
    },
    _resetYarStreamDone() {},
  };
  await relay._pmRunZone("desktop", messageData, runCtx);
  return { relay, yarCalls, ref, laneText };
}

describe("relay YAR prompt carries the attachment pre-processor's text", () => {
  test("control A: text-only turn hands YAR the cleaned question (no regression)", async () => {
    const { yarCalls } = await driveTurn({ withAttachment: false, useOrderHelper: true });
    expect(yarCalls.length).toBe(1);
    expect(yarCalls[0].text).toBe(QUESTION);
  });

  test("control B: history keeps the bare question, never the transcript", async () => {
    const { ref } = await driveTurn({ withAttachment: true, useOrderHelper: true });
    expect(ref.length).toBe(1);
    // Intake appends an attachment summary to the history entry (relay-pm-history.js:64-65);
    // what matters for this control is that the transcript never lands in history.
    expect(ref[0].text.startsWith(QUESTION)).toBe(true);
    expect(ref[0].text).not.toContain(TRANSCRIPT);
  });

  test("regression: an attached audio file's transcript reaches the YAR prompt", async () => {
    const { yarCalls } = await driveTurn({ withAttachment: true, useOrderHelper: true });
    expect(yarCalls.length).toBe(1);
    expect(yarCalls[0].text).toContain(TRANSCRIPT);
    expect(yarCalls[0].text).toContain(QUESTION);
  });

  test("the helper returns the intake text unchanged when pre-processing changed nothing", () => {
    const intake = "hello there";
    const out = deriveLaneTextAfterPreprocess(
      intake,
      { text: "hello there", attachments: [] },
      { text: "hello there" },
    );
    expect(out).toBe(intake);
  });

  // ── Defect witness: the pre-fix host (no re-derivation) loses the transcript ──
  test("defect witness: without the re-derivation step YAR gets only the bare question", async () => {
    const { yarCalls } = await driveTurn({ withAttachment: true, useOrderHelper: false });
    expect(yarCalls.length).toBe(1);
    expect(yarCalls[0].text).toBe(QUESTION);
    expect(yarCalls[0].text).not.toContain(TRANSCRIPT);
  });
});
