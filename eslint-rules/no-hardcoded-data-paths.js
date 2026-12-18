"use strict";
/**
 * YOY Custom ESLint Rule: no-hardcoded-data-paths
 *
 * Enforces that all data directory paths go through getPath() from runtime/paths.js.
 * Bans:  path.join(DATA_DIR, "literal")
 *        path.join(dataDir,  "literal")
 *        path.join(this.dataDir, "literal")
 *        path.join(this._dataDir, "literal")
 *        path.join(userDataPath,  "literal")
 *
 * Allow: path.join(getPath("key", DATA_DIR), "subpath")
 *
 * Context: YOY uses a 3-zone folder structure (system/ profile/ workspace/).
 *          All paths must use getPath(key, dataDir) from src/runtime/paths.js.
 */

const DATA_DIR_NAMES = new Set([
  "DATA_DIR", "dataDir", "_dataDir", "userDataPath",
]);

function isDataDirArg(node) {
  if (!node) return false;
  if (node.type === "Identifier" && DATA_DIR_NAMES.has(node.name)) return true;
  if (
    node.type === "MemberExpression" &&
    node.object.type === "ThisExpression" &&
    node.property.type === "Identifier" &&
    DATA_DIR_NAMES.has(node.property.name)
  ) return true;
  return false;
}

module.exports = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow path.join(DATA_DIR, 'literal') — use getPath('key', DATA_DIR) instead",
      url: "https://github.com/mr173andy/YOYAI/blob/main/docs/YOY_FOLDER_STRUCTURE.md",
    },
    messages: {
      useGetPath:
        "Hardcoded data path: path.join({{dir}}, '{{literal}}'). Use getPath('{{literal}}', {{dir}}) from src/runtime/paths.js",
    },
    schema: [],
  },

  create(context) {
    return {
      CallExpression(node) {
        if (
          node.callee.type !== "MemberExpression" ||
          node.callee.object.name !== "path" ||
          node.callee.property.name !== "join"
        ) return;

        const args = node.arguments;
        if (args.length < 2) return;

        const first  = args[0];
        const second = args[1];

        if (!isDataDirArg(first)) return;
        if (second.type !== "Literal" || typeof second.value !== "string") return;

        const dirName = first.type === "MemberExpression"
          ? `this.${first.property.name}`
          : first.name;

        context.report({
          node,
          messageId: "useGetPath",
          data: { dir: dirName, literal: second.value },
        });
      },
    };
  },
};
