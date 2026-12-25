// telegram-backlog-guard.js
// [2026-11-01] Pure decision helper for the poll backlog guard. LIFTED out of
// telegram.js the same day the guard landed: the fix was right, but its 37
// inline lines pushed the head over the r37 G5 red line (40,960B → 42,308B),
// so the logic moved here and the poll loop keeps only the call.
//
// Why the guard exists: after downtime Telegram re-delivers up to 24h of
// pending updates. Handling them means the agent answers day-old messages as
// if they were live — the 2026-11-01 replay incident. Two independent tests
// decide "history, not conversation":
//   a) the first poll after boot carrying an abnormally large batch → backlog
//   b) an individual update whose message date is older than STALE_MAX_AGE_SEC
// Either way the update is SKIPPED but the offset still advances, so Telegram
// stops re-delivering it: nothing is answered and nothing replays.

const STALE_MAX_AGE_SEC = 15 * 60; // 15 min — a live poll is 1-2s
const BOOT_BATCH_MAX = 15; // a normal burst is far smaller

/**
 * Partition a getUpdates batch into "handle now" and "skip as history".
 * @param {Array} updates raw `data.result` from getUpdates
 * @param {{bootPoll?: boolean, nowSec?: number, lastPollOkSec?: number}} [opts]
 * @returns {{handle: Set<number>, skippedCount: number, oldestSkippedAgeSec: number, bootBacklog: boolean}}
 */
function planBacklogSweep(updates, opts = {}) {
  const list = Array.isArray(updates) ? updates : [];
  const bootPoll = opts.bootPoll === true;
  const nowSec = Number.isFinite(opts.nowSec) ? opts.nowSec : Math.floor(Date.now() / 1000);
  const bootBacklog = bootPoll && list.length > BOOT_BATCH_MAX;
  // [2026-12-25 ROOT FIX — Boss msg skipped on Brian] The stale rule fired on a
  // LIVE message whose delivery was delayed by OUR OWN poll outage (Telegram poll
  // errors for minutes): 16-min-old owner message → skipped as "history".
  // Stale = backlog only when the poll loop itself was also down
  // (lastPollOkSec older than STALE_MAX_AGE_SEC). When polling was healthy, the
  // message is delayed live traffic → handle it. Omitted lastPollOkSec (old
  // callers/tests) → Infinity → original behaviour.
  const _prevOk = Number.isFinite(opts.lastPollOkSec) ? opts.lastPollOkSec : 0;
  const _pollGapSec = _prevOk > 0 ? Math.max(0, nowSec - _prevOk) : Infinity;
  const handle = new Set();
  let skippedCount = 0;
  let oldestSkippedAgeSec = 0;
  for (const u of list) {
    if (!u || typeof u !== "object") continue;
    const msg = u.message || u.edited_message || u.channel_post || null;
    const date = msg && msg.date ? msg.date : 0;
    const ageSec = date ? nowSec - date : 0;
    const stale = date > 0 && ageSec > STALE_MAX_AGE_SEC && _pollGapSec > STALE_MAX_AGE_SEC;
    if (bootBacklog || stale) {
      skippedCount++;
      if (ageSec > oldestSkippedAgeSec) oldestSkippedAgeSec = ageSec;
    } else {
      handle.add(u.update_id);
    }
  }
  return { handle, skippedCount, oldestSkippedAgeSec, bootBacklog };
}

/** The one log line the guard emits when it skipped anything (else empty). */
function backlogSkipNotice(plan, handledCount) {
  if (!plan || !plan.skippedCount) return "";
  const oldest = plan.oldestSkippedAgeSec ? `, oldest ${Math.round(plan.oldestSkippedAgeSec / 60)}min` : "";
  const boot = plan.bootBacklog ? " [boot backlog]" : "";
  return (
    `[Telegram] 🛡️ BACKLOG GUARD — skipped ${plan.skippedCount} old update(s) ` +
    `(handled ${handledCount}${oldest})${boot} — no history replay`
  );
}

module.exports = { planBacklogSweep, backlogSkipNotice, STALE_MAX_AGE_SEC, BOOT_BATCH_MAX };
