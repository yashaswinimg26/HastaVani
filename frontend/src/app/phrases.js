/**
 * phrases.js - ready-made English phrases for public-service counters. They are NOT signs: each phrase is sent through the same
 * English -> ISL pipeline as typed text (backend/isl rules + lexicon). Words without a recorded sign are fingerspelled and the
 * avatar page says so. Nothing here claims a phrase has an officially validated ISL form.
 */
export const DOMAINS = ["general", "government", "railway", "hospital", "bank", "education"];
export const PHRASES = {
  general: ["I need help.", "Please help me.", "Where is the counter?", "What is the procedure?", "I need an appointment.", "Please wait.", "Thank you."],
  government: ["I want to apply.", "Where can I get a passport?", "Which documents do I need?", "Where do I submit the form?", "Please show me your documents."],
  railway: ["Where is the ticket counter?", "Which platform?", "When is the next train?", "I want to cancel my ticket."],
  hospital: ["I need a doctor.", "Where is the pharmacy?", "I have pain.", "Please sit here.", "Where is the emergency room?"],
  bank: ["I want to open an account.", "Where is the cash counter?", "I need to fill this form.", "Please sign here."],
  education: ["Where is the office?", "I want to take admission.", "When is the exam?", "Where is the library?"],
};
export const allPhrases = () => DOMAINS.flatMap((d) => PHRASES[d]);
