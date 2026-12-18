// ============================================
// YOYAI MS Project Connector
// Controls Microsoft Project via Python win32com
// Windows only — MS Project must be installed
// ============================================

const BaseConnector = require("../base-connector");
const { parseExternalJson } = require("../../runtime/safe-json"); // [W58 port 2026-10-23]
const { exec, execFile } = require("child_process");
const path = require("path");
const os = require("os");
const boundary = require("../../runtime/util/boundary-fs");

// Single owner for the one argument every MS Project tool takes. It was written
// out verbatim in all eight tool definitions, so changing the wording of the
// path description meant eight edits and the copies could drift apart.
const FILE_PATH_PROP = {
  type: "string",
  description: "Full path to the .mpp file",
};
// Single owner for the parameters block of a tool whose ONLY argument is filePath.
// That block was copied verbatim into five of the eight tool definitions, so changing
// `required` or the `properties` shape meant five edits that could silently drift.
// A factory, not a shared const: a shared literal would alias `properties` across all
// five definitions, so one tool's mutation would silently rewrite its four siblings.
const filePathOnlyParams = () => ({
  type: "object",
  properties: { filePath: { ...FILE_PATH_PROP } },
  required: ["filePath"],
});

class MsProjectConnector extends BaseConnector {
  constructor() {
    super("ms-project", {
      name: "MS Project",
      category: "productivity",
      authType: "none",
      description:
        "Control Microsoft Project on Windows — read tasks, critical path, milestones, resource usage, overdue items, update progress, and export reports. Requires Windows and MS Project installed (Python win32com).",
      requiredFields: [],
      tools: [
        {
          name: "get_project_summary",
          description:
            "Open a Project file and return a summary: project name, start/finish dates, overall % complete, and total cost.",
          parameters: filePathOnlyParams(),
        },
        {
          name: "list_tasks",
          description:
            "Get all tasks in a project as JSON, including id, name, start/finish dates, % complete, assigned resources, and milestone flag.",
          parameters: {
            type: "object",
            properties: {
              filePath: { ...FILE_PATH_PROP },
              includeCompleted: {
                type: "boolean",
                description: "Include 100% complete tasks? Default: true",
                default: true,
              },
            },
            required: ["filePath"],
          },
        },
        {
          name: "get_critical_path",
          description: "Return only the critical path tasks from a project file.",
          parameters: filePathOnlyParams(),
        },
        {
          name: "list_overdue",
          description: "Return all tasks that are past their finish date but not yet 100% complete.",
          parameters: filePathOnlyParams(),
        },
        {
          name: "update_task_progress",
          description: "Update a task's % complete value in the project file and save.",
          parameters: {
            type: "object",
            properties: {
              filePath: { ...FILE_PATH_PROP },
              taskName: {
                type: "string",
                description: "Exact name of the task to update",
              },
              percentComplete: {
                type: "number",
                description: "% complete value (0–100)",
              },
            },
            required: ["filePath", "taskName", "percentComplete"],
          },
        },
        {
          name: "get_resource_usage",
          description:
            "Return resource names, total hours assigned, % allocation, and whether each resource is over-allocated.",
          parameters: filePathOnlyParams(),
        },
        {
          name: "export_report",
          description: "Export a project overview report to PDF using MS Project's built-in reports.",
          parameters: {
            type: "object",
            properties: {
              filePath: { ...FILE_PATH_PROP },
              outputPath: {
                type: "string",
                description: "Full path for the output PDF file",
              },
            },
            required: ["filePath", "outputPath"],
          },
        },
        {
          name: "get_milestones",
          description: "Return all milestone tasks in the project with their dates and completion status.",
          parameters: filePathOnlyParams(),
        },
      ],
    });
  }

  async testConnection() {
    if (process.platform !== "win32") {
      return {
        success: false,
        message: "MS Project connector is Windows only. MS Project is a Windows-only application.",
      };
    }

    const pyExe = this._pythonExe();
    return new Promise((resolve) => {
      exec(
        `"${pyExe}" -c \"import win32com.client; p=win32com.client.Dispatch('MSProject.Application'); p.Quit(); print('ok')\"`,
        { windowsHide: true, timeout: 15000 },
        (err) => {
          if (err) {
            resolve({
              success: false,
              message:
                "MS Project or Python win32com not available. Ensure MS Project is installed and run: pip install pywin32",
            });
          } else {
            resolve({
              success: true,
              message: "MS Project is installed and accessible via Python win32com.",
            });
          }
        },
      );
    });
  }

  // ──────────────────────────────────────────────────────────
  // Python win32com helper
  // ──────────────────────────────────────────────────────────
  async _runProjectScript(pyCode) {
    const tmp = path.join(os.tmpdir(), `yoy-proj-${Date.now()}.py`);
    const fullCode =
      `import win32com.client\nimport json\nfrom datetime import datetime\n` +
      `proj = win32com.client.Dispatch("MSProject.Application")\nproj.Visible = False\n` +
      pyCode;
    boundary.write(tmp, fullCode);

    return new Promise((resolve, reject) => {
      const pyExe = this._pythonExe();
      execFile(pyExe, [tmp], { windowsHide: true, timeout: 30000 }, (err, stdout, stderr) => {
        boundary.unlinkCb(tmp, () => {});
        if (err) reject(new Error(stderr || err.message));
        else resolve(stdout.trim());
      });
    });
  }

  /**
   * W58: output of the MS Project Python bridge is external input (CLI stdout).
   * A bare JSON.parse threw an unlabelled SyntaxError, indistinguishable from a
   * programming bug, whenever the bridge printed a warning line or COM failed
   * halfway. Fail with provenance instead.
   */
  _parseCliJson(output, label) {
    return parseExternalJson(output, `ms-project:${label}`);
  }

  // INTEGR-03: embedded/venv python — a bare "python" hits the WindowsApps Store alias.
  _pythonExe() {
    if (process.env.PYTHON) return process.env.PYTHON;
    try {
      const { findPython } = require("../../runtime/python-resolver");
      return findPython() || "python";
    } catch (_) {
      return "python";
    }
  }

  // Single owner for the COM open/close ceremony every tool script repeated.
  _projectScript(filePath, body, prelude = "") {
    const escaped = filePath.replace(/\\/g, "\\\\");
    return `\n${prelude}pj = proj.FileOpenEx(r"${escaped}")\np = proj.ActiveProject\n${body}\nproj.FileClose(0)\nproj.Quit()\n`;
  }

  async executeTool(toolName, args) {
    this.loadCredentials();

    if (process.platform !== "win32") {
      return { error: "MS Project connector is Windows only." };
    }

    try {
      switch (toolName) {
        case "get_project_summary":
          return await this._getProjectSummary(args.filePath);
        case "list_tasks":
          return await this._listTasks(args.filePath, args.includeCompleted !== false);
        case "get_critical_path":
          return await this._getCriticalPath(args.filePath);
        case "list_overdue":
          return await this._listOverdue(args.filePath);
        case "update_task_progress":
          return await this._updateTaskProgress(args.filePath, args.taskName, args.percentComplete);
        case "get_resource_usage":
          return await this._getResourceUsage(args.filePath);
        case "export_report":
          return await this._exportReport(args.filePath, args.outputPath);
        case "get_milestones":
          return await this._getMilestones(args.filePath);
        default:
          return { error: `Unknown MS Project tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `MS Project error: ${e.message}` };
    }
  }

  async _getProjectSummary(filePath) {
    const py = this._projectScript(
      filePath,
      `summary = {
    "name": p.Name,
    "start": str(p.ProjectStart),
    "finish": str(p.ProjectFinish),
    "percentComplete": p.PercentComplete,
    "totalCost": p.Cost,
    "numberOfTasks": p.Tasks.Count,
    "numberOfResources": p.Resources.Count
}
print(json.dumps(summary))`,
    );
    const output = await this._runProjectScript(py);
    return { success: true, summary: this._parseCliJson(output, "summary") };
  }

  async _listTasks(filePath, includeCompleted) {
    const filterCode = includeCompleted ? "" : "if t.PercentComplete == 100: continue";
    const py = this._projectScript(
      filePath,
      `tasks = []
for t in p.Tasks:
    if t is None: continue
    ${filterCode ? filterCode : ""}
    resources = []
    for a in t.Assignments:
        resources.append(a.ResourceName)
    tasks.append({
        "id": t.ID,
        "name": t.Name,
        "start": str(t.Start),
        "finish": str(t.Finish),
        "percentComplete": t.PercentComplete,
        "resources": resources,
        "isMilestone": bool(t.Milestone),
        "isCritical": bool(t.Critical)
    })
print(json.dumps(tasks))`,
    );
    const output = await this._runProjectScript(py);
    const tasks = this._parseCliJson(output, "list-tasks");
    return { success: true, taskCount: tasks.length, tasks };
  }

  async _getCriticalPath(filePath) {
    const py = this._projectScript(
      filePath,
      `critical = []
for t in p.Tasks:
    if t is None: continue
    if t.Critical:
        critical.append({
            "id": t.ID,
            "name": t.Name,
            "start": str(t.Start),
            "finish": str(t.Finish),
            "percentComplete": t.PercentComplete,
            "duration": str(t.Duration)
        })
print(json.dumps(critical))`,
    );
    const output = await this._runProjectScript(py);
    const tasks = this._parseCliJson(output, "critical-path");
    return {
      success: true,
      criticalTaskCount: tasks.length,
      criticalPath: tasks,
    };
  }

  async _listOverdue(filePath) {
    const py = this._projectScript(
      filePath,
      `today = datetime.now()
overdue = []
for t in p.Tasks:
    if t is None: continue
    if t.PercentComplete < 100:
        try:
            finish_date = datetime.strptime(str(t.Finish).split()[0], '%m/%d/%Y')
            if finish_date < today:
                overdue.append({
                    "id": t.ID,
                    "name": t.Name,
                    "plannedFinish": str(t.Finish),
                    "percentComplete": t.PercentComplete,
                    "daysOverdue": (today - finish_date).days
                })
        except:
            pass
print(json.dumps(overdue))`,
      "from datetime import datetime\n",
    );
    const output = await this._runProjectScript(py);
    const tasks = this._parseCliJson(output, "list-overdue");
    return { success: true, overdueCount: tasks.length, overdueTasks: tasks };
  }

  async _updateTaskProgress(filePath, taskName, percentComplete) {
    // INTEGR-03 fix: coerce + clamp — raw interpolation of a string arg would inject python
    const pc = Math.max(0, Math.min(100, Number(percentComplete)));
    if (!Number.isFinite(pc)) return { error: "percentComplete must be a number between 0 and 100." };
    const py = this._projectScript(
      filePath,
      `updated = False
for t in p.Tasks:
    if t is None: continue
    if t.Name == "${taskName.replace(/"/g, '\\"')}":
        t.PercentComplete = ${pc}
        updated = True
        break
if updated:
    p.Save()
    print(json.dumps({"updated": True, "task": "${taskName.replace(/"/g, '\\"')}", "percentComplete": ${pc}}))
else:
    print(json.dumps({"updated": False, "error": "Task not found: ${taskName.replace(/"/g, '\\"')}"}))`,
    );
    const output = await this._runProjectScript(py);
    const result = this._parseCliJson(output, "resource-usage");
    if (!result.updated) {
      return { error: result.error };
    }
    return {
      success: true,
      message: `Task "${taskName}" updated to ${percentComplete}% complete.`,
      result,
    };
  }

  async _getResourceUsage(filePath) {
    const py = this._projectScript(
      filePath,
      `resources = []
for r in p.Resources:
    if r is None: continue
    resources.append({
        "name": r.Name,
        "type": r.Type,
        "maxUnits": r.MaxUnits,
        "peakUnits": r.PeakUnits,
        "overAllocated": bool(r.Overallocated),
        "work": str(r.Work),
        "cost": r.Cost
    })
print(json.dumps(resources))`,
    );
    const output = await this._runProjectScript(py);
    const resources = this._parseCliJson(output, "list-resources");
    return { success: true, resourceCount: resources.length, resources };
  }

  async _exportReport(filePath, outputPath) {
    const py = this._projectScript(
      filePath,
      `# Export using Project's built-in PDF export
proj.FileSaveAs(FileName=r"${outputPath.replace(/\\/g, "\\\\")}", FormatID="MSProject.PDF")
print(json.dumps({"exported": True, "outputPath": r"${outputPath.replace(/\\/g, "\\\\")}"}))`,
    );
    const output = await this._runProjectScript(py);
    const result = this._parseCliJson(output, "cost-summary");
    return {
      success: true,
      message: `Project report exported to PDF: ${outputPath}`,
      result,
    };
  }

  async _getMilestones(filePath) {
    const py = this._projectScript(
      filePath,
      `milestones = []
for t in p.Tasks:
    if t is None: continue
    if t.Milestone:
        milestones.append({
            "id": t.ID,
            "name": t.Name,
            "date": str(t.Finish),
            "percentComplete": t.PercentComplete,
            "isCritical": bool(t.Critical)
        })
print(json.dumps(milestones))`,
    );
    const output = await this._runProjectScript(py);
    const milestones = this._parseCliJson(output, "milestones");
    return { success: true, milestoneCount: milestones.length, milestones };
  }
}

module.exports = MsProjectConnector;
