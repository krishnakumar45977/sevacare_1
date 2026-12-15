// Turns text into vectors (lists of numbers) so the vector database can find
// "similar meaning" text.
//
//   local : a small free model that runs inside Node (no key needed)
//   hash  : a tiny built-in method with no download (lower quality)
//   api   : any OpenAI-compatible /embeddings server

import path from "node:path";
import { config, ROOT } from "./config.js";

const DIM = config.embeddings.dim;

let extractor = null;        // the local model, loaded on first use
let localFailed = false;     // true if the local model could not load
let activeProvider = null;   // "local" | "hash" | "api"

/* ---------- hash embedding (no download) ---------- */

function fnv1a(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function stem(word) {
  if (word.length > 5) {
    return word.replace(/(ing|ed|es|s)$/, "");
  }
  return word;
}

// very common words carry no meaning for searching
const STOP_WORDS = new Set([
  "a", "an", "the", "i", "me", "my", "we", "you", "your", "is", "am", "are", "was", "were",
  "be", "been", "have", "has", "had", "do", "does", "did", "and", "or", "but", "if", "of",
  "to", "in", "on", "at", "for", "with", "from", "by", "as", "it", "its", "this", "that",
  "also", "not", "no", "so", "than", "then", "too", "very", "can", "will", "just", "about",
  "before", "after", "took", "take", "taking", "got", "get", "some", "any", "when", "what"
]);

function hashEmbed(text) {

  const words = (String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
    .filter(function (w) { return !STOP_WORDS.has(w); })
    .map(stem);
  const vector = new Array(DIM).fill(0);

  function add(token, weight) {
    const h = fnv1a(token);
    const sign = (h & 1) === 0 ? 1 : -1;
    vector[(h >>> 1) % DIM] += sign * weight;
  }

  words.forEach(function (w, i) {
    add(w, 1);
    if (i > 0) {
      add(words[i - 1] + "_" + w, 0.5);   // word pairs help a little
    }
  });

  return normalise(vector);
}

function normalise(vector) {
  let sum = 0;
  for (const v of vector) {
    sum += v * v;
  }
  const norm = Math.sqrt(sum) || 1;
  return vector.map(function (v) { return v / norm; });
}

/* ---------- local model ---------- */

async function localEmbed(texts) {

  if (!extractor) {
    const { pipeline, env } = await import("@xenova/transformers");
    env.cacheDir = path.join(ROOT, "data", "models");
    extractor = await pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2");
  }

  const out = [];

  for (const text of texts) {
    const result = await extractor(text, { pooling: "mean", normalize: true });
    out.push(Array.from(result.data));
  }

  return out;
}

/* ---------- API embeddings ---------- */

async function apiEmbed(texts) {

  const { apiUrl, apiKey, apiModel } = config.embeddings;

  if (!apiUrl) {
    throw new Error("EMBEDDING_API_URL is not set");
  }

  const response = await fetch(apiUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + apiKey
    },
    body: JSON.stringify({ model: apiModel, input: texts })
  });

  if (!response.ok) {
    throw new Error("Embedding API error " + response.status);
  }

  const json = await response.json();

  return json.data.map(function (item) { return item.embedding; });
}

/* ---------- public ---------- */

// Which embedder is being used. Stored with every vector so that vectors made
// by different embedders are never compared with each other.
export function embedderId() {
  if (activeProvider === "api") {
    return "api-" + (config.embeddings.apiModel || "default");
  }
  if (activeProvider === "local") {
    return "local-minilm-384";
  }
  return "hash-384";
}

function chosenProvider() {

  const wanted = config.embeddings.provider;

  if (wanted === "api") {
    return "api";
  }

  if (wanted === "hash") {
    return "hash";
  }

  // "auto" and "local": use the local model unless it already failed
  return localFailed ? "hash" : "local";
}

export async function embed(texts) {

  const list = Array.isArray(texts) ? texts : [texts];

  if (list.length === 0) {
    return [];
  }

  let provider = chosenProvider();

  if (provider === "local") {

    try {
      const vectors = await localEmbed(list);
      activeProvider = "local";
      return vectors;
    } catch (err) {
      localFailed = true;
      provider = "hash";
      console.warn(
        "[embeddings] local model could not load (" + err.message + "). " +
        "Using the built-in hash embeddings instead."
      );
    }
  }

  if (provider === "api") {
    activeProvider = "api";
    return apiEmbed(list);
  }

  activeProvider = "hash";
  return list.map(hashEmbed);
}

export async function embedOne(text) {
  const vectors = await embed([text]);
  return vectors[0];
}

// call once at start so embedderId() is correct before searching
export async function warmUp() {
  await embed(["warm up"]);
  return embedderId();
}
