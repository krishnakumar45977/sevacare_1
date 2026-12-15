// Server-side OCR.
//
// Why this is fast:
//  1. A pool of Tesseract workers (one per CPU core) reads many files at once
//  2. Images are resized and made grayscale before OCR (sharp)
//  3. PDFs that already contain text are read directly, with no OCR at all
//  4. English language data comes from the npm package, so nothing is
//     downloaded while the server is running
//  5. Sideways / upside-down pages are detected (low OCR confidence) and
//     turned to the right way up automatically
//  6. Uneven light (shadows on phone photos) is evened out with CLAHE
//  7. Every result carries a confidence score, so unreadable pages can be
//     reported instead of producing wrong fields

import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createScheduler, createWorker } from "tesseract.js";
import sharp from "sharp";
import { config } from "./config.js";

const require = createRequire(import.meta.url);

let schedulerPromise = null;

function langDirectory() {
  const pkg = require.resolve("@tesseract.js-data/eng/package.json");
  return path.join(path.dirname(pkg), "4.0.0_best_int");
}

export function workerCount() {
  const wanted = config.ocr.workers || os.cpus().length;
  return Math.max(1, Math.min(wanted, 6));
}

function getScheduler() {

  if (!schedulerPromise) {

    schedulerPromise = (async function () {

      const scheduler = createScheduler();
      const count = workerCount();

      const workers = await Promise.all(
        Array.from({ length: count }, function () {
          return createWorker("eng", 1, {
            langPath: langDirectory(),
            gzip: true,
            cacheMethod: "none"
          });
        })
      );

      workers.forEach(function (w) { scheduler.addWorker(w); });

      console.log("[ocr] " + count + " OCR workers ready");

      return scheduler;

    })().catch(function (err) {
      schedulerPromise = null;     // try again next time
      throw err;
    });
  }

  return schedulerPromise;
}

// Step 1: follow the phone's EXIF rotation and scale down once.
// (sharp only applies one rotate() per pipeline, so the extra turn is a 2nd pass)
async function normaliseInput(buffer) {
  return sharp(buffer, { failOn: "none" })
    .rotate()                                   // EXIF orientation
    .resize({
      width: config.ocr.maxImageSide,
      height: config.ocr.maxImageSide,
      fit: "inside",
      withoutEnlargement: true
    })
    .png({ compressionLevel: 1 })
    .toBuffer();
}

// Step 2: turn by `degrees`, grayscale, even out the light, make it a PNG
async function prepareImage(base, degrees) {

  function start() {
    let img = sharp(base, { failOn: "none" });
    if (degrees) {
      img = img.rotate(degrees);
    }
    return img.removeAlpha().grayscale();
  }

  try {
    // CLAHE = local contrast: fixes shadows and uneven phone-camera light
    return await start()
      .clahe({ width: 64, height: 64, maxSlope: 3 })
      .png({ compressionLevel: 1 })
      .toBuffer();
  } catch (err) {
    // very small or unusual images (e.g. 16-bit PNG): plain contrast stretch
    return start().normalise().png({ compressionLevel: 1 }).toBuffer();
  }
}

async function recognizeOnce(scheduler, base, degrees) {
  const prepared = await prepareImage(base, degrees);
  const result = await scheduler.addJob("recognize", prepared);
  return {
    text: result.data.text || "",
    confidence: Number(result.data.confidence) || 0,
    rotation: degrees
  };
}

const PROBE_SIDE = 1100;      // size of the quick copy used to find out which way up a big page is
const BIG_IMAGE = 2000;       // above this a wrong-way-up page is slow to read, so check on a quick copy first
const UPRIGHT_ENOUGH = 55;    // quick-copy confidence that needs no rotation test

// Tries the 3 other directions and returns { angle, result } for the clearly best
// one (angle 0 when none beats `start` by a clear margin, so a merely poor page
// is not turned around).
async function findBestAngle(scheduler, image, start) {

  let angle = 0;
  let best = start;

  for (const degrees of [90, 270, 180]) {

    const probe = await recognizeOnce(scheduler, image, degrees);

    if (probe.confidence > best.confidence + 10) {
      best = probe;
      angle = degrees;
    }

    if (angle && best.confidence >= config.ocr.goodConfidence + 10) {
      break;
    }
  }

  return { angle: angle, result: best };
}

// Reads one picture.
//  Normal size: read it; only if the text looks like noise (wrong way up) try the
//  other directions.
//  Big phone photo: a wrong-way-up page is all noise and takes many seconds to read
//  at full size, so the direction is found on a small copy first and the page is
//  read at full size once, the right way up.
async function ocrImageDetailed(buffer) {

  const scheduler = await getScheduler();
  const base = await normaliseInput(buffer);

  const info = await sharp(base).metadata();
  const side = Math.max(info.width || 0, info.height || 0);

  // ----- normal size -----
  if (side <= BIG_IMAGE) {

    const first = await recognizeOnce(scheduler, base, 0);

    if (first.confidence >= config.ocr.goodConfidence) {
      return first;
    }

    return (await findBestAngle(scheduler, base, first)).result;
  }

  // ----- big photo -----
  const small = await sharp(base)
    .resize({ width: PROBE_SIDE, height: PROBE_SIDE, fit: "inside" })
    .png({ compressionLevel: 1 })
    .toBuffer();

  const upright = await recognizeOnce(scheduler, small, 0);

  const angle = upright.confidence >= UPRIGHT_ENOUGH
    ? 0
    : (await findBestAngle(scheduler, small, upright)).angle;

  return recognizeOnce(scheduler, base, angle);
}

// Reads the text layer of a PDF (no OCR). Uses the same pdf.js that pdf-to-img
// already installs. The older "pdf-parse" package (a 2017 pdf.js inside) randomly
// failed on valid PDFs, which sent digital PDFs through slower, less exact OCR.
async function readPdfTextLayer(buffer) {

  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");

  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buffer),          // a private copy of the bytes
    useSystemFonts: true,
    verbosity: 0
  }).promise;

  try {
    let text = "";
    const pages = Math.min(doc.numPages, config.ocr.maxPdfPages);

    for (let i = 1; i <= pages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      text += content.items
        .map(function (item) { return item.str + (item.hasEOL ? "\n" : " "); })
        .join("") + "\n";
      page.cleanup();
    }

    return text.trim();

  } finally {
    await doc.destroy();
  }
}

async function readPdf(buffer) {

  // 1. Digital PDF: the text is already inside, read it directly
  try {
    const text = await readPdfTextLayer(buffer);

    if (text.length >= 40) {
      return { text: text, confidence: 100, rotation: 0 };
    }
  } catch (err) {
    // not readable as text, try OCR below
  }

  // 2. Scanned PDF: turn pages into pictures and OCR them
  const { pdf } = await import("pdf-to-img");
  const document = await pdf(buffer, { scale: config.ocr.pdfScale });

  let text = "";
  let pages = 0;
  let confidenceSum = 0;

  for await (const page of document) {
    const one = await ocrImageDetailed(page);
    text += "\n" + one.text;
    confidenceSum += one.confidence;
    pages++;
    if (pages >= config.ocr.maxPdfPages) {
      break;
    }
  }

  return {
    text: text,
    confidence: pages ? Math.round(confidenceSum / pages) : 0,
    rotation: 0
  };
}

// { text, confidence (0-100), rotation (degrees that were needed) }
export async function extractTextDetailed({ buffer, fileName }) {

  if (/\.pdf$/i.test(fileName)) {
    return readPdf(buffer);
  }

  return ocrImageDetailed(buffer);
}

// plain text only (kept for the tests and older callers)
export async function extractText(input) {
  return (await extractTextDetailed(input)).text;
}

export async function shutdownOcr() {
  if (schedulerPromise) {
    try {
      const scheduler = await schedulerPromise;
      await scheduler.terminate();
    } catch (err) {
      // ignore
    }
    schedulerPromise = null;
  }
}
