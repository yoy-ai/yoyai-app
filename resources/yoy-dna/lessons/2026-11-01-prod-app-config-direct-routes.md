# [desktop-automation] Go straight to an app's settings route instead of hunting through its UI

## Task
Change a setting in any application: a browser, an editor, a media player, a mail client.

## Solution
**Use the direct route. Do not walk the UI page by page looking for it.**

1. **Browser settings have direct URLs**: `chrome://settings`, `chrome://settings/appearance`, `chrome://settings/content/...` typed in full. Do not hunt visually.
2. **Editors have a command palette**: `Ctrl+Shift+P` (or `Cmd+Shift+P`), then the exact command name — for example "Preferences: Open User Settings (JSON)". In a settings JSON, add the exact key with the exact value and nothing extra.
3. **Advanced settings usually hide behind an "All" switch** (a media player's Tools > Preferences > All, for example), plus a search box that takes the exact option name.
4. **Toggle once**, then confirm the resulting state visually — the switch position and any "applied" message.
5. **Verify the change persists**: reopen the settings page after saving and confirm the value is still there; if the documentation says restart, restart and check again.
6. **Never touch neighbouring settings.** Anything the task did not name stays untouched — including on the way past.
