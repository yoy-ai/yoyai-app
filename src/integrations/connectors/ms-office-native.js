// ============================================
// YOYAI MS Office Native Connector
// Controls locally installed Microsoft Office apps
// Mac: via AppleScript (osascript)
// Windows: via Python win32com
// No internet, no API key — just your local Office install
// ============================================

const BaseConnector = require("../base-connector");
const { exec, execFile } = require("child_process");

// INTEGR-01: resolve Python the same way the rest of YOY does (bundled/venv/system).
// Bare "python" is broken on prod Windows: the WindowsApps alias opens the Store.
let findPython = null;
try {
  findPython = require("../../runtime/python-resolver").findPython;
} catch (_) {
  findPython = null;
}
const path = require("path");
const os = require("os");
const boundary = require("../../runtime/util/boundary-fs");
const { applyMsOfficeExcelMethods } = require("./ms-office-excel-methods.js"); // AME u276 seam-1

const IS_MAC = process.platform === "darwin";
const IS_WIN = process.platform === "win32";

class MsOfficeNativeConnector extends BaseConnector {
  constructor() {
    super("ms-office-native", {
      name: "MS Office (Native)",
      category: "productivity",
      authType: "none",
      description:
        "Control locally installed Microsoft Office apps (Word, Excel, PowerPoint, Outlook) directly — no internet, no API key, no sign-up needed. Uses AppleScript on Mac and Python win32com on Windows.",
      requiredFields: [],
      tools: [
        {
          name: "word_export_pdf",
          description: "Export a Word document (.docx) to PDF. The file must already exist on disk.",
          parameters: {
            type: "object",
            properties: {
              inputPath: {
                type: "string",
                description: "Full path to the .docx file",
              },
              outputPath: {
                type: "string",
                description: "Full path for the output PDF file",
              },
            },
            required: ["inputPath", "outputPath"],
          },
        },
        {
          name: "word_create_document",
          description: "Create a new Word document with the given text content and save it to disk.",
          parameters: {
            type: "object",
            properties: {
              content: {
                type: "string",
                description: "Text content for the document",
              },
              outputPath: {
                type: "string",
                description: "Full path to save the .docx file",
              },
            },
            required: ["content", "outputPath"],
          },
        },
        {
          name: "word_find_replace",
          description:
            "Open a Word document, replace all occurrences of a text string with another, then save and close.",
          parameters: {
            type: "object",
            properties: {
              filePath: {
                type: "string",
                description: "Full path to the .docx file",
              },
              findText: { type: "string", description: "Text to search for" },
              replaceText: { type: "string", description: "Replacement text" },
            },
            required: ["filePath", "findText", "replaceText"],
          },
        },
        {
          name: "excel_read_range",
          description: "Read a range of cells from an Excel spreadsheet and return as a JSON array.",
          parameters: {
            type: "object",
            properties: {
              filePath: {
                type: "string",
                description: "Full path to the .xlsx file",
              },
              sheetName: {
                type: "string",
                description: "Name of the worksheet",
              },
              rangeAddress: {
                type: "string",
                description: 'Cell range, e.g. "A1:D10"',
              },
            },
            required: ["filePath", "sheetName", "rangeAddress"],
          },
        },
        {
          name: "excel_write_range",
          description: "Write values to a cell range in an Excel spreadsheet and save the file.",
          parameters: {
            type: "object",
            properties: {
              filePath: {
                type: "string",
                description: "Full path to the .xlsx file",
              },
              sheetName: {
                type: "string",
                description: "Name of the worksheet",
              },
              rangeAddress: {
                type: "string",
                description: 'Starting cell or range, e.g. "A1" or "B2:D4"',
              },
              valuesJson: {
                type: "string",
                description: "JSON string of a 2D array of values, e.g. [[1,2],[3,4]]",
              },
            },
            required: ["filePath", "sheetName", "rangeAddress", "valuesJson"],
          },
        },
        {
          name: "excel_export_pdf",
          description: "Export an Excel workbook (or a specific sheet) to PDF.",
          parameters: {
            type: "object",
            properties: {
              filePath: {
                type: "string",
                description: "Full path to the .xlsx file",
              },
              outputPath: {
                type: "string",
                description: "Full path for the output PDF file",
              },
              sheetName: {
                type: "string",
                description: "(Optional) Name of specific sheet to export. Leave empty to export all sheets.",
              },
            },
            required: ["filePath", "outputPath"],
          },
        },
        {
          name: "excel_run_macro",
          description: "Run a named VBA macro in an Excel workbook.",
          parameters: {
            type: "object",
            properties: {
              filePath: {
                type: "string",
                description: "Full path to the .xlsm file",
              },
              macroName: {
                type: "string",
                description: 'Name of the VBA macro to run (e.g. "Module1.MyMacro")',
              },
            },
            required: ["filePath", "macroName"],
          },
        },
        {
          name: "powerpoint_export_pdf",
          description: "Export a PowerPoint presentation to PDF.",
          parameters: {
            type: "object",
            properties: {
              filePath: {
                type: "string",
                description: "Full path to the .pptx file",
              },
              outputPath: {
                type: "string",
                description: "Full path for the output PDF file",
              },
            },
            required: ["filePath", "outputPath"],
          },
        },
        {
          name: "powerpoint_add_slide",
          description: "Add a new slide with a title and bullet-point content to an existing PowerPoint presentation.",
          parameters: {
            type: "object",
            properties: {
              filePath: {
                type: "string",
                description: "Full path to the .pptx file",
              },
              slideTitle: {
                type: "string",
                description: "Title text for the new slide",
              },
              slideContent: {
                type: "string",
                description: "Bullet point content (each line becomes a bullet)",
              },
            },
            required: ["filePath", "slideTitle", "slideContent"],
          },
        },
        {
          name: "outlook_send_email",
          description: "Send an email using the locally installed Outlook client. No SMTP setup needed.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string", description: "Recipient email address" },
              subject: { type: "string", description: "Email subject line" },
              body: { type: "string", description: "Email body text" },
              cc: {
                type: "string",
                description: "(Optional) CC email addresses, comma-separated",
              },
            },
            required: ["to", "subject", "body"],
          },
        },
        {
          name: "outlook_get_calendar",
          description: "Get upcoming calendar events from the local Outlook client.",
          parameters: {
            type: "object",
            properties: {
              daysAhead: {
                type: "number",
                description: "Number of days ahead to look for events (default: 7)",
                default: 7,
              },
            },
            required: [],
          },
        },
        {
          name: "batch_convert_to_pdf",
          description: "Convert all Office files of a given type in a folder to PDF.",
          parameters: {
            type: "object",
            properties: {
              folderPath: {
                type: "string",
                description: "Full path to the folder containing the files",
              },
              fileExtension: {
                type: "string",
                description: "File extension to convert: docx, xlsx, or pptx",
              },
            },
            required: ["folderPath", "fileExtension"],
          },
        },
      ],
    });
  }

  async testConnection() {
    if (!IS_MAC && !IS_WIN) {
      return {
        success: false,
        message: "MS Office Native connector only supports macOS and Windows.",
      };
    }

    if (IS_MAC) {
      return new Promise((resolve) => {
        exec(
          'osascript -e "application id \\"com.microsoft.Word\\" is running"',
          { windowsHide: true, timeout: 5000 },
          (err, stdout) => {
            if (err) {
              resolve({
                success: true,
                message: "MS Office (Native) ready on macOS. Microsoft Office apps will be launched as needed.",
              });
            } else {
              const wordRunning = stdout.trim() === "true";
              resolve({
                success: true,
                message: wordRunning
                  ? "Microsoft Word is running and ready."
                  : "MS Office (Native) ready. Office apps will be launched as needed.",
              });
            }
          },
        );
      });
    }

    if (IS_WIN) {
      return new Promise((resolve) => {
        const pyExe = this._resolvePythonExe();
        execFile(pyExe, ["-c", "import win32com.client; print('ok')"], { windowsHide: true, timeout: 8000 }, (err) => {
          if (err) {
            resolve({
              success: false,
              message: `Python win32com not found in ${pyExe}. Install pywin32: "${pyExe}" -m pip install pywin32`,
            });
          } else {
            resolve({
              success: true,
              message: "MS Office (Native) ready on Windows via Python win32com.",
            });
          }
        });
      });
    }
  }

  // ──────────────────────────────────────────────────────────
  // Tmp-script exec — single owner (AppleScript Mac / win32com Windows)
  // ──────────────────────────────────────────────────────────
  // Both helpers carried byte-identical write-tmp → execFile → unlink → trim
  // copies; tmpFile is process-generated, never caller input.
  async _runTmpScript(cmd, tag, code, ext, timeoutMs) {
    return new Promise((resolve, reject) => {
      const tmpFile = path.join(os.tmpdir(), `yoy-${tag}-${Date.now()}.${ext}`);
      boundary.write(tmpFile, code);
      execFile(cmd, [tmpFile], { windowsHide: true, timeout: timeoutMs }, (err, stdout, stderr) => {
        boundary.unlinkCb(tmpFile, () => {});
        if (err) reject(new Error(stderr || err.message));
        else resolve(stdout.trim());
      });
    });
  }

  async _runAppleScript(script) {
    return this._runTmpScript("osascript", "as", script, "applescript", 30000);
  }

  // ──────────────────────────────────────────────────────────
  // Python win32com helper (Windows)
  // ──────────────────────────────────────────────────────────
  // Resolve the Python binary the rest of YOY uses: $PYTHON override, then
  // bundled portable runtime, then YOY venv, then system candidates.
  _resolvePythonExe() {
    if (process.env.PYTHON) return process.env.PYTHON;
    try {
      return (findPython() || {}).bin || "python";
    } catch (_) {
      return "python";
    }
  }

  async _runPythonScript(pyCode) {
    return this._runTmpScript(this._resolvePythonExe(), "office", pyCode, "py", 60000);
  }

  async executeTool(toolName, args) {
    this.loadCredentials();

    if (!IS_MAC && !IS_WIN) {
      return {
        error: "MS Office Native connector only supports macOS and Windows.",
      };
    }

    try {
      switch (toolName) {
        case "word_export_pdf":
          return await this._wordExportPdf(args.inputPath, args.outputPath);
        case "word_create_document":
          return await this._wordCreateDocument(args.content, args.outputPath);
        case "word_find_replace":
          return await this._wordFindReplace(args.filePath, args.findText, args.replaceText);
        case "excel_read_range":
          return await this._excelReadRange(args.filePath, args.sheetName, args.rangeAddress);
        case "excel_write_range":
          return await this._excelWriteRange(args.filePath, args.sheetName, args.rangeAddress, args.valuesJson);
        case "excel_export_pdf":
          return await this._excelExportPdf(args.filePath, args.outputPath, args.sheetName);
        case "excel_run_macro":
          return await this._excelRunMacro(args.filePath, args.macroName);
        case "powerpoint_export_pdf":
          return await this._powerpointExportPdf(args.filePath, args.outputPath);
        case "powerpoint_add_slide":
          return await this._powerpointAddSlide(args.filePath, args.slideTitle, args.slideContent);
        case "outlook_send_email":
          return await this._outlookSendEmail(args.to, args.subject, args.body, args.cc);
        case "outlook_get_calendar":
          return await this._outlookGetCalendar(args.daysAhead || 7);
        case "batch_convert_to_pdf":
          return await this._batchConvertToPdf(args.folderPath, args.fileExtension);
        default:
          return { error: `Unknown MS Office Native tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `MS Office error: ${e.message}` };
    }
  }

  // ──────────────────────────────────────────────────────────
  // WORD
  // ──────────────────────────────────────────────────────────
  async _wordExportPdf(inputPath, outputPath) {
    if (IS_MAC) {
      const script = `
tell application "Microsoft Word"
  set theDoc to open POSIX file "${inputPath}"
  save as theDoc file name "${outputPath}" file format format PDF
  close theDoc saving no
end tell`;
      await this._runAppleScript(script);
    } else {
      const py = `
import win32com.client, os
w = win32com.client.Dispatch("Word.Application")
w.Visible = False
doc = w.Documents.Open(r"${inputPath.replace(/\\/g, "\\\\")}")
doc.SaveAs(r"${outputPath.replace(/\\/g, "\\\\")}", 17)
doc.Close(False)
w.Quit()
print("ok")
`;
      await this._runPythonScript(py);
    }
    return {
      success: true,
      message: `Word document exported to PDF: ${outputPath}`,
    };
  }

  async _wordCreateDocument(content, outputPath) {
    if (IS_MAC) {
      const escaped = content.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const script = `
tell application "Microsoft Word"
  set newDoc to make new document
  set content of text object of active document to "${escaped}"
  save as newDoc file name "${outputPath}"
  close newDoc saving no
end tell`;
      await this._runAppleScript(script);
    } else {
      const py = `
import win32com.client
w = win32com.client.Dispatch("Word.Application")
w.Visible = False
doc = w.Documents.Add()
doc.Content.Text = """${content.replace(/"/g, '\\"')}"""
doc.SaveAs(r"${outputPath.replace(/\\/g, "\\\\")}")
doc.Close(False)
w.Quit()
print("ok")
`;
      await this._runPythonScript(py);
    }
    return { success: true, message: `Document created: ${outputPath}` };
  }

  async _wordFindReplace(filePath, findText, replaceText) {
    if (IS_MAC) {
      const script = `
tell application "Microsoft Word"
  set theDoc to open POSIX file "${filePath}"
  set myFind to find object of text object of theDoc
  execute find myFind find text "${findText.replace(/"/g, '\\"')}" replace with "${replaceText.replace(/"/g, '\\"')}" replace replace all
  save theDoc
  close theDoc saving yes
end tell`;
      await this._runAppleScript(script);
    } else {
      const py = `
import win32com.client
w = win32com.client.Dispatch("Word.Application")
w.Visible = False
doc = w.Documents.Open(r"${filePath.replace(/\\/g, "\\\\")}")
find = doc.Content.Find
find.ClearFormatting()
find.Replacement.ClearFormatting()
find.Execute(FindText="${findText.replace(/"/g, '\\"')}", ReplaceWith="${replaceText.replace(/"/g, '\\"')}", Replace=2)
doc.Save()
doc.Close()
w.Quit()
print("ok")
`;
      await this._runPythonScript(py);
    }
    return {
      success: true,
      message: `Find/Replace complete. "${findText}" → "${replaceText}"`,
    };
  }

  // ──────────────────────────────────────────────────────────
  // EXCEL
  // ──────────────────────────────────────────────────────────

  // ──────────────────────────────────────────────────────────
  // POWERPOINT
  // ──────────────────────────────────────────────────────────
  async _powerpointExportPdf(filePath, outputPath) {
    if (IS_MAC) {
      const script = `
tell application "Microsoft PowerPoint"
  set pres to open POSIX file "${filePath}"
  save pres in "${outputPath}" as save as PDF
  close pres saving no
end tell`;
      await this._runAppleScript(script);
    } else {
      const py = `
import win32com.client
pp = win32com.client.Dispatch("PowerPoint.Application")
pp.Visible = True
pres = pp.Presentations.Open(r"${filePath.replace(/\\/g, "\\\\")}")
pres.SaveAs(r"${outputPath.replace(/\\/g, "\\\\")}", 32)
pres.Close()
pp.Quit()
print("ok")
`;
      await this._runPythonScript(py);
    }
    return {
      success: true,
      message: `Presentation exported to PDF: ${outputPath}`,
    };
  }

  async _powerpointAddSlide(filePath, slideTitle, slideContent) {
    if (IS_MAC) {
      const escaped = slideContent.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const script = `
tell application "Microsoft PowerPoint"
  set pres to open POSIX file "${filePath}"
  set slideCount to count of slides of pres
  set newSlide to make new slide at end of slides of pres with properties {slide layout:slide layout title comma and content}
  set title text box of newSlide to "${slideTitle.replace(/"/g, '\\"')}"
  set body text box of newSlide to "${escaped}"
  save pres
  close pres saving yes
end tell`;
      await this._runAppleScript(script);
    } else {
      const py = `
import win32com.client
pp = win32com.client.Dispatch("PowerPoint.Application")
pp.Visible = True
pres = pp.Presentations.Open(r"${filePath.replace(/\\/g, "\\\\")}")
slides = pres.Slides
newSlide = slides.Add(slides.Count + 1, 2)  # ppLayoutText = 2
newSlide.Shapes.Title.TextFrame.TextRange.Text = "${slideTitle.replace(/"/g, '\\"')}"
newSlide.Shapes.Placeholders(2).TextFrame.TextRange.Text = """${slideContent.replace(/"/g, '\\"')}"""
pres.Save()
pres.Close()
pp.Quit()
print("ok")
`;
      await this._runPythonScript(py);
    }
    return {
      success: true,
      message: `Slide "${slideTitle}" added to presentation.`,
    };
  }

  // ──────────────────────────────────────────────────────────
  // OUTLOOK
  // ──────────────────────────────────────────────────────────
  async _outlookSendEmail(to, subject, body, cc) {
    if (IS_MAC) {
      const ccLine = cc ? `\n  set cc recipients of newMessage to "${cc.replace(/"/g, '\\"')}"` : "";
      const script = `
tell application "Microsoft Outlook"
  set newMessage to make new outgoing message with properties {subject:"${subject.replace(/"/g, '\\"')}", content:"${body.replace(/"/g, '\\"')}"}
  make new recipient at newMessage with properties {email address:{address:"${to.replace(/"/g, '\\"')}"}}${ccLine}
  send newMessage
end tell`;
      await this._runAppleScript(script);
    } else {
      const ccCode = cc ? `mail.CC = "${cc.replace(/"/g, '\\"')}"` : "";
      const py = `
import win32com.client
outlook = win32com.client.Dispatch("Outlook.Application")
mail = outlook.CreateItem(0)
mail.To = "${to.replace(/"/g, '\\"')}"
mail.Subject = "${subject.replace(/"/g, '\\"')}"
mail.Body = """${body.replace(/"/g, '\\"')}"""
${ccCode}
mail.Send()
print("ok")
`;
      await this._runPythonScript(py);
    }
    return { success: true, message: `Email sent to ${to}.` };
  }

  async _outlookGetCalendar(daysAhead) {
    let output;
    if (IS_MAC) {
      const script = `
tell application "Microsoft Outlook"
  set today to current date
  set futureDate to today + (${daysAhead} * days)
  set calEvents to calendar events where start time >= today and start time <= futureDate
  set result to {}
  repeat with evt in calEvents
    set end of result to {subject: subject of evt, startTime: start time of evt as string, endTime: end time of evt as string}
  end repeat
  return result
end tell`;
      output = await this._runAppleScript(script);
    } else {
      const py = `
import win32com.client, json
from datetime import datetime, timedelta
outlook = win32com.client.Dispatch("Outlook.Application")
ns = outlook.GetNamespace("MAPI")
cal = ns.GetDefaultFolder(9)  # 9 = calendar
now = datetime.now()
end = now + timedelta(days=${daysAhead})
items = cal.Items
items.IncludeRecurrences = True
items.Sort("[Start]")
restriction = "[Start] >= '" + now.strftime('%m/%d/%Y') + "' AND [Start] <= '" + end.strftime('%m/%d/%Y') + "'"
restricted = items.Restrict(restriction)
events = []
for item in restricted:
    events.append({"subject": item.Subject, "start": str(item.Start), "end": str(item.End), "location": item.Location})
print(json.dumps(events))
`;
      output = await this._runPythonScript(py);
    }
    return { success: true, daysAhead, events: output };
  }

  // ──────────────────────────────────────────────────────────
  // BATCH CONVERT
  // ──────────────────────────────────────────────────────────
  async _batchConvertToPdf(folderPath, fileExtension) {
    const ext = fileExtension.toLowerCase().replace(/^\./, "");
    const validExts = ["docx", "xlsx", "pptx", "doc", "xls", "ppt"];
    if (!validExts.includes(ext)) {
      return {
        error: `Invalid extension "${ext}". Use one of: ${validExts.join(", ")}`,
      };
    }

    const files = boundary.readdir(folderPath).filter((f) => f.toLowerCase().endsWith(`.${ext}`));
    if (files.length === 0) {
      return {
        success: true,
        message: `No .${ext} files found in ${folderPath}`,
        converted: 0,
      };
    }

    const results = [];
    for (const file of files) {
      const inputPath = path.join(folderPath, file);
      const outputPath = path.join(folderPath, file.replace(new RegExp(`\\.${ext}$`, "i"), ".pdf"));

      try {
        if (ext.startsWith("doc")) {
          await this._wordExportPdf(inputPath, outputPath);
        } else if (ext.startsWith("xls")) {
          await this._excelExportPdf(inputPath, outputPath);
        } else if (ext.startsWith("ppt")) {
          await this._powerpointExportPdf(inputPath, outputPath);
        }
        results.push({ file, status: "converted", outputPath });
      } catch (e) {
        results.push({ file, status: "error", error: e.message });
      }
    }

    const converted = results.filter((r) => r.status === "converted").length;
    return {
      success: true,
      message: `Batch conversion complete. ${converted}/${files.length} files converted.`,
      results,
    };
  }
}

applyMsOfficeExcelMethods(MsOfficeNativeConnector); // AME u276 seam-1

module.exports = MsOfficeNativeConnector;
