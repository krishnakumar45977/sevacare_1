// End-to-end test of the whole backend with a FAKE LLM server.
// Real parts: Express, OCR (Tesseract), PDF reading, embeddings (hash),
// the vector database (local file) and the database.
//
// Run with:  npm test

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/* ---------- fake LLM (speaks the OpenAI chat format) ---------- */

const llm = { down: false, systemPrompts: [], lastUserText: "" };

function fakeReply(messages) {

  const system = messages[0].content;
  llm.systemPrompts.push(system);

  const userMessages = messages.filter(function (m) { return m.role === "user"; });
  const last = userMessages[userMessages.length - 1].content;
  llm.lastUserText = last;

  // summary request
  if (system.startsWith("You write a short clinical summary")) {
    return "CHIEF COMPLAINT\nfake summary from the LLM";
  }

  if (last.startsWith("Please greet me")) {
    return JSON.stringify({
      reply: "Hello! What is your main health problem?",
      suggestions: ["Fever", "Cough", "Pain"],
      done: false, emergency: false, history: [], advice: ""
    });
  }

  // finish after 3 patient answers
  if (userMessages.length >= 4 || /finish now|emergency department now/.test(last)) {
    return "```json\n" + JSON.stringify({
      reply: "Thank you. Here is your summary and advice.",
      suggestions: [], done: true, emergency: false,
      history: [
        { question: "Main problem?", answer: "fever and cough" },
        { question: "Since when?", answer: "2 days" }
      ],
      advice: "Rest, fluids, see a doctor if it gets worse."
    }) + "\n```";
  }

  return JSON.stringify({
    reply: "How severe is it?",
    suggestions: ["Mild", "Moderate", "Severe"],
    done: false, emergency: false, history: [], advice: ""
  });
}

const llmServer = http.createServer(function (req, res) {

  let body = "";
  req.on("data", function (c) { body += c; });
  req.on("end", function () {

    if (llm.down) {
      res.writeHead(500, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: { message: "fake outage" } }));
    }

    const payload = JSON.parse(body);

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: fakeReply(payload.messages) } }] }));
  });
});

/* ---------- start everything ---------- */

let base = "";
let appServer;
let dataDir;

before(async function () {

  await new Promise(function (r) { llmServer.listen(0, "127.0.0.1", r); });
  const llmPort = llmServer.address().port;

  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sevacare-test-"));

  process.env.DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "custom";
  process.env.LLM_URL = "http://127.0.0.1:" + llmPort + "/v1/chat/completions";
  process.env.LLM_API_KEY = "test-key";
  process.env.EMBEDDING_PROVIDER = "hash";
  process.env.VECTOR_STORE = "local";
  process.env.MAX_FILES_PER_CASE = "5";

  const { createApp } = await import("../src/app.js");
  const { seedKnowledge } = await import("../src/rag.js");

  await seedKnowledge();

  await new Promise(function (resolve) {
    appServer = createApp().listen(0, "127.0.0.1", resolve);
  });

  base = "http://127.0.0.1:" + appServer.address().port;
});

after(async function () {
  appServer.close();
  llmServer.close();
  const { shutdownOcr } = await import("../src/ocr.js");
  await shutdownOcr();
  const { flush } = await import("../src/db.js");
  flush();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/* ---------- helpers ---------- */

async function api(method, url, body) {
  const response = await fetch(base + url, {
    method: method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: response.status, json: await response.json() };
}

const goodPatient = {
  name: "Test Patient", age: 44, gender: "Male", phone: "9876543210",
  language: "english", departments: ["General Medicine", "Cardiology"]
};

async function newCase() {
  const r = await api("POST", "/api/patients", goodPatient);
  assert.equal(r.status, 201);
  return r.json.caseId;
}

async function upload(caseId, names) {

  const form = new FormData();
  form.append("caseId", caseId);

  names.forEach(function (name) {
    const data = fs.readFileSync(path.join(here, "samples", name));
    form.append("files", new Blob([data]), name);
  });

  const response = await fetch(base + "/api/documents", { method: "POST", body: form });
  return { status: response.status, json: await response.json() };
}

/* ---------- tests ---------- */

test("health check", async function () {
  const r = await api("GET", "/api/health");
  assert.equal(r.status, 200);
  assert.equal(r.json.llm.ready, true);
  assert.equal(r.json.vectorStore, "local file");
  assert.equal(r.json.embeddings, "hash-384");
});

test("registration is validated on the server", async function () {

  const cases = [
    { ...goodPatient, age: 0 },
    { ...goodPatient, age: 100 },
    { ...goodPatient, phone: "12345" },
    { ...goodPatient, phone: "98765abcde" },
    { ...goodPatient, departments: [] },
    { ...goodPatient, name: "" }
  ];

  for (const bad of cases) {
    const r = await api("POST", "/api/patients", bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
  }

  const ok = await api("POST", "/api/patients", goodPatient);
  assert.equal(ok.status, 201);
  assert.ok(ok.json.caseId);
});

test("chat: start, quick replies, finish, history saved", async function () {

  const id = await newCase();

  const start = await api("POST", "/api/chat/start", { caseId: id });
  assert.equal(start.status, 200);
  assert.match(start.json.reply, /main health problem/);
  assert.deepEqual(start.json.chips.map(function (c) { return c.label; }), ["Fever", "Cough", "Pain"]);
  assert.equal(start.json.progress.current, 1);

  let result;
  for (const text of ["fever and cough", "2 days", "moderate"]) {
    result = await api("POST", "/api/chat", { caseId: id, message: text });
    assert.equal(result.status, 200);
  }

  assert.equal(result.json.done, true);
  assert.equal(result.json.history.length, 2);
  assert.equal(result.json.history[0].answer, "fever and cough");
  assert.match(result.json.advice, /Rest, fluids/);

  // chat is finished now
  const again = await api("POST", "/api/chat", { caseId: id, message: "hello" });
  assert.equal(again.status, 409);

  const saved = await api("GET", "/api/cases/" + id);
  assert.equal(saved.json.case.status, "history_collected");
  assert.equal(saved.json.case.history.length, 2);
});

test("emergency words end the chat even if the LLM does not notice", async function () {

  const id = await newCase();
  await api("POST", "/api/chat/start", { caseId: id });

  const r = await api("POST", "/api/chat", { caseId: id, message: "I have severe chest pain" });

  assert.equal(r.json.done, true);
  assert.equal(r.json.emergency, true);
  assert.ok(r.json.history.length >= 1);
  assert.match(llm.lastUserText, /emergency department now/);
});

test("OCR: image, scanned PDF and digital PDF are read", async function () {

  const id = await newCase();

  const r = await upload(id, ["prescription.png", "lab.jpg", "scanned.pdf", "digital.pdf"]);

  assert.equal(r.status, 200);
  assert.equal(r.json.documents.length, 4);

  const byName = {};
  r.json.documents.forEach(function (d) { byName[d.fileName] = d; });

  Object.values(byName).forEach(function (d) { assert.equal(d.ok, true, d.fileName); });

  const presc = byName["prescription.png"].fields;
  assert.equal(presc.documentType, "Medical Prescription");
  assert.match(presc.date, /15\/08\/2026/);
  assert.match(presc.diagnosis, /Fever/i);
  assert.match(presc.medicine, /Paracetamol/i);

  const lab = byName["lab.jpg"].fields;
  assert.equal(lab.documentType, "Laboratory Report");
  assert.match(lab.result, /13\.5/);

  // scanned PDF went through OCR too
  assert.match(byName["scanned.pdf"].fields.result, /13\.5/);

  // digital PDF was read as text
  const digital = byName["digital.pdf"].fields;
  assert.equal(digital.documentType, "Discharge Summary");
  assert.match(digital.diagnosis, /gastroenteritis/i);
});

test("OCR: sideways and upside-down photos are turned the right way up", async function () {

  const id = await newCase();

  const r = await upload(id, ["prescription-sideways.png", "lab-upside-down.jpg"]);

  assert.equal(r.status, 200);

  const byName = {};
  r.json.documents.forEach(function (d) { byName[d.fileName] = d; });

  const presc = byName["prescription-sideways.png"];
  assert.equal(presc.ok, true);
  assert.equal(presc.fields.documentType, "Medical Prescription");
  assert.match(presc.fields.date, /15\/08\/2026/);
  assert.match(presc.fields.medicine, /Paracetamol/i);

  const lab = byName["lab-upside-down.jpg"];
  assert.equal(lab.ok, true);
  assert.equal(lab.fields.documentType, "Laboratory Report");
  assert.match(lab.fields.result, /13\.5/);
});

test("OCR: an unreadable picture is reported as such, not filled with wrong fields", async function () {

  const id = await newCase();

  const r = await upload(id, ["unreadable.jpg"]);

  assert.equal(r.status, 200);

  const doc = r.json.documents[0];
  assert.equal(doc.ok, false);
  assert.equal(doc.fields.documentType, "Could not read document");
  assert.equal(doc.fields.diagnosis, "");
  assert.equal(doc.fields.medicine, "");
});

test("OCR: digital PDF is read directly from its text layer (no OCR)", async function () {

  const { extractTextDetailed } = await import("../src/ocr.js");

  // run twice: an older PDF library failed on its first call only
  for (let i = 0; i < 2; i++) {
    const out = await extractTextDetailed({
      buffer: fs.readFileSync(path.join(here, "samples", "digital.pdf")),
      fileName: "digital.pdf"
    });

    assert.equal(out.confidence, 100);      // 100 = read as text, OCR was not needed
    assert.match(out.text, /gastroenteritis/i);
  }
});

test("vector database: the chat gets the patient's own documents and medical notes", async function () {

  const id = await newCase();

  await upload(id, ["prescription.png"]);
  await api("POST", "/api/chat/start", { caseId: id });

  llm.systemPrompts.length = 0;
  await api("POST", "/api/chat", { caseId: id, message: "I have fever and I took Paracetamol before" });

  const system = llm.systemPrompts[0];

  assert.match(system, /PATIENT'S PREVIOUS DOCUMENTS/);
  assert.match(system, /Paracetamol/);
  assert.match(system, /REFERENCE NOTES/);
  assert.match(system, /Fever in adults/);

  // another patient must NOT see this patient's documents
  const other = await newCase();
  await api("POST", "/api/chat/start", { caseId: other });
  llm.systemPrompts.length = 0;
  await api("POST", "/api/chat", { caseId: other, message: "I have fever" });
  assert.doesNotMatch(llm.systemPrompts[0], /Paracetamol 500/);
});

test("documents: corrections are saved and the case file limit is enforced", async function () {

  const id = await newCase();
  const up = await upload(id, ["prescription.png", "lab.jpg", "digital.pdf"]);
  const docs = up.json.documents;

  const edited = docs.map(function (d) {
    return { id: d.id, fields: { ...d.fields, diagnosis: d.id === docs[0].id ? "Corrected diagnosis" : d.fields.diagnosis } };
  });

  const put = await api("PUT", "/api/cases/" + id + "/documents", { documents: edited });
  assert.equal(put.status, 200);
  assert.equal(put.json.changed, 1);

  const got = await api("GET", "/api/cases/" + id);
  assert.equal(got.json.documents.find(function (d) { return d.id === docs[0].id; }).fields.diagnosis, "Corrected diagnosis");

  // limit is 5 in this test: 3 used, 3 more is too many
  const tooMany = await upload(id, ["prescription.png", "lab.jpg", "digital.pdf"]);
  assert.equal(tooMany.status, 400);
  assert.equal(tooMany.json.error, "too_many_files");
});

test("summary: LLM summary, and a template when the LLM is down", async function () {

  const id = await newCase();
  await api("POST", "/api/chat/start", { caseId: id });
  for (const text of ["fever", "2 days", "mild"]) {
    await api("POST", "/api/chat", { caseId: id, message: text });
  }

  const good = await api("POST", "/api/cases/" + id + "/summary");
  assert.equal(good.json.source, "llm");
  assert.match(good.json.summary, /fake summary/);

  llm.down = true;
  const fallback = await api("POST", "/api/cases/" + id + "/summary");
  llm.down = false;

  assert.equal(fallback.json.source, "template");
  assert.match(fallback.json.summary, /CHIEF COMPLAINT/);

  const sent = await api("POST", "/api/cases/" + id + "/submit");
  assert.equal(sent.json.status, "sent_to_doctor");
});

test("LLM outage gives 503 so the web page can use its offline chatbot", async function () {

  const id = await newCase();

  llm.down = true;
  const r = await api("POST", "/api/chat/start", { caseId: id });
  llm.down = false;

  assert.equal(r.status, 503);
  assert.equal(r.json.error, "llm_unavailable");
});
