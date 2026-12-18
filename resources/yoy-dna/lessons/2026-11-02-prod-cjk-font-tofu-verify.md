# [media] Charts and images with CJK text — look at the output before delivering it, or you ship hollow boxes

## Task
Generate a chart, image or PDF that contains Chinese (or Japanese / Korean) text. The command reports success and the file exists — but the text is unreadable.

## Solution
- **Know the symptom**: every CJK character renders as a hollow box (□ □ □) while Latin letters and digits are fine. That means the renderer cannot find a font with CJK coverage.
- **Name the font before generating**: on macOS use PingFang SC / Hiragino Sans GB; on Windows use Microsoft JhengHei (微軟正黑體) / Microsoft YaHei. Register the family, not just a style.
- **Verify visually before delivery**: open the produced file and look at one page or one frame. "The command exited 0" and "the label is readable" are different claims.
- **A wrong-looking delivery costs more than a slower one**: the user cannot use a chart whose labels are boxes, and a retry after delivery wastes the whole round trip.
