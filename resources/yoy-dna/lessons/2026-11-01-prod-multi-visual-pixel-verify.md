# [desktop-automation] When the result is visual, the acceptance test is the final screen

## Task
A task whose result is judged by what appears on screen: setting the wallpaper, arranging windows, changing a theme.

## Solution
**The acceptance criterion is the final screen, not the action taken.**

1. Perform the action precisely: the exact file, the exact position, the exact size.
2. **Wallpaper**: right-click the exact image file > Set as Wallpaper, or Settings > Background and choose that file.
3. **Window layout**: place each window exactly as the task describes — not approximately.
4. **Before reporting done, take a screenshot and check the final screen point by point against the request.**
5. If it does not match, keep adjusting. Do not report completion first and verify afterwards.
