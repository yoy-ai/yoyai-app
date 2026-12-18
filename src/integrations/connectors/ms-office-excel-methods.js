// ms-office-excel-methods.js — Excel family (4 methods, 131L) split from ms-office-native.js (AME u276)
// Zone: _excelReadRange + _excelWriteRange + _excelExportPdf + _excelRunMacro, byte-verbatim
// from ms-office-native.js L502-632 @ ac42abba3
const IS_MAC = process.platform === "darwin";

// Single owners for the 4 hand-copied AppleScript tell/open-workbook preambles and the 4
// hand-copied Python win32com Dispatch/Visible/Open preambles below.
function _tellOpenWorkbook(filePath) { return `tell application "Microsoft Excel"\n  set wb to open workbook workbook file name POSIX file "${filePath}"`; }
function _pyOpenWorkbook(filePath) { return `x = win32com.client.Dispatch("Excel.Application")\nx.Visible = False\nwb = x.Workbooks.Open(r"${filePath.replace(/\\/g, "\\\\")}")`; }

class _ExcelMethods {
  async _excelReadRange(filePath, sheetName, rangeAddress) {
    let output;
    if (IS_MAC) {
      const script = `
${_tellOpenWorkbook(filePath)}
  set ws to worksheet "${sheetName}" of wb
  set cellRange to range "${rangeAddress}" of ws
  set vals to value of cellRange
  close wb saving no
  return vals
end tell`;
      output = await this._runAppleScript(script);
    } else {
      const py = `
import win32com.client, json
${_pyOpenWorkbook(filePath)}
ws = wb.Worksheets("${sheetName}")
rng = ws.Range("${rangeAddress}")
vals = []
for row in rng.Value:
    vals.append(list(row))
wb.Close(False)
x.Quit()
print(json.dumps(vals))
`;
      output = await this._runPythonScript(py);
    }
    return {
      success: true,
      range: rangeAddress,
      sheet: sheetName,
      values: output,
    };
  }

  async _excelWriteRange(filePath, sheetName, rangeAddress, valuesJson) {
    if (IS_MAC) {
      const script = `
${_tellOpenWorkbook(filePath)}
  set ws to worksheet "${sheetName}" of wb
  set value of range "${rangeAddress}" of ws to ${valuesJson}
  save wb
  close wb saving yes
end tell`;
      await this._runAppleScript(script);
    } else {
      const py = `
import win32com.client, json
${_pyOpenWorkbook(filePath)}
ws = wb.Worksheets("${sheetName}")
vals = json.loads("""${valuesJson.replace(/"/g, '\\"')}""")
rng = ws.Range("${rangeAddress}")
for i, row in enumerate(vals):
    for j, cell in enumerate(row):
        rng.Cells(i+1, j+1).Value = cell
wb.Save()
wb.Close()
x.Quit()
print("ok")
`;
      await this._runPythonScript(py);
    }
    return {
      success: true,
      message: `Values written to ${sheetName}!${rangeAddress}`,
    };
  }

  async _excelExportPdf(filePath, outputPath, sheetName) {
    if (IS_MAC) {
      const sheetScript = sheetName
        ? `set ws to worksheet "${sheetName}" of wb\n  save as ws filename "${outputPath}" file format PDF`
        : `save as wb filename "${outputPath}" file format PDF`;
      const script = `
${_tellOpenWorkbook(filePath)}
  ${sheetScript}
  close wb saving no
end tell`;
      await this._runAppleScript(script);
    } else {
      const sheetCode = sheetName
        ? `ws = wb.Worksheets("${sheetName}")\nws.ExportAsFixedFormat(0, r"${outputPath.replace(/\\/g, "\\\\")}")`
        : `wb.ExportAsFixedFormat(0, r"${outputPath.replace(/\\/g, "\\\\")}")`;
      const py = `
import win32com.client
${_pyOpenWorkbook(filePath)}
${sheetCode}
wb.Close(False)
x.Quit()
print("ok")
`;
      await this._runPythonScript(py);
    }
    return { success: true, message: `Excel exported to PDF: ${outputPath}` };
  }

  async _excelRunMacro(filePath, macroName) {
    if (IS_MAC) {
      const script = `
${_tellOpenWorkbook(filePath)}
  run VB macro macro name "${macroName}"
  save wb
  close wb saving yes
end tell`;
      await this._runAppleScript(script);
    } else {
      const py = `
import win32com.client
${_pyOpenWorkbook(filePath)}
x.Application.Run("${macroName}")
wb.Save()
wb.Close()
x.Quit()
print("ok")
`;
      await this._runPythonScript(py);
    }
    return { success: true, message: `Macro "${macroName}" executed.` };
  }
}

function applyMsOfficeExcelMethods(Cls) {
  const src = _ExcelMethods.prototype;
  for (const name of Object.getOwnPropertyNames(src)) {
    if (name === "constructor") continue;
    Object.defineProperty(Cls.prototype, name, Object.getOwnPropertyDescriptor(src, name));
  }
}

module.exports = { applyMsOfficeExcelMethods };
