/**
 * shell-preflight/inline-payload.js — when the script you handed to `node -e` /
 * `python3 -c` stopped being a script, and bash started reading it as SHELL.
 *
 * [P3-204 2026-11-02 fleet audit] The syntax guard could already name an
 * unpaired quote and a collapsed `\n` heredoc. It could not name the remaining
 * shape, so both of these rows fell through to the generic tail:
 *
 *   "FIX: one token in that line is in the wrong place (a quote, paren, redirect
 *    or operator). Fix THAT offset."
 *
 *   1. Brian 2026-11-02T05:25:30Z (~/YOY/deploy-main, `bash -n` line 32
 *      "syntax error near unexpected token `('"), command = `cd … && node -e '<84
 *      lines of JS>'`. The JS comment `// … the BROWSER's ──` closed the
 *      single-quoted payload eight lines into it; `node` never saw line 9. Every
 *      line after that went to bash as shell, so the error bash reports on line
 *      32 (`page.evaluate()/page.$$eval(),`) is the payload, not the defect. The
 *      hint told the model to repair line 32 — i.e. to edit its own JavaScript
 *      as if it were shell.
 *
 *   2. Brian 2026-11-02T07:51:52Z (`bash -n` line 4), command = `… ; python3 -c
 *      ` + a real newline + `import json,sys` … The flag ended the line, so its
 *      argument never existed: bash ran `python3 -c` (missing argument) and then
 *      executed the Python as shell commands, and complained about the first
 *      parenthesis on line 4 — a Python line. Same false lead, one level up.
 *
 * Both are measurable from the bytes + bash's own message, so the guard can say
 * which line is downstream noise and which shape cannot go wrong. Nothing here
 * decides whether a command is safe — it only explains a parse failure bash has
 * already refused.
 *
 * Contract: pure, zero dependencies, never throws, and returns null whenever the
 * evidence does not prove one of the two shapes (the generic tail stays).
 */

const _INTERP = "node|python3?|perl|ruby|osascript|deno|bun";

/** 1-based line:column for an offset in the command text. */
function _lineCol(command, index) {
  let line = 1;
  let col = 1;
  for (let i = 0; i < index && i < command.length; i++) {
    if (command[i] === "\n") {
      line++;
      col = 1;
    } else col++;
  }
  return { line, col };
}

/** The line bash blamed, from "line 32: syntax error near unexpected token `('". */
function parseTokenErrorLine(errText) {
  const m = /line (\d+): syntax error near unexpected token/.exec(String(errText || ""));
  return m ? Number(m[1]) : 0;
}

/**
 * `python3 -c` / `node -e` with the script on the NEXT line: the flag takes its
 * argument from the same line, so there was never an argument to take.
 *
 * @param {string} command raw command
 * @param {number} errLine 1-based line bash complained about (0 when unknown)
 * @returns {{interp:string, flag:string, line:number, firstScriptLine:number, errLine:number}|null}
 */
function flagWithoutArgument(command, errLine) {
  if (typeof command !== "string" || !command.includes("\n")) return null;
  const lines = command.split("\n");
  const re = new RegExp("(^|[\\s;&|(])(" + _INTERP + ")\\s+(?:-{1,2}[\\w-]+\\s+)*" + "(-{1,2}[A-Za-z][\\w-]*)\\s*$");
  for (let i = 0; i < lines.length - 1; i++) {
    const m = re.exec(lines[i]);
    if (!m) continue;
    const flag = m[3];
    // Only flags that REQUIRE an argument in the same shell word.
    if (!/^-(c|e|p|E|r)$/.test(flag)) continue;
    let j = i + 1;
    while (j < lines.length && !lines[j].trim()) j++;
    if (j >= lines.length) continue;
    const script = lines.slice(j).join("\n");
    // The following lines must read like a program, not like more shell.
    if (!/(\w\s*\(|=\s|^\s*(def|const|let|import|from|require|function)\b)/m.test(script)) continue;
    const firstScriptLine = j + 1;
    // bash must have complained inside the pasted script, not on the flag line.
    if (errLine && errLine < firstScriptLine) continue;
    return { interp: m[2], flag, line: i + 1, firstScriptLine, errLine };
  }
  return null;
}

/**
 * A quoted inline payload whose string closed MID-WORD — the signature of an
 * accidental apostrophe inside the script, which ends the string and hands the
 * rest of the script to bash.
 *
 * @param {string} command raw command
 * @param {number} errLine 1-based line bash complained about (0 when unknown)
 * @returns {{interp:string, quote:string, openLine:number, openCol:number,
 *   closeLine:number, closeCol:number, snippet:string, errLine:number}|null}
 */
function payloadClosedEarly(command, errLine) {
  if (typeof command !== "string") return null;
  const re = new RegExp("(^|[\\s;&|(])(" + _INTERP + ")\\b(?:\\s+-{1,2}[^\\s'\"]+)*\\s+(['\"])", "g");
  let m;
  while ((m = re.exec(command)) !== null) {
    const q = m[3];
    const open = m.index + m[0].length - 1;
    let close = -1;
    if (q === "'") {
      close = command.indexOf("'", open + 1);
    } else {
      for (let i = open + 1; i < command.length; i++) {
        if (command[i] === "\\") {
          i++;
          continue;
        }
        if (command[i] === '"') {
          close = i;
          break;
        }
      }
    }
    if (close === -1) continue;
    const body = command.slice(open + 1, close);
    if (!body.includes("\n") || body.trim().length < 20) continue; // not a script
    const nextChar = command[close + 1] || "";
    // A quote that was meant to close the payload is followed by a space, `;`,
    // `|`, `&` or end of command. A letter or digit means it closed inside a
    // word — an apostrophe in prose or code, never a deliberate close.
    if (!/[A-Za-z0-9_]/.test(nextChar)) continue;
    const atOpen = _lineCol(command, open);
    const atClose = _lineCol(command, close);
    if (errLine && errLine <= atClose.line) continue; // nothing downstream to blame
    return {
      interp: m[2],
      quote: q,
      openLine: atOpen.line,
      openCol: atOpen.col,
      closeLine: atClose.line,
      closeCol: atClose.col,
      snippet: body.slice(-40).replace(/\n/g, " "),
      errLine,
    };
  }
  return null;
}

/**
 * Explain a `bash -n` token error that is really "the payload stopped being a
 * payload".
 *
 * @param {*} command raw command text
 * @param {*} errText bash -n's message as the guard rewrote it
 * @returns {{cause:string, fix:string}|null} null when no shape is proven
 */
function inlinePayloadDiagnosis(command, errText) {
  try {
    const cmd = typeof command === "string" ? command : "";
    if (!cmd.trim()) return null;
    const errLine = parseTokenErrorLine(errText);
    const early = payloadClosedEarly(cmd, errLine);
    if (early) {
      const name = early.quote === "'" ? "single quote (')" : 'double quote (")';
      return {
        cause:
          "CAUSE FOUND — the inline script you gave `" +
          early.interp +
          "` was closed EARLY. The " +
          name +
          " that opened it on line " +
          early.openLine +
          ", column " +
          early.openCol +
          " was closed by the one at line " +
          early.closeLine +
          ", column " +
          early.closeCol +
          " (`…" +
          early.snippet +
          "`), and it closed MID-WORD — the next character is part of the same word, which is what an accidental quote inside a script looks like. Everything after that point went to bash as SHELL, not to `" +
          early.interp +
          "`. So bash's own complaint on line " +
          (early.errLine || early.closeLine + 1) +
          " is a later line of YOUR script — it is downstream noise, not the cause.\n",
        fix:
          "FIX: do not repair line " +
          (early.errLine || early.closeLine + 1) +
          ". A " +
          name +
          " string cannot contain that character — no escape inside it will help. Remove or reword the quote, or wrap the script in " +
          (early.quote === "'" ? 'double quotes and escape every inner "' : "single quotes") +
          ", or (the shape that cannot go wrong) write the script with save_file and run `" +
          early.interp +
          " /path/script." +
          (early.interp === "node" || early.interp === "deno" || early.interp === "bun" ? "js" : "py") +
          "`.",
      };
    }
    const noArg = flagWithoutArgument(cmd, errLine);
    if (noArg) {
      return {
        cause:
          "CAUSE FOUND — `" +
          noArg.interp +
          " " +
          noArg.flag +
          "` on line " +
          noArg.line +
          " never received its script: the flag is the last thing on that line, and it takes its argument from the SAME line. So bash ran `" +
          noArg.interp +
          " " +
          noArg.flag +
          "` with nothing to run, then read the script that starts on line " +
          noArg.firstScriptLine +
          " as SHELL commands — bash's complaint" +
          (noArg.errLine ? " on line " + noArg.errLine : "") +
          " is one of those script lines, not the cause.\n",
        fix:
          "FIX: do not repair that line. Put the script on the same line as the flag (`" +
          noArg.interp +
          " " +
          noArg.flag +
          " '…'`, with no quote of the same kind inside), or (the shape that cannot go wrong) write it with save_file and run `" +
          noArg.interp +
          " /path/script." +
          (noArg.interp === "node" ? "js" : "py") +
          "`.",
      };
    }
    return null;
  } catch (_) {
    return null; // a diagnosis must never break the guard
  }
}

module.exports = { inlinePayloadDiagnosis, parseTokenErrorLine, flagWithoutArgument, payloadClosedEarly };
