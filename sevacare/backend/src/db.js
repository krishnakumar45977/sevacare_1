// A very small JSON-file database for cases, chat messages and documents.
// Good enough for a prototype. For production, move these tables to
// PostgreSQL / Supabase (the vector store already supports Supabase).

import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

let data = { cases: {}, documents: {} };
let loaded = false;
let saveTimer = null;

function load() {

  if (loaded) {
    return;
  }

  loaded = true;

  try {
    if (fs.existsSync(config.dbFile)) {
      data = JSON.parse(fs.readFileSync(config.dbFile, "utf8"));
      data.cases = data.cases || {};
      data.documents = data.documents || {};
    }
  } catch (err) {
    console.error("Could not read db.json, starting empty:", err.message);
  }
}

// write to a temp file first, then rename (so the file is never half written)
function writeNow() {

  fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });

  const tmp = config.dbFile + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, config.dbFile);
}

function save() {

  if (saveTimer) {
    return;
  }

  saveTimer = setTimeout(function () {
    saveTimer = null;
    writeNow();
  }, 200);
}

export function flush() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (loaded) {
    writeNow();
  }
}

/* ---------- cases ---------- */

export function createCase(record) {
  load();
  data.cases[record.id] = record;
  save();
  return record;
}

export function getCase(id) {
  load();
  return data.cases[id] || null;
}

export function updateCase(id, changes) {
  load();
  const c = data.cases[id];
  if (!c) {
    return null;
  }
  Object.assign(c, changes, { updatedAt: new Date().toISOString() });
  save();
  return c;
}

export function listCases() {
  load();
  return Object.values(data.cases).sort(function (a, b) {
    return String(b.createdAt).localeCompare(String(a.createdAt));
  });
}

/* ---------- documents ---------- */

export function addDocument(doc) {
  load();
  data.documents[doc.id] = doc;
  save();
  return doc;
}

export function getDocument(id) {
  load();
  return data.documents[id] || null;
}

export function updateDocument(id, changes) {
  load();
  const d = data.documents[id];
  if (!d) {
    return null;
  }
  Object.assign(d, changes);
  save();
  return d;
}

export function documentsOfCase(caseId) {
  load();
  return Object.values(data.documents).filter(function (d) {
    return d.caseId === caseId;
  });
}

export function removeDocumentsOfCase(caseId) {
  load();
  Object.keys(data.documents).forEach(function (id) {
    if (data.documents[id].caseId === caseId) {
      delete data.documents[id];
    }
  });
  save();
}
