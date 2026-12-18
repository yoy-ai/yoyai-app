# [desktop-automation] Menu actions need a named path or a keyboard shortcut, not visual hunting

## Task
Operate any desktop application's menu, formatting or editing feature.

## Solution
**Use a named path or a keyboard shortcut. Never click around by eye.**

1. **Take the exact menu path** (Format > Character, Data > Pivot Table) and go straight there. Hunting menus across applications is the most prolific failure family in desktop benchmarks.
2. **Reach formatting dialogs by keyboard**: `Ctrl+1` (cell format), `F4` (position and size), `Ctrl+H` (find and replace), `Ctrl+Shift+O` (bookmark manager).
3. **Select precisely before acting**: `Ctrl+A` for all, triple-click for a paragraph, `Ctrl+click` for multiple. Do not modify anything until the selection is right.
4. **Open the dialog first, confirm every value, then apply.** Do not trust a one-glance guess at a toolbar button.
5. **After the change, press Escape to deselect**, verify visually, then save.
