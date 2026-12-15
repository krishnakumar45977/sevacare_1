// All settings are read from the .env file in one place.

import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(__dirname, "..");

// where the database files are kept (tests use a temporary folder)
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, "data");

// free / low-cost providers that all use the OpenAI "chat completions" format
const PROVIDERS = {
  openrouter: {
    name: "OpenRouter",
    url: "https://openrouter.ai/api/v1/chat/completions",
    model: "meta-llama/llama-3.3-70b-instruct:free",
    jsonMode: false
  },
  groq: {
    name: "Groq",
    url: "https://api.groq.com/openai/v1/chat/completions",
    model: "llama-3.3-70b-versatile",
    jsonMode: true
  },
  mistral: {
    name: "Mistral",
    url: "https://api.mistral.ai/v1/chat/completions",
    model: "mistral-small-latest",
    jsonMode: true
  },
  openai: {
    name: "OpenAI",
    url: "https://api.openai.com/v1/chat/completions",
    model: "gpt-4o-mini",
    jsonMode: true
  },
  custom: {
    name: "Custom",
    url: process.env.LLM_URL || "",
    model: "",
    jsonMode: false
  }
};

const providerKey = (process.env.LLM_PROVIDER || "openrouter").toLowerCase();
const provider = PROVIDERS[providerKey] || PROVIDERS.openrouter;

export const config = {
  port: Number(process.env.PORT) || 3000,

  llm: {
    provider: providerKey,
    name: provider.name,
    url: provider.url,
    model: process.env.LLM_MODEL || provider.model,
    jsonMode: provider.jsonMode,
    apiKey: (process.env.LLM_API_KEY || "").trim(),
    timeoutMs: 60000
  },

  embeddings: {
    provider: (process.env.EMBEDDING_PROVIDER || "auto").toLowerCase(),
    apiUrl: process.env.EMBEDDING_API_URL || "",
    apiKey: (process.env.EMBEDDING_API_KEY || "").trim(),
    apiModel: process.env.EMBEDDING_API_MODEL || "",
    dim: 384
  },

  vector: {
    store: (process.env.VECTOR_STORE || "local").toLowerCase(),
    supabaseUrl: process.env.SUPABASE_URL || "",
    supabaseKey: (process.env.SUPABASE_SERVICE_KEY || "").trim(),
    file: path.join(DATA_DIR, "vectors.json")
  },

  ocr: {
    workers: Number(process.env.OCR_WORKERS) || 0,
    // Longest side (pixels) an image is scaled to before OCR. 4000 keeps a normal
    // 12-megapixel phone photo at full size. Smaller values (it was 1600) blur the
    // decimal points in small lab values, so 13.5 can be read as 135.
    maxImageSide: Number(process.env.OCR_MAX_SIDE) || 4000,
    maxPdfPages: 3,
    // Scanned PDFs are drawn at this zoom before OCR (2 = ~144 dpi, 3 = ~216 dpi)
    pdfScale: Number(process.env.OCR_PDF_SCALE) || 3,
    // At or above this confidence (0-100) the page is accepted as correctly rotated.
    // Below it, the other 3 rotations are tried and the best one is kept.
    goodConfidence: 65,
    // Below this the text is mostly noise: the document is reported as
    // "Could not read document" instead of showing wrong fields.
    minConfidence: Number(process.env.OCR_MIN_CONFIDENCE) || 40
  },

  limits: {
    maxFilesPerCase: Number(process.env.MAX_FILES_PER_CASE) || 1000,
    maxFileSizeMb: 15,
    filesPerRequest: 50,
    maxPatientTurns: 12,
    expectedQuestions: 8
  },

  dbFile: path.join(DATA_DIR, "db.json"),
  knowledgeFile: path.join(ROOT, "data", "knowledge.json"),
  frontendDir: path.resolve(ROOT, "..", "prototype")
};

export function llmConfigured() {
  if (config.llm.provider === "custom") {
    return Boolean(config.llm.url);
  }
  return config.llm.apiKey !== "" && !config.llm.apiKey.startsWith("PASTE");
}
