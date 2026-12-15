// Emergency words. These are checked on the SERVER for every patient message,
// so a serious symptom is never missed even if the LLM does not notice it.

const PATTERNS = [
  /chest (pain|tightness|pressure)/i,
  /(can'?t|cannot|unable to) breathe/i,
  /(difficulty|trouble|struggling) (in )?breathing/i,
  /short(ness)? of breath/i,
  /unconscious|passed out|fainted|not responding/i,
  /(heavy|severe|uncontrolled) bleeding|bleeding (a lot|heavily)/i,
  /stroke|face (is )?drooping|slurred speech|sudden (weakness|numbness)/i,
  /seizure|convulsion|fits\b/i,
  /suicid|kill myself|end my life|want to die/i,
  /poison|overdose/i,
  /vomiting blood|blood in (vomit|stool)|coughing (up )?blood/i,
  /நெஞ்சு வலி|மூச்சு திணறல்|மூச்சு விட முடியவில்லை|மயக்கம்|வலிப்பு|இரத்த வாந்தி/
];

export function detectEmergency(text) {
  const t = String(text || "");
  return PATTERNS.some(function (re) {
    return re.test(t);
  });
}
