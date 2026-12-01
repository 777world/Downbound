import React, { useState } from "react";
import { LuExternalLink, LuCircleHelp, LuFileText, LuShieldCheck } from "react-icons/lu";
import { SiGithub } from "react-icons/si";
import { api, errorMessage } from "../api";
import { Button, ErrorBanner } from "./ui";
import { useI18n } from "../i18n/useI18n";

const links = [
  ["support.documentation", "support.documentationNote", LuFileText, "https://github.com/777world/Downbound#readme"],
  ["support.issues", "support.issuesNote", SiGithub, "https://github.com/777world/Downbound/issues"],
  ["support.privacy", "support.privacyNote", LuShieldCheck, "https://github.com/777world/Downbound/blob/main/PRIVACY.md"],
];
export default function SupportSettings() {
  const { t } = useI18n();
  const [error,setError] = useState("");
  const open = async (url) => {
    setError("");
    try { await api.invoke("app:open-external",url); }
    catch (e) { setError(errorMessage(e)); }
  };
  return <section className="settings-panel support-panel" data-setting-target="support.title" tabIndex={-1}>
    <header className="settings-section-heading">
      <div className="support-heading"><LuCircleHelp aria-hidden="true"/><div><h2>{t("support.title")}</h2><p>{t("support.description")}</p></div></div>
    </header>
    {error && <ErrorBanner>{error}</ErrorBanner>}
    {links.map(([title,note,Icon,url]) => <div className="settings-tools-action-row support-link" key={title}>
      <span className="settings-tools-icon"><Icon aria-hidden="true"/></span>
      <div><strong>{t(title)}</strong><p>{t(note)}</p></div>
      <Button icon={LuExternalLink} disabled={!api.desktop} onClick={()=>open(url)}>{t("support.open")}</Button>
    </div>)}
  </section>;
}
