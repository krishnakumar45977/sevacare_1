# SevaCare backend

Express backend for the SevaCare patient case-taking prototype.
It adds four things to the web pages in `../prototype`:

| Part | What it does | Where |
|---|---|---|
| **Backend** | REST API, database, validation, serves the web pages | `server.js`, `src/app.js`, `src/routes/` |
| **LLM** | Chats with the patient, collects the history, gives general advice, writes the doctor summary | `src/llm.js`, `src/prompts.js` |
| **Vector database** | Stores the medical knowledge notes and each patient's uploaded documents as vectors; the LLM gets the best matches (RAG) | `src/vectorStore.js`, `src/rag.js`, `src/embeddings.js` |
| **OCR** | Reads PDFs / photos on the server with a pool of Tesseract workers | `src/ocr.js`, `src/parseDocument.js` |

The web pages keep working **without** the backend (offline chatbot + OCR in the browser).
If the backend or the LLM stops, the page switches to the offline chatbot by itself.

## Run it

You need Node.js 18.17 or newer (Node 20 LTS recommended).

```bash
cd backend
npm install
copy .env.example .env        # Windows   (Mac/Linux: cp .env.example .env)
```

Open `.env` and set the LLM key (free options below), then:

```bash
npm start
```

Open **http://localhost:3000** (the backend serves the web pages too).
Check **http://localhost:3000/api/health** to see what is active.

### Free LLM keys (set `LLM_PROVIDER` and `LLM_API_KEY` in `.env`)

| Provider | Key from | `LLM_PROVIDER` |
|---|---|---|
| OpenRouter (free models, no card) | https://openrouter.ai/keys | `openrouter` |
| Groq | https://console.groq.com/keys | `groq` |
| Mistral | https://console.mistral.ai | `mistral` |
| Ollama on your own PC (no key) | https://ollama.com | `custom` + `LLM_URL=http://localhost:11434/v1/chat/completions` + `LLM_MODEL=llama3.2` |

The key stays on the server in `.env`. It is never sent to the browser.
Free model names change often: if you see a "model" error, set `LLM_MODEL` to a current name.

## How it works

```
Browser (prototype/)                       Backend (this folder)
--------------------                       ---------------------------------------------
patient.html      --POST /api/patients-->  validate + create case
case-taking.html  --POST /api/chat------>  1. red-flag check (chest pain etc.)
                                           2. embed the message -> search the vector DB
                                              (medical notes + this patient's documents)
                                           3. LLM answers with that context
documents.html    --POST /api/documents->  OCR (Tesseract pool) -> parse fields
                                           -> embed -> save in the vector DB
summary.html      --POST /api/cases/:id/summary --> LLM summary for the doctor
```

* **Safety:** emergency words are checked on the server for every message, so a serious
  symptom ends the chat with an emergency warning even if the LLM misses it.
  The assistant never diagnoses and never gives doses.
* **Vectors:** all text is turned into 384-number vectors.
  `EMBEDDING_PROVIDER=auto` uses a small free model that runs inside Node
  (`Xenova/all-MiniLM-L6-v2`, ~25 MB, downloaded the first time). If it cannot be
  downloaded the server falls back to a simple built-in method (`hash`) so the app still works,
  only with weaker search.
* **Privacy between patients:** document search is always filtered by case id.

## Vector database options

* `VECTOR_STORE=local` (default): saved in `data/vectors.json`. No setup. Fine for a demo.
* `VECTOR_STORE=supabase`: Postgres + pgvector.
  1. Create a project at https://supabase.com
  2. Run `supabase/schema.sql` in the SQL editor
  3. Put `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` (the *service_role* key) in `.env`

Cases, chat messages and documents are kept in `data/db.json` (a simple JSON file).
For production move them to PostgreSQL/Supabase tables (`src/db.js` is the only file to change).

## OCR

* One OCR worker per CPU core (max 6, change with `OCR_WORKERS`).
* Images are turned the right way up (EXIF, and by testing the 4 directions when the
  text looks like noise), shrunk to at most `OCR_MAX_SIDE` pixels (default 4000), made
  grayscale and the light is evened out (CLAHE) before reading.
* PDFs with real text are read directly (no OCR); scanned PDFs are turned into pictures
  (first 3 pages, zoom `OCR_PDF_SCALE`) and read with OCR.
* Every page gets a confidence score (0-100). Below `OCR_MIN_CONFIDENCE` (default 40) the
  document is shown as **"Could not read document"** so the patient can type the values,
  instead of wrong fields being filled in. The server log shows `[ocr] unreadable ...`.
* English language data comes from the npm package, nothing is downloaded at run time.
* The web page sends files in groups of 20, up to `MAX_FILES_PER_CASE` (1000) per patient.
* Speed depends on your PC: about 1 second per page-size image per core; a big phone
  photo takes 2-3 seconds, a sideways one a few seconds more.
* **Check the numbers.** OCR can still misread small print (for example a decimal point:
  `13.5` read as `135`). The patient review step and the doctor's check matter for lab values.

## API

| Method and path | Purpose |
|---|---|
| `GET /api/health` | what is active (LLM, embeddings, vector store, OCR workers) |
| `POST /api/patients` | register, returns `caseId` |
| `POST /api/chat/start` `{caseId}` | first question |
| `POST /api/chat` `{caseId, message}` | next question, or the final advice when `done` is true |
| `POST /api/documents` (multipart: `caseId`, `files`) | OCR + index documents |
| `PUT /api/cases/:id/documents` | save corrections made by the patient |
| `DELETE /api/cases/:id/documents` | remove uploaded documents |
| `POST /api/cases/:id/summary` | summary for the doctor (LLM, or an automatic template) |
| `POST /api/cases/:id/submit` | mark "sent to doctor" |
| `GET /api/cases/:id` | one case with its documents |
| `GET /api/cases` | list of cases (set `ADMIN_KEY` in `.env` to protect it) |

If the LLM is not available the chat endpoints answer `503 llm_unavailable`.

## Test

```bash
npm test
```

Runs the whole backend against a fake LLM: registration rules, chat, emergency detection,
OCR of an image, a scanned PDF and a digital PDF, vector search (and that one patient
cannot see another patient's documents), corrections, the 1000-file rule, summary and
the LLM-outage fallback.

## Before real hospital use

This is a prototype. Before real patients use it you still need: login for patients and
doctors, HTTPS, a real database with backups, rate limiting, an audit log, a privacy review
(India's DPDP Act), and a doctor-reviewed medical knowledge base. Patient data is stored
in plain files in `data/` and sent to the LLM provider you choose.
