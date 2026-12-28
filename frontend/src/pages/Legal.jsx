// Privacy Policy, Terms and Conditions (with refund section) and Storage (cookie) Policy.
// Plain-language DRAFTS written from what this software actually does. They are not legal advice:
// have a qualified lawyer review them before launch. Legal text is English only on purpose (see README).
import { Link } from "react-router-dom";
import { useI18n } from "../app/i18n.jsx";
import { SITE, OPERATOR, LEGAL_UPDATED, mailHref, missingOperator } from "../app/site.js";

function Shell({ id, title, children }) {
  const { t } = useI18n();
  const miss = missingOperator();
  return (
    <div className="container page legal" data-testid={`legal-${id}`}>
      <article className="panel prose" lang="en">
        <h1>{title}</h1>
        <p className="muted">{t("legal.updated")}: <time dateTime={LEGAL_UPDATED}>{LEGAL_UPDATED}</time></p>
        {miss.length > 0 && <p className="error" role="note" data-testid="legal-unset">Operator details are not filled in yet ({miss.join(", ")}). This page must not go live until they are.</p>}
        {children}
        <p className="muted small">{t("legal.englishOnly")}</p>
      </article>
    </div>
  );
}

function Who() {
  const mail = OPERATOR.grievanceEmail || SITE.email;
  return (
    <>
      <p>{SITE.name} is run by {OPERATOR.legalName || "the operator named on this page once it is filled in"}{OPERATOR.address ? `, ${OPERATOR.address}` : ""}. Under the Digital Personal Data Protection Act, 2023 ("DPDP Act") the operator is the "Data Fiduciary".</p>
      {mail && <p>Contact and grievance officer: {OPERATOR.grievanceName || "Grievance Officer"}, <a href={mailHref(mail)}>{mail}</a>.</p>}
    </>
  );
}

export function Privacy() {
  const { t } = useI18n();
  return (
    <Shell id="privacy" title={t("legal.privacy")}>
      <h2>Who we are</h2><Who />
      <h2>What this service does</h2>
      <p>{SITE.name} turns spoken Kannada or English into Indian Sign Language shown by an avatar, and recognises signs from your camera to produce a sentence and speech.</p>
      <h2>What data is processed, why, and where it goes</h2>
      <table>
        <thead><tr><th>Data</th><th>Why</th><th>Where it goes</th></tr></thead>
        <tbody>
          <tr><td>Voice recording (up to 30 seconds at a time)</td><td>To turn your speech into text</td><td>Sent to our server, then to Sarvam AI (speech-to-text). We do not save the audio.</td></tr>
          <tr><td>Text you type or that was recognised from speech</td><td>To translate it and arrange it as ISL</td><td>Our server, and Sarvam AI for translation.</td></tr>
          <tr><td>Words recognised from your signs, and the sentence made from them</td><td>To build a sentence and speak it</td><td>Our server, and Sarvam AI for translation and text-to-speech.</td></tr>
          <tr><td>Camera video</td><td>To find hand and face positions</td><td>Stays in your browser. It is never uploaded. Only the recognised words (above) are sent.</td></tr>
          <tr><td>Technical request log (time, address of the request, status)</td><td>Security, abuse prevention, fixing faults</td><td>Our server logs. Kept only as long as the host keeps logs, see Retention.</td></tr>
        </tbody>
      </table>
      <p>We do not ask you to create an account, and we do not ask for your name, phone number or email to use the service. We do not use advertising, analytics or tracking tools, and we do not load third-party scripts, fonts or embeds: everything the pages need is served from our own address.</p>
      <h2>Your consent</h2>
      <p>Before any voice, text or recognised word is sent anywhere, the site asks for your consent. You can use the parts that work inside your browser without giving it. You can withdraw consent at any time in <Link to="/settings#privacy">Settings, Privacy</Link>. Withdrawing stops new sending; it does not undo processing already done before you withdrew.</p>
      <h2>Data kept on your device</h2>
      <p>History, the signs and letters you taught, your settings, your language choice and your consent choice are kept in your browser's local storage on your own device. We do not receive them. You can export or delete all of it in <Link to="/settings#privacy">Settings, Privacy</Link>. See the <Link to="/storage">Storage Policy</Link>.</p>
      <h2>Sharing and processors</h2>
      <p>We use Sarvam AI as a processor for speech-to-text, translation and text-to-speech. Sarvam handles that data under its own terms and privacy policy, which we do not control. We do not sell personal data. We do not share it with anyone else except where the law requires.</p>
      <h2>Transfers outside India</h2>
      <p>The operator has not verified in which country Sarvam AI or the hosting provider process requests. If you need data to stay in India, do not give consent.</p>
      <h2>Retention</h2>
      <p>We do not store audio, text or sentences on our server. Technical logs are deleted by the host on its normal schedule. Data on your device stays until you delete it.</p>
      <h2>Your rights under the DPDP Act</h2>
      <ul>
        <li>Get a summary of the personal data we hold about you and how it is processed.</li>
        <li>Ask us to correct or erase it.</li>
        <li>Withdraw your consent at any time, as easily as you gave it.</li>
        <li>Make a complaint to our grievance officer (above) and, if you are not satisfied, to the Data Protection Board of India.</li>
        <li>Nominate another person to exercise these rights if you die or cannot act.</li>
      </ul>
      <p>Because we hold no account data and no stored recordings, most requests are answered by pointing you to the delete and export tools on your own device. Write to the grievance officer for anything else.</p>
      <h2>Children</h2>
      <p>This service is meant for people aged 18 and over. If you are under 18, a parent or legal guardian must agree on your behalf before you give consent, and we do not track or profile anyone. We do not knowingly ask children for personal data.</p>
      <h2>Security</h2>
      <p>Connections should use HTTPS, requests are rate limited, and no passwords or accounts exist to be stolen. No system is perfectly secure. If a breach affecting personal data happens, we will notify the Data Protection Board and affected people as the law requires.</p>
      <h2>Changes</h2>
      <p>When this policy changes the date at the top changes, and if the change needs fresh consent the consent box will appear again.</p>
    </Shell>
  );
}

export function Terms() {
  const { t } = useI18n();
  return (
    <Shell id="terms" title={t("legal.terms")}>
      <h2>Who we are</h2><Who />
      <h2>Using the service</h2>
      <p>By using {SITE.name} you agree to these terms. Use it lawfully, do not try to break, overload or probe it, and do not use it to harass anyone.</p>
      <h2>It is a prototype, not an interpreter</h2>
      <p>The signs shown by the avatar are machine-generated and have not been verified by a qualified Indian Sign Language signer. Recognition from the camera can be wrong. Do not rely on {SITE.name} for medical, legal, safety, financial or other important communication. Use a qualified human interpreter for those.</p>
      <h2>Accounts, payments and refunds</h2>
      <p>There are no accounts and no payments. {SITE.name} is free to use, so there is nothing to refund. If paid features are ever added, a refund policy will be published here before any payment is taken.</p>
      <h2>Your content</h2>
      <p>You keep whatever you speak, type or sign. You give us permission only to process it to give you the result you asked for, as described in the <Link to="/privacy">Privacy Policy</Link>.</p>
      <h2>Third-party services and materials</h2>
      <p>Speech and translation are provided through Sarvam AI under Sarvam's own terms. The avatar, sign motions and letter chart come from open-source and published materials listed in the project documentation; their licences continue to apply to them.</p>
      <h2>No warranty, limited liability</h2>
      <p>The service is provided "as is" and "as available". To the extent the law allows, the operator is not liable for loss that results from using it or from it being unavailable or wrong. Nothing here limits any right you have under Indian law that cannot be limited.</p>
      <h2>Changes and governing law</h2>
      <p>We may update these terms; the date at the top shows the latest version. These terms are governed by the laws of India{OPERATOR.jurisdiction ? `, and the courts at ${OPERATOR.jurisdiction} have jurisdiction` : ""}.</p>
      <h2>Contact</h2>
      <p>{(OPERATOR.grievanceEmail || SITE.email) ? <>Write to <a href={mailHref(OPERATOR.grievanceEmail || SITE.email)}>{OPERATOR.grievanceEmail || SITE.email}</a>.</> : "Contact details will be shown here once the operator fills them in."}</p>
    </Shell>
  );
}

export function Storage() {
  const { t } = useI18n();
  const rows = [
    ["hastavani-lang-v1", "Your interface language", "Until you delete it"],
    ["hastavani-prefs-v1", "Text size, contrast, reduced motion", "Until you delete it"],
    ["hastavani-cloud-consent-v1", "Your consent choice, so we do not ask each time", "Until you withdraw"],
    ["hastavani-consent-v1", "Your history and corrections choices", "Until you delete it"],
    ["hastavani-history-v2", "Your past translations (can be turned off)", "Until you delete it"],
    ["isl-bridge-fewshot-v1, isl-bridge-letters-user-v1", "Signs and letters you taught", "Until you delete it"],
    ["hastavani-corrections-v1", "Sign corrections you chose to save", "Until you delete it"],
    ["hastavani-api-base, voicelang, speechlang, facefeat, fastaccept, fastconf, overlay, recopts, testrecs", "Server address and recogniser options you picked", "Until you delete it"],
  ];
  return (
    <Shell id="storage" title={t("legal.storage")}>
      <h2>No cookies</h2>
      <p>{SITE.name} does not set cookies. It does not use advertising, analytics or tracking cookies or similar technologies, so there is no cookie banner to accept. Because of this, no UTM or campaign tracking is done either.</p>
      <h2>What is kept in your browser</h2>
      <p>To work, the site keeps a few settings in your browser's local storage. They stay on your device and are not sent to us. The site also keeps a copy of its own files in the browser cache so that it can open offline.</p>
      <table>
        <thead><tr><th>Name</th><th>What it is for</th><th>How long</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r[0]}><td><code>{r[0]}</code></td><td>{r[1]}</td><td>{r[2]}</td></tr>)}</tbody>
      </table>
      <p>Delete all of it in <Link to="/settings#privacy">Settings, Privacy</Link>, or by clearing site data in your browser.</p>
    </Shell>
  );
}
