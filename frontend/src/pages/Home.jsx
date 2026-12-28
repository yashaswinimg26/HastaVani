import { Link } from "react-router-dom";
import { Mic, Hand, ArrowRight, Volume2, Languages } from "lucide-react";
import { useI18n } from "../app/i18n.jsx";

// Decorative picture only (no new text): voice on one side, signs on the other, one flow in between.
function HeroArt() {
  return (
    <div className="hero-art" aria-hidden="true">
      <div className="art-card">
        <div className="art-row">
          <span className="art-ico blue"><Mic size={30} /></span>
          <div className="art-bars">{Array.from({ length: 22 }, (_, i) => <i key={i} style={{ height: `${0.5 + ((i * 7) % 11) / 6}rem` }} />)}</div>
        </div>
        <div className="art-link"><Languages size={26} /></div>
        <div className="art-row">
          <span className="art-ico green"><Hand size={30} /></span>
          <div className="art-sign"><b>YOU</b><b>NAME</b><b>WHAT</b><b>P-A-S-S</b></div>
        </div>
        <div className="art-link"><Volume2 size={26} /></div>
        <div className="art-row">
          <span className="art-ico saffron"><Volume2 size={30} /></span>
          <div className="art-bars">{Array.from({ length: 22 }, (_, i) => <i key={i} style={{ height: `${0.5 + ((i * 5) % 9) / 5}rem` }} />)}</div>
        </div>
      </div>
    </div>
  );
}

export default function Home() {
  const { t } = useI18n();
  return (
    <>
      <section className="hero">
        <div className="container hero-grid">
          <div>
            <div className="eyebrow">{t("home.eyebrow")}</div>
            <h1>HastaVani <span>ಹಸ್ತವಾಣಿ</span></h1>
            <div className="tag">{t("brand.tagline")}</div>
            <p className="lead">{t("home.lead")}</p>
            <div className="hero-cta">
              <Link to="/speech-to-isl" className="btn primary">{t("home.c1.btn")} <ArrowRight size={18} /></Link>
              <Link to="/isl-to-speech" className="btn gold">{t("home.c2.btn")} <ArrowRight size={18} /></Link>
            </div>
          </div>
          <HeroArt />
        </div>
      </section>
      <div className="container">
        <div className="features2">
          <Link to="/speech-to-isl" className="fcard">
            <span className="big-ico"><Mic size={28} /></span>
            <h2>{t("home.c1.title")}</h2><p>{t("home.c1.desc")}</p>
            <span className="btn primary">{t("home.c1.btn")} <ArrowRight size={18} /></span>
          </Link>
          <Link to="/isl-to-speech" className="fcard alt">
            <span className="big-ico"><Hand size={28} /></span>
            <h2>{t("home.c2.title")}</h2><p>{t("home.c2.desc")}</p>
            <span className="btn gold">{t("home.c2.btn")} <ArrowRight size={18} /></span>
          </Link>
        </div>

        <section className="section">
          <h2>{t("home.how.title")}</h2>
          <ul className="steps">
            {[1, 2, 3, 4].map((n) => <li key={n}><h3>{t(`home.how.a${n}`)}</h3><p>{t(`home.how.a${n}d`)}</p></li>)}
          </ul>
        </section>

        <section className="section faq" data-testid="faq">
          <h2>{t("home.faq.title")}</h2>
          {[1, 2, 3, 4].map((n) => (
            <details key={n}><summary>{t(`home.faq.q${n}`)}</summary><p>{t(`home.faq.a${n}`)}</p></details>
          ))}
        </section>
      </div>
    </>
  );
}
