import React from "react";
import { useI18n } from "../../i18n/useI18n";
import { active } from "../../utils/format";
/** Summarize existing view records without subscribing to per-byte updates. */
export default function LibrarySummary({ items }) {
  const { t } = useI18n();
  const counts = [
    ["downloads.allFiles", items.length],
    ["nav.active", items.filter((item) => active(item) || ["queued", "retrying"].includes(item.status)).length],
    ["nav.completed", items.filter((item) => item.status === "completed").length],
    ["nav.paused", items.filter((item) => item.status === "paused").length],
    ["nav.failed", items.filter((item) => item.status === "failed").length],
  ];
  return <aside className="precision-summary" aria-label={t("nav.library")}>
    <h2>{t("nav.library")}</h2>
    <dl>{counts.map(([key, value]) => <div key={key}><dt>{t(key)}</dt><dd>{value}</dd></div>)}</dl>
  </aside>;
}
