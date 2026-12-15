// Talks to the LLM (OpenRouter, Groq, Mistral, OpenAI or any OpenAI-compatible
// server). The API key stays here on the server.

import { config, llmConfigured } from "./config.js";

export class LLMError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;       // NO_KEY | AUTH | RATE | BAD_REQUEST | EMPTY | FAILED
    this.status = status || 0;
  }
}

// Some models wrap their JSON in ```json fences or add words around it.
export function readJSON(raw) {

  const text = String(raw)
    .trim()
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/, "")
    .trim();

  try {
    return JSON.parse(text);
  } catch (err) {
    // try the part between the first { and the last }
  }

  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");

  if (start !== -1 && end > start) {
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch (err) {
      // fall through
    }
  }

  return null;
}

async function callLLM(messages, { json, temperature, maxTokens }) {

  if (!llmConfigured()) {
    throw new LLMError("NO_KEY", "LLM key is not set. Add LLM_API_KEY to backend/.env");
  }

  const body = {
    model: config.llm.model,
    messages: messages,
    temperature: temperature,
    max_tokens: maxTokens
  };

  if (json && config.llm.jsonMode) {
    body.response_format = { type: "json_object" };
  }

  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, config.llm.timeoutMs);

  let response;

  try {

    response = await fetch(config.llm.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + config.llm.apiKey
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });

  } catch (err) {
    throw new LLMError("FAILED", "Could not reach the LLM: " + err.message);
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {

    let detail = "";

    try {
      const errJson = await response.json();
      detail = (errJson.error && (errJson.error.message || JSON.stringify(errJson.error))) || errJson.message || "";
    } catch (err) {
      // no body
    }

    const status = response.status;
    const code =
      status === 401 || status === 403 ? "AUTH" :
      status === 429 ? "RATE" :
      status === 400 || status === 404 ? "BAD_REQUEST" : "FAILED";

    throw new LLMError(code, config.llm.name + " error " + status + (detail ? ": " + detail : ""), status);
  }

  const data = await response.json();
  const content = data.choices && data.choices[0] && data.choices[0].message
    ? data.choices[0].message.content
    : "";

  if (!content) {
    throw new LLMError("EMPTY", "The LLM sent an empty reply");
  }

  return content;
}

// reply expected as JSON (returns an object, or null if it was not valid JSON)
export async function chatJSON(messages, options = {}) {

  const raw = await callLLM(messages, {
    json: true,
    temperature: options.temperature ?? 0.4,
    maxTokens: options.maxTokens ?? 900
  });

  return { data: readJSON(raw), raw: raw };
}

// reply as plain text
export async function chatText(messages, options = {}) {

  return callLLM(messages, {
    json: false,
    temperature: options.temperature ?? 0.3,
    maxTokens: options.maxTokens ?? 900
  });
}
