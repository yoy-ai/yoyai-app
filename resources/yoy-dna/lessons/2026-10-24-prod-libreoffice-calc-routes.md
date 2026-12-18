# [desktop-automation] DNA Lesson

## Task
用試算表做計算、填值、排序、篩選、圖表、樞紐分析、條件格式。

## Solution
**去指定範圍**
點左上 Name Box（顯示 A1）→ 打範圍比如 B1:E30 → Enter。不要拖選大範圍。

**一次填多格**
選好範圍 → 輸入值 → Ctrl+Enter（整批填入）。

**複製與公式**
向下填 = Ctrl+D。公式直接打 `=SUM(A1:A10)` / `=AVERAGE()` / `=IF()` / `=VLOOKUP()`，
Enter 後要看結果格是數值還是錯誤，不要假設成功。

**格式化**
Ctrl+1 開 Format Cells（數字、字型、框線、對齊）。貨幣、百分比、小數位都在這裡設。

**排序／篩選**
先選資料 → Data > Sort（指定 key 欄與升降）或 Data > AutoFilter。

**圖表**
選資料範圍 → Insert > Chart → 在精靈選類型 → 設標題與軸 → Finish。

**樞紐分析**
點資料內任何一格 → Data > Pivot Table → Current selection → 拖欄位到列／欄／值。

**條件格式**
選範圍 → Format > Conditional > Condition，設條件與樣式。

**存檔**
Ctrl+S。出現「Keep current format」對話框（xlsx）要選「Use Excel 2007-365!」保住格式。

**完成前**
受影響的儲存格要肉眼見到新數值；圖表要真的出現在工作表上（不是只信自己打過）。
