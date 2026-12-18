# [integration] Telegram callback queries have no top-level message

## Task
Write or maintain a Telegram bot update handler (long polling or webhook) that supports inline buttons (callback queries).

## Solution
- **A `callback_query` update has no top-level `.message` field** — the message lives at `update.callback_query.message`.
- **An early-return guard like `if (!update.message) return` at the top of the handler silently drops every button press**: the user taps, nothing happens, no error is raised, and it is very hard to trace.
- **Dispatch correctly**: switch on `Object.keys(update)[0]` (`message` / `callback_query` / `edited_message` …) and handle each shape separately. Always call `answerCallbackQuery` after handling a callback, or the client keeps showing a spinner.
- **When debugging a button flow, log the full update JSON first** and write the branch against the real shape — never guess the payload from memory.
- **The same trap exists on other platforms**: inline keyboards and widget actions have different update shapes from plain text messages. The actual payload is always the reference.
