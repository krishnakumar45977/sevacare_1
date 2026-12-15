import express from "express";
import cors from "cors";
import { config, llmConfigured } from "./config.js";
import { LLMError } from "./llm.js";
import { workerCount } from "./ocr.js";
import { embedderId } from "./embeddings.js";
import { getVectorStore } from "./vectorStore.js";
import patients from "./routes/patients.js";
import chat from "./routes/chat.js";
import documents from "./routes/documents.js";
import cases from "./routes/cases.js";

export function createApp() {

  const app = express();

  app.use(cors());
  app.use(express.json({ limit: "1mb" }));

  // ----- API -----

  app.get("/api/health", async function (req, res) {

    const store = await getVectorStore();

    res.json({
      ok: true,
      llm: {
        ready: llmConfigured(),
        provider: config.llm.name,
        model: config.llm.model
      },
      embeddings: embedderId(),
      vectorStore: store.name,
      ocrWorkers: workerCount(),
      maxFiles: config.limits.maxFilesPerCase
    });
  });

  app.use("/api/patients", patients);
  app.use("/api/chat", chat);
  app.use("/api/documents", documents);
  app.use("/api/cases", cases);

  app.use("/api", function (req, res) {
    res.status(404).json({ error: "not_found" });
  });

  // ----- the web pages (so http://localhost:3000 opens the prototype) -----

  app.use(express.static(config.frontendDir));

  // ----- errors -----

  app.use(function (err, req, res, next) {

    // the LLM is not available: the web page then uses its offline chatbot
    if (err instanceof LLMError) {
      console.warn("[llm] " + err.code + ": " + err.message);
      return res.status(503).json({ error: "llm_unavailable", code: err.code, message: err.message });
    }

    // upload problems (file too big, too many files)
    if (err && err.name === "MulterError") {
      return res.status(400).json({ error: "upload_error", message: err.message });
    }

    console.error(err);
    res.status(500).json({ error: "server_error", message: "Something went wrong on the server." });
  });

  return app;
}
