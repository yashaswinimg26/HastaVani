// Site-wide details. Every field marked OPERATOR is EMPTY on purpose: nothing is invented.
// Fill them in before launch (npm run prelaunch fails until the required ones are set).
export const SITE = {
  name: "HastaVani",
  phone: "",   // optional. e.g. "+91 80 1234 5678". When set, the footer shows a clickable tel: link
  email: "",   // OPERATOR, required. Contact and privacy email. When set, the footer shows a clickable mailto: link
  startYear: 2026, // first year of the project; footer shows "2026–<current year>" after that
  domain: "",  // OPERATOR, required before launch: the custom domain, e.g. "hastavani.example.org" (used by the prelaunch check)
};

// Who is responsible for the data. DPDP Act 2023: the operator is the "Data Fiduciary".
export const OPERATOR = {
  legalName: "",       // OPERATOR, required: person or organisation that runs the site
  address: "",         // OPERATOR, required: postal address in India
  grievanceName: "",   // OPERATOR, required: name or designation of the grievance contact
  grievanceEmail: "",  // OPERATOR, required: where privacy complaints and rights requests go
  jurisdiction: "",    // optional: city whose courts have jurisdiction, e.g. "Bengaluru"
};

// Update this date whenever Privacy, Terms or Storage text changes. Shown on each page.
export const LEGAL_UPDATED = "2026-12-05";

export const telHref = (p) => "tel:" + p.replace(/[^\d+]/g, "");
export const mailHref = (e) => "mailto:" + e.trim();

/** names of required operator fields that are still empty (used by the legal pages and the prelaunch script) */
export function missingOperator() {
  const m = [];
  if (!SITE.email) m.push("SITE.email");
  if (!SITE.domain) m.push("SITE.domain");
  for (const k of ["legalName", "address", "grievanceName", "grievanceEmail"]) if (!OPERATOR[k]) m.push("OPERATOR." + k);
  return m;
}
