import { Router } from "express";
import * as db from "../db.js";
import { chatText, LLMError } from "../llm.js";
import { summarySystemPrompt } from "../prompts.js";
import { reindexFields, removeCaseDocuments } from "../rag.js";

const router = Router();

function publicCase(c) {
  return {
    id: c.id,
    patient: c.patient,
    history: c.history,
    advice: c.advice,
    emergency: c.emergency,
    summary: c.summary,
    status: c.status,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt
  };
}

// optional protection for the case list: set ADMIN_KEY in .env
function adminOnly(req, res, next) {
  const key = process.env.ADMIN_KEY;
  if (key && req.get("x-admin-key") !== key) {
    return res.status(401).json({ error: "unauthorized" });
  }
  next();
}

function findCase(req, res) {
  const c = db.getCase(req.params.id);
  if (!c) {
    res.status(404).json({ error: "case_not_found" });
  }
  return c;
}

// GET /api/cases   (list for a doctor dashboard)
router.get("/", adminOnly, function (req, res) {
  res.json({
    cases: db.listCases().map(function (c) {
      return {
        id: c.id,
        name: c.patient.name,
        age: c.patient.age,
        department: c.patient.department,
        emergency: c.emergency,
        status: c.status,
        createdAt: c.createdAt
      };
    })
  });
});

// GET /api/cases/:id
router.get("/:id", function (req, res) {
  const c = findCase(req, res);
  if (c) {
    res.json({
      case: publicCase(c),
      documents: db.documentsOfCase(c.id).map(function (d) {
        return { id: d.id, fileName: d.fileName, fields: d.fields };
      })
    });
  }
});

// PUT /api/cases/:id/documents   (patient corrected the extracted fields)
router.put("/:id/documents", async function (req, res, next) {

  try {

    const c = findCase(req, res);
    if (!c) {
      return;
    }

    const list = Array.isArray(req.body.documents) ? req.body.documents : [];
    let changed = 0;

    for (const item of list) {

      const doc = db.getDocument(String(item.id || ""));

      if (!doc || doc.caseId !== c.id || !item.fields) {
        continue;
      }

      const fields = {};

      ["documentType", "date", "diagnosis", "medicine", "investigation", "result"].forEach(function (key) {
        fields[key] = String(item.fields[key] || "").slice(0, 300);
      });

      if (JSON.stringify(fields) !== JSON.stringify(doc.fields)) {

        db.updateDocument(doc.id, { fields: fields });
        changed++;

        try {
          await reindexFields({ caseId: c.id, docId: doc.id, fileName: doc.fileName, fields: fields });
        } catch (err) {
          console.warn("[vector] reindex failed:", err.message);
        }
      }
    }

    db.updateCase(c.id, { status: "documents_confirmed" });

    res.json({ ok: true, changed: changed });

  } catch (err) {
    next(err);
  }
});

// DELETE /api/cases/:id/documents   (patient removed all uploads)
router.delete("/:id/documents", async function (req, res, next) {

  try {
    const c = findCase(req, res);
    if (!c) {
      return;
    }
    await removeCaseDocuments(c.id);
    db.removeDocumentsOfCase(c.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/* ---------- summary for the doctor ---------- */

function templateSummary(c, docs) {

  const h = c.history || [];
  const answer = function (i) { return h[i] ? h[i].answer : "not provided"; };

  const docLines = docs.length
    ? docs.slice(0, 20).map(function (d) {
        const f = d.fields;
        return "- " + d.fileName + ": " + [f.documentType, f.date, f.diagnosis, f.medicine].filter(Boolean).join(", ");
      }).join("\n") + (docs.length > 20 ? "\n- and " + (docs.length - 20) + " more documents" : "")
    : "No previous documents provided.";

  return [
    "CHIEF COMPLAINT\n" + answer(0),
    "HISTORY OF PRESENT ILLNESS\nStarted: " + answer(1) + ". Severity: " + answer(3) + ".",
    "MEDICINES AND ALLERGIES\nMedicines: " + answer(5) + ". Allergies: " + answer(6) + ".",
    "PAST HISTORY\n" + answer(7),
    "PREVIOUS DOCUMENTS\n" + docLines,
    "RED FLAGS\n" + (c.emergency ? "Emergency symptoms were reported. Review immediately." : "No emergency symptoms were reported during case-taking."),
    "POINTS FOR THE DOCTOR TO VERIFY\nAll information is patient-reported or read by OCR and must be confirmed."
  ].join("\n\n");
}

// POST /api/cases/:id/summary
router.post("/:id/summary", async function (req, res, next) {

  try {

    const c = findCase(req, res);
    if (!c) {
      return;
    }

    const docs = db.documentsOfCase(c.id);

    const payload = {
      patient: { name: c.patient.name, age: c.patient.age, gender: c.patient.gender, department: c.patient.department },
      emergencyFlag: c.emergency,
      history: c.history,
      documents: docs.slice(0, 40).map(function (d) {
        return { file: d.fileName, ...d.fields };
      }),
      documentCount: docs.length
    };

    let summary;
    let source = "llm";

    try {
      summary = await chatText([
        { role: "system", content: summarySystemPrompt() },
        { role: "user", content: JSON.stringify(payload) }
      ]);
    } catch (err) {
      if (!(err instanceof LLMError)) {
        throw err;
      }
      summary = templateSummary(c, docs);
      source = "template";
    }

    db.updateCase(c.id, { summary: summary });

    res.json({ summary: summary, source: source });

  } catch (err) {
    next(err);
  }
});

// POST /api/cases/:id/submit
router.post("/:id/submit", function (req, res) {
  const c = findCase(req, res);
  if (c) {
    db.updateCase(c.id, { status: "sent_to_doctor" });
    res.json({ ok: true, status: "sent_to_doctor" });
  }
});

export default router;
