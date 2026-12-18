# [security] DNA Lesson

## Task
準備公開一個 repo／網站／任何對外 artifact 之前，掃描個人資料與憑證洩漏。

## Solution

- **重點掃 placeholder／示例欄位**：真實 chat ID、電話、email、用戶名最常被當「例子」硬編碼（`placeholder="e.g. 6123456789"`）— 全部換成公認假值（`123456789`、`example@example.com`）。「看似示例」和「真實資料」要用上下文驗證分辨，不能只看格式。
- **掃硬編碼機器路徑與內部標識**：`/Users/真實用戶名/...`、公司內部 URL、內部專案名 — 換 generic 寫法。
- **git 歷史也要掃**：之前 commit 過的 token／密碼，就算現版刪了仍在歷史裡（`git log -p | grep -iE 'token|key|secret'`）。
- **公開前最後一查可見性**：確認 repo／網站實際對外狀態（404 = 仍未公開），公開的一刻才是不歸路 — 修要趕在公開前。
- **修復三處同步**：主 repo＋fork/mirror＋live source 副本一起修 — 改一邊漏兩邊等於沒修。

**來源**：公開前審計發現用戶真實 Telegram chat ID 硬編碼在表單 placeholder 兩處、真實機器路徑三處 — 及時清除，零外洩。
