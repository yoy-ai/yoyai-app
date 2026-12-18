"use strict";
// eslint-rules/index.js — YOY local ESLint plugin (CommonJS)
module.exports = {
  meta: { name: "yoy-local-rules", version: "1.0.0" },
  rules: {
    "no-hardcoded-data-paths": require("./no-hardcoded-data-paths"),
    "no-stale-dir-names":      require("./no-stale-dir-names"),
  },
};
