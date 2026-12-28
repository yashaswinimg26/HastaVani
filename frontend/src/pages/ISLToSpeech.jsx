import { useI18n } from "../app/i18n.jsx";
import { useSpeechLang, speechLangKey } from "../app/voicelang.jsx";
import SignToSpeech from "../sign2speech/SignToSpeech.jsx";

export default function ISLToSpeech() {
  const { t } = useI18n();
  const [vlang] = useSpeechLang();
  return (
    <div className="container wide page">
      <div className="page-head">
        <div><h1>{t("sg.title")}</h1><p>{t("vs.sub", { lang: t(`lang.${speechLangKey(vlang)}`) })}</p></div>
        <span className="badge">{t("common.demo")}</span>
      </div>
      <SignToSpeech />
    </div>
  );
}
