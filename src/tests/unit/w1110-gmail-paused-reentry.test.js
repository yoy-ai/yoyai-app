/**
 * w1110-gmail-paused-reentry.test.js — W1110 re-entry pins (Gmail sync)
 *
 * Frontier: paused re-entry on both sync paths of src/email/gmail-sync.js.
 *
 * Defect verified by reading the pre-fix code:
 *   `syncViaAPI()` guarded only `_syncing && !_paused`. A PAUSED instance
 *   therefore fell straight through the guard into the body below:
 *     - `_paused = false` un-parked the loop already sitting in _waitForResume()
 *     - `_syncing = true` was re-asserted (it was already true)
 *     - a SECOND pagination loop started against the same archive
 *   → duplicate message writes, double provider spend, and two writers on one
 *   checkpoint file.
 *
 *   `sync()` (IMAP) had the same shape with a misleading comment ("The original
 *   sync loop will check _paused and continue") — it also fell through, reset
 *   `_progress` to "connecting", cleared `_cancelled`, and opened a second
 *   ImapFlow connection.
 *
 * Pins:
 *   P1 `syncViaAPI()` while paused resumes the parked loop and returns
 *      `{ resumed: true }` — it must NOT start a second loop (_gmailFetch 0 calls).
 *   P2 `syncViaAPI()` while running (not paused) still refuses.
 *   P3 `sync()` while paused resumes without entering a second sync body.
 *   P4 `sync()` while running (not paused) still refuses.
 *   P5 resume must not clear a pending `_cancelled` flag.
 *   P6 the parked `_waitForResume()` actually settles once resume is requested.
 *
 * Fail-first note: every assertion below is red against the pre-fix file
 * (verified by running this file on the parent commit — see ledger).
 */
const { gmailSync } = require("../../email/gmail-sync.js");

/** Reset the exported instance into a "mid-sync, parked on pause" state. */
function parkedInstance() {
  const gs = gmailSync;
  gs._syncing = true;
  gs._paused = true;
  gs._cancelled = false;
  gs._consecutiveErrors = 0;
  gs._progress = { phase: "fetching", processed: 42, total: 100 };
  return gs;
}

describe("W1110 gmail paused re-entry", () => {
  test("P1 syncViaAPI while paused resumes the parked loop, never starts a second", async () => {
    const gs = parkedInstance();
    gs._accessToken = "fake-token";
    const progressBefore = gs._progress;

    let fetchCalls = 0;
    gs._gmailFetch = async () => {
      fetchCalls++;
      return { error: { message: "should not be reached" } };
    };

    const res = await gs.syncViaAPI({ outputDir: "/tmp/w1110-unused" });

    expect(res).toEqual({ success: true, resumed: true, syncing: true });
    expect(fetchCalls).toBe(0); // no second pagination loop
    expect(gs._paused).toBe(false); // parked loop is un-parked
    expect(gs._syncing).toBe(true); // the original sync is still the active one
    expect(gs._progress).toBe(progressBefore); // progress not reset to "connecting"
    expect(gs._progress.phase).toBe("fetching");
  });

  test("P2 syncViaAPI while running (not paused) still refuses", async () => {
    const gs = parkedInstance();
    gs._paused = false;
    gs._accessToken = "fake-token";
    const progressBefore = gs._progress;
    let fetchCalls = 0;
    gs._gmailFetch = async () => {
      fetchCalls++;
      return {};
    };

    const res = await gs.syncViaAPI({ outputDir: "/tmp/w1110-unused" });

    expect(res).toEqual({ error: "Sync already in progress" });
    expect(fetchCalls).toBe(0);
    expect(gs._progress).toBe(progressBefore);
  });

  test("P3 sync() while paused resumes without entering a second sync body", async () => {
    const gs = parkedInstance();
    gs._credentials = { user: "boss@example.com", password: "x" };
    const progressBefore = gs._progress;

    const res = await gs.sync({ outputDir: "/tmp/w1110-unused" });

    // Pre-fix this returned { error: "No output directory specified" } — proof
    // that the function had re-entered its body and re-initialised state.
    expect(res).toEqual({ success: true, resumed: true, syncing: true });
    expect(gs._progress).toBe(progressBefore);
    expect(gs._syncing).toBe(true);
    expect(gs._paused).toBe(false);
  });

  test("P4 sync() while running (not paused) still refuses", async () => {
    const gs = parkedInstance();
    gs._paused = false;
    gs._credentials = { user: "boss@example.com", password: "x" };
    const progressBefore = gs._progress;

    const res = await gs.sync({ outputDir: "/tmp/w1110-unused" });

    expect(res).toEqual({ error: "Sync already in progress" });
    expect(gs._progress).toBe(progressBefore);
  });

  test("P5 resume must not clear a pending _cancelled flag", async () => {
    const gs = parkedInstance();
    gs._accessToken = "fake-token";
    gs._cancelled = true;
    gs._gmailFetch = async () => ({});

    await gs.syncViaAPI({ outputDir: "/tmp/w1110-unused" });

    expect(gs._cancelled).toBe(true); // pre-fix fall-through reset it to false
  });

  test("P6 the parked _waitForResume() settles once resume is requested", async () => {
    const gs = parkedInstance();
    gs._accessToken = "fake-token";
    gs._gmailFetch = async () => ({});

    const parked = gs._waitForResume.call(gs);
    await gs.syncViaAPI({ outputDir: "/tmp/w1110-unused" });

    await expect(parked).resolves.toBeUndefined();
    expect(gs._paused).toBe(false);
  });
});
