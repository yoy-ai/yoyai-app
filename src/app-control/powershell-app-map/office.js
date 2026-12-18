// [AME monster-clearance fire 0710] extracted verbatim from powershell-app-map.js
// office/CAD/design: full Word / full Excel / full PowerPoint / AutoCAD / Revit / Calculator / Paint / Snipping Tool / WordPad / Archicad - byte-verbatim move, no logic edits
// Single owner for the COM teardown tail (debt beat 2026-11-14).
// Was hand-copied 5/6/4 times; the strings are byte-identical to the copies
// they replace, so every action still emits exactly the same PowerShell.
const _TEARDOWN_WORD =
  "finally { try { if ($w) { $w.Quit() } } catch {}; Start-Sleep -Milliseconds 800; if ($wpid -gt 0) { $p=Get-Process -Id $wpid -ErrorAction SilentlyContinue; if ($p) { Stop-Process -Id $wpid -Force -ErrorAction SilentlyContinue } } }";
const _TEARDOWN_EXCEL =
  "finally { try { if ($x) { $x.Quit() } } catch {}; Start-Sleep -Milliseconds 900; foreach ($com in @($ur,$ws,$wb,$x)) { try { if ($com -and [System.Runtime.InteropServices.Marshal]::IsComObject($com)) { [System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($com) | Out-Null } } catch {} }; [GC]::Collect(); [GC]::WaitForPendingFinalizers() }";
const _TEARDOWN_PPT =
  "finally { try { if ($p) { $p.Quit() } } catch {}; [System.Runtime.InteropServices.Marshal]::ReleaseComObject($p) | Out-Null }";

module.exports = {
  Word: {
    method: "powershell",
    actions: {
      open: () => "Start-Process WINWORD",
      open_file: ({ file = "" }) => 'Start-Process WINWORD "' + file + '"',
      new_doc: ({ path: out = "" }) =>
        '$ErrorActionPreference="Stop"; $w=$null; $wpid=-1; try { $w=New-Object -ComObject Word.Application; $w.Visible=$false; $wpid=$w.ProcessId; $d=$w.Documents.Add(); $d.Range(0,0).Text="Created by YOY App Control"; $d.SaveAs("' +
        out +
        '", 16); $d.Close($false); Write-Output ("OK " + "' +
        out +
        '") } catch { Write-Output ("FAIL " + $_.Exception.Message) } ' +
        _TEARDOWN_WORD,
      get_text: ({ file = "", out = "" }) =>
        '$ErrorActionPreference="Stop"; $w=$null; $wpid=-1; try { $w=New-Object -ComObject Word.Application; $w.Visible=$false; $wpid=$w.ProcessId; $d=$w.Documents.Open("' +
        file +
        '", $false, $true); [IO.File]::WriteAllText("' +
        out +
        '", $d.Content.Text); $d.Close($false); Write-Output "OK" } catch { Write-Output ("FAIL " + $_.Exception.Message) } ' +
        _TEARDOWN_WORD,
      append_text: ({ file = "", text = "" }) =>
        '$ErrorActionPreference="Stop"; $w=$null; $wpid=-1; try { $w=New-Object -ComObject Word.Application; $w.Visible=$false; $wpid=$w.ProcessId; $d=$w.Documents.Open("' +
        file +
        '"); $d.Content.InsertAfter([char]10 + "' +
        text +
        '"); $d.Save(); $d.Close($false); Write-Output "OK" } catch { Write-Output ("FAIL " + $_.Exception.Message) } ' +
        _TEARDOWN_WORD,
      export_pdf: ({ file = "", out = "" }) =>
        '$ErrorActionPreference="Stop"; $w=$null; $wpid=-1; try { $w=New-Object -ComObject Word.Application; $w.Visible=$false; $wpid=$w.ProcessId; $d=$w.Documents.Open("' +
        file +
        '", $false, $true); $d.SaveAs("' +
        out +
        '", 17); $d.Close($false); Write-Output "OK" } catch { Write-Output ("FAIL " + $_.Exception.Message) } ' +
        _TEARDOWN_WORD,
      word_count: ({ file = "" }) =>
        '$ErrorActionPreference="Stop"; $w=$null; $wpid=-1; try { $w=New-Object -ComObject Word.Application; $w.Visible=$false; $wpid=$w.ProcessId; $d=$w.Documents.Open("' +
        file +
        '", $false, $true); Write-Output ("WORDS=" + $d.Words.Count); $d.Close($false) } catch { Write-Output ("FAIL " + $_.Exception.Message) } ' +
        _TEARDOWN_WORD,
      close_orphans: () =>
        'Get-Process WINWORD -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -eq "" } | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }; Write-Output "ORPHANS_CLEANED"',
    },
    actionMeta: {
      open: { description: "Open Microsoft Word", params: [] },
      open_file: {
        description: "Open a document in Word",
        params: [{ name: "file", description: "Document path", optional: false }],
      },
      new_doc: {
        description: "Create new Word document and save as .docx",
        params: [{ name: "path", description: "Output .docx path", optional: false }],
      },
      get_text: {
        description: "Extract document text to a .txt file",
        params: [
          { name: "file", description: "Document path", optional: false },
          { name: "out", description: "Output .txt path", optional: false },
        ],
      },
      append_text: {
        description: "Append a paragraph to the document and save",
        params: [
          { name: "file", description: "Document path", optional: false },
          { name: "text", description: "Text to append", optional: false },
        ],
      },
      export_pdf: {
        description: "Export document to PDF",
        params: [
          { name: "file", description: "Document path", optional: false },
          { name: "out", description: "Output .pdf path", optional: false },
        ],
      },
      word_count: {
        description: "Print word count of document",
        params: [{ name: "file", description: "Document path", optional: false }],
      },
      close_orphans: {
        description: "Close headless background Word instances only (never user documents)",
        params: [],
      },
    },
    description: "Microsoft Word full COM control: create/edit/extract/export PDF (PID-tracked, auto-cleanup)",
  },
  OneNote: {
    method: "powershell",
    actions: {
      open: () => "Start-Process onenote",
      quit: () =>
        'Get-Process ONENOTE -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Write-Output "ONENOTE_CLOSED"',
      is_running: () =>
        'if (Get-Process ONENOTE -ErrorAction SilentlyContinue) { Write-Output "RUNNING" } else { Write-Output "NOT_RUNNING" }',
      list_notebooks: () =>
        '$ErrorActionPreference="Stop"; try { $on=New-Object -ComObject OneNote.Application; $xml=""; $on.GetHierarchy("", 1, [ref]$xml); Write-Output $xml } catch { Write-Output ("FAIL " + $_.Exception.Message) }',
    },
    actionMeta: {
      open: { description: "Open Microsoft OneNote", params: [] },
      quit: { description: "Quit Microsoft OneNote", params: [] },
      is_running: { description: "Check whether OneNote is running", params: [] },
      list_notebooks: { description: "List OneNote notebooks as XML via the OneNote COM API", params: [] },
    },
    description: "Microsoft OneNote — open/quit/check running, list notebooks via COM GetHierarchy",
  },
  Excel: {
    method: "powershell",
    actions: {
      open: () => "Start-Process EXCEL",
      open_file: ({ file = "" }) => 'Start-Process EXCEL "' + file + '"',
      new_workbook: ({ path: out = "" }) =>
        '$ErrorActionPreference="Stop"; $x=$null; $wb=$null; $ws=$null; $ur=$null; try { $x=New-Object -ComObject Excel.Application; $x.Visible=$false; $x.DisplayAlerts=$false; $wb=$x.Workbooks.Add(); $ws=$wb.Worksheets.Item(1); $ws.Cells.Item(1,1)="Created by YOY App Control"; $wb.SaveAs("' +
        out +
        '", 51); $wb.Close($false); Write-Output ("OK " + "' +
        out +
        '") } catch { Write-Output ("FAIL " + $_.Exception.Message) } ' +
        _TEARDOWN_EXCEL,
      set_cell: ({ file = "", sheet = 1, row = 1, col = 1, value = "" }) =>
        '$ErrorActionPreference="Stop"; $x=$null; $wb=$null; $ws=$null; $ur=$null; try { $x=New-Object -ComObject Excel.Application; $x.Visible=$false; $x.DisplayAlerts=$false; $wb=$x.Workbooks.Open("' +
        file +
        '"); $wb.Worksheets.Item(' +
        sheet +
        ").Cells.Item(" +
        row +
        "," +
        col +
        ')="' +
        value +
        '"; $wb.Save(); $wb.Close($false); Write-Output "OK" } catch { Write-Output ("FAIL " + $_.Exception.Message) } ' +
        _TEARDOWN_EXCEL,
      get_cell: ({ file = "", sheet = 1, row = 1, col = 1 }) =>
        '$ErrorActionPreference="Stop"; $x=$null; $wb=$null; $ws=$null; $ur=$null; try { $x=New-Object -ComObject Excel.Application; $x.Visible=$false; $x.DisplayAlerts=$false; $wb=$x.Workbooks.Open("' +
        file +
        '", 0, $true); Write-Output ("CELL=" + $wb.Worksheets.Item(' +
        sheet +
        ").Cells.Item(" +
        row +
        "," +
        col +
        ').Text); $wb.Close($false) } catch { Write-Output ("FAIL " + $_.Exception.Message) } ' +
        _TEARDOWN_EXCEL,
      get_used_range: ({ file = "", out = "" }) =>
        '$ErrorActionPreference="Stop"; $x=$null; $wb=$null; $ws=$null; $ur=$null; try { $x=New-Object -ComObject Excel.Application; $x.Visible=$false; $x.DisplayAlerts=$false; $wb=$x.Workbooks.Open("' +
        file +
        '", 0, $true); $ws=$wb.Worksheets.Item(1); $ur=$ws.UsedRange; $data=@(); for ($r=1; $r -le $ur.Rows.Count; $r++) { $row=@(); for ($c=1; $c -le $ur.Columns.Count; $c++) { $row+=[string]$ur.Cells.Item($r,$c).Text }; $data+=($row -join ",") }; [IO.File]::WriteAllLines("' +
        out +
        '", $data); $wb.Close($false); $rows=@($data).Count; $cols=if($rows -gt 0){ @(([string]$data[0] -split ",")).Count } else { 0 }; Write-Output ("OK rows=" + $rows + " cols=" + $cols) } catch { Write-Output ("FAIL " + $_.Exception.Message) } ' +
        _TEARDOWN_EXCEL,
      add_sheet: ({ file = "", name = "Sheet" }) =>
        '$ErrorActionPreference="Stop"; $x=$null; $wb=$null; $ws=$null; $ur=$null; try { $x=New-Object -ComObject Excel.Application; $x.Visible=$false; $x.DisplayAlerts=$false; $wb=$x.Workbooks.Open("' +
        file +
        '"); $wb.Worksheets.Add() | Out-Null; $wb.Worksheets.Item(1).Name="' +
        name +
        '"; $wb.Save(); $wb.Close($false); Write-Output "OK" } catch { Write-Output ("FAIL " + $_.Exception.Message) } ' +
        _TEARDOWN_EXCEL,
      export_pdf: ({ file = "", out = "" }) =>
        '$ErrorActionPreference="Stop"; $x=$null; $wb=$null; $ws=$null; $ur=$null; try { $x=New-Object -ComObject Excel.Application; $x.Visible=$false; $x.DisplayAlerts=$false; $wb=$x.Workbooks.Open("' +
        file +
        '", 0, $true); $wb.Worksheets.Item(1).ExportAsFixedFormat(0, "' +
        out +
        '"); $wb.Close($false); Write-Output "OK" } catch { Write-Output ("FAIL " + $_.Exception.Message) } ' +
        _TEARDOWN_EXCEL,
    },
    actionMeta: {
      open: { description: "Open Microsoft Excel", params: [] },
      open_file: {
        description: "Open a workbook",
        params: [{ name: "file", description: "Workbook path", optional: false }],
      },
      new_workbook: {
        description: "Create new workbook and save as .xlsx",
        params: [{ name: "path", description: "Output .xlsx path", optional: false }],
      },
      set_cell: {
        description: "Set a cell value and save",
        params: [
          { name: "file", description: "Workbook path", optional: false },
          { name: "sheet", description: "Sheet index (1-based)", optional: true },
          { name: "row", description: "Row", optional: true },
          { name: "col", description: "Column", optional: true },
          { name: "value", description: "Value to set", optional: false },
        ],
      },
      get_cell: {
        description: "Read a cell value",
        params: [
          { name: "file", description: "Workbook path", optional: false },
          { name: "sheet", description: "Sheet index", optional: true },
          { name: "row", description: "Row", optional: true },
          { name: "col", description: "Column", optional: true },
        ],
      },
      get_used_range: {
        description: "Dump used range to CSV file",
        params: [
          { name: "file", description: "Workbook path", optional: false },
          { name: "out", description: "Output .csv path", optional: false },
        ],
      },
      add_sheet: {
        description: "Add and name a new worksheet",
        params: [
          { name: "file", description: "Workbook path", optional: false },
          { name: "name", description: "New sheet name", optional: false },
        ],
      },
      export_pdf: {
        description: "Export first sheet to PDF",
        params: [
          { name: "file", description: "Workbook path", optional: false },
          { name: "out", description: "Output .pdf path", optional: false },
        ],
      },
    },
    description: "Microsoft Excel full COM control: read/write cells, sheets, dump ranges, export PDF",
  },
  PowerPoint: {
    method: "powershell",
    actions: {
      open: () => "Start-Process POWERPNT",
      open_file: ({ file = "" }) => 'Start-Process POWERPNT "' + file + '"',
      new_deck: ({ path: out = "", title = "Created by YOY App Control" }) =>
        '$ErrorActionPreference="Stop"; $p=$null; try { $p=New-Object -ComObject PowerPoint.Application; $pres=$p.Presentations.Add(); $s=$pres.Slides.Add(1, 1); $s.Shapes.Title.TextFrame.TextRange.Text="' +
        title +
        '"; $pres.SaveAs("' +
        out +
        '"); $pres.Close(); Write-Output ("OK " + "' +
        out +
        '") } catch { Write-Output ("FAIL " + $_.Exception.Message) } ' +
        _TEARDOWN_PPT,
      add_slide: ({ file = "", title = "New Slide" }) =>
        '$ErrorActionPreference="Stop"; $p=$null; try { $p=New-Object -ComObject PowerPoint.Application; $pres=$p.Presentations.Open("' +
        file +
        '", $false, $false, $false); $n=$pres.Slides.Count + 1; $s=$pres.Slides.Add($n, 1); $s.Shapes.Title.TextFrame.TextRange.Text="' +
        title +
        '"; $pres.Save(); $pres.Close(); Write-Output ("OK slide=" + $n) } catch { Write-Output ("FAIL " + $_.Exception.Message) } ' +
        _TEARDOWN_PPT,
      export_pdf: ({ file = "", out = "" }) =>
        '$ErrorActionPreference="Stop"; $p=$null; try { $p=New-Object -ComObject PowerPoint.Application; $pres=$p.Presentations.Open("' +
        file +
        '", $true, $false, $false); $pres.SaveAs("' +
        out +
        '", 32); $pres.Close(); Write-Output "OK" } catch { Write-Output ("FAIL " + $_.Exception.Message) } ' +
        _TEARDOWN_PPT,
      start_slideshow: ({ file = "" }) =>
        '$ErrorActionPreference="Stop"; $p=New-Object -ComObject PowerPoint.Application; $pres=$p.Presentations.Open("' +
        file +
        '", $true, $false, $true); $pres.SlideShowSettings.Run(); Write-Output "OK"',
      slide_count: ({ file = "" }) =>
        '$ErrorActionPreference="Stop"; $p=$null; try { $p=New-Object -ComObject PowerPoint.Application; $pres=$p.Presentations.Open("' +
        file +
        '", $true, $false, $false); Write-Output ("SLIDES=" + $pres.Slides.Count); $pres.Close() } catch { Write-Output ("FAIL " + $_.Exception.Message) } ' +
        _TEARDOWN_PPT,
    },
    actionMeta: {
      open: { description: "Open Microsoft PowerPoint", params: [] },
      open_file: {
        description: "Open a presentation",
        params: [{ name: "file", description: "Presentation path", optional: false }],
      },
      new_deck: {
        description: "Create new deck with title slide, save .pptx",
        params: [
          { name: "path", description: "Output .pptx path", optional: false },
          { name: "title", description: "Title text", optional: true },
        ],
      },
      add_slide: {
        description: "Append a title slide and save",
        params: [
          { name: "file", description: "Presentation path", optional: false },
          { name: "title", description: "Title text", optional: true },
        ],
      },
      export_pdf: {
        description: "Export presentation to PDF",
        params: [
          { name: "file", description: "Presentation path", optional: false },
          { name: "out", description: "Output .pdf path", optional: false },
        ],
      },
      start_slideshow: {
        description: "Open and start the slideshow",
        params: [{ name: "file", description: "Presentation path", optional: false }],
      },
      slide_count: {
        description: "Print slide count",
        params: [{ name: "file", description: "Presentation path", optional: false }],
      },
    },
    description: "Microsoft PowerPoint full COM control: decks, slides, PDF export, slideshow",
  },
  AutoCAD: {
    method: "powershell",
    actions: {
      open: () => "Start-Process acad",
      open_file: ({ file = "" }) => 'Start-Process acad "' + file + '"',
      run_script: ({ file = "", script = "" }) => {
        if (!file) return "echo MISSING_DWG";
        return (
          'if (-not (Test-Path "' +
          script +
          '")) { Write-Output "SCR_NOT_FOUND"; exit 1 }; $cc = Get-ChildItem "C:\\Program Files\\Autodesk" -Recurse -Filter accoreconsole.exe -ErrorAction SilentlyContinue | Select-Object -First 1; if (-not $cc) { Write-Output "AUTOCAD_NOT_INSTALLED"; exit 1 }; & $cc.FullName /i "' +
          file +
          '" /s "' +
          script +
          '" /l en-US'
        );
      },
      batch_export_dxf: ({ folder = "", script = "" }) =>
        'if (-not (Test-Path "' +
        folder +
        '")) { Write-Output "FOLDER_NOT_FOUND"; exit 1 }; $cc = Get-ChildItem "C:\\Program Files\\Autodesk" -Recurse -Filter accoreconsole.exe -ErrorAction SilentlyContinue | Select-Object -First 1; if (-not $cc) { Write-Output "AUTOCAD_NOT_INSTALLED"; exit 1 }; Get-ChildItem "' +
        folder +
        '" -Filter *.dwg | ForEach-Object { & $cc.FullName /i $_.FullName /s "' +
        script +
        '" /l en-US }',
      check_installed: () =>
        '$cc = Get-ChildItem "C:\\Program Files\\Autodesk" -Recurse -Filter accoreconsole.exe -ErrorAction SilentlyContinue | Select-Object -First 1; if ($cc) { Write-Output ("INSTALLED " + $cc.FullName) } else { Write-Output "AUTOCAD_NOT_INSTALLED" }',
    },
    actionMeta: {
      open: { description: "Launch AutoCAD", params: [] },
      open_file: {
        description: "Open a DWG in AutoCAD",
        params: [{ name: "file", description: "DWG path", optional: false }],
      },
      run_script: {
        description: "Run an .scr script against a DWG headlessly via accoreconsole (no UI needed)",
        params: [
          { name: "file", description: "DWG path", optional: false },
          { name: "script", description: ".scr script path", optional: false },
        ],
      },
      batch_export_dxf: {
        description: "Batch-run a script on every DWG in a folder via accoreconsole",
        params: [
          { name: "folder", description: "Folder with DWG files", optional: false },
          { name: "script", description: ".scr script path", optional: false },
        ],
      },
      check_installed: { description: "Report AutoCAD install state and accoreconsole path", params: [] },
    },
    description: "AutoCAD: headless DWG scripting via accoreconsole, batch exports, interactive open",
  },
  Revit: {
    method: "powershell",
    actions: {
      open: () => "Start-Process Revit",
      open_file: ({ file = "" }) => 'Start-Process Revit "' + file + '"',
      run_batch_script: ({ file = "", script = "" }) =>
        'if (-not (Test-Path "' +
        file +
        '")) { Write-Output "RVT_NOT_FOUND"; exit 1 }; $rbp = Get-ChildItem "C:\\Program Files" -Recurse -Filter "RevitBatchProcessor.exe" -ErrorAction SilentlyContinue | Select-Object -First 1; if ($rbp) { & $rbp.FullName /rn "' +
        file +
        '" /ts "' +
        script +
        '" } else { Write-Output "RBP_NOT_FOUND: install RevitBatchProcessor (github bvn-architecture) for headless batch" }',
      check_installed: () =>
        '$rv = Get-ChildItem "C:\\Program Files\\Autodesk" -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -like "Revit*" } | Select-Object -First 1; if ($rv) { Write-Output ("INSTALLED " + $rv.FullName) } else { Write-Output "REVIT_NOT_INSTALLED" }',
    },
    actionMeta: {
      open: { description: "Launch Revit", params: [] },
      open_file: {
        description: "Open an RVT project",
        params: [{ name: "file", description: "RVT path", optional: false }],
      },
      run_batch_script: {
        description: "Run a Python/Dynamo task script on an RVT headlessly via RevitBatchProcessor",
        params: [
          { name: "file", description: "RVT path", optional: false },
          { name: "script", description: "Task script path", optional: false },
        ],
      },
      check_installed: { description: "Report Revit install state", params: [] },
    },
    description: "Revit: open projects + headless batch tasks via RevitBatchProcessor (in-session edits need add-in)",
  },
  Calculator: {
    method: "powershell",
    actions: {
      check_installed: () =>
        "if (Test-Path ($env:SystemRoot + '/System32/calc.exe')) { Write-Output INSTALLED } else { Write-Output NOT_INSTALLED }",
      open: () => "Start-Process calc",
    },
    actionMeta: {
      check_installed: { description: "Check whether Calculator is installed", params: [] },
      open: { description: "Open Calculator", params: [] },
    },
    description: "Windows Calculator - open (UWP)",
  },
  Paint: {
    method: "powershell",
    actions: {
      check_installed: () =>
        "if (Get-Command mspaint -ErrorAction SilentlyContinue) { Write-Output INSTALLED } else { Write-Output NOT_INSTALLED }",
      open: () => "Start-Process mspaint",
      open_file: ({ file = "" }) => "Start-Process mspaint '" + file + "'",
    },
    actionMeta: {
      check_installed: { description: "Check whether Paint is installed", params: [] },
      open: { description: "Open Paint", params: [] },
      open_file: {
        description: "Open an image in Paint",
        params: [{ name: "file", description: "Image path", optional: false }],
      },
    },
    description: "Microsoft Paint - open images, draw",
  },
  "Snipping Tool": {
    method: "powershell",
    actions: {
      check_installed: () =>
        "if (Get-Command snippingtool -ErrorAction SilentlyContinue) { Write-Output INSTALLED } else { Write-Output NOT_INSTALLED }",
      open: () => "Start-Process snippingtool",
      screenshot: () => "Start-Process snippingtool",
    },
    actionMeta: {
      check_installed: { description: "Check whether Snipping Tool is installed", params: [] },
      open: { description: "Open Snipping Tool", params: [] },
      screenshot: { description: "Open Snipping Tool ready to capture", params: [] },
    },
    description: "Windows Snipping Tool - screen capture",
  },
  WordPad: {
    method: "powershell",
    actions: {
      check_installed: () =>
        "if (Test-Path ($env:ProgramFiles + '/Windows NT/Accessories/wordpad.exe')) { Write-Output INSTALLED } else { Write-Output NOT_INSTALLED }",
      open: () => "Start-Process (Join-Path $env:ProgramFiles 'Windows NT/Accessories/wordpad.exe')",
    },
    actionMeta: {
      check_installed: { description: "Check whether WordPad is installed (removed in Win11 24H2)", params: [] },
      open: { description: "Open WordPad", params: [] },
    },
    description: "WordPad - legacy rich text editor (only if present)",
  },
  Archicad: {
    method: "powershell",
    actions: {
      open: () => "Start-Process ARCHICAD",
      open_file: ({ file = "" }) => 'Start-Process ARCHICAD "' + file + '"',
      api_status: () =>
        'try { $r = Invoke-WebRequest -Uri "http://127.0.0.1:19723" -UseBasicParsing -TimeoutSec 3; Write-Output ("API_OK " + $r.StatusCode) } catch { Write-Output "API_NOT_RUNNING: open Archicad (Tapir/Python API needs the app running)" }',
      api_command: ({ command = "" }) =>
        'if (-not ("' +
        command +
        '")) { Write-Output "MISSING_COMMAND"; exit 1 }; try { $body = @{ command = "' +
        command +
        '" } | ConvertTo-Json; $r = Invoke-WebRequest -Uri "http://127.0.0.1:19723" -Method POST -Body $body -ContentType "application/json" -UseBasicParsing -TimeoutSec 30; Write-Output $r.Content } catch { Write-Output ("API_ERROR " + $_.Exception.Message) }',
      check_installed: () =>
        '$ac = Get-ChildItem "C:\\Program Files\\Graphisoft" -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -like "*Archicad*" } | Select-Object -First 1; if ($ac) { Write-Output ("INSTALLED " + $ac.FullName) } else { Write-Output "ARCHICAD_NOT_INSTALLED" }',
    },
    actionMeta: {
      open: { description: "Launch Archicad", params: [] },
      open_file: {
        description: "Open a PLN project",
        params: [{ name: "file", description: "PLN path", optional: false }],
      },
      api_status: { description: "Check Archicad JSON API server (port 19723)", params: [] },
      api_command: {
        description: "Send a JSON API command (layers, elements, properties — Tapir extends this)",
        params: [{ name: "command", description: "API command name", optional: false }],
      },
      check_installed: { description: "Report Archicad install state", params: [] },
    },
    description: "Archicad: open projects + JSON API control (localhost 19723; Tapir add-on unlocks deep commands)",
  },
};
