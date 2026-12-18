// ═══════════════════════════════════════════════════════════════════════════
// nerve-memory-family.js — available-memory probe family, extracted from
// nerve-resilience.js (AME Cycle 644, 2026-11-04). Band is byte-verbatim:
//   • [P0 2026-10-28] "available, not free" doc block
//   • _vmStatWarned one-shot (a 30 s poll must not spam the log)
//   • _availableMemory() — darwin vm_stat reclaimable-pages probe
// Deps: none at module scope — os/child_process are lazily required inside the
// probe body; the one-shot warn state is module-local.
// ═══════════════════════════════════════════════════════════════════════════
/**
 * [P0 2026-10-28] Available memory, not "free" memory.
 *
 * `os.freemem()` on macOS reports ONLY truly-free pages — typically 2-5% of RAM
 * even on a healthy idle machine, because the rest sits in inactive/speculative
 * pages that the kernel hands back instantly. With a 10% critical threshold the
 * guard therefore fired on EVERY 30 s poll and unloaded the 1.3 GB embedder
 * child each time. Measured damage (fleet, 2026-10-28):
 *   - Brian 144 crash lines, David 160, Eric 187, Fay 86, HugoDay 2118
 *   - HugoDay tripped the 5-spawns/10-min breaker and gave up for the rest of
 *     the process: semantic recall silently OFF since 10:21
 *   - every turn after an unload paid a cold spawn, and a wedged child added
 *     the 60 s embed timeout -> the "no response" stalls Boss reported
 * Windows/Linux os.freemem() is closer to truth, so only darwin needs vm_stat.
 */
let _vmStatWarned = false; // one-shot: a 30 s poll must not spam the log

// [2026-12-06 P0] This probe used execFileSync — a SYNCHRONOUS child spawn inside a 30-second health poll. On David a
// provider call produced no log for 145 s while resource-guard went degraded and the turn died as "user-stop": the
// app was frozen, and the probe was part of how. A health probe must never be able to stall the loop it measures.
//
// The function stays synchronous for its callers, but it now returns a CACHED value that an async child refreshes
// (TTL 2 s). First call answers from os.freemem(); this process never spawns synchronously again.
let _cachedReclaimable = 0;
let _probeInFlight = false;
let _lastProbeAt = 0;
const PROBE_TTL_MS = 500; // the guard polls every 30 s; this only bounds how often we spawn

function _warnOnce(msg) {
  if (_vmStatWarned) return;
  _vmStatWarned = true;
  console.warn(msg);
}

function _refreshDarwinAvailableAsync() {
  if (_probeInFlight || Date.now() - _lastProbeAt < PROBE_TTL_MS) return;
  _probeInFlight = true;
  _lastProbeAt = Date.now();
  try {
    const { execFile } = require("child_process");
    execFile("vm_stat", { encoding: "utf8", timeout: 2000 }, (err, out) => {
      _probeInFlight = false;
      if (err || !out) {
        _warnOnce(
          "[resource-guard] vm_stat unavailable — resource guard is measuring raw os.freemem() (may under-report available memory): " +
            String((err && err.message) || err),
        );
        return;
      }
      try {
        const pageSize = Number((out.match(/page size of (\d+)/) || [])[1]) || 16384;
        const grab = (label) => {
          const m = out.match(new RegExp(label + ":\\s+(\\d+)\\."));
          return m ? Number(m[1]) * pageSize : 0;
        };
        // Kernel-reclaimable the moment anyone asks for it.
        const reclaimable = grab("Pages free") + grab("Pages inactive") + grab("Pages speculative");
        if (reclaimable > 0) _cachedReclaimable = reclaimable;
      } catch (parseErr) {
        _warnOnce("[resource-guard] vm_stat output unparsable — falling back to os.freemem()");
      }
    });
  } catch (e) {
    _probeInFlight = false;
    _warnOnce("[resource-guard] vm_stat spawn failed — falling back to os.freemem(): " + ((e && e.message) || e));
  }
}

function _availableMemory() {
  const os = require("os");
  const total = os.totalmem();
  let free = os.freemem();
  if (process.platform === "darwin") {
    _refreshDarwinAvailableAsync(); // never blocks; the value lands for the next poll
    if (_cachedReclaimable > free) free = _cachedReclaimable;
  }
  return { total, free, freePct: total > 0 ? free / total : 1 };
}

module.exports = { _availableMemory };