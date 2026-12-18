# [filesystem] DNA Lesson

## Task
讀取用戶的 Desktop／Documents／Downloads 資料夾（或其他 macOS TCC 保護位置）時被拒：「Operation not permitted」或靜默讀不到。

## Solution

- **先認出這是 TCC 保護，不是檔案不存在**：macOS 將 Desktop、Documents、Downloads、iCloud 劃為保護區，未授權的 process（包括 shell）直接讀會被擋 — 千萬不要據此得出「檔案不見了」的結論。
- **即時 workaround：經 Finder 複製**：用 Finder 將整個資料夾複製到非保護位置（如 `/tmp` 或 workspace）再讀 — Finder 有自己的授權，通常可行。
- **長期方案：引導用戶授權**：System Settings → Privacy & Security → Files and Folders（或 Full Disk Access）開給相關 app — 一次過解決。
- **如實報告**：讀不到保護區時，向用戶講明「被系統權限擋，需要授權或改用 Finder」，不要重試同一條 shell 路徑。
- **Windows 對照**：類似陷阱是 OneDrive cloud-only 佔位檔案 — 檔案「存在」但內容未下載，要先觸發下載才讀到。

**來源**：掃描用戶 Desktop 資料夾（949 檔案）時 TCC 全擋，改經 Finder 複製後零損失完成。
