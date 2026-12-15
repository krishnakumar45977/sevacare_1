import { config, llmConfigured } from "./src/config.js";
import { createApp } from "./src/app.js";
import { seedKnowledge } from "./src/rag.js";
import { getVectorStore } from "./src/vectorStore.js";
import { shutdownOcr } from "./src/ocr.js";
import { flush as flushDb } from "./src/db.js";

const app = createApp();

const server = app.listen(config.port, function () {

  console.log("");
  console.log("SevaCare backend running");
  console.log("  Open the app:  http://localhost:" + config.port);
  console.log("  Health check:  http://localhost:" + config.port + "/api/health");
  console.log("  LLM:           " + config.llm.name + " / " + config.llm.model +
              (llmConfigured() ? "" : "   (NO KEY - add LLM_API_KEY to .env; the page will use its offline chatbot)"));
  console.log("");

  // load the knowledge base into the vector database in the background
  seedKnowledge()
    .then(function (info) {
      console.log("[vector] knowledge base ready: " + info.count + " notes (" + info.model + ")" +
                  (info.seeded ? " - newly indexed" : ""));
    })
    .catch(function (err) {
      console.warn("[vector] could not prepare the knowledge base:", err.message);
    });
});

async function stop() {
  console.log("Stopping...");
  server.close();
  flushDb();
  try {
    const store = await getVectorStore();
    await store.flush();
  } catch (err) {
    // ignore
  }
  await shutdownOcr();
  process.exit(0);
}

process.on("SIGINT", stop);
process.on("SIGTERM", stop);
