import { Router } from "express";
import { config } from "../config.js";
import * as db from "../db.js";
import { chatJSON } from "../llm.js";
import { retrieve } from "../rag.js";
import { chatSystemPrompt } from "../prompts.js";
import { detectEmergency } from "../redflags.js";

const router = Router();

const START_TRIGGER = "Please greet me and ask your first question.";

function languageName(patient) {
  return patient.language === "tamil" ? "Tamil" : "English";
}

// quick-reply buttons for the web page
function makeChips(suggestions) {

  if (!Array.isArray(suggestions)) {
    return [];
  }

  return suggestions
    .filter(function (s) { return typeof s === "string" && s.trim() !== "" && s.length <= 40; })
    .slice(0, 4)
    .map(function (s) { return { label: s.trim() }; });
}

// Build [{question, answer}] from the chat if the LLM did not give a history
function historyFromMessages(messages) {

  const history = [];

  for (let i = 0; i < messages.length - 1; i++) {

    const a = messages[i];
    const b = messages[i + 1];

    if (a.role === "assistant" && b.role === "user" && !b.hidden) {
      history.push({ question: a.text, answer: b.text });
    }
  }

  return history;
}

function cleanHistory(list) {

  if (!Array.isArray(list)) {
    return [];
  }

  return list
    .filter(function (h) { return h && h.question && h.answer; })
    .map(function (h) { return { question: String(h.question), answer: String(h.answer) }; });
}

function visibleUserTurns(messages) {
  return messages.filter(function (m) { return m.role === "user" && !m.hidden; }).length;
}

// the messages that are sent to the LLM
function llmMessages(systemPrompt, stored, newUserText) {

  const list = [{ role: "system", content: systemPrompt }];

  stored.forEach(function (m) {
    list.push({ role: m.role, content: m.content });
  });

  list.push({ role: "user", content: newUserText });

  return list;
}

function progress(turns) {
  return {
    current: Math.min(turns + 1, config.limits.expectedQuestions),
    total: config.limits.expectedQuestions
  };
}

/* ---------- POST /api/chat/start ---------- */

router.post("/start", async function (req, res, next) {

  try {

    const c = db.getCase(String((req.body || {}).caseId || ""));

    if (!c) {
      return res.status(404).json({ error: "case_not_found" });
    }

    const context = await retrieve({
      query: c.patient.department,
      caseId: c.id,
      knowledgeK: 2,
      documentsK: 3
    });

    const system = chatSystemPrompt({
      patient: c.patient,
      language: languageName(c.patient),
      context: context,
      expectedQuestions: config.limits.expectedQuestions
    });

    const { data, raw } = await chatJSON(llmMessages(system, [], START_TRIGGER));

    const reply = (data && data.reply) || raw;

    const stored = [
      { role: "user", content: START_TRIGGER, text: START_TRIGGER, hidden: true },
      {
        role: "assistant",
        content: JSON.stringify({ reply: reply, done: false, emergency: false, history: [], advice: "" }),
        text: reply
      }
    ];

    db.updateCase(c.id, {
      messages: stored,
      history: [],
      advice: "",
      emergency: false,
      chatDone: false,
      status: "chatting"
    });

    res.json({
      reply: reply,
      chips: makeChips(data && data.suggestions),
      progress: progress(0),
      done: false,
      emergency: false
    });

  } catch (err) {
    next(err);
  }
});

/* ---------- POST /api/chat ---------- */

router.post("/", async function (req, res, next) {

  try {

    const body = req.body || {};
    const c = db.getCase(String(body.caseId || ""));
    const message = String(body.message || "").trim();

    if (!c) {
      return res.status(404).json({ error: "case_not_found" });
    }

    if (message === "" || message.length > 2000) {
      return res.status(400).json({ error: "bad_message", message: "Message must be 1 to 2000 characters." });
    }

    if (c.chatDone) {
      return res.status(409).json({ error: "chat_finished" });
    }

    const turns = visibleUserTurns(c.messages) + 1;       // including this message
    const emergencyNow = c.emergency || detectEmergency(message);

    // 1. search the vector database
    const firstAnswer = c.messages.find(function (m) { return m.role === "user" && !m.hidden; });

    const context = await retrieve({
      query: message + (firstAnswer ? " " + firstAnswer.text : ""),
      caseId: c.id,
      knowledgeK: 3,
      documentsK: 3
    });

    // 2. ask the LLM
    const system = chatSystemPrompt({
      patient: c.patient,
      language: languageName(c.patient),
      context: context,
      expectedQuestions: config.limits.expectedQuestions
    });

    let userText = message;

    if (emergencyNow) {
      userText += "\n\n(The patient may have an emergency. Tell them to go to the emergency department now and finish.)";
    } else if (turns >= config.limits.maxPatientTurns) {
      userText += "\n\n(Please finish now and give the final solution.)";
    }

    const { data, raw } = await chatJSON(llmMessages(system, c.messages, userText));

    // 3. read the answer
    const reply = (data && data.reply) || raw;
    const done = Boolean(data && data.done) || emergencyNow || turns >= config.limits.maxPatientTurns;
    const emergency = emergencyNow || Boolean(data && data.emergency);

    const stored = c.messages.concat([
      { role: "user", content: message, text: message },
      {
        role: "assistant",
        content: JSON.stringify({ reply: reply, done: done, emergency: emergency, history: [], advice: "" }),
        text: reply
      }
    ]);

    let history = [];
    let advice = "";

    if (done) {
      history = cleanHistory(data && data.history);
      if (history.length === 0) {
        history = historyFromMessages(stored);
      }
      advice = (data && data.advice) || reply;
    }

    db.updateCase(c.id, {
      messages: stored,
      emergency: emergency,
      chatDone: done,
      history: done ? history : c.history,
      advice: done ? advice : c.advice,
      status: done ? "history_collected" : "chatting"
    });

    res.json({
      reply: reply,
      chips: done ? [] : makeChips(data && data.suggestions),
      progress: done ? { current: config.limits.expectedQuestions, total: config.limits.expectedQuestions } : progress(turns),
      done: done,
      emergency: emergency,
      history: history,
      advice: advice
    });

  } catch (err) {
    next(err);
  }
});

export default router;
