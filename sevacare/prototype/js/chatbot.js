/* =====================================================================
   SevaCare Offline Case-Taking Chatbot
   ---------------------------------------------------------------------
   - No API key, no internet, no server needed.
   - Understands the patient's main health problem from keywords
     (English + Tamil), then asks related follow-up questions.
   - Detects emergency red flags in every answer.
   - Ends with a summary + general guidance (never a diagnosis).

   Usage:
       const bot = SevaBot.create({ patient: {...}, lang: "English" | "Tamil" });
       const first = bot.start();          // { reply, chips, progress }
       const next  = bot.handle("fever");  // { reply, chips, progress, done, emergency, history, advice }

   To add a new health area, add one entry to CATEGORIES below.
   ===================================================================== */

var SevaBot = (function () {

    "use strict";

    /* ---------------------------------------------------------------
       Small helpers
    --------------------------------------------------------------- */

    function escapeRe(s) {
        return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    function pick(arr) {
        return arr[Math.floor(Math.random() * arr.length)];
    }

    function bullets(arr) {
        return arr.map(function (s) { return "• " + s; }).join("\n");
    }

    function normalise(text) {
        return String(text || "")
            .replace(/[\u2018\u2019]/g, "'")
            .replace(/\s+/g, " ")
            .trim();
    }

    // Is the keyword at [idx, idx+len) negated?  ("no fever", "fever illai")
    function isNegated(text, idx, len) {

        var before = text.slice(Math.max(0, idx - 24), idx);

        if (/\b(no|not|without|never|nil|none|don'?t|dont|doesn'?t|denies|deny)\s+(?:\w+\s+){0,2}$/.test(before)) {
            return true;
        }

        var after = text.slice(idx + len, idx + len + 16);

        if (/^[^.,\n]{0,8}(இல்லை|இல்ல|இல்லாமல்|illai)/.test(after)) {
            return true;
        }

        return false;
    }

    function makeRe(kw) {

        var e = escapeRe(kw);

        // Tamil (non-ASCII): plain substring match
        if (/[^\x00-\x7F]/.test(kw)) {
            return new RegExp(e, "g");
        }

        // English: word start; short words must match the whole word
        return new RegExp("\\b" + e + (kw.length <= 4 ? "\\b" : ""), "gi");
    }

    function countHits(text, keywords) {

        var t = text.toLowerCase();
        var n = 0;

        keywords.forEach(function (kw) {

            var re = makeRe(kw.toLowerCase());
            var m;

            while ((m = re.exec(t)) !== null) {

                if (!isNegated(t, m.index, m[0].length)) {
                    n++;
                }

                if (m[0].length === 0) {
                    re.lastIndex++;
                }
            }
        });

        return n;
    }


    /* ---------------------------------------------------------------
       Quick-reply chip sets   { en, ta }
    --------------------------------------------------------------- */

    var YES_NO = [
        { en: "Yes", ta: "ஆம்" },
        { en: "No", ta: "இல்லை" }
    ];

    var SEVERITY = [
        { en: "Mild", ta: "லேசானது" },
        { en: "Moderate", ta: "மிதமானது" },
        { en: "Severe", ta: "கடுமையானது" }
    ];

    var FIRST_TIME = [
        { en: "No, first time", ta: "இல்லை, இதுவே முதல் முறை" },
        { en: "Yes, I had it before", ta: "ஆம், முன்பும் வந்துள்ளது" }
    ];

    var NO_MEDICINES = [{ en: "No medicines", ta: "மருந்துகள் இல்லை" }];
    var NO_ALLERGY = [{ en: "No allergies", ta: "ஒவ்வாமை இல்லை" }];
    var NO_CONDITION = [{ en: "None", ta: "எதுவும் இல்லை" }];


    /* ---------------------------------------------------------------
       Questions asked for every patient
    --------------------------------------------------------------- */

    function Q(id, en, ta, chips, opts) {
        var q = { id: id, en: en, ta: ta, chips: chips || null };
        if (opts) { for (var k in opts) { q[k] = opts[k]; } }
        return q;
    }

    var COMPLAINT_Q = {
        en: "What is your main health problem?",
        ta: "உங்கள் முக்கிய உடல்நலப் பிரச்சினை என்ன?"
    };

    var DURATION_Q = Q("duration",
        "How long have you had this problem? (for example: 2 days, 1 week)",
        "இந்தப் பிரச்சினை எத்தனை நாட்களாக உள்ளது? (எ.கா: 2 நாட்கள், 1 வாரம்)");

    var SEVERITY_Q = Q("severity",
        "How severe is it right now?",
        "இப்போது இது எவ்வளவு கடுமையாக உள்ளது?",
        SEVERITY, { isSeverity: true });

    var BEFORE_Q = Q("before",
        "Have you had the same problem before?",
        "இதே பிரச்சினை உங்களுக்கு முன்பு வந்துள்ளதா?",
        FIRST_TIME);

    var MEDS_Q = Q("medicines",
        "Are you taking any medicines now (including tablets from a medical shop, injections or home remedies)? Please type the names if you know them.",
        "இப்போது ஏதேனும் மருந்துகள் எடுத்துக்கொள்கிறீர்களா (மெடிக்கல் கடை மாத்திரைகள், ஊசி, வீட்டு மருந்துகள் உட்பட)? பெயர் தெரிந்தால் எழுதுங்கள்.",
        NO_MEDICINES);

    var ALLERGY_Q = Q("allergies",
        "Are you allergic to any medicine, food or anything else?",
        "ஏதேனும் மருந்து, உணவு அல்லது வேறு எதிலாவது உங்களுக்கு ஒவ்வாமை உள்ளதா?",
        NO_ALLERGY);

    var CONDITIONS_Q = Q("conditions",
        "Do you have any long-term illness such as sugar, BP, asthma, heart, kidney or thyroid problems, or any past surgery?",
        "சர்க்கரை, இரத்த அழுத்தம், ஆஸ்துமா, இதயம், சிறுநீரகம், தைராய்டு போன்ற நீண்டகால நோய்கள் அல்லது முன்பு அறுவை சிகிச்சை ஏதேனும் உள்ளதா?",
        NO_CONDITION);


    /* ---------------------------------------------------------------
       Health areas (categories)
       keywords  : words that show the patient has this problem
       questions : follow-up questions for this problem
       causes / care / warn / dept : final general guidance
    --------------------------------------------------------------- */

    var CATEGORIES = [

        /* ---------------- FEVER ---------------- */
        {
            id: "fever",
            label: { en: "Fever", ta: "காய்ச்சல்" },
            keywords: {
                en: ["fever", "temperature", "chills", "shivering", "high temp", "feverish"],
                ta: ["காய்ச்சல்", "ஜுரம்", "குளிர் நடுக்கம்", "உடல் சூடு"]
            },
            questions: [
                Q("f1",
                    "Is the fever there all the time, or does it come and go with chills or shivering?",
                    "காய்ச்சல் எப்போதும் இருக்கிறதா, அல்லது குளிர் நடுக்கத்துடன் வந்து வந்து போகிறதா?",
                    [{ en: "All the time", ta: "எப்போதும் இருக்கும்" }, { en: "Comes and goes with chills", ta: "குளிருடன் வந்து போகும்" }]),
                Q("f2",
                    "Do you also have any of these: cough, sore throat, body pain, headache, rash, vomiting, loose motion or burning while passing urine? Please tell which ones.",
                    "இவற்றில் ஏதேனும் உள்ளதா: இருமல், தொண்டை வலி, உடல் வலி, தலைவலி, தடிப்பு, வாந்தி, பேதி அல்லது சிறுநீர் எரிச்சல்? எவை என்று சொல்லுங்கள்.",
                    [{ en: "None of these", ta: "இவை எதுவும் இல்லை" }]),
                Q("f3",
                    "Have you measured your temperature? If yes, what was the highest reading?",
                    "வெப்பநிலை அளந்தீர்களா? ஆம் என்றால் அதிகபட்ச அளவு என்ன?",
                    [{ en: "Not measured", ta: "அளக்கவில்லை" }])
            ],
            causes: {
                en: ["Viral fever or flu", "Throat, chest or urine infection", "Seasonal fevers such as dengue, typhoid or malaria (a blood test can confirm)"],
                ta: ["வைரஸ் காய்ச்சல் அல்லது ஃப்ளூ", "தொண்டை, நெஞ்சு அல்லது சிறுநீர்த் தொற்று", "டெங்கு, டைபாய்டு, மலேரியா போன்ற பருவகாலக் காய்ச்சல்கள் (இரத்தப் பரிசோதனையில் உறுதிசெய்யலாம்)"]
            },
            care: {
                en: ["Take rest and drink plenty of water, ORS, soup or kanji", "Eat light, home-cooked food", "Wipe the body with a cloth soaked in lukewarm water", "Do not take antibiotics or strong painkillers on your own"],
                ta: ["ஓய்வெடுங்கள்; தண்ணீர், ORS, சூப், கஞ்சி அதிகம் குடியுங்கள்", "எளிதில் செரிக்கும் வீட்டு உணவை உண்ணுங்கள்", "இளஞ்சூடான நீரில் நனைத்த துணியால் உடலைத் துடையுங்கள்", "நீங்களாகவே ஆன்டிபயாடிக் அல்லது வலிமையான வலி மாத்திரைகளை எடுக்க வேண்டாம்"]
            },
            warn: {
                en: ["Fever for more than 3 days or above 103°F", "Stiff neck, severe headache, confusion or fits", "Rash with bleeding, bleeding gums, or black stools", "Breathlessness, very little urine, or unable to drink fluids"],
                ta: ["3 நாட்களுக்கு மேல் அல்லது 103°F-க்கு மேல் காய்ச்சல்", "கழுத்து இறுக்கம், கடுமையான தலைவலி, குழப்பம் அல்லது வலிப்பு", "இரத்தப்போக்குடன் தடிப்பு, ஈறுகளில் இரத்தம் அல்லது கருப்பு மலம்", "மூச்சுத்திணறல், மிகக் குறைவான சிறுநீர் அல்லது திரவம் குடிக்க முடியாமை"]
            },
            dept: {
                en: "General Medicine; blood tests such as CBC, and malaria/dengue tests if needed",
                ta: "பொது மருத்துவம்; CBC போன்ற இரத்தப் பரிசோதனைகள், தேவைப்பட்டால் மலேரியா/டெங்கு பரிசோதனை"
            }
        },

        /* ---------------- HEADACHE ---------------- */
        {
            id: "headache",
            label: { en: "Headache", ta: "தலைவலி" },
            keywords: {
                en: ["headache", "head ache", "head pain", "migraine", "head is paining", "head hurts"],
                ta: ["தலைவலி", "தலை வலி", "ஒற்றைத் தலைவலி", "மைக்ரேன்", "தலை வலிக்கிறது"]
            },
            questions: [
                Q("h1",
                    "Where is the pain: one side, forehead, back of the head, or the whole head?",
                    "வலி எங்கு உள்ளது: ஒரு பக்கம், நெற்றி, தலையின் பின்புறம் அல்லது முழு தலையிலுமா?",
                    [{ en: "One side", ta: "ஒரு பக்கம்" }, { en: "Forehead", ta: "நெற்றி" }, { en: "Back of head", ta: "பின்புறம்" }, { en: "Whole head", ta: "முழு தலை" }]),
                Q("h2",
                    "Do you also have vomiting, blurred vision, sensitivity to light or sound, or dizziness?",
                    "வாந்தி, பார்வை மங்கல், வெளிச்சம் அல்லது சத்தம் தாங்க முடியாமை அல்லது தலைசுற்றல் ஏதேனும் உள்ளதா?",
                    [{ en: "None of these", ta: "இவை எதுவும் இல்லை" }]),
                Q("h3",
                    "Did you have a head injury recently? Do stress, lack of sleep, long screen time or skipped meals come before the headache?",
                    "சமீபத்தில் தலையில் அடிபட்டதா? மன அழுத்தம், தூக்கமின்மை, அதிக திரை நேரம் அல்லது உணவைத் தவிர்த்தது போன்றவை தலைவலிக்கு முன் இருந்ததா?")
            ],
            causes: {
                en: ["Tension headache from stress, lack of sleep or eye strain", "Migraine", "Sinus infection, fever or high blood pressure"],
                ta: ["மன அழுத்தம், தூக்கக்குறைவு அல்லது கண் சோர்வால் வரும் தலைவலி", "ஒற்றைத் தலைவலி (மைக்ரேன்)", "சைனஸ் தொற்று, காய்ச்சல் அல்லது உயர் இரத்த அழுத்தம்"]
            },
            care: {
                en: ["Rest in a quiet, dark room", "Drink enough water and do not skip meals", "Sleep on time and reduce screen time", "Avoid taking painkillers again and again without advice"],
                ta: ["அமைதியான, இருண்ட அறையில் ஓய்வெடுங்கள்", "போதுமான தண்ணீர் குடியுங்கள்; உணவைத் தவிர்க்காதீர்கள்", "நேரத்தில் தூங்குங்கள்; திரை நேரத்தைக் குறையுங்கள்", "ஆலோசனையின்றி வலி மாத்திரைகளை திரும்பத் திரும்ப எடுக்க வேண்டாம்"]
            },
            warn: {
                en: ["Sudden, very severe \"worst ever\" headache", "Headache after a head injury", "Weakness, difficulty speaking, vision loss, fits or confusion", "Headache with high fever and stiff neck"],
                ta: ["திடீரென்று வரும் மிகக் கடுமையான தலைவலி", "தலையில் அடிபட்ட பிறகு தலைவலி", "பலவீனம், பேசுவதில் சிரமம், பார்வை இழப்பு, வலிப்பு அல்லது குழப்பம்", "அதிக காய்ச்சல் மற்றும் கழுத்து இறுக்கத்துடன் தலைவலி"]
            },
            dept: {
                en: "General Medicine or Neurology; BP check, eye check, and scans only if the doctor feels they are needed",
                ta: "பொது மருத்துவம் அல்லது நரம்பியல்; இரத்த அழுத்தம், கண் பரிசோதனை; மருத்துவர் தேவை எனக் கருதினால் மட்டும் ஸ்கேன்"
            }
        },

        /* ---------------- STOMACH ---------------- */
        {
            id: "stomach",
            label: { en: "Stomach / digestion", ta: "வயிறு / செரிமானம்" },
            keywords: {
                en: ["stomach", "abdomen", "abdominal", "belly", "tummy", "vomit", "vomiting", "nausea", "loose motion", "diarrhea", "diarrhoea", "gas", "acidity", "constipation", "indigestion", "gastric", "heartburn"],
                ta: ["வயிற்று", "வயிறு", "வாந்தி", "பேதி", "வயிற்றுப்போக்கு", "அஜீரணம்", "மலச்சிக்கல்", "நெஞ்செரிச்சல்", "குமட்டல்", "கேஸ்"]
            },
            questions: [
                Q("s1",
                    "Where exactly is the discomfort: upper belly, lower belly, left, right, or around the navel?",
                    "சரியாக எங்கு அசௌகரியம் உள்ளது: மேல் வயிறு, கீழ் வயிறு, இடது, வலது அல்லது தொப்புளைச் சுற்றியா?",
                    [{ en: "Upper belly", ta: "மேல் வயிறு" }, { en: "Lower belly", ta: "கீழ் வயிறு" }, { en: "Around navel", ta: "தொப்புளைச் சுற்றி" }]),
                Q("s2",
                    "Do you have vomiting or loose motion? If yes, how many times today?",
                    "வாந்தி அல்லது பேதி உள்ளதா? ஆம் என்றால் இன்று எத்தனை முறை?",
                    [{ en: "No vomiting or loose motion", ta: "வாந்தி, பேதி இல்லை" }]),
                Q("s3",
                    "Does the pain change with eating? Any fever, or blood or black colour in the stools?",
                    "சாப்பிடும்போது வலி மாறுகிறதா? காய்ச்சல், அல்லது மலத்தில் இரத்தம் / கருப்பு நிறம் ஏதேனும் உள்ளதா?")
            ],
            causes: {
                en: ["Gastritis, acidity or indigestion", "Stomach infection or food poisoning", "Constipation or gas (lower right-side pain can also be an appendix problem)", "Urine infection or stones"],
                ta: ["இரைப்பை அழற்சி, அமிலத்தன்மை அல்லது அஜீரணம்", "வயிற்றுத் தொற்று அல்லது உணவு நச்சு", "மலச்சிக்கல் அல்லது வாயு (கீழ் வலது பக்க வலி குடல்வால் பிரச்சினையாகவும் இருக்கலாம்)", "சிறுநீர்த் தொற்று அல்லது கற்கள்"]
            },
            care: {
                en: ["Drink ORS, water, rice water or buttermilk in small sips", "Eat light food like rice, idli or banana; avoid oily and spicy food", "Avoid tea, coffee and alcohol until you feel better", "Wash hands well and drink boiled or filtered water"],
                ta: ["ORS, தண்ணீர், கஞ்சித் தண்ணீர் அல்லது மோர் சிறிது சிறிதாகக் குடியுங்கள்", "சாதம், இட்லி, வாழைப்பழம் போன்ற எளிய உணவு; எண்ணெய், காரம் தவிர்க்கவும்", "குணமாகும் வரை தேநீர், காபி, மது தவிர்க்கவும்", "கைகளை நன்கு கழுவி, கொதிக்க வைத்த அல்லது வடிகட்டிய நீரைக் குடியுங்கள்"]
            },
            warn: {
                en: ["Severe or increasing pain, especially on the lower right side", "Vomiting blood, or black / bloody stools", "Repeated vomiting, unable to drink, very little urine or sunken eyes", "Hard, swollen belly, or fever with severe pain"],
                ta: ["கடுமையான அல்லது அதிகரிக்கும் வலி, குறிப்பாக கீழ் வலது பக்கம்", "இரத்த வாந்தி, கருப்பு அல்லது இரத்தம் கலந்த மலம்", "தொடர்ந்த வாந்தி, குடிக்க முடியாமை, மிகக் குறைந்த சிறுநீர் அல்லது கண்கள் குழிவிழுதல்", "கடினமான, வீங்கிய வயிறு அல்லது கடும் வலியுடன் காய்ச்சல்"]
            },
            dept: {
                en: "General Medicine or Gastroenterology / Surgery; blood, stool and urine tests, and ultrasound if needed",
                ta: "பொது மருத்துவம் அல்லது இரைப்பை-குடல் / அறுவை சிகிச்சை; இரத்தம், மலம், சிறுநீர் பரிசோதனை; தேவைப்பட்டால் அல்ட்ராசவுண்ட்"
            }
        },

        /* ---------------- COUGH / COLD / BREATHING ---------------- */
        {
            id: "cough",
            label: { en: "Cough / cold / breathing", ta: "இருமல் / சளி / சுவாசம்" },
            keywords: {
                en: ["cough", "cold", "sore throat", "throat", "runny nose", "sneezing", "phlegm", "wheez", "congestion", "breathless", "short of breath", "shortness of breath", "asthma", "sputum", "sinus"],
                ta: ["இருமல்", "சளி", "தொண்டை", "தும்மல்", "மூக்கு ஒழுகல்", "மூக்கடைப்பு", "மூச்சிரைப்பு", "ஆஸ்துமா", "சைனஸ்"]
            },
            questions: [
                Q("c1",
                    "Is the cough dry or with phlegm? If there is phlegm, what colour is it?",
                    "இருமல் வறண்டதா அல்லது சளியுடனா? சளி இருந்தால் அதன் நிறம் என்ன?",
                    [{ en: "Dry cough", ta: "வறண்ட இருமல்" }, { en: "With phlegm", ta: "சளியுடன்" }]),
                Q("c2",
                    "Do you have fever, wheezing (whistling sound in the chest), or breathlessness while walking?",
                    "காய்ச்சல், மூச்சிரைப்பு (நெஞ்சில் விசில் சத்தம்) அல்லது நடக்கும்போது மூச்சு வாங்குதல் உள்ளதா?",
                    [{ en: "None of these", ta: "இவை எதுவும் இல்லை" }]),
                Q("c3",
                    "Do you smoke or chew tobacco? Has anyone around you had a long-lasting cough or TB?",
                    "நீங்கள் புகைபிடிப்பீர்களா அல்லது புகையிலை மெல்லுவீர்களா? உங்களைச் சுற்றி யாருக்காவது நீண்டநாள் இருமல் அல்லது காசநோய் உள்ளதா?")
            ],
            causes: {
                en: ["Common cold or viral infection", "Throat or chest infection", "Allergy or asthma", "A cough lasting many weeks needs a TB check"],
                ta: ["சாதாரண சளி அல்லது வைரஸ் தொற்று", "தொண்டை அல்லது நெஞ்சுத் தொற்று", "ஒவ்வாமை அல்லது ஆஸ்துமா", "பல வாரங்கள் நீடிக்கும் இருமலுக்கு காசநோய் பரிசோதனை தேவை"]
            },
            care: {
                en: ["Drink warm water and gargle with warm salt water", "Steam inhalation once or twice a day", "Rest; avoid cold drinks, dust and smoke", "Cover your mouth when coughing and wear a mask near others"],
                ta: ["வெதுவெதுப்பான நீர் குடியுங்கள்; உப்பு கலந்த வெந்நீரில் தொண்டையைக் கொப்பளியுங்கள்", "தினமும் 1–2 முறை ஆவி பிடியுங்கள்", "ஓய்வெடுங்கள்; குளிர்பானம், தூசி, புகை தவிர்க்கவும்", "இருமும்போது வாயை மூடி, பிறர் அருகில் முகக்கவசம் அணியுங்கள்"]
            },
            warn: {
                en: ["Cough for more than 2 weeks", "Blood in the phlegm", "Breathlessness, wheezing or blue lips", "High fever, chest pain, or night sweats with weight loss"],
                ta: ["2 வாரத்திற்கு மேல் இருமல்", "சளியில் இரத்தம்", "மூச்சுத்திணறல், மூச்சிரைப்பு அல்லது உதடுகள் நீலமாதல்", "அதிக காய்ச்சல், நெஞ்சு வலி அல்லது இரவில் வியர்வையுடன் எடை குறைவு"]
            },
            dept: {
                en: "General Medicine or Pulmonology (Chest); chest X-ray, sputum test and blood tests if needed",
                ta: "பொது மருத்துவம் அல்லது நெஞ்சக மருத்துவம்; தேவைப்பட்டால் நெஞ்சு எக்ஸ்-ரே, சளிப் பரிசோதனை, இரத்தப் பரிசோதனை"
            }
        },

        /* ---------------- JOINT / BACK / BODY PAIN ---------------- */
        {
            id: "bodypain",
            label: { en: "Joint / back / body pain", ta: "மூட்டு / முதுகு / உடல் வலி" },
            keywords: {
                en: ["joint", "knee", "back pain", "backache", "neck pain", "shoulder", "muscle", "body pain", "body ache", "arthritis", "leg pain", "hand pain", "swelling", "hip pain", "spine"],
                ta: ["மூட்டு", "முதுகு வலி", "முதுகுவலி", "கழுத்து வலி", "தோள்", "தசை", "உடல் வலி", "கால் வலி", "கை வலி", "வீக்கம்", "இடுப்பு வலி"]
            },
            questions: [
                Q("b1",
                    "Which joint or body part is paining? Is it on one side or both sides?",
                    "எந்த மூட்டு அல்லது உடல் பகுதியில் வலி உள்ளது? ஒரு பக்கமா அல்லது இரு பக்கமுமா?"),
                Q("b2",
                    "Is there swelling, redness, morning stiffness, or tingling / numbness?",
                    "வீக்கம், சிவப்பு, காலை நேர விறைப்பு அல்லது மதமதப்பு / மரத்துப்போதல் உள்ளதா?",
                    [{ en: "None of these", ta: "இவை எதுவும் இல்லை" }]),
                Q("b3",
                    "Did it start after a fall, injury, heavy lifting or long hours of sitting?",
                    "விழுந்தது, அடிபட்டது, கனமான பொருள் தூக்கியது அல்லது நீண்ட நேரம் உட்கார்ந்த பிறகு இது தொடங்கியதா?")
            ],
            causes: {
                en: ["Muscle strain or overuse", "Arthritis or joint wear and tear", "Vitamin D / B12 deficiency or nerve pressure", "Viral illness (body pain with fever)"],
                ta: ["தசை இழுப்பு அல்லது அதிகப் பயன்பாடு", "மூட்டுவலி அல்லது மூட்டு தேய்மானம்", "வைட்டமின் D / B12 குறைபாடு அல்லது நரம்பு அழுத்தம்", "வைரஸ் நோய் (காய்ச்சலுடன் உடல் வலி)"]
            },
            care: {
                en: ["Rest the painful part and avoid heavy lifting", "Warm compress for stiffness, cold pack for fresh swelling", "Gentle stretching and a correct sitting posture", "Do not use strong ointments or painkillers again and again without advice"],
                ta: ["வலியுள்ள பகுதிக்கு ஓய்வு; கனமான பொருட்களைத் தூக்க வேண்டாம்", "விறைப்புக்கு சூடான ஒத்தடம், புதிய வீக்கத்திற்கு குளிர் ஒத்தடம்", "மெதுவான நீட்சிப் பயிற்சி, சரியான அமரும் நிலை", "ஆலோசனையின்றி வலிமையான களிம்பு அல்லது வலி மாத்திரைகளைத் திரும்பத் திரும்பப் பயன்படுத்த வேண்டாம்"]
            },
            warn: {
                en: ["Pain after a fall with swelling or inability to move", "Fever with a hot, red, swollen joint", "Numbness, weakness of arm or leg, or loss of urine / stool control", "Pain that wakes you at night or keeps getting worse"],
                ta: ["விழுந்த பிறகு வீக்கத்துடன் வலி அல்லது அசைக்க முடியாமை", "காய்ச்சலுடன் சூடான, சிவந்த, வீங்கிய மூட்டு", "மரத்துப்போதல், கை/கால் பலவீனம் அல்லது சிறுநீர்/மலம் கட்டுப்பாடு இழப்பு", "இரவில் எழுப்பும் அல்லது தொடர்ந்து அதிகரிக்கும் வலி"]
            },
            dept: {
                en: "Orthopaedics or General Medicine; X-ray and blood tests (uric acid, vitamin levels) if needed",
                ta: "எலும்பியல் அல்லது பொது மருத்துவம்; தேவைப்பட்டால் எக்ஸ்-ரே, இரத்தப் பரிசோதனை (யூரிக் அமிலம், வைட்டமின் அளவு)"
            }
        },

        /* ---------------- INJURY ---------------- */
        {
            id: "injury",
            label: { en: "Injury / wound", ta: "காயம்" },
            skipDuration: true,
            keywords: {
                en: ["injury", "injured", "accident", "fell down", "fall", "fell", "cut", "wound", "fracture", "burn", "burnt", "sprain", "dog bite", "bite", "bleeding"],
                ta: ["காயம்", "விழுந்த", "விபத்து", "வெட்டு", "எலும்பு முறிவு", "தீக்காயம்", "சுளுக்கு", "நாய் கடி", "இரத்தம் வருகிறது"]
            },
            questions: [
                Q("i1",
                    "How did the injury happen, and when?",
                    "காயம் எப்படி ஏற்பட்டது, எப்போது?"),
                Q("i2",
                    "Is there bleeding, swelling, a bent / deformed look, or are you unable to move or put weight on that part?",
                    "இரத்தப்போக்கு, வீக்கம், வளைந்த தோற்றம் உள்ளதா அல்லது அந்தப் பகுதியை அசைக்கவோ எடை தாங்கவோ முடியவில்லையா?",
                    [{ en: "None of these", ta: "இவை எதுவும் இல்லை" }]),
                Q("i3",
                    "Have you had a tetanus injection in the last 5 years?",
                    "கடந்த 5 ஆண்டுகளில் டெட்டனஸ் ஊசி போட்டுள்ளீர்களா?",
                    [{ en: "Yes", ta: "ஆம்" }, { en: "No", ta: "இல்லை" }, { en: "Not sure", ta: "தெரியவில்லை" }])
            ],
            causes: {
                en: ["Bruise or muscle / ligament sprain", "Deep cut or wound that needs cleaning or stitches", "Possible fracture (bone break)", "Burn injury"],
                ta: ["காயம்பட்ட தசை / தசைநார் சுளுக்கு", "சுத்தம் செய்ய அல்லது தையல் தேவைப்படும் ஆழமான வெட்டு", "எலும்பு முறிவு இருக்கலாம்", "தீக்காயம்"]
            },
            care: {
                en: ["Wash a wound with clean running water and cover it with a clean cloth", "Press firmly with a clean cloth to stop bleeding", "Keep the injured part still and raised; apply a cold pack", "For burns, run cool (not ice) water for 15–20 minutes"],
                ta: ["காயத்தை சுத்தமான ஓடும் நீரில் கழுவி, சுத்தமான துணியால் மூடுங்கள்", "இரத்தம் நிற்க சுத்தமான துணியால் அழுத்தமாகப் பிடியுங்கள்", "காயமடைந்த பகுதியை அசைக்காமல், உயர்த்தி வைத்து குளிர் ஒத்தடம் கொடுங்கள்", "தீக்காயத்திற்கு 15–20 நிமிடங்கள் குளிர்ந்த (பனிக்கட்டி அல்ல) நீரை ஊற்றுங்கள்"]
            },
            warn: {
                en: ["Bleeding that does not stop after 10 minutes of firm pressure", "Bone looks bent, or you cannot move it or stand on it", "Head injury with vomiting, drowsiness or fits", "Wound becomes red, swollen, with pus or fever"],
                ta: ["10 நிமிடம் அழுத்திய பின்னும் இரத்தம் நிற்காதது", "எலும்பு வளைந்து தெரிவது அல்லது அசைக்க / நிற்க முடியாமை", "தலையில் அடிபட்டு வாந்தி, மயக்க நிலை அல்லது வலிப்பு", "காயம் சிவந்து வீங்கி சீழ் அல்லது காய்ச்சல் வருவது"]
            },
            dept: {
                en: "Emergency / Casualty or Orthopaedics; X-ray, tetanus injection, wound dressing or stitches if needed",
                ta: "அவசர சிகிச்சை / விபத்துப் பிரிவு அல்லது எலும்பியல்; எக்ஸ்-ரே, டெட்டனஸ் ஊசி, காயக் கட்டு / தையல் தேவைப்பட்டால்"
            }
        },

        /* ---------------- SKIN ---------------- */
        {
            id: "skin",
            label: { en: "Skin problem", ta: "தோல் பிரச்சினை" },
            keywords: {
                en: ["skin", "rash", "itching", "itch", "itchy", "allergy", "boil", "boils", "pimple", "eczema", "fungal", "ringworm", "hives", "scabies", "blister"],
                ta: ["தோல்", "அரிப்பு", "தடிப்பு", "கொப்புளம்", "படை", "சொறி", "சிரங்கு", "ஒவ்வாமை", "கட்டி"]
            },
            questions: [
                Q("k1",
                    "Where on the body is it, and is it spreading?",
                    "உடலில் எங்கு உள்ளது, அது பரவுகிறதா?"),
                Q("k2",
                    "Is there itching, pain, pus or fluid, or fever along with it?",
                    "அதனுடன் அரிப்பு, வலி, சீழ் / நீர் வடிதல் அல்லது காய்ச்சல் உள்ளதா?",
                    [{ en: "None of these", ta: "இவை எதுவும் இல்லை" }]),
                Q("k3",
                    "Did you start any new medicine, soap, cream, food or cosmetic just before it began?",
                    "இது தொடங்கும் முன் புதிய மருந்து, சோப்பு, கிரீம், உணவு அல்லது அழகுசாதனம் ஏதேனும் பயன்படுத்தினீர்களா?")
            ],
            causes: {
                en: ["Allergy or contact reaction", "Fungal infection (ringworm) or scabies", "Bacterial skin infection or boils", "Eczema or other skin conditions"],
                ta: ["ஒவ்வாமை அல்லது தொடு எதிர்வினை", "பூஞ்சைத் தொற்று (படை) அல்லது சிரங்கு", "பாக்டீரியா தோல் தொற்று அல்லது கட்டிகள்", "எக்சிமா போன்ற தோல் நோய்கள்"]
            },
            care: {
                en: ["Keep the area clean and dry", "Do not scratch; keep nails short", "Avoid the suspected soap, cream, food or medicine", "Wear loose cotton clothes and do not share towels", "Do not apply steroid creams without a doctor's advice"],
                ta: ["பகுதியை சுத்தமாகவும் உலர்வாகவும் வையுங்கள்", "சொறியாதீர்கள்; நகங்களை வெட்டி வையுங்கள்", "சந்தேகத்திற்குரிய சோப்பு, கிரீம், உணவு அல்லது மருந்தைத் தவிர்க்கவும்", "தளர்வான பருத்தி ஆடை அணியுங்கள்; துண்டைப் பகிர வேண்டாம்", "மருத்துவர் ஆலோசனையின்றி ஸ்டீராய்டு கிரீம் பயன்படுத்த வேண்டாம்"]
            },
            warn: {
                en: ["Swelling of lips, face or tongue, or trouble breathing", "Rapidly spreading rash with fever", "Painful blisters, pus, or skin peeling", "Rash after starting a new medicine"],
                ta: ["உதடு, முகம், நாக்கு வீக்கம் அல்லது மூச்சுத் திணறல்", "காய்ச்சலுடன் வேகமாகப் பரவும் தடிப்பு", "வலியுள்ள கொப்புளங்கள், சீழ் அல்லது தோல் உரிதல்", "புதிய மருந்து தொடங்கிய பின் தடிப்பு"]
            },
            dept: {
                en: "Dermatology; skin examination, skin scraping or allergy tests if needed",
                ta: "தோல் மருத்துவம்; தேவைப்பட்டால் தோல் பரிசோதனை, தோல் சுரண்டல் அல்லது ஒவ்வாமை பரிசோதனை"
            }
        },

        /* ---------------- SUGAR / BP / THYROID ---------------- */
        {
            id: "chronic",
            label: { en: "Sugar / blood pressure / thyroid", ta: "சர்க்கரை / இரத்த அழுத்தம் / தைராய்டு" },
            skipDuration: true,
            keywords: {
                en: ["sugar", "diabetes", "diabetic", "blood pressure", "bp", "hypertension", "thyroid", "cholesterol", "insulin"],
                ta: ["சர்க்கரை", "நீரிழிவு", "இரத்த அழுத்தம்", "பிபி", "தைராய்டு", "கொலஸ்ட்ரால்", "இன்சுலின்"]
            },
            questions: [
                Q("d1",
                    "Which condition is it (sugar, blood pressure, thyroid or other), and since when have you had it?",
                    "எந்த நோய் (சர்க்கரை, இரத்த அழுத்தம், தைராய்டு அல்லது வேறு), எவ்வளவு காலமாக உள்ளது?"),
                Q("d2",
                    "What were your latest readings (sugar or BP), if you know them?",
                    "உங்கள் சமீபத்திய அளவுகள் (சர்க்கரை அல்லது இரத்த அழுத்தம்) தெரிந்தால் சொல்லுங்கள்.",
                    [{ en: "Do not know", ta: "தெரியாது" }]),
                Q("d3",
                    "Do you have any of these now: excess thirst, frequent urination, dizziness, headache, blurred vision, or missed medicines?",
                    "இப்போது இவற்றில் ஏதேனும் உள்ளதா: அதிக தாகம், அடிக்கடி சிறுநீர், தலைசுற்றல், தலைவலி, பார்வை மங்கல் அல்லது மருந்து தவறியது?",
                    [{ en: "None of these", ta: "இவை எதுவும் இல்லை" }])
            ],
            causes: {
                en: ["Uncontrolled blood sugar or blood pressure", "Missed or irregular medicines", "Diet, stress or lack of exercise", "An infection or other illness raising sugar / BP"],
                ta: ["கட்டுப்பாடில்லாத இரத்த சர்க்கரை அல்லது இரத்த அழுத்தம்", "மருந்து தவறுதல் அல்லது ஒழுங்கின்மை", "உணவு, மன அழுத்தம் அல்லது உடற்பயிற்சி இல்லாமை", "தொற்று அல்லது பிற நோயால் சர்க்கரை / இரத்த அழுத்தம் உயர்வு"]
            },
            care: {
                en: ["Take your regular medicines at the same time; do not stop them on your own", "Reduce sugar, sweets, salt and fried food", "Walk 30 minutes daily if you are able", "Drink water and check sugar / BP at a nearby centre if possible"],
                ta: ["வழக்கமான மருந்துகளை ஒரே நேரத்தில் எடுங்கள்; நீங்களாக நிறுத்த வேண்டாம்", "சர்க்கரை, இனிப்பு, உப்பு, பொரித்த உணவைக் குறையுங்கள்", "முடிந்தால் தினமும் 30 நிமிடம் நடங்கள்", "தண்ணீர் குடியுங்கள்; முடிந்தால் அருகிலுள்ள மையத்தில் சர்க்கரை / இரத்த அழுத்தம் பரிசோதியுங்கள்"]
            },
            warn: {
                en: ["Sweating, shaking or confusion (very low sugar)", "Fruity breath, vomiting or drowsiness (very high sugar)", "Severe headache, chest pain or weakness on one side (very high BP)", "Foot wounds that do not heal, or sudden loss of vision"],
                ta: ["வியர்வை, நடுக்கம் அல்லது குழப்பம் (சர்க்கரை மிகக் குறைவு)", "பழ வாசனை மூச்சு, வாந்தி அல்லது மயக்க நிலை (சர்க்கரை மிக அதிகம்)", "கடும் தலைவலி, நெஞ்சு வலி அல்லது ஒரு பக்க பலவீனம் (இரத்த அழுத்தம் மிக அதிகம்)", "ஆறாத பாதக் காயங்கள் அல்லது திடீர் பார்வை இழப்பு"]
            },
            dept: {
                en: "General Medicine / Diabetology; fasting and post-meal sugar, HbA1c, kidney and lipid tests, BP check",
                ta: "பொது மருத்துவம் / நீரிழிவு மருத்துவம்; வெறும் வயிறு & உணவுக்குப்பின் சர்க்கரை, HbA1c, சிறுநீரகம் & கொழுப்புப் பரிசோதனை, இரத்த அழுத்த அளவீடு"
            }
        },

        /* ---------------- URINE ---------------- */
        {
            id: "urine",
            label: { en: "Urinary problem", ta: "சிறுநீர்ப் பிரச்சினை" },
            keywords: {
                en: ["urine", "urinary", "urination", "kidney", "kidney stone", "bladder", "burning urine", "passing urine"],
                ta: ["சிறுநீர்", "சிறுநீரகம்", "சிறுநீரில்", "சிறுநீரக கல்"]
            },
            questions: [
                Q("u1",
                    "Do you have burning, pain, or a frequent urge while passing urine?",
                    "சிறுநீர் கழிக்கும்போது எரிச்சல், வலி அல்லது அடிக்கடி கழிக்கும் உணர்வு உள்ளதா?",
                    YES_NO),
                Q("u2",
                    "Is there blood or a cloudy colour in the urine, or pain in the loin / lower belly?",
                    "சிறுநீரில் இரத்தம் அல்லது கலங்கல் நிறம், அல்லது இடுப்பு / அடிவயிற்றில் வலி உள்ளதா?",
                    [{ en: "None of these", ta: "இவை எதுவும் இல்லை" }]),
                Q("u3",
                    "Do you have fever or chills? About how much water do you drink in a day?",
                    "காய்ச்சல் அல்லது குளிர் உள்ளதா? ஒரு நாளில் சுமார் எவ்வளவு தண்ணீர் குடிக்கிறீர்கள்?")
            ],
            causes: {
                en: ["Urine infection (UTI)", "Kidney or urinary stones", "Dehydration (too little water)", "Prostate problems (in men)"],
                ta: ["சிறுநீர்ப்பாதைத் தொற்று", "சிறுநீரகம் / சிறுநீர்க் கற்கள்", "நீரிழப்பு (குறைவாகத் தண்ணீர் குடிப்பது)", "புராஸ்டேட் பிரச்சினை (ஆண்களில்)"]
            },
            care: {
                en: ["Drink plenty of water (2–3 litres a day unless a doctor has limited it)", "Do not hold urine; keep the private area clean", "Avoid tea, coffee and alcohol", "Do not take antibiotics on your own"],
                ta: ["நிறைய தண்ணீர் குடியுங்கள் (மருத்துவர் வரம்பிடாவிட்டால் தினமும் 2–3 லிட்டர்)", "சிறுநீரை அடக்காதீர்கள்; அந்தரங்கப் பகுதியை சுத்தமாக வையுங்கள்", "தேநீர், காபி, மது தவிர்க்கவும்", "நீங்களாக ஆன்டிபயாடிக் எடுக்க வேண்டாம்"]
            },
            warn: {
                en: ["Fever with chills and back / loin pain", "Blood in the urine", "Severe pain, or not able to pass urine at all", "Vomiting, or swelling of face or legs"],
                ta: ["குளிர் நடுக்கத்துடன் காய்ச்சல், முதுகு / இடுப்பு வலி", "சிறுநீரில் இரத்தம்", "கடும் வலி அல்லது சிறுநீர் வரவே இல்லை", "வாந்தி, முகம் / கால் வீக்கம்"]
            },
            dept: {
                en: "General Medicine or Urology; urine routine / culture, kidney function test, ultrasound",
                ta: "பொது மருத்துவம் அல்லது சிறுநீரகவியல்; சிறுநீர் பரிசோதனை / கல்ச்சர், சிறுநீரக செயல்பாட்டுப் பரிசோதனை, அல்ட்ராசவுண்ட்"
            }
        },

        /* ---------------- WEAKNESS / DIZZINESS ---------------- */
        {
            id: "weakness",
            label: { en: "Weakness / tiredness / dizziness", ta: "பலவீனம் / சோர்வு / தலைசுற்றல்" },
            keywords: {
                en: ["weakness", "weak", "tired", "tiredness", "fatigue", "dizziness", "dizzy", "giddiness", "anemia", "anaemia", "loss of appetite", "weight loss", "no energy"],
                ta: ["சோர்வு", "பலவீனம்", "தலைசுற்றல்", "மயக்கம்", "பசியின்மை", "எடை குறைவு", "களைப்பு", "இரத்தசோகை"]
            },
            questions: [
                Q("w1",
                    "Is the tiredness there all day or only at certain times? Is it getting worse?",
                    "சோர்வு நாள் முழுவதும் உள்ளதா அல்லது சில நேரங்களில் மட்டுமா? அது அதிகரிக்கிறதா?"),
                Q("w2",
                    "Do you have weight loss, poor appetite, a pale look, or (for women) heavy periods?",
                    "எடை குறைவு, பசியின்மை, வெளிறிய தோற்றம் அல்லது (பெண்களுக்கு) அதிக மாதவிடாய் இரத்தப்போக்கு உள்ளதா?",
                    [{ en: "None of these", ta: "இவை எதுவும் இல்லை" }]),
                Q("w3",
                    "How are your sleep and food habits? Any recent stress or illness?",
                    "உங்கள் தூக்கம், உணவுப் பழக்கம் எப்படி உள்ளது? சமீபத்தில் மன அழுத்தம் அல்லது நோய் ஏதேனும் இருந்ததா?")
            ],
            causes: {
                en: ["Anaemia (low blood) or poor nutrition", "Poor sleep, stress or dehydration", "Thyroid, sugar or blood pressure problems", "Recent infection or a long-term illness"],
                ta: ["இரத்தசோகை அல்லது ஊட்டச்சத்துக் குறைவு", "தூக்கமின்மை, மன அழுத்தம் அல்லது நீரிழப்பு", "தைராய்டு, சர்க்கரை அல்லது இரத்த அழுத்தப் பிரச்சினை", "சமீபத்திய தொற்று அல்லது நீண்டகால நோய்"]
            },
            care: {
                en: ["Eat regular, balanced meals with greens, dal, eggs / meat and fruits", "Drink enough water", "Sleep 7–8 hours", "Get up slowly from lying or sitting if you feel dizzy"],
                ta: ["கீரை, பருப்பு, முட்டை / இறைச்சி, பழங்களுடன் சீரான உணவை நேரத்திற்கு உண்ணுங்கள்", "போதுமான தண்ணீர் குடியுங்கள்", "7–8 மணி நேரம் தூங்குங்கள்", "தலைசுற்றல் இருந்தால் படுத்த / அமர்ந்த நிலையிலிருந்து மெதுவாக எழுங்கள்"]
            },
            warn: {
                en: ["Fainting or feeling about to faint", "Sudden weakness of face, arm or leg, or slurred speech", "Rapid weight loss or black stools", "Breathlessness or a racing heartbeat"],
                ta: ["மயங்கி விழுதல் அல்லது மயங்கும் நிலை", "முகம், கை, கால் திடீர் பலவீனம் அல்லது தெளிவற்ற பேச்சு", "வேகமான எடை குறைவு அல்லது கருப்பு மலம்", "மூச்சுத்திணறல் அல்லது படபடப்பு"]
            },
            dept: {
                en: "General Medicine; haemoglobin, sugar, thyroid and vitamin B12 / D tests",
                ta: "பொது மருத்துவம்; ஹீமோகுளோபின், சர்க்கரை, தைராய்டு, வைட்டமின் B12 / D பரிசோதனை"
            }
        },

        /* ---------------- EYE / EAR / NOSE ---------------- */
        {
            id: "eyeear",
            label: { en: "Eye / ear / nose", ta: "கண் / காது / மூக்கு" },
            keywords: {
                en: ["eye", "eyes", "ear", "ears", "vision", "ear pain", "hearing", "red eye", "nose bleed", "nosebleed", "watering"],
                ta: ["கண்", "காது", "பார்வை", "காது வலி", "கேட்கவில்லை", "மூக்கில் இரத்தம்"]
            },
            questions: [
                Q("e1",
                    "Which part is affected: eye, ear or nose? Right side, left side or both?",
                    "எந்தப் பகுதி பாதிக்கப்பட்டுள்ளது: கண், காது அல்லது மூக்கு? வலது, இடது அல்லது இரண்டுமா?"),
                Q("e2",
                    "Is there pain, redness, discharge, reduced vision or hearing loss?",
                    "வலி, சிவப்பு, வடிதல், பார்வைக் குறைவு அல்லது கேட்கும் திறன் குறைவு உள்ளதா?",
                    [{ en: "None of these", ta: "இவை எதுவும் இல்லை" }]),
                Q("e3",
                    "Any recent injury, infection, or water / dust / chemical exposure?",
                    "சமீபத்தில் காயம், தொற்று அல்லது தண்ணீர் / தூசி / ரசாயனம் பட்டதா?")
            ],
            causes: {
                en: ["Infection or allergy", "Dust, water or a foreign particle", "Ear wax, blocked ear or sinus problem", "Eye strain or a vision (refractive) problem"],
                ta: ["தொற்று அல்லது ஒவ்வாமை", "தூசி, தண்ணீர் அல்லது அந்நியப் பொருள்", "காது மெழுகு, அடைப்பு அல்லது சைனஸ் பிரச்சினை", "கண் சோர்வு அல்லது பார்வைக் குறைபாடு"]
            },
            care: {
                en: ["Do not rub the eye; wash hands often", "Do not put drops, oil or home remedies into the eye or ear without advice", "Keep the ear dry; avoid cotton buds or pins", "Take screen breaks (look far away every 20 minutes)"],
                ta: ["கண்ணைத் தேய்க்காதீர்கள்; கைகளை அடிக்கடி கழுவுங்கள்", "ஆலோசனையின்றி கண் / காதில் சொட்டு மருந்து, எண்ணெய், வீட்டு மருந்து விட வேண்டாம்", "காதை உலர்வாக வையுங்கள்; பஞ்சு குச்சி, ஊசி பயன்படுத்த வேண்டாம்", "திரையிலிருந்து இடைவேளை எடுங்கள் (20 நிமிடத்திற்கு ஒருமுறை தூரத்தைப் பாருங்கள்)"]
            },
            warn: {
                en: ["Sudden loss or blurring of vision", "Severe eye pain with redness", "Eye or ear injury, or a chemical in the eye", "Ear discharge with fever or severe pain"],
                ta: ["திடீர் பார்வை இழப்பு அல்லது மங்கல்", "சிவப்புடன் கடும் கண் வலி", "கண் / காதில் காயம் அல்லது கண்ணில் ரசாயனம்", "காய்ச்சல் அல்லது கடும் வலியுடன் காதில் வடிதல்"]
            },
            dept: {
                en: "Ophthalmology or ENT; eye / ear examination, vision and hearing tests",
                ta: "கண் மருத்துவம் அல்லது காது மூக்கு தொண்டை; கண் / காது பரிசோதனை, பார்வை & கேட்கும் திறன் பரிசோதனை"
            }
        },

        /* ---------------- WOMEN'S HEALTH ---------------- */
        {
            id: "women",
            label: { en: "Women's health", ta: "பெண்கள் நலம்" },
            keywords: {
                en: ["pregnant", "pregnancy", "period", "periods", "menstrual", "menstruation", "white discharge", "pcos", "breast", "missed period"],
                ta: ["கர்ப்ப", "மாதவிடாய்", "வெள்ளைப்படுதல்", "மார்பகம்", "மாதவிலக்கு"]
            },
            questions: [
                Q("p1",
                    "When was your last menstrual period? Are your periods regular?",
                    "உங்கள் கடைசி மாதவிடாய் எப்போது? மாதவிடாய் ஒழுங்காக வருகிறதா?"),
                Q("p2",
                    "Are you pregnant, or could you be? If pregnant, how many months?",
                    "நீங்கள் கர்ப்பமாக உள்ளீர்களா அல்லது கர்ப்பமாக இருக்க வாய்ப்புள்ளதா? கர்ப்பம் என்றால் எத்தனை மாதம்?",
                    [{ en: "Not pregnant", ta: "கர்ப்பம் இல்லை" }]),
                Q("p3",
                    "Do you have pain, heavy bleeding, or an unusual discharge?",
                    "வலி, அதிக இரத்தப்போக்கு அல்லது வழக்கத்திற்கு மாறான வெள்ளைப்படுதல் உள்ளதா?",
                    [{ en: "None of these", ta: "இவை எதுவும் இல்லை" }])
            ],
            causes: {
                en: ["Irregular periods due to stress, thyroid problems or PCOS", "Hormonal changes or pregnancy-related causes", "Infection", "Anaemia from heavy periods"],
                ta: ["மன அழுத்தம், தைராய்டு அல்லது PCOS-ஆல் ஒழுங்கற்ற மாதவிடாய்", "ஹார்மோன் மாற்றங்கள் அல்லது கர்ப்பம் தொடர்பான காரணங்கள்", "தொற்று", "அதிக மாதவிடாய் இரத்தப்போக்கால் இரத்தசோகை"]
            },
            care: {
                en: ["Eat iron-rich food (greens, dates, jaggery, eggs)", "Keep the private area clean and dry", "Note your period dates in a diary", "If pregnant, take only medicines your doctor has approved"],
                ta: ["இரும்புச்சத்து உணவு (கீரை, பேரீச்சை, வெல்லம், முட்டை)", "அந்தரங்கப் பகுதியை சுத்தமாகவும் உலர்வாகவும் வையுங்கள்", "மாதவிடாய் தேதிகளை நாட்குறிப்பில் எழுதுங்கள்", "கர்ப்பமாக இருந்தால் மருத்துவர் அனுமதித்த மருந்துகளை மட்டும் எடுங்கள்"]
            },
            warn: {
                en: ["Heavy bleeding (soaking a pad every hour)", "Bleeding or severe pain during pregnancy", "Reduced baby movements in late pregnancy", "Fever with foul-smelling discharge or severe lower belly pain"],
                ta: ["அதிக இரத்தப்போக்கு (ஒவ்வொரு மணி நேரமும் பேட் நனைவது)", "கர்ப்ப காலத்தில் இரத்தப்போக்கு அல்லது கடும் வலி", "கர்ப்பத்தின் பிற்பகுதியில் குழந்தை அசைவு குறைதல்", "காய்ச்சலுடன் துர்நாற்ற வெள்ளைப்படுதல் அல்லது கடும் அடிவயிற்று வலி"]
            },
            dept: {
                en: "Obstetrics & Gynaecology; urine pregnancy test, ultrasound, haemoglobin and thyroid tests",
                ta: "மகப்பேறு & மகளிர் மருத்துவம்; சிறுநீர் கர்ப்பப் பரிசோதனை, அல்ட்ராசவுண்ட், ஹீமோகுளோபின், தைராய்டு பரிசோதனை"
            }
        },

        /* ---------------- MENTAL HEALTH / SLEEP ---------------- */
        {
            id: "mental",
            label: { en: "Stress / mood / sleep", ta: "மன அழுத்தம் / மனநிலை / தூக்கம்" },
            skipDuration: true,
            keywords: {
                en: ["stress", "anxiety", "depression", "depressed", "sad", "sleep", "insomnia", "panic", "worry", "mood", "lonely", "cannot sleep", "can't sleep"],
                ta: ["மன அழுத்தம்", "பதட்டம்", "தூக்கமின்மை", "தூக்கம் வரவில்லை", "கவலை", "மனச்சோர்வு", "பயம்", "மனசு சரியில்லை"]
            },
            questions: [
                Q("m1",
                    "How long have you been feeling this way, and what do you think started it?",
                    "இந்த உணர்வு எவ்வளவு காலமாக உள்ளது, இது எதனால் தொடங்கியது என்று நினைக்கிறீர்கள்?"),
                Q("m2",
                    "How are your sleep, appetite and interest in your daily activities?",
                    "உங்கள் தூக்கம், பசி மற்றும் அன்றாட வேலைகளில் ஆர்வம் எப்படி உள்ளது?"),
                Q("m3",
                    "Have you had thoughts of harming yourself or ending your life? (I ask this only to keep you safe.)",
                    "உங்களை நீங்களே காயப்படுத்தும் அல்லது உயிரை முடித்துக்கொள்ளும் எண்ணங்கள் வந்துள்ளனவா? (உங்கள் பாதுகாப்பிற்காக மட்டுமே கேட்கிறேன்.)",
                    YES_NO, { selfHarmIfYes: true })
            ],
            causes: {
                en: ["Stress or anxiety", "Low mood or depression", "Sleep problems", "Physical causes such as thyroid problems or anaemia"],
                ta: ["மன அழுத்தம் அல்லது பதட்டம்", "மனச்சோர்வு", "தூக்கப் பிரச்சினைகள்", "தைராய்டு, இரத்தசோகை போன்ற உடல் காரணங்கள்"]
            },
            care: {
                en: ["Talk to a trusted family member or friend", "Keep a regular sleep time; avoid the phone before bed", "Light walking, deep breathing, prayer or meditation", "Avoid alcohol, tobacco and too much tea / coffee"],
                ta: ["நம்பிக்கையான குடும்பத்தினர் அல்லது நண்பரிடம் பேசுங்கள்", "தூங்கும் நேரத்தை ஒழுங்காக்குங்கள்; தூங்கும் முன் தொலைபேசியைத் தவிருங்கள்", "மெதுவான நடை, ஆழ்ந்த மூச்சு, பிரார்த்தனை அல்லது தியானம்", "மது, புகையிலை, அதிக தேநீர் / காபி தவிர்க்கவும்"]
            },
            warn: {
                en: ["Thoughts of harming yourself or ending your life", "Not sleeping or eating for many days", "Hearing or seeing things that others do not", "Panic attacks with chest pain"],
                ta: ["உங்களை நீங்களே காயப்படுத்தும் அல்லது உயிரை முடிக்கும் எண்ணங்கள்", "பல நாட்களாக தூக்கம் அல்லது உணவு இல்லாமை", "மற்றவர்களுக்குத் தெரியாதவற்றைக் கேட்பது அல்லது பார்ப்பது", "நெஞ்சு வலியுடன் பீதித் தாக்குதல்"]
            },
            dept: {
                en: "Psychiatry / counselling or General Medicine; thyroid and blood tests if needed. Tele-MANAS helpline: 14416",
                ta: "மனநல மருத்துவம் / ஆலோசனை அல்லது பொது மருத்துவம்; தேவைப்பட்டால் தைராய்டு, இரத்தப் பரிசோதனை. Tele-MANAS உதவி எண்: 14416"
            }
        }
    ];


    /* Used when no keyword matches */
    var GENERAL = {
        id: "general",
        label: { en: "General health problem", ta: "பொதுவான உடல்நலப் பிரச்சினை" },
        keywords: { en: [], ta: [] },
        questions: [
            Q("g1",
                "Where in the body do you feel the problem, and how would you describe it (pain, burning, swelling, weakness, etc.)?",
                "உடலில் எங்கு பிரச்சினையை உணர்கிறீர்கள், அதை எப்படி விவரிப்பீர்கள் (வலி, எரிச்சல், வீக்கம், பலவீனம் போன்றவை)?"),
            Q("g2",
                "What makes it better or worse (food, rest, movement, time of day)?",
                "எது இதைக் குறைக்கிறது அல்லது அதிகரிக்கிறது (உணவு, ஓய்வு, அசைவு, நாளின் நேரம்)?"),
            Q("g3",
                "Do you have any other symptoms, such as fever, vomiting, tiredness or loss of appetite?",
                "காய்ச்சல், வாந்தி, சோர்வு அல்லது பசியின்மை போன்ற வேறு அறிகுறிகள் ஏதேனும் உள்ளதா?",
                [{ en: "None", ta: "எதுவும் இல்லை" }])
        ],
        causes: {
            en: ["Many common conditions can cause these symptoms, so the doctor needs to examine you", "Infection, stress, diet or sleep problems are common reasons"],
            ta: ["இந்த அறிகுறிகளுக்கு பல பொதுவான காரணங்கள் இருக்கலாம்; மருத்துவர் உங்களைப் பரிசோதிக்க வேண்டும்", "தொற்று, மன அழுத்தம், உணவு அல்லது தூக்கப் பிரச்சினைகள் பொதுவான காரணங்கள்"]
        },
        care: {
            en: ["Take rest and drink enough water", "Eat simple, home-cooked food", "Note when the problem happens so you can tell the doctor", "Do not take antibiotics or strong painkillers on your own"],
            ta: ["ஓய்வெடுத்து போதுமான தண்ணீர் குடியுங்கள்", "எளிய வீட்டு உணவை உண்ணுங்கள்", "பிரச்சினை எப்போது வருகிறது என்பதை குறித்து வைத்து மருத்துவரிடம் சொல்லுங்கள்", "நீங்களாக ஆன்டிபயாடிக் அல்லது வலிமையான வலி மாத்திரைகளை எடுக்க வேண்டாம்"]
        },
        warn: {
            en: ["Severe or fast-increasing pain", "High fever for more than 3 days", "Breathing difficulty, fainting or heavy bleeding", "Confusion, fits or sudden weakness"],
            ta: ["கடுமையான அல்லது வேகமாக அதிகரிக்கும் வலி", "3 நாட்களுக்கு மேல் அதிகக் காய்ச்சல்", "மூச்சுத் திணறல், மயக்கம் அல்லது அதிக இரத்தப்போக்கு", "குழப்பம், வலிப்பு அல்லது திடீர் பலவீனம்"]
        },
        dept: {
            en: "General Medicine; the doctor will decide which tests are needed",
            ta: "பொது மருத்துவம்; தேவையான பரிசோதனைகளை மருத்துவர் முடிவு செய்வார்"
        }
    };


    /* ---------------------------------------------------------------
       Emergency / red-flag detection (checked on EVERY answer)
    --------------------------------------------------------------- */

    var EMERGENCY_WORDS = {
        en: [
            "chest pain", "chest tightness", "chest pressure", "pain in my chest", "heart attack",
            "can't breathe", "cannot breathe", "can not breathe", "difficulty breathing", "difficulty in breathing",
            "trouble breathing", "struggling to breathe", "not able to breathe", "unable to breathe",
            "unconscious", "passed out", "fainted", "collapsed", "seizure", "fits", "convulsion",
            "paralysis", "paralysed", "face drooping", "slurred speech", "can't speak", "cannot speak",
            "heavy bleeding", "bleeding heavily", "vomiting blood", "vomited blood", "blood vomit",
            "coughing blood", "coughing up blood", "snake bite", "snakebite",
            "took poison", "drank poison", "swallowed poison", "overdose", "severe head injury"
        ],
        ta: [
            "நெஞ்சு வலி", "நெஞ்சில் வலி", "மார்பு வலி", "நெஞ்சு இறுக்கம்", "மாரடைப்பு",
            "மூச்சு விட முடியவில்லை", "மூச்சு திணறல்", "மூச்சுத் திணறல்", "மூச்சுத்திணறல்", "மூச்சு விடுவதில் சிரமம்",
            "மயங்கி", "நினைவிழ", "வலிப்பு", "பக்கவாதம்", "முகம் கோணல்", "பேச முடியவில்லை",
            "அதிக இரத்தப்போக்கு", "இரத்த வாந்தி", "இரத்தம் வாந்தி", "இரத்தம் கக்க",
            "பாம்பு கடி", "பாம்பு கடித்த", "விஷம் குடி", "விஷம் சாப்பிட"
        ]
    };

    var SELF_HARM_WORDS = {
        en: ["suicid", "kill myself", "end my life", "want to die", "harm myself", "hurt myself"],
        ta: ["தற்கொலை", "சாக வேண்டும்", "சாகணும்", "உயிரை மாய்", "செத்துவிட"]
    };

    function detectEmergency(text) {

        var all = SELF_HARM_WORDS.en.concat(SELF_HARM_WORDS.ta);

        if (countHits(text, all) > 0) {
            return "selfharm";
        }

        var words = EMERGENCY_WORDS.en.concat(EMERGENCY_WORDS.ta);

        if (countHits(text, words) > 0) {
            return "medical";
        }

        return null;
    }


    /* ---------------------------------------------------------------
       Messages
    --------------------------------------------------------------- */

    var MSG = {

        greeting: {
            en: function (name) {
                return "Hello" + (name ? " " + name : "") + "! I am SevaCare AI. I will ask you a few simple questions so that your doctor can understand your problem before you meet them.\n\nWhat is your main health problem today?";
            },
            ta: function (name) {
                return "வணக்கம்" + (name ? " " + name : "") + "! நான் SevaCare AI. மருத்துவரைச் சந்திக்கும் முன் உங்கள் பிரச்சினையை அவர் புரிந்துகொள்ள சில எளிய கேள்விகளைக் கேட்பேன்.\n\nஇன்று உங்கள் முக்கிய உடல்நலப் பிரச்சினை என்ன?";
            }
        },

        retryComplaint: {
            en: "Please tell me in a few words what problem you are facing. For example: \"fever for 2 days\" or \"pain in my knee\".",
            ta: "நீங்கள் எதிர்கொள்ளும் பிரச்சினையை சில வார்த்தைகளில் சொல்லுங்கள். எ.கா: \"2 நாட்களாக காய்ச்சல்\" அல்லது \"முழங்கால் வலி\"."
        },

        sorry: {
            en: "I am sorry you are not feeling well. I will ask a few questions to understand better.",
            ta: "உங்களுக்கு உடல்நிலை சரியில்லை என்பதற்கு வருந்துகிறேன். நன்கு புரிந்துகொள்ள சில கேள்விகளைக் கேட்கிறேன்."
        },

        acks: {
            en: ["Thank you.", "Okay, noted.", "I understand.", "Got it."],
            ta: ["நன்றி.", "சரி, குறித்துக்கொண்டேன்.", "புரிகிறது.", "சரி."]
        },

        emergency: {
            en: "⚠️ What you describe may be serious.\n\nPlease go to the Emergency Department now, or call 108 for an ambulance. Do not wait to finish this form. Ask someone to go with you if possible.\n\nI have marked this as an EMERGENCY ALERT in your summary for the doctor.",
            ta: "⚠️ நீங்கள் கூறுவது தீவிரமானதாக இருக்கலாம்.\n\nஉடனே அவசர சிகிச்சைப் பிரிவுக்குச் செல்லுங்கள் அல்லது ஆம்புலன்ஸுக்கு 108-ஐ அழைக்கவும். இந்தப் படிவத்தை முடிக்கக் காத்திருக்க வேண்டாம். முடிந்தால் யாரையாவது உடன் அழைத்துச் செல்லுங்கள்.\n\nமருத்துவருக்கான உங்கள் சுருக்கத்தில் இதை அவசர எச்சரிக்கையாகக் குறித்துள்ளேன்."
        },

        selfHarm: {
            en: "I am really sorry you are going through this, and I am glad you told me. You are not alone, and help is available.\n\nPlease tell a hospital staff member or someone you trust right now, and do not stay alone. You can also call the Tele-MANAS helpline at 14416 (free, 24 hours), or 108 for an emergency.\n\nI have marked this as an URGENT ALERT in your summary so the doctor can see you first.",
            ta: "நீங்கள் இதை எதிர்கொள்வதற்கு உண்மையிலேயே வருந்துகிறேன்; என்னிடம் சொன்னதற்கு நன்றி. நீங்கள் தனியாக இல்லை, உதவி கிடைக்கும்.\n\nஇப்போதே மருத்துவமனைப் பணியாளர் அல்லது உங்களுக்கு நம்பிக்கையானவரிடம் சொல்லுங்கள்; தனியாக இருக்க வேண்டாம். Tele-MANAS உதவி எண் 14416-ஐ (இலவசம், 24 மணி நேரம்) அல்லது அவசரத்திற்கு 108-ஐ அழைக்கலாம்.\n\nமருத்துவர் உங்களை முதலில் பார்க்க, உங்கள் சுருக்கத்தில் இதை அவசர எச்சரிக்கையாகக் குறித்துள்ளேன்."
        },

        severeNote: {
            en: "Because you told me the problem is severe, please inform the staff at the desk so the doctor can see you sooner.",
            ta: "பிரச்சினை கடுமையாக உள்ளது என்று கூறியுள்ளதால், மருத்துவர் உங்களை விரைவில் பார்க்க வரவேற்பறைப் பணியாளர்களிடம் தெரிவியுங்கள்."
        },

        closing: {
            en: "Your doctor will review everything and decide the treatment. This is only general guidance, not a diagnosis or a prescription.\n\nPlease continue to the next step.",
            ta: "உங்கள் மருத்துவர் அனைத்தையும் பார்த்து சிகிச்சையை முடிவு செய்வார். இது பொதுவான வழிகாட்டுதல் மட்டுமே; நோய் கண்டறிதல் அல்லது மருந்துச் சீட்டு அல்ல.\n\nஅடுத்த படிக்குச் செல்லுங்கள்."
        },

        headings: {
            en: {
                done: "Thank you, {name}. I have the details I need. Here is a summary for you and your doctor:",
                summary: "📝 Summary",
                problem: "Main problem",
                duration: "Duration",
                severity: "Severity",
                notGiven: "not mentioned",
                causes: "🔎 Possible general causes (not a diagnosis)",
                care: "🏠 What you can do at home",
                warn: "🚨 Go to a doctor or the Emergency Department immediately if you notice",
                dept: "🏥 The doctor may consider"
            },
            ta: {
                done: "நன்றி, {name}. தேவையான விவரங்கள் கிடைத்தன. உங்களுக்கும் மருத்துவருக்குமான சுருக்கம்:",
                summary: "📝 சுருக்கம்",
                problem: "முக்கியப் பிரச்சினை",
                duration: "கால அளவு",
                severity: "கடுமை",
                notGiven: "குறிப்பிடப்படவில்லை",
                causes: "🔎 சாத்தியமான பொதுவான காரணங்கள் (நோய் கண்டறிதல் அல்ல)",
                care: "🏠 வீட்டில் செய்யக்கூடியவை",
                warn: "🚨 இவை தென்பட்டால் உடனே மருத்துவரை அல்லது அவசர சிகிச்சைப் பிரிவைச் சந்தியுங்கள்",
                dept: "🏥 மருத்துவர் பரிசீலிக்கக்கூடியவை"
            }
        },

        alertLabel: {
            en: "ALERT for doctor",
            ta: "ALERT for doctor"
        }
    };


    /* ---------------------------------------------------------------
       Detect helpers
    --------------------------------------------------------------- */

    function detectCategory(text) {

        var best = null;
        var bestScore = 0;

        CATEGORIES.forEach(function (cat) {

            var score = countHits(text, cat.keywords.en.concat(cat.keywords.ta));

            if (score > bestScore) {
                bestScore = score;
                best = cat;
            }
        });

        return best || GENERAL;
    }

    // Looks for a duration the patient already mentioned, e.g. "3 days", "since yesterday"
    function findDuration(text) {

        var t = text.toLowerCase();

        var m = t.match(/\b(\d+|a|an|one|two|three|four|five|six|seven|few|several)\s*(hour|hr|day|week|month|year)s?\b/);
        if (m) { return m[0]; }

        m = t.match(/\bsince\s+(yesterday|today|morning|last night|last week|last month|childhood)\b/);
        if (m) { return m[0]; }

        m = t.match(/\d+\s*(நாள்|நாட்கள்|நாட்களாக|வாரம்|வாரங்கள்|மாதம்|மாதங்கள்|வருடம்|வருடங்கள்|ஆண்டு|மணி)/);
        if (m) { return m[0]; }

        m = t.match(/(நேற்று|இன்று காலை|நேற்றிலிருந்து)/);
        if (m) { return m[0]; }

        return null;
    }

    function looksEmpty(text) {

        if (text.length < 3) { return true; }

        return /^(hi+|hello+|hey+|hai+|ok(ay)?|yes|no|test|வணக்கம்)\W*$/i.test(text);
    }


    /* ---------------------------------------------------------------
       The bot
    --------------------------------------------------------------- */

    function create(options) {

        options = options || {};

        var patient = options.patient || {};
        var langKey = (options.lang === "Tamil" || options.lang === "ta") ? "ta" : "en";

        var state = {
            stage: "complaint",     // complaint -> questions -> done
            complaint: "",
            category: null,
            queue: [],
            current: null,          // the question currently waiting for an answer
            askedCount: 0,
            totalQuestions: 9,
            history: [],
            flags: [],
            duration: null,
            severity: null,
            lastChips: null
        };

        function t(obj) { return obj[langKey]; }

        function chipsFor(q) {

            if (!q || !q.chips) { return []; }

            return q.chips.map(function (c) {
                return { label: c[langKey], value: c.en };
            });
        }

        function progress() {

            var current = state.stage === "complaint" ? 1 : Math.min(state.askedCount + 1, state.totalQuestions);

            return { current: current, total: state.totalQuestions };
        }

        function buildQueue() {

            var q = [];
            var cat = state.category;

            if (!state.duration && !cat.skipDuration) {
                q.push(DURATION_Q);
            }

            cat.questions.forEach(function (x) { q.push(x); });

            q.push(SEVERITY_Q, BEFORE_Q, MEDS_Q, ALLERGY_Q, CONDITIONS_Q);

            state.queue = q;

            // +1 = the main-problem question already answered
            state.totalQuestions = q.length + 1;
        }

        function addFlag(text) {
            if (state.flags.indexOf(text) === -1) {
                state.flags.push(text);
            }
        }

        function record(questionEn, answerEn) {
            state.history.push({ question: questionEn, answer: answerEn });
        }

        function nextQuestion() {

            state.current = state.queue.shift() || null;

            return state.current;
        }

        function result(reply, extra) {

            var r = {
                reply: reply,
                chips: [],
                done: false,
                emergency: false,
                progress: progress(),
                history: [],
                advice: ""
            };

            for (var k in extra) { r[k] = extra[k]; }

            state.lastChips = r.chips;

            return r;
        }


        /* ----- Finish: emergency ----- */

        function finishEmergency(kind, patientText) {

            state.stage = "done";

            var alertText = kind === "selfharm"
                ? "URGENT: patient mentioned thoughts of self-harm. Said: \"" + patientText + "\""
                : "EMERGENCY: possible red-flag symptom. Patient said: \"" + patientText + "\"";

            addFlag(alertText);

            var history = state.history.slice();

            if (history.length === 0) {
                record(COMPLAINT_Q.en, patientText);
                history = state.history.slice();
            }

            history.push({ question: MSG.alertLabel.en, answer: state.flags.join(" | ") });

            var reply = kind === "selfharm" ? t(MSG.selfHarm) : t(MSG.emergency);

            return result(reply, {
                done: true,
                emergency: true,
                history: history,
                advice: reply,
                progress: { current: state.totalQuestions, total: state.totalQuestions }
            });
        }


        /* ----- Finish: summary + guidance ----- */

        function finishNormal() {

            state.stage = "done";

            var cat = state.category || GENERAL;
            var h = MSG.headings[langKey];
            var name = patient.name || "";

            var lines = [];

            lines.push(h.done.replace("{name}", name).replace(", .", ".").replace(" ,", ""));
            lines.push("");
            lines.push(h.summary);
            lines.push(h.problem + ": " + state.complaint);
            lines.push(h.duration + ": " + (state.duration || h.notGiven));
            lines.push(h.severity + ": " + (state.severity || h.notGiven));
            lines.push("");
            lines.push(h.causes);
            lines.push(bullets(cat.causes[langKey]));
            lines.push("");
            lines.push(h.care);
            lines.push(bullets(cat.care[langKey]));
            lines.push("");
            lines.push(h.warn);
            lines.push(bullets(cat.warn[langKey]));
            lines.push("");
            lines.push(h.dept);
            lines.push(cat.dept[langKey]);

            var advice = lines.join("\n");

            var reply = advice;

            if (state.flags.length > 0) {
                reply += "\n\n" + t(MSG.severeNote);
            }

            reply += "\n\n" + t(MSG.closing);

            var history = state.history.slice();

            // The doctor sees which health area the bot identified
            history.push({ question: "Health area identified by chatbot", answer: cat.label.en });

            if (state.flags.length > 0) {
                history.push({ question: MSG.alertLabel.en, answer: state.flags.join(" | ") });
            }

            return result(reply, {
                done: true,
                history: history,
                advice: advice,
                progress: { current: state.totalQuestions, total: state.totalQuestions }
            });
        }


        /* ----- Public: start ----- */

        function start() {

            return result(MSG.greeting[langKey](patient.name), {});
        }


        /* ----- Public: handle a patient answer ----- */

        function handle(rawText) {

            var text = normalise(rawText);

            if (state.stage === "done") {
                return result("", { done: true });
            }

            // Was a quick-reply chip tapped? Keep the English value for the doctor.
            var answerEn = text;

            if (state.lastChips && state.lastChips.length) {
                for (var i = 0; i < state.lastChips.length; i++) {
                    if (state.lastChips[i].label === text) {
                        answerEn = state.lastChips[i].value;
                        break;
                    }
                }
            }

            // 1. Emergency check on EVERY answer
            var kind = detectEmergency(text);

            if (kind) {
                return finishEmergency(kind, text);
            }

            // 2. Main complaint
            if (state.stage === "complaint") {

                if (looksEmpty(text)) {
                    return result(t(MSG.retryComplaint), {});
                }

                state.complaint = text;
                state.category = detectCategory(text);
                state.duration = findDuration(text);

                record(COMPLAINT_Q.en, text);

                if (state.duration) {
                    record(DURATION_Q.en, state.duration + " (mentioned with the main problem)");
                }

                buildQueue();

                state.stage = "questions";
                state.askedCount = 1;

                var q = nextQuestion();

                return result(t(MSG.sorry) + "\n\n" + q[langKey], { chips: chipsFor(q) });
            }

            // 3. Answer to the current follow-up question
            var cur = state.current;

            if (cur) {

                if (answerEn === "") {
                    return result(cur[langKey], { chips: chipsFor(cur) });
                }

                record(cur.en, answerEn);

                if (cur.id === "duration") {
                    state.duration = answerEn;
                }

                if (cur.isSeverity) {

                    state.severity = answerEn;

                    var isSevere = answerEn === "Severe" ||
                        /severe|unbearable|very bad|worst|கடுமை|தாங்க முடியவில்லை/i.test(answerEn) ||
                        /\b(8|9|10)\s*(\/\s*10)?\b/.test(answerEn);

                    if (isSevere) {
                        addFlag("Patient reports SEVERE symptoms");
                    }
                }

                if (cur.selfHarmIfYes && /^(yes|ஆம்|aam|y)\b/i.test(answerEn)) {
                    return finishEmergency("selfharm", answerEn);
                }
            }

            // 4. Next question, or finish
            var nq = nextQuestion();

            if (!nq) {
                return finishNormal();
            }

            state.askedCount++;

            return result(pick(MSG.acks[langKey]) + " " + nq[langKey], { chips: chipsFor(nq) });
        }

        return {
            start: start,
            handle: handle,
            progress: progress
        };
    }

    return { create: create, CATEGORIES: CATEGORIES };

})();
