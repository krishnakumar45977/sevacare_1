function startCaseTaking() {
    window.location.href = "patient.html";
}

function emergencyCase() {
    window.location.href = "emergency.html";
}

function selectLanguage() {
    alert("Language selection: English / Tamil");
}
function skipDocuments() {

    // remove anything that was uploaded to the server earlier
    if (window.SevaAPI) {
        SevaAPI.clearDocuments();
    }

    // Store that the patient has no previous documents
    localStorage.setItem(
        "medicalDocument",
        JSON.stringify({
            hasDocument: false
        })
    );

    // Continue to summary
    window.location.href = "summary.html";
}
// =============================
// STEP 5 - CASE SUMMARY
// =============================

document.addEventListener("DOMContentLoaded", function () {

    // Check whether we are on the summary page
    const summaryName = document.getElementById("summaryName");

    if (!summaryName) {
        return;
    }


    // -----------------------------
    // Get Patient Information
    // -----------------------------

    const patientData =
        JSON.parse(localStorage.getItem("patient"));

    if (patientData) {

        document.getElementById("summaryName").textContent =
            patientData.name || "-";

        document.getElementById("summaryAge").textContent =
            patientData.age || "-";

        document.getElementById("summaryGender").textContent =
            patientData.gender || "-";

        document.getElementById("summaryPhone").textContent =
            patientData.phone || "-";

        document.getElementById("summaryLanguage").textContent =
            patientData.language || "-";

        document.getElementById("summaryDepartment").textContent =
            patientData.department || "-";
    }


    // -----------------------------
    // Get Case-Taking Answers
    // -----------------------------

    const caseAnswers =
        JSON.parse(localStorage.getItem("caseAnswers")) || [];


    const clinicalHistory =
        document.getElementById("clinicalHistory");

    const chiefComplaint =
        document.getElementById("chiefComplaint");


    if (caseAnswers.length > 0) {

        // First answer = main health problem
        chiefComplaint.textContent =
            caseAnswers[0].answer || "Not provided";


        // Display remaining answers
        caseAnswers.forEach(function (item, index) {

            if (index === 0) {
                return;
            }

            const historyItem =
                document.createElement("div");

            historyItem.className =
                "history-item";


            const hq = document.createElement("div");
            hq.className = "history-question";
            hq.textContent = item.question;

            const ha = document.createElement("div");
            ha.className = "history-answer";
            ha.style.whiteSpace = "pre-wrap";
            ha.textContent = item.answer || "Not provided";

            historyItem.appendChild(hq);
            historyItem.appendChild(ha);


            clinicalHistory.appendChild(historyItem);

        });

    } else {

        clinicalHistory.innerHTML = `
            <p class="no-data">
                No clinical history was provided.
            </p>
        `;

    }


    const aiAdvice = localStorage.getItem("aiAdvice");

    if (aiAdvice && clinicalHistory) {

        const adviceItem = document.createElement("div");
        adviceItem.className = "history-item";

        const q = document.createElement("div");
        q.className = "history-question";
        q.textContent = "AI suggested general advice (for doctor review)";

        const ans = document.createElement("div");
        ans.className = "history-answer";
        ans.style.whiteSpace = "pre-wrap";
        ans.textContent = aiAdvice;

        adviceItem.appendChild(q);
        adviceItem.appendChild(ans);
        clinicalHistory.appendChild(adviceItem);
    }


    // -----------------------------
    // Get Medical Document
    // -----------------------------

    const medicalDocument =
        JSON.parse(
            localStorage.getItem("medicalDocument")
        );


    const documentStatus =
        document.getElementById("documentStatus");

    const documentDetails =
        document.getElementById("documentDetails");


    if (
        medicalDocument &&
        medicalDocument.hasDocument === true
    ) {

        const docs = medicalDocument.documents && medicalDocument.documents.length
            ? medicalDocument.documents
            : [medicalDocument];

        documentStatus.textContent =
            docs.length + (docs.length === 1 ? " Document Available" : " Documents Available");

        documentStatus.classList.add("document-available");

        const esc = function (v) {
            const d = document.createElement("div");
            d.textContent = v || "-";
            return d.innerHTML;
        };

        const cardHtml = function (d, i) {
            return `
                <div class="document-summary-grid summary-doc">
                    <div class="summary-doc-title">${i + 1}. ${esc(d.fileName || d.documentType)}</div>
                    <div><label>Document Type</label><p>${esc(d.documentType)}</p></div>
                    <div><label>Date</label><p>${esc(d.date)}</p></div>
                    <div><label>Diagnosis</label><p>${esc(d.diagnosis)}</p></div>
                    <div><label>Medicine</label><p>${esc(d.medicine)}</p></div>
                    <div><label>Investigation</label><p>${esc(d.investigation)}</p></div>
                    <div><label>Result</label><p>${esc(d.result)}</p></div>
                </div>`;
        };

        let shown = 0;
        const PAGE = 20;

        documentDetails.innerHTML = '<div id="summaryDocs"></div>';

        const holder = document.getElementById("summaryDocs");

        const moreBtn = document.createElement("button");
        moreBtn.type = "button";
        moreBtn.className = "skip-btn";

        const renderMore = function () {
            const end = Math.min(shown + PAGE, docs.length);
            let html = "";
            for (; shown < end; shown++) {
                html += cardHtml(docs[shown], shown);
            }
            holder.insertAdjacentHTML("beforeend", html);
            if (shown >= docs.length) {
                moreBtn.remove();
            } else {
                moreBtn.textContent = "Show more (" + (docs.length - shown) + " remaining)";
            }
        };

        moreBtn.addEventListener("click", renderMore);
        documentDetails.appendChild(moreBtn);
        renderMore();

    } else {

        // No document
        documentStatus.textContent =
            "No Documents";

        documentStatus.classList.add(
            "no-document"
        );


        documentDetails.innerHTML = `

            <div class="no-document-message">

                <div class="no-document-icon">
                    📁
                </div>

                <div>

                    <h3>
                        No previous medical documents provided
                    </h3>

                    <p>
                        The patient has continued without
                        uploading previous prescriptions,
                        reports or medical records.
                    </p>

                </div>

            </div>

        `;

    }

});


// =============================
// EDIT CASE
// =============================

function editCase() {

    const choice = confirm(
        "Do you want to return to the case-taking page?"
    );

    if (choice) {

        window.location.href =
            "case-taking.html";

    }

}


// =============================
// SEND TO DOCTOR
// =============================

function sendToDoctor() {

    // Save status
    localStorage.setItem(
        "caseStatus",
        "Sent to Doctor"
    );

    // tell the backend too (best effort)
    const done = function () {
        alert(
            "Patient case successfully sent to the doctor."
        );
    };

    if (window.SevaAPI && SevaAPI.caseId() !== "") {
        SevaAPI.submit().then(done, done);
        return;
    }

    done();

    // Later this will open the Doctor Dashboard
}


// =============================
// AI CLINICAL SUMMARY (backend LLM)
// =============================

document.addEventListener("DOMContentLoaded", async function () {

    // only on the summary page, and only when the backend is running
    if (!document.getElementById("summaryName") || !window.SevaAPI) {
        return;
    }

    if (SevaAPI.caseId() === "" || !(await SevaAPI.online())) {
        return;
    }

    const firstCard = document.querySelector(".summary-card");

    if (!firstCard) {
        return;
    }

    const card = document.createElement("section");
    card.className = "summary-card";

    const heading = document.createElement("div");
    heading.className = "card-heading";

    const title = document.createElement("h2");
    title.textContent = "🧠 AI Clinical Summary";

    const badge = document.createElement("span");
    badge.className = "status-badge";
    badge.textContent = "Preparing...";

    heading.appendChild(title);
    heading.appendChild(badge);

    const body = document.createElement("p");
    body.style.whiteSpace = "pre-wrap";
    body.textContent = "Writing the summary for the doctor...";

    card.appendChild(heading);
    card.appendChild(body);

    firstCard.insertAdjacentElement("afterend", card);

    try {

        const result = await SevaAPI.summary();

        body.textContent = result.summary;
        badge.textContent = result.source === "llm" ? "Written by AI" : "Auto summary";

    } catch (err) {

        body.textContent = "The summary could not be prepared right now.";
        badge.textContent = "Unavailable";
    }
});
