# YOY Chat Link — E2E Rig 診斷報告 (2026-09-15)

## 環境
- Relay: https://relay.yoyai.io (Cloudflare Workers) — HTTP 200, WS 426 正常
- Chat 頁: https://chat.yoyai.io — HTTP 200
- 測試對象: src/chatroom/yoy-link.js (1,240 行) + relay.yoyai.io 生產基礎設施

## 測試結果總覽
| Phase | 場景 | 結果 |
|---|---|---|
| P1 | phone->desktop WS 消息直達 | PASS |
| P2 | desktop->phone HTTP API 投遞 | PASS (sent:1, 零重複) |
| P3 | 斷線/重連/離線隊列/3次快速斷連 | 0 storm 重現 |
| P4 | 100 條消息壓力測試 | 100/100 零丟失、零重複、順序完整 |
| P5 | 完整邀請->註冊->消息->回覆->清理迴路 (真 handler) | 7/7 PASS |
| P6 | 兩部電話 group chat（轉發+廣播+隔離+零重複） | 8/8 PASS |

## 已確認健康
1. Cloudflare relay 基礎設施完全運作 — WS room、HTTP send API、status 廣播全部正常
2. 零丟失/零重複/順序 — 100 條壓力測試全綠
3. Storm 病源已死 — P3 重現當年場景，0 次 status storm。30s ping + 30s cap + 1.5x backoff 有效
4. Group chat 轉發正確 — A 發 B 見到、AI 回覆兩部都收到、每部恰好一次
5. 裝置隔離 — B 斷線唔影響 A
6. 安全閘 — Connection Gate、單次 invite、5 機上限全部生效

## 結論
Chat Link 核心（relay + handler）而家係穩定嘅。當年 disable 嘅三個原因
（storm、配額、撈亂）已經全部有 code 修復在位，rig 實測全部通過。
可以安全 re-enable 做 R&D。

## 下一步
1. 真 Chrome headless 開 chat.yoyai.io 做 phone-side UI 驗證
2. Re-enable YOY_LINK_ENABLED=true 喺 feature branch 測真 desktop 整合
3. Boss 真電話 human verification


---

# phone-roundtrip-e2e.js — 可重跑 R5 驗證 (2026-10-24)

**背景：** 之前 "T0–T9 全綠" 嘅報告係用一次性 heredoc 產生，從未入 repo ——
不可重跑、不可審計，而且當時跑嘅係 CHAT_LOCAL（本地 chat.js 有
`token_rotated`-is-registration-proof 嘅腰帶，遮住了真正壞咗嘅 `registered_ok`）。
本檔取代佢：所有結論都由**真 relay 往返**產生。

## 跑法
```bash
node scripts/chat-link-rig/phone-roundtrip-e2e.js --json evidence.json
# 或
npm run rig:phone-roundtrip
```

## 案例（真 relay `wss://relay.yoyai.io/ws` + `/api/send/`）
| ID | 名稱 | 證明咩 |
|---|---|---|
| T1 | relay_reachable | phone role socket 能入房 |
| T2 | dead_room_honest | dead room HTTP 200 `{sent:0}` 但 `deliverConfirmed` 報 `ok:false`（唔再靜靜當成功） |
| T3 | bare_post_dropped | **bare control frame body 被 relay 剝空**：relay 回 `sent:1` 但 phone 收到 `{type:"message", text:""}`，gate 唔開 → 正是「掃完碼冇下文」 |
| T4 | envelope_understood | `{text: JSON{yoyControl}}` 信封令 phone gate 打開（修復生效） |
| T5 | rotation_passthrough | 預先建好嘅字串信封不會被二次包裹（token_rotated 安全） |
| T6 | late_join_retry | phone 於重試中途才入房，投遞仍成功（真實「phone 仍留在舊房」場景） |

## 2026-10-24 06:01Z 實測結果
`VERDICT: ALL PASS (6/6)` — 10,129ms，HEAD `c87af640`。

## 重要發現（live probe，推翻舊假設）
relay 對 bare frame **唔止**係「冇 yoyControl 標籤」，而係**整個 body 被剝走**：
```
POST /api/send/<room> {"type":"registered_ok","deviceId":"probe"}
-> {"sent":1,"phones":1}                       (relay 當成功)
phone 收到: {"type":"message","from":"desktop","text":"","id":"srv_..."}   (payload 消失)
```
即：任何繞過 `deliverConfirmed()` 直接 POST 控制框嘅地方，都會做出
「成功但空白」嘅氣泡 —— 必須一律經 `deliverConfirmed()` / `controlEnvelope()`。
