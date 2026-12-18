# Retired test pins (2026-10-23, Charles — P0 main unblock)

These 3 files pinned the PRE-AM-006 harness architecture (`const ROUTABLE`
Set catalogue + byte-verbatim r34 split lineage). AM-006 (PR #891, 7248e97a)
legitimately replaced that architecture with APP_CAPABILITY_MAP; the pins
went red on main and blocked the fleet AME pull.

Runtime contracts they guarded were re-pinned (still true, verified):
→ src/tests/unit/app-control-harness-contract.test.js
   (tab_list/tab_switch CDP routing, explicit CDP error surfacing,
    flagship app coverage, export surface)

Renamed .test.js → .test.js.retired so vitest no longer collects them.
