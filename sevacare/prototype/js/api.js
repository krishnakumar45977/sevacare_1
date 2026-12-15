/* =====================================================================
   SevaCare - talks to the backend (backend/server.js)

   - If the backend is running, the pages use the server for the LLM chat,
     the OCR and the vector database.
   - If it is not running, every page keeps working on its own
     (offline chatbot + OCR inside the browser).
   ===================================================================== */

var SevaAPI = (function () {

    "use strict";

    // opened from http://localhost:3000  -> same server
    // opened as a file (file:///...)     -> talk to localhost:3000
    var BASE = location.protocol === "file:" ? "http://localhost:3000/api" : "/api";

    var healthCache = null;
    var healthTime = 0;


    function request(method, path, body, timeoutMs) {

        var controller = new AbortController();
        var timer = setTimeout(function () { controller.abort(); }, timeoutMs || 90000);

        var options = { method: method, headers: {}, signal: controller.signal };

        if (body instanceof FormData) {
            options.body = body;
        } else if (body) {
            options.headers["Content-Type"] = "application/json";
            options.body = JSON.stringify(body);
        }

        return fetch(BASE + path, options)
            .then(function (response) {

                return response.json().catch(function () { return {}; }).then(function (json) {

                    if (!response.ok) {
                        var err = new Error(json.message || json.error || ("HTTP " + response.status));
                        err.status = response.status;
                        err.code = json.error;
                        throw err;
                    }

                    return json;
                });
            })
            .catch(function (err) {

                if (err.name === "AbortError") {
                    err = new Error("The server took too long to answer.");
                    err.network = true;
                } else if (!err.status) {
                    err.network = true;          // server not reachable
                }

                throw err;
            })
            .finally(function () { clearTimeout(timer); });
    }


    /* ---------- is the backend there? ---------- */

    function health() {

        if (healthCache && Date.now() - healthTime < 30000) {
            return Promise.resolve(healthCache);
        }

        return request("GET", "/health", null, 2500)
            .then(function (h) {
                healthCache = h;
                healthTime = Date.now();
                return h;
            })
            .catch(function () { return null; });
    }

    function online() {
        return health().then(function (h) { return h !== null; });
    }

    function llmReady() {
        return health().then(function (h) { return !!(h && h.llm && h.llm.ready); });
    }

    function caseId() {
        return localStorage.getItem("caseId") || "";
    }


    /* ---------- patient ---------- */

    function register(patient) {

        localStorage.removeItem("caseId");

        return request("POST", "/patients", patient, 8000).then(function (r) {
            localStorage.setItem("caseId", r.caseId);
            return r.caseId;
        });
    }


    /* ---------- chat ---------- */

    function chatStart() {
        return request("POST", "/chat/start", { caseId: caseId() }, 90000);
    }

    function chat(message) {
        return request("POST", "/chat", { caseId: caseId(), message: message }, 90000);
    }


    /* ---------- documents ---------- */

    // sends the files to the server (OCR + vector database happen there)
    function uploadDocuments(files) {

        var form = new FormData();
        form.append("caseId", caseId());

        files.forEach(function (file) { form.append("files", file, file.name); });

        return request("POST", "/documents", form, 5 * 60 * 1000).then(function (r) {
            return r.documents;
        });
    }

    function saveDocuments(documents) {

        var list = documents
            .filter(function (d) { return d.id; })
            .map(function (d) {
                return {
                    id: d.id,
                    fields: {
                        documentType: d.documentType,
                        date: d.date,
                        diagnosis: d.diagnosis,
                        medicine: d.medicine,
                        investigation: d.investigation,
                        result: d.result
                    }
                };
            });

        if (list.length === 0) {
            return Promise.resolve();
        }

        return request("PUT", "/cases/" + caseId() + "/documents", { documents: list }, 60000);
    }

    function clearDocuments() {

        if (!caseId()) {
            return Promise.resolve();
        }

        return request("DELETE", "/cases/" + caseId() + "/documents", null, 8000).catch(function () {});
    }


    /* ---------- summary ---------- */

    function summary() {
        return request("POST", "/cases/" + caseId() + "/summary", null, 90000);
    }

    function submit() {
        return request("POST", "/cases/" + caseId() + "/submit", null, 8000);
    }


    return {
        base: BASE,
        health: health,
        online: online,
        llmReady: llmReady,
        caseId: caseId,
        register: register,
        chatStart: chatStart,
        chat: chat,
        uploadDocuments: uploadDocuments,
        saveDocuments: saveDocuments,
        clearDocuments: clearDocuments,
        summary: summary,
        submit: submit
    };

})();
