import { Router } from "express";
import multer from "multer";
import crypto from "node:crypto";
import { config } from "../config.js";
import * as db from "../db.js";
import { extractTextDetailed, workerCount } from "../ocr.js";
import { parseDocument, emptyFields } from "../parseDocument.js";
import { indexDocument } from "../rag.js";

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: config.limits.maxFileSizeMb * 1024 * 1024,
    files: config.limits.filesPerRequest
  },
  fileFilter: function (req, file, cb) {
    cb(null, /\.(pdf|jpe?g|png)$/i.test(file.originalname));
  }
});

// run `task` for every item, but only `limit` at the same time
async function runPool(items, limit, task) {

  const results = new Array(items.length);
  let next = 0;

  async function runner() {
    while (true) {
      const i = next++;
      if (i >= items.length) {
        return;
      }
      results[i] = await task(items[i], i);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, runner)
  );

  return results;
}

// POST /api/documents   (multipart: caseId + files[])
router.post("/", upload.array("files", config.limits.filesPerRequest), async function (req, res, next) {

  try {

    const caseId = String(req.body.caseId || "");
    const c = db.getCase(caseId);

    if (!c) {
      return res.status(404).json({ error: "case_not_found" });
    }

    const files = req.files || [];

    if (files.length === 0) {
      return res.status(400).json({ error: "no_files", message: "No supported files (PDF, JPG, PNG) were received." });
    }

    const already = db.documentsOfCase(caseId).length;

    if (already + files.length > config.limits.maxFilesPerCase) {
      return res.status(400).json({
        error: "too_many_files",
        message: "A case can have at most " + config.limits.maxFilesPerCase + " documents."
      });
    }

    const started = Date.now();

    const documents = await runPool(files, workerCount() * 2, async function (file) {

      const id = crypto.randomUUID();
      const fileName = Buffer.from(file.originalname, "latin1").toString("utf8");

      let text = "";
      let fields;
      let ok = true;
      let confidence = 0;

      try {
        const read = await extractTextDetailed({ buffer: file.buffer, fileName: fileName });
        text = read.text;
        confidence = read.confidence;

        if (confidence < config.ocr.minConfidence || text.trim().length < 10) {
          // mostly noise (blurry, too dark, handwriting ...): do not invent fields
          console.warn("[ocr] unreadable (confidence " + confidence + "):", fileName);
          fields = emptyFields(true);
          ok = false;
        } else {
          fields = parseDocument(text);
        }
      } catch (err) {
        console.error("[ocr] failed for", fileName, "-", err.message);
        fields = emptyFields(true);
        ok = false;
      }

      db.addDocument({
        id: id,
        caseId: caseId,
        fileName: fileName,
        fields: fields,
        text: text.slice(0, 4000),
        ok: ok,
        createdAt: new Date().toISOString()
      });

      // save into the vector database (a failure here must not lose the document)
      if (ok) {
        try {
          await indexDocument({ caseId, docId: id, fileName, text, fields });
        } catch (err) {
          console.warn("[vector] could not index", fileName, "-", err.message);
        }
      }

      return { id: id, fileName: fileName, ok: ok, confidence: confidence, fields: fields };
    });

    db.updateCase(caseId, { status: "documents_uploaded" });

    res.json({ documents: documents, ms: Date.now() - started });

  } catch (err) {
    next(err);
  }
});

export default router;
