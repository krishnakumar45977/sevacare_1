import { Router } from "express";
import crypto from "node:crypto";
import * as db from "../db.js";

const router = Router();

const DEPARTMENTS = [
  "General Medicine", "Cardiology", "Orthopaedics", "Paediatrics",
  "General Surgery", "ENT", "Dermatology"
];

// Check the registration form (the same rules as the web page)
function validate(body) {

  const errors = [];

  const name = String(body.name || "").trim();
  const age = Number(body.age);
  const phone = String(body.phone || "").trim();
  const gender = String(body.gender || "");
  const language = String(body.language || "english").toLowerCase();
  const departments = Array.isArray(body.departments) ? body.departments : [];

  if (name.length < 2 || name.length > 100) {
    errors.push("Name must be 2 to 100 characters.");
  }

  if (!Number.isInteger(age) || age < 1 || age > 99) {
    errors.push("Age must be a whole number from 1 to 99.");
  }

  if (!/^[0-9]{10}$/.test(phone)) {
    errors.push("Mobile number must be exactly 10 digits.");
  }

  if (!["Male", "Female", "Other"].includes(gender)) {
    errors.push("Please choose a gender.");
  }

  if (!["english", "tamil"].includes(language)) {
    errors.push("Language must be english or tamil.");
  }

  if (departments.length === 0 || !departments.every(function (d) { return DEPARTMENTS.includes(d); })) {
    errors.push("Choose at least one valid department.");
  }

  return {
    errors: errors,
    patient: {
      name: name,
      age: age,
      gender: gender,
      phone: phone,
      language: language,
      departments: departments,
      department: departments.join(", "),
      visit: body.visit === "emergency" ? "emergency" : "normal"
    }
  };
}

// POST /api/patients  -> creates a new case
router.post("/", function (req, res) {

  const { errors, patient } = validate(req.body || {});

  if (errors.length > 0) {
    return res.status(400).json({ error: "validation", messages: errors });
  }

  const now = new Date().toISOString();

  const record = db.createCase({
    id: crypto.randomUUID(),
    patient: patient,
    messages: [],            // chat: { role: "user" | "assistant", content }
    history: [],             // [{ question, answer }]
    advice: "",
    emergency: false,
    chatDone: false,
    summary: "",
    status: "registered",
    createdAt: now,
    updatedAt: now
  });

  res.status(201).json({ caseId: record.id });
});

export default router;
