// RAG = Retrieval Augmented Generation.
// Before the LLM answers, we search the vector database for
//   1. general medical guidance (the knowledge base), and
//   2. the patient's own uploaded documents,
// and give the best matches to the LLM as extra context.

import fs from "node:fs";
import { config } from "./config.js";
import { embed, embedOne, embedderId, warmUp } from "./embeddings.js";
import { getVectorStore } from "./vectorStore.js";

const KNOWLEDGE = "knowledge";
const PATIENT_DOCS = "patient_docs";
const MIN_SCORE = 0.15;

let seeding = null;

/* ---------- knowledge base ---------- */

export function seedKnowledge() {

  if (!seeding) {

    seeding = (async function () {

      const store = await getVectorStore();
      const model = await warmUp();

      const have = await store.count({ collection: KNOWLEDGE, model: model });
      const entries = JSON.parse(fs.readFileSync(config.knowledgeFile, "utf8"));

      if (have === entries.length) {
        return { model: model, count: have, seeded: false };
      }

      // empty, changed, or made with a different embedder: build again
      await store.removeWhere({ collection: KNOWLEDGE });

      // the title is repeated so that it counts more than the long text
      const texts = entries.map(function (e) { return e.title + ". " + e.title + ". " + e.text; });
      const vectors = await embed(texts);

      await store.upsert(entries.map(function (e, i) {
        return {
          id: "kb-" + e.id,
          collection: KNOWLEDGE,
          text: e.text,
          metadata: { title: e.title, department: e.department },
          vector: vectors[i],
          model: model
        };
      }));

      return { model: model, count: entries.length, seeded: true };

    })().catch(function (err) {
      seeding = null;
      throw err;
    });
  }

  return seeding;
}

/* ---------- patient documents ---------- */

// cut long OCR text into small pieces so each piece has one topic
export function chunkText(text, size = 600, overlap = 80) {

  const clean = String(text || "").replace(/\s+/g, " ").trim();

  if (clean.length === 0) {
    return [];
  }

  const chunks = [];
  let start = 0;

  while (start < clean.length && chunks.length < 8) {

    let end = Math.min(start + size, clean.length);

    // try to end on a sentence or space
    if (end < clean.length) {
      const cut = Math.max(clean.lastIndexOf(". ", end), clean.lastIndexOf(" ", end));
      if (cut > start + size / 2) {
        end = cut + 1;
      }
    }

    chunks.push(clean.slice(start, end).trim());

    if (end >= clean.length) {
      break;
    }

    start = Math.max(end - overlap, start + 1);
  }

  return chunks;
}

function fieldsToSentence(fileName, f) {

  const parts = [
    f.documentType ? f.documentType : "Medical document",
    f.date ? "dated " + f.date : "",
    f.diagnosis ? "Diagnosis: " + f.diagnosis : "",
    f.medicine ? "Medicines: " + f.medicine : "",
    f.investigation ? "Tests: " + f.investigation : "",
    f.result ? "Results: " + f.result : ""
  ].filter(Boolean);

  return "(" + fileName + ") " + parts.join(". ") + ".";
}

// Save one document into the vector database (a summary piece + text pieces)
export async function indexDocument({ caseId, docId, fileName, text, fields }) {

  const store = await getVectorStore();

  const pieces = [fieldsToSentence(fileName, fields)].concat(chunkText(text));
  const vectors = await embed(pieces);
  const model = embedderId();

  await store.upsert(pieces.map(function (piece, i) {
    return {
      id: docId + "-" + i,
      collection: PATIENT_DOCS,
      text: piece,
      metadata: { caseId: caseId, docId: docId, fileName: fileName },
      vector: vectors[i],
      model: model
    };
  }));

  return pieces.length;
}

// the patient corrected the fields on the documents page: replace the summary piece
export async function reindexFields({ caseId, docId, fileName, fields }) {

  const store = await getVectorStore();
  const piece = fieldsToSentence(fileName, fields);
  const [vector] = await embed([piece]);

  await store.upsert([{
    id: docId + "-0",
    collection: PATIENT_DOCS,
    text: piece,
    metadata: { caseId: caseId, docId: docId, fileName: fileName },
    vector: vector,
    model: embedderId()
  }]);
}

export async function removeCaseDocuments(caseId) {
  const store = await getVectorStore();
  await store.removeWhere({ collection: PATIENT_DOCS, caseId: caseId });
}

/* ---------- search ---------- */

export async function retrieve({ query, caseId, knowledgeK = 3, documentsK = 3 }) {

  const empty = { knowledge: [], documents: [] };

  if (!query || !String(query).trim()) {
    return empty;
  }

  try {

    await seedKnowledge();

    const store = await getVectorStore();
    const vector = await embedOne(query);
    const model = embedderId();

    const knowledge = await store.query({ collection: KNOWLEDGE, vector, model, k: knowledgeK });

    const documents = caseId
      ? await store.query({ collection: PATIENT_DOCS, vector, model, k: documentsK, caseId })
      : [];

    return {
      knowledge: knowledge.filter(function (r) { return r.score >= MIN_SCORE; }),
      documents: documents.filter(function (r) { return r.score >= MIN_SCORE; })
    };

  } catch (err) {
    // never break the chat because search failed
    console.warn("[rag] search failed:", err.message);
    return empty;
  }
}
