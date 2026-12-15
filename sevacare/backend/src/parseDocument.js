// Reads the useful fields (type, date, diagnosis, medicine ...) from OCR text.
// Simple rules - the patient can correct any field on the documents page, and
// the doctor verifies everything.

export function emptyFields(failed) {
  return {
    documentType: failed ? "Could not read document" : "",
    date: "",
    diagnosis: "",
    medicine: "",
    investigation: "",
    result: ""
  };
}

export function parseDocument(rawText) {

  const text = String(rawText || "").replace(/\r/g, "");
  const lines = text.split("\n").map(function (l) { return l.trim(); }).filter(Boolean);

  const out = emptyFields(false);

  // ----- document type -----
  if (/discharge\s+summary/i.test(text)) {
    out.documentType = "Discharge Summary";
  } else if (/(x-?\s?ray|ct\s?scan|mri|ultrasound|usg|ecg|radiolog|sonograph)/i.test(text) &&
             !/(tab\.|cap\.|syp)/i.test(text)) {
    out.documentType = "Scan / Imaging Report";
  } else if (/(\brx\b|prescription)/i.test(text)) {
    out.documentType = "Medical Prescription";
  } else if (/(haemoglobin|hemoglobin|platelet|wbc|glucose|creatinine|lipid|pathology|laborator|reference range)/i.test(text)) {
    out.documentType = "Laboratory Report";
  } else if (/(\btab\b|\bcap\b|\bsyp\b|\binj\b|tablet|capsule)/i.test(text)) {
    out.documentType = "Medical Prescription";
  } else {
    out.documentType = "Medical Document";
  }

  // ----- date (prefer one written after the word "date") -----
  const datePattern =
    "(\\d{1,2}[\\/\\-.]\\d{1,2}[\\/\\-.]\\d{2,4}|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}\\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?,?\\s+\\d{2,4})";

  let m = text.match(new RegExp("date[^\\n\\d]{0,12}" + datePattern, "i")) ||
          text.match(new RegExp(datePattern, "i"));

  if (m) {
    out.date = m[1];
  }

  // ----- diagnosis -----
  m = text.match(/(?:provisional\s+diagnosis|diagnosis|impression|\bdx\b)\s*[:\-]\s*([^\n]{3,120})/i);

  if (m) {
    out.diagnosis = m[1].trim();
  }

  // ----- medicines -----
  const medicines = [];

  lines.forEach(function (line) {

    const med = line.match(/^(?:\d+\s*[\).:\-]\s*)?((?:tab|tablet|cap|capsule|syp|syrup|inj|injection|oint|ointment|drops|gel|cream)\b\.?\s*[^\n]{2,60})/i);

    if (med && medicines.length < 6) {
      medicines.push(med[1].trim());
    }
  });

  if (medicines.length === 0) {

    lines.forEach(function (line) {

      const mg = line.match(/([A-Za-z][A-Za-z\- ]{2,30}\s?\d{2,4}\s?(?:mg|mcg|ml))/i);

      if (mg && medicines.length < 6) {
        medicines.push(mg[1].trim());
      }
    });
  }

  out.medicine = medicines.join("; ");

  // ----- investigations -----
  // [label, pattern]. Patterns allow the usual OCR slips (HbA1c read as HbAlc, 1/l/I)
  const tests = [
    ["Complete Blood Count", "complete\\s+blood\\s+count"], ["CBC", "cbc"],
    ["Blood Sugar", "blood\\s+sugar"], ["FBS", "fbs"], ["PPBS", "ppbs"],
    ["HbA1c", "hb\\s?a[1lI]\\s?c"],
    ["Lipid Profile", "lipid\\s+profile"], ["Thyroid Profile", "thyroid\\s+profile"], ["TSH", "tsh"],
    ["Urine Routine", "urine\\s+routine"], ["Creatinine", "creatinine"],
    ["LFT", "lft"], ["KFT", "kft"], ["ECG", "ecg"], ["X-Ray", "x[- ]?ray"],
    ["Ultrasound", "ultrasound"], ["MRI", "mri"], ["CT Scan", "ct\\s?scan"],
    ["Dengue", "dengue"], ["Malaria", "malaria"], ["Widal", "widal"], ["Echo", "echo"]
  ];

  const found = [];

  tests.forEach(function (t) {

    const re = new RegExp("\\b" + t[1] + "\\b", "i");

    if (re.test(text) && found.length < 6) {
      found.push(t[0]);
    }
  });

  out.investigation = found.join(", ");

  // ----- results (lines with a value) -----
  const values = [];

  lines.forEach(function (line) {

    const res = line.match(/((?:haemoglobin|hemoglobin|hb|wbc|rbc|platelets?|glucose|sugar|hba[1l]c|creatinine|cholesterol|tsh)[^\d\n]{0,20}\d+(?:\.\d+)?\s*[a-zA-Z%\/\.\^0-9]{0,10})/i);

    if (res && values.length < 5) {
      values.push(res[1].trim());
    }
  });

  out.result = values.join("; ");

  return out;
}
