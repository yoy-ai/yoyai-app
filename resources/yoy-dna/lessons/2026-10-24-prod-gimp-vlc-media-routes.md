# [desktop-automation] DNA Lesson

## Task
用圖像或影片工具做縮放、旋轉、色彩調整、濾鏡、格式轉換。

## Solution
**GIMP 開圖**
File > Open → 在 location 欄輸入完整路徑 → Enter。
出現「Convert to built-in color profile」對話框照按 Convert。

**縮放**
Image > Scale Image 改整張圖（輸入精確寬高；點鎖鏈 icon 可解鎖比例）。
只想改畫布用 Image > Canvas Size。

**旋轉／翻轉**
Image > Transform > Rotate 90 / Flip Horizontally。

**色彩**
Colors > Hue-Saturation / Color Balance / Brightness-Contrast / Desaturate / Curves。
每個 dialog 設完要按 OK，否則不會套用。

**濾鏡**
Filters > Blur > Gaussian Blur 等。設值 → OK。

**透明**
Layer > Transparency > Add Alpha Channel。

**匯出**
File > Export As。GIMP 的 Save 只存 .xcf；輸出 PNG/JPG 要用 Export，格式由副檔名決定。

**VLC：旋轉／翻轉並存成新檔**
用 Tools > Effects and Filters 的 Video > Transform 設定，
再用 Convert/Save 把效果**烘焙**進新檔。只開 filter 不會改變檔案本身。

**完成前**
用檔案存在性 + 尺寸／時長核對，不要只信預覽畫面。
