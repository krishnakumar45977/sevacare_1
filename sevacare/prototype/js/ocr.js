// =====================================================
// DOCUMENTS PAGE - multi upload (max 1000) + fast OCR
// =====================================================
//
// Why this is fast:
//  1. Many Tesseract workers run in parallel (one per CPU core)
//  2. PDFs that already contain text are read directly (no OCR needed)
//  3. Images are resized + converted to grayscale before OCR
//  4. Files are processed one by one from a queue, so memory stays low
//     even with 1000 files
// =====================================================

const MAX_FILES = 1000;
const MAX_IMAGE_SIDE = 3000;   // bigger images are scaled down (less memory on phones). 1600 lost small print and decimal points.
const BIG_IMAGE = 2000;        // above this, the direction of the page is checked on a small copy first
const PROBE_SIDE = 1100;       // size of that small copy
const GOOD_CONFIDENCE = 65;    // OCR confidence (0-100) that means "read correctly"
const UPRIGHT_ENOUGH = 55;     // small-copy confidence that needs no rotation test
const MIN_CONFIDENCE = 40;     // below this the page is mostly noise: report "could not read"
const MAX_PDF_PAGES = 3;       // pages read per PDF
const PAGE_SIZE = 20;          // documents shown at once in the list

let selectedFiles = [];
let results = [];
let shownCount = 0;

const FIELDS = [
    ["documentType", "Document Type"],
    ["date", "Document Date"],
    ["diagnosis", "Diagnosis"],
    ["medicine", "Medicine"],
    ["investigation", "Investigation"],
    ["result", "Result"]
];


// ---------- Select / drop files ----------

document.addEventListener("DOMContentLoaded", function () {

    const input = document.getElementById("documentInput");
    const area = document.getElementById("uploadArea");

    if (!input || !area) {
        return;
    }

    input.addEventListener("change", function () {
        addFiles(Array.from(this.files));
        this.value = "";   // allows choosing the same files again
    });

    ["dragenter", "dragover"].forEach(function (name) {
        area.addEventListener(name, function (e) {
            e.preventDefault();
            area.classList.add("drag-over");
        });
    });

    ["dragleave", "drop"].forEach(function (name) {
        area.addEventListener(name, function (e) {
            e.preventDefault();
            area.classList.remove("drag-over");
        });
    });

    area.addEventListener("drop", function (e) {
        addFiles(Array.from(e.dataTransfer.files));
    });

    if (window.pdfjsLib) {
        pdfjsLib.GlobalWorkerOptions.workerSrc =
            "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    }

});


function isSupported(file) {
    return /\.(pdf|jpe?g|png)$/i.test(file.name);
}

function addFiles(newFiles) {

    const supported = newFiles.filter(isSupported);

    if (supported.length < newFiles.length) {
        alert("Some files were skipped. Only PDF, JPG, JPEG and PNG are supported.");
    }

    const known = new Set(
        selectedFiles.map(function (f) { return f.name + "|" + f.size + "|" + f.lastModified; })
    );

    let overLimit = 0;

    supported.forEach(function (file) {

        const key = file.name + "|" + file.size + "|" + file.lastModified;

        if (known.has(key)) {
            return;
        }

        if (selectedFiles.length >= MAX_FILES) {
            overLimit++;
            return;
        }

        known.add(key);
        selectedFiles.push(file);
    });

    if (overLimit > 0) {
        alert("You can upload a maximum of " + MAX_FILES + " documents at a time. " +
              overLimit + " file(s) were not added.");
    }

    // new files added -> old results are no longer valid
    results = [];
    document.getElementById("ocrResult").classList.add("hidden");

    refreshSelection();
}

function refreshSelection() {

    if (selectedFiles.length === 0) {
        document.getElementById("selectedFile").classList.add("hidden");
        document.getElementById("analyzeBtn").classList.add("hidden");
        return;
    }

    const totalBytes = selectedFiles.reduce(function (sum, f) { return sum + f.size; }, 0);

    document.getElementById("fileName").textContent =
        selectedFiles.length + (selectedFiles.length === 1 ? " file selected" : " files selected") +
        " (limit " + MAX_FILES + ")";

    document.getElementById("fileSize").textContent =
        "Total size: " + formatFileSize(totalBytes);

    document.getElementById("selectedFile").classList.remove("hidden");
    document.getElementById("analyzeBtn").classList.remove("hidden");
}

function formatFileSize(bytes) {

    if (bytes < 1024) {
        return bytes + " Bytes";
    }

    if (bytes < 1024 * 1024) {
        return (bytes / 1024).toFixed(1) + " KB";
    }

    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function removeDocument() {

    // the documents were already sent to the server: remove them there too
    if (results.some(function (r) { return r && r.id; }) && window.SevaAPI) {
        SevaAPI.clearDocuments();
    }

    selectedFiles = [];
    results = [];

    document.getElementById("documentInput").value = "";
    document.getElementById("selectedFile").classList.add("hidden");
    document.getElementById("analyzeBtn").classList.add("hidden");
    document.getElementById("ocrResult").classList.add("hidden");
}


// ---------- Analyze ----------

async function analyzeDocument() {

    if (selectedFiles.length === 0) {
        alert("Please select your medical documents first.");
        return;
    }

    // Backend running? Then the server reads the documents (OCR + vector database).
    if (window.SevaAPI && SevaAPI.caseId() !== "" && (await SevaAPI.online())) {

        const finished = await analyzeOnServer();

        if (finished) {
            return;
        }

        // the server could not be reached: continue with OCR inside the browser
    }

    if (!window.Tesseract || !window.pdfjsLib) {
        alert("OCR libraries could not be loaded. Please check your internet connection and reload the page.");
        return;
    }

    const files = selectedFiles.slice();
    const total = files.length;

    document.getElementById("analyzeBtn").classList.add("hidden");
    document.getElementById("ocrResult").classList.add("hidden");
    document.getElementById("processing").classList.remove("hidden");

    setProgress(0, total, "Starting OCR engine...");

    const started = performance.now();

    // One OCR worker per CPU core (but never more than the number of files)
    const cores = navigator.hardwareConcurrency || 4;
    const workerCount = Math.max(1, Math.min(cores, 8, total));

    let scheduler = null;

    try {

        scheduler = Tesseract.createScheduler();

        const workers = await Promise.all(
            Array.from({ length: workerCount }, function () {
                return Tesseract.createWorker("eng");
            })
        );

        workers.forEach(function (w) { scheduler.addWorker(w); });

        results = new Array(total);

        let next = 0;
        let done = 0;

        // keep the workers busy: a little more jobs than workers
        const concurrency = workerCount * 2;

        async function runner() {

            while (true) {

                const index = next++;

                if (index >= total) {
                    return;
                }

                const file = files[index];

                try {
                    const read = await extractText(file, scheduler);

                    if (read.confidence < MIN_CONFIDENCE || read.text.trim().length < 10) {
                        // mostly noise (blurry, too dark, handwriting ...): do not invent fields
                        results[index] = emptyResult(file.name, true);
                    } else {
                        results[index] = parseDocument(read.text, file.name);
                    }
                } catch (err) {
                    console.error("OCR failed for", file.name, err);
                    results[index] = emptyResult(file.name, true);
                }

                done++;
                setProgress(done, total);
            }
        }

        await Promise.all(
            Array.from({ length: Math.min(concurrency, total) }, runner)
        );

    } catch (err) {

        console.error(err);
        alert("Something went wrong while reading the documents. Please try again.");
        document.getElementById("processing").classList.add("hidden");
        document.getElementById("analyzeBtn").classList.remove("hidden");
        return;

    } finally {

        if (scheduler) {
            scheduler.terminate();
        }
    }

    const seconds = ((performance.now() - started) / 1000).toFixed(1);

    document.getElementById("processing").classList.add("hidden");

    showResults(total, seconds);
}

// ---------- Read the documents on the server ----------

const SERVER_BATCH = 20;     // files sent in one request

function resultFromServer(doc) {
    return {
        id: doc.id,
        fileName: doc.fileName,
        documentType: doc.fields.documentType,
        date: doc.fields.date,
        diagnosis: doc.fields.diagnosis,
        medicine: doc.fields.medicine,
        investigation: doc.fields.investigation,
        result: doc.fields.result
    };
}

// returns true when finished, false when the server could not be reached
async function analyzeOnServer() {

    const files = selectedFiles.slice();
    const total = files.length;

    document.getElementById("analyzeBtn").classList.add("hidden");
    document.getElementById("ocrResult").classList.add("hidden");
    document.getElementById("processing").classList.remove("hidden");

    setProgress(0, total, "Sending documents to the server...");

    const started = performance.now();

    // start clean so that a second "Analyze" does not create duplicates
    await SevaAPI.clearDocuments();

    results = [];

    for (let i = 0; i < total; i += SERVER_BATCH) {

        const batch = files.slice(i, i + SERVER_BATCH);

        try {

            const docs = await SevaAPI.uploadDocuments(batch);

            docs.forEach(function (doc) { results.push(resultFromServer(doc)); });

        } catch (err) {

            console.warn("Server OCR failed:", err.message);

            // server not reachable at the very beginning: use the browser instead
            if (err.network && results.length === 0) {
                results = [];
                document.getElementById("processing").classList.add("hidden");
                return false;
            }

            if (err.status === 400) {
                alert(err.message);
            }

            batch.forEach(function (file) {
                results.push(emptyResult(file.name, true));
            });
        }

        setProgress(Math.min(i + SERVER_BATCH, total), total, "Reading documents on the server...");
    }

    const seconds = ((performance.now() - started) / 1000).toFixed(1);

    document.getElementById("processing").classList.add("hidden");

    showResults(total, seconds);

    return true;
}


function setProgress(done, total, message) {

    document.getElementById("processingTitle").textContent =
        "Analyzing documents... " + done + " / " + total;

    document.getElementById("processingText").textContent =
        message || "Extracting important medical information";

    document.getElementById("batchFill").style.width =
        (total ? (done / total) * 100 : 0) + "%";
}


// ---------- Text extraction ----------

// returns { text, confidence (0-100) }
async function extractText(file, scheduler) {

    if (/\.pdf$/i.test(file.name)) {
        return extractPdfText(file, scheduler);
    }

    const bitmap = await loadBitmap(file);

    try {
        return await readUpright(bitmap, scheduler);
    } finally {
        bitmap.close();
    }
}

async function loadBitmap(file) {

    try {
        // follow the phone camera's rotation (EXIF)
        return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch (err) {
        return await createImageBitmap(file);      // older browsers
    }
}

// Draws `source` (image or canvas) turned by 0/90/180/270 degrees, at most
// `maxSide` pixels on its longest side. Grayscale + a little contrast helps OCR.
function renderTurned(source, maxSide, degrees) {

    const scale = Math.min(1, maxSide / Math.max(source.width, source.height));
    const w = Math.round(source.width * scale);
    const h = Math.round(source.height * scale);
    const sideways = degrees === 90 || degrees === 270;

    const canvas = document.createElement("canvas");
    canvas.width = sideways ? h : w;
    canvas.height = sideways ? w : h;

    const ctx = canvas.getContext("2d");

    ctx.filter = "grayscale(1) contrast(1.15)";
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(degrees * Math.PI / 180);
    ctx.drawImage(source, -w / 2, -h / 2, w, h);

    return canvas;
}

async function recognizeTurned(scheduler, source, maxSide, degrees) {

    const canvas = renderTurned(source, maxSide, degrees);

    try {
        const out = await scheduler.addJob("recognize", canvas);

        return {
            text: out.data.text || "",
            confidence: Number(out.data.confidence) || 0,
            rotation: degrees
        };

    } finally {
        canvas.width = 0;
        canvas.height = 0;
    }
}

// Reads one picture the right way up.
//  Normal size: read it; if the text looks like noise (wrong way up), try the other
//  directions. Big photo: the direction is found on a small copy first, then the
//  page is read at full size once (a wrong-way-up page is slow to read).
async function readUpright(source, scheduler) {

    const big = Math.min(Math.max(source.width, source.height), MAX_IMAGE_SIDE) > BIG_IMAGE;

    // tries the other 3 directions; picks one only if it is clearly better
    async function bestAngle(maxSide, start) {

        let angle = 0;
        let best = start;

        for (const degrees of [90, 270, 180]) {

            const probe = await recognizeTurned(scheduler, source, maxSide, degrees);

            if (probe.confidence > best.confidence + 10) {
                best = probe;
                angle = degrees;
            }

            if (angle && best.confidence >= GOOD_CONFIDENCE + 10) {
                break;
            }
        }

        return { angle: angle, result: best };
    }

    if (!big) {

        const first = await recognizeTurned(scheduler, source, MAX_IMAGE_SIDE, 0);

        if (first.confidence >= GOOD_CONFIDENCE) {
            return first;
        }

        return (await bestAngle(MAX_IMAGE_SIDE, first)).result;
    }

    const upright = await recognizeTurned(scheduler, source, PROBE_SIDE, 0);

    const angle = upright.confidence >= UPRIGHT_ENOUGH
        ? 0
        : (await bestAngle(PROBE_SIDE, upright)).angle;

    return recognizeTurned(scheduler, source, MAX_IMAGE_SIDE, angle);
}

async function extractPdfText(file, scheduler) {

    const data = new Uint8Array(await file.arrayBuffer());
    const pdf = await pdfjsLib.getDocument({ data: data }).promise;

    const pages = Math.min(pdf.numPages, MAX_PDF_PAGES);
    let fullText = "";
    let confidenceSum = 0;

    for (let i = 1; i <= pages; i++) {

        const page = await pdf.getPage(i);

        // 1. Digital PDF -> read text directly (instant, no OCR)
        const content = await page.getTextContent();
        let text = content.items.map(function (item) { return item.str; }).join(" ").trim();
        let confidence = 100;

        // 2. Scanned PDF -> render page and OCR it
        if (text.length < 40) {

            const base = page.getViewport({ scale: 1 });
            const scale = Math.min(3, MAX_IMAGE_SIDE / Math.max(base.width, base.height));
            const viewport = page.getViewport({ scale: Math.max(scale, 1) });

            const canvas = document.createElement("canvas");
            canvas.width = Math.round(viewport.width);
            canvas.height = Math.round(viewport.height);

            await page.render({
                canvasContext: canvas.getContext("2d"),
                viewport: viewport
            }).promise;

            try {
                const read = await readUpright(canvas, scheduler);
                text = read.text;
                confidence = read.confidence;
            } finally {
                canvas.width = 0;
                canvas.height = 0;
            }
        }

        fullText += "\n" + text;
        confidenceSum += confidence;
        page.cleanup();
    }

    await pdf.destroy();

    return {
        text: fullText,
        confidence: pages ? Math.round(confidenceSum / pages) : 0
    };
}


// ---------- Read the useful fields from the OCR text ----------

function emptyResult(fileName, failed) {
    return {
        fileName: fileName,
        documentType: failed ? "Could not read document" : "",
        date: "",
        diagnosis: "",
        medicine: "",
        investigation: "",
        result: ""
    };
}

function parseDocument(rawText, fileName) {

    const text = (rawText || "").replace(/\r/g, "");
    const lines = text.split("\n").map(function (l) { return l.trim(); }).filter(Boolean);

    const out = emptyResult(fileName, false);

    // Document type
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

    // Date (prefer one written after the word "date")
    const datePattern =
        "(\\d{1,2}[\\/\\-.]\\d{1,2}[\\/\\-.]\\d{2,4}|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}\\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?,?\\s+\\d{2,4})";

    let m = text.match(new RegExp("date[^\\n\\d]{0,12}" + datePattern, "i")) ||
            text.match(new RegExp(datePattern, "i"));

    if (m) {
        out.date = m[1];
    }

    // Diagnosis
    m = text.match(/(?:provisional\s+diagnosis|diagnosis|impression|\bdx\b)\s*[:\-]\s*([^\n]{3,120})/i);

    if (m) {
        out.diagnosis = m[1].trim();
    }

    // Medicines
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

    // Investigations: [label, pattern]. Patterns allow the usual OCR slips (HbA1c read as HbAlc)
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

    // Results (value lines)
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


// ---------- Show results ----------

function showResults(total, seconds) {

    const failed = results.filter(function (r) { return r.documentType === "Could not read document"; }).length;

    document.getElementById("ocrStats").textContent =
        (total - failed) + " of " + total + " documents read in " + seconds + " seconds" +
        (failed ? " (" + failed + " could not be read)" : "") + ".";

    document.getElementById("docList").innerHTML = "";
    shownCount = 0;

    showMoreDocs();

    document.getElementById("ocrResult").classList.remove("hidden");
    document.getElementById("ocrResult").scrollIntoView({ behavior: "smooth", block: "start" });
}

function showMoreDocs() {

    const list = document.getElementById("docList");
    const end = Math.min(shownCount + PAGE_SIZE, results.length);

    for (; shownCount < end; shownCount++) {
        list.appendChild(buildDocCard(results[shownCount], shownCount));
    }

    const btn = document.getElementById("showMoreBtn");

    if (shownCount < results.length) {
        btn.textContent = "Show more documents (" + (results.length - shownCount) + " remaining)";
        btn.classList.remove("hidden");
    } else {
        btn.classList.add("hidden");
    }
}

function buildDocCard(doc, index) {

    const card = document.createElement("div");
    card.className = "doc-card";

    const title = document.createElement("h3");
    title.className = "doc-card-title";
    title.textContent = (index + 1) + ". " + doc.fileName;
    card.appendChild(title);

    const grid = document.createElement("div");
    grid.className = "extracted-grid";

    FIELDS.forEach(function (pair) {

        const key = pair[0];

        const item = document.createElement("div");
        item.className = "extracted-item";

        const label = document.createElement("label");
        label.textContent = pair[1];

        const input = document.createElement("input");
        input.value = doc[key] || "";

        input.addEventListener("input", function () {
            doc[key] = input.value;
        });

        item.appendChild(label);
        item.appendChild(input);
        grid.appendChild(item);
    });

    card.appendChild(grid);

    return card;
}


// ---------- Continue ----------

async function continueToSummary() {

    const documents = results.filter(Boolean);

    // send the corrections to the server (best effort, never blocks the patient)
    if (window.SevaAPI && SevaAPI.caseId() !== "") {
        try {
            await SevaAPI.saveDocuments(documents);
        } catch (err) {
            console.warn("Could not save documents on the server:", err.message);
        }
    }

    const first = documents[0] || {};

    const data = {
        hasDocument: documents.length > 0,
        count: documents.length,
        documents: documents,

        // first document kept in the old format for compatibility
        documentType: first.documentType || "",
        date: first.date || "",
        diagnosis: first.diagnosis || "",
        medicine: first.medicine || "",
        investigation: first.investigation || "",
        result: first.result || ""
    };

    try {
        localStorage.setItem("medicalDocument", JSON.stringify(data));
    } catch (err) {
        alert("Too many documents to store in the browser. Please upload fewer documents.");
        return;
    }

    window.location.href = "summary.html";
}
