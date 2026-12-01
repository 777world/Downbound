import React from "react";
import { LuActivity } from "react-icons/lu";
import { useI18n } from "../i18n/useI18n";
import { downloadHealthKey } from "../utils/download-health.mjs";
export default function DownloadHealth({ item }) {
  const { t } = useI18n();
  return (
    <section className="download-health">
      <h3>
        <LuActivity /> {t("enhance.health")}
      </h3>
      <p>{t(downloadHealthKey(item))}</p>
    </section>
  );
}
