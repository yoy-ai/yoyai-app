"use strict";

// AME debt-beat 2026-11-18 — SINGLE OWNER of DCISemantic's init stages. _doInit in
// semantic-core-methods.js is a thin orchestrator; path resolution, main-table
// open/migrate, lessons-table bootstrap and the fail-closed teardown live here as
// InitMethods methods attached to the SAME prototype by attachSemanticCore (via
// attachInitCore) — this.* semantics and call order unchanged.
// Lineage: byte-verbatim relocation from _doInit (comments included); B/C/D
// dedented 2 spaces to method-body level only. Zone-pinned by
// r204-u268-semantic-core-split.test.js (zones re-pinned in the same PR).

const {
  TABLE_NAME,
  LESSON_TABLE_NAME,
  EMBEDDING_DIM,
} = require("./semantic-consts.js");

// Single owner for fresh-table bootstrap — was inlined at THREE sites (dimension
// migration, first run, lessons index): create an empty table at EMBEDDING_DIM
// from one sentinel row, open it, drop the sentinel. Schema shape per caller.
async function _createFreshTable(db, tableName, sentinelRow, deleteFilter) {
  const arrow = require("@lancedb/lancedb");
  await db.createTable(tableName, arrow.makeArrowTable([sentinelRow], { vectorStoreType: "cosine" }));
  const table = await db.openTable(tableName);
  await table.delete(deleteFilter);
  return table;
}

// Shared sentinel row for the conversations table (schema-defining; deleted after open).
const CONV_SENTINEL = {
  vector: new Array(EMBEDDING_DIM).fill(0),
  sessionId: "__schema__",
  date: "1970-01-01",
  turnIndex: -1,
  preview: "__schema__",
};

class InitMethods {
  async _initResolvePaths(opts) {
    // ─── Path resolution guard — never silently build an empty index ──
    // Historically only `vectorsPath` was honoured. Any other plausible
    // option name (dataDir / profileDir) was silently ignored and the path
    // fell back to CWD-relative "./vectors" — which happily CREATED a
    // brand-new EMPTY table with zero errors, so the caller believed the
    // index was loaded. Derive instead of silently discarding, and shout
    // on the fallback path.
    const path = require("path");
    let _resolvedVectorsPath = null;
    let _pathSource = null;
    if (opts.vectorsPath) {
      _resolvedVectorsPath = opts.vectorsPath;
      _pathSource = "vectorsPath";
    } else if (opts.dataDir) {
      _resolvedVectorsPath = path.join(opts.dataDir, "vectors");
      _pathSource = "dataDir";
    } else if (opts.profileDir) {
      _resolvedVectorsPath = path.join(opts.profileDir, "vectors");
      _pathSource = "profileDir";
    }
    if (_resolvedVectorsPath) {
      this._vectorsPath = path.resolve(_resolvedVectorsPath);
      if (_pathSource !== "vectorsPath") {
        this._log.warn("vectorsPath derived from opts." + _pathSource + " → " + this._vectorsPath);
      }
    } else {
      this._vectorsPath = "./vectors";
      this._log.warn(
        "init() called without vectorsPath/dataDir/profileDir — falling back to CWD-relative ./vectors (cwd=" +
          process.cwd() +
          "). This CREATES A NEW EMPTY INDEX; pass vectorsPath explicitly.",
      );
    }
    // Corpus dir is sibling of vectors dir (parent/../corpus or derive from data dir)
    this._corpusDir = opts.corpusDir || path.join(path.dirname(this._vectorsPath), "corpus");
    this._apiKey = opts.apiKey || this._apiKey || null;
  }

  async _initOpenMainTable(opts) {
    const lancedb = require("@lancedb/lancedb");
    const fs = require("fs");

    if (!fs.existsSync(this._vectorsPath)) {
      fs.mkdirSync(this._vectorsPath, { recursive: true });
    }

    this._db = await lancedb.connect(this._vectorsPath);
    const tables = await this._db.tableNames();

    if (tables.includes(TABLE_NAME)) {
      this._table = await this._db.openTable(TABLE_NAME);

      // ── Dimension migration: detect old schema, auto-rebuild ──
      await this._initMigrateDimension(opts);
    } else {
      this._table = await _createFreshTable(this._db, TABLE_NAME, CONV_SENTINEL, "sessionId = '__schema__'");
      this._log.info("Created LanceDB table: " + TABLE_NAME);
    }
  }

  // Dimension migration: detect old schema, auto-rebuild. Single owner of the
  // destructive-migration fail-closed guard (countRows refusal → DCI_DESTRUCTIVE_
  // MIGRATION). Byte-verbatim relocation from _initOpenMainTable (dedent only).
  async _initMigrateDimension(opts) {
    try {
      const schema = await this._table.schema();
      const vecField = schema.fields.find((f) => f.name === "vector");
      if (vecField) {
        // FixedSizeList: check child type for dimension
        let existingDim = null;
        if (vecField.type?.listSize) {
          existingDim = vecField.type.listSize;
        } else if (vecField.typeId === "FixedSizeList" && vecField.type) {
          existingDim = vecField.type.listSize || vecField.type._listSize;
        }

        if (existingDim && existingDim !== EMBEDDING_DIM) {
          // ── Fail-closed guard — a dimension "migration" DESTROYS rows ──
          // dropTable() below is irreversible. Refuse to run it against a
          // table that actually holds data unless the caller opted in.
          let _existingRows = 0;
          try {
            _existingRows = await this._table.countRows();
          } catch (_countErr) {
            _existingRows = -1; // unknown — treat as unsafe
            // [Bible §5 2026-11-09] guard itself is fail-closed, but the
            // allowDimensionMigration:true path would drop the table with an
            // UNKNOWN row count and zero trace — that must answer.
            this._log.warn(
              "Dimension-guard countRows failed (" +
                ((_countErr && _countErr.message) || _countErr) +
                ") — row count UNKNOWN, treating as unsafe",
            );
          }
          if (_existingRows !== 0 && !opts.allowDimensionMigration) {
            const _refusal = new Error(
              "Refusing destructive schema migration: " +
                TABLE_NAME +
                " holds " +
                (_existingRows < 0 ? "an unknown number of" : _existingRows) +
                " rows at " +
                this._vectorsPath +
                " (" +
                existingDim +
                "D → " +
                EMBEDDING_DIM +
                "D). " +
                "Proceeding would DELETE them. Pass { allowDimensionMigration: true } to do it deliberately.",
            );
            _refusal.code = "DCI_DESTRUCTIVE_MIGRATION";
            throw _refusal;
          }
          this._log.warn(
            "Schema migration: " +
              existingDim +
              "D → " +
              EMBEDDING_DIM +
              "D — dropping & recreating table (" +
              (_existingRows < 0 ? "row count UNKNOWN" : _existingRows + " rows will be deleted") +
              ")",
          );
          await this._db.dropTable(TABLE_NAME);
          this._needsRebuild = true;
          this._table = await _createFreshTable(this._db, TABLE_NAME, CONV_SENTINEL, "sessionId = '__schema__'");
          this._log.info("Schema migration: table recreated at " + EMBEDDING_DIM + "D — rebuild required");
        } else {
          this._log.info("Opened existing LanceDB table: " + TABLE_NAME + " (" + (existingDim || "unknown") + "D)");
        }
      }
    } catch (schemaErr) {
      // A refusal is a DECISION, not a schema-check hiccup — never swallow it.
      if (schemaErr && schemaErr.code === "DCI_DESTRUCTIVE_MIGRATION") throw schemaErr;
      this._log.debug("Schema check skipped: " + schemaErr.message);
    }
  }

  async _initLessonsTable() {
    // ── [P1-b] Lessons table — semantic recall for dci/learning/*.md ──
    // Independent table: schema migration of dci_conversations is NEVER affected.
    // Columns: { vector, lessonKey, date, title, tags, preview }
    try {
      const lessonTables = await this._db.tableNames();
      if (lessonTables.includes(LESSON_TABLE_NAME)) {
        this._lessonTable = await this._db.openTable(LESSON_TABLE_NAME);
      } else {
        this._lessonTable = await _createFreshTable(
          this._db,
          LESSON_TABLE_NAME,
          {
            vector: new Array(EMBEDDING_DIM).fill(0),
            lessonKey: "__schema__",
            date: "1970-01-01",
            title: "__schema__",
            tags: "[]",
            preview: "__schema__",
          },
          "lessonKey = '__schema__'",
        );
        this._log.info("Created LanceDB table: " + LESSON_TABLE_NAME + " (lessons vector index)");
      }
    } catch (lessonErr) {
      this._log.warn("Lessons table init failed (lesson recall will use keyword only): " + lessonErr.message);
      this._lessonTable = null;
    }
  }

  async _initFailClosed(err) {
    if (err && err.code === "DCI_DESTRUCTIVE_MIGRATION") {
      // Fail-closed: the index is left UNTOUCHED and semantic search is turned
      // off rather than silently deleting the user's memory. Grep still works.
      this._migrationRefused = true;
      this._migrationRefusedReason = err.message;
      this._ready = false;
      this._initPromise = null;
      this._log.warn("Semantic index DISABLED to protect data — " + err.message);
      return;
    }
    this._log.warn("Semantic index init failed (grep will still work): " + err.message);
    this._ready = false;
    this._initPromise = null;
  }
}

function attachInitCore(proto) {
  for (const name of ["_initResolvePaths", "_initOpenMainTable", "_initMigrateDimension", "_initLessonsTable", "_initFailClosed"]) {
    proto[name] = InitMethods.prototype[name];
  }
}

module.exports = { attachInitCore };
