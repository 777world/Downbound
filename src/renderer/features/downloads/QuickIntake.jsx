import React, { useState } from "react";
import { LuLink, LuArrowRight } from "react-icons/lu";
import { useI18n } from "../../i18n/useI18n";
import { classifyLink, openLinkIntake } from "../../utils/link-intake.mjs";
import useUIStore from "../../stores/useUIStore";
import { Button } from "../../components/ui";
/** Review through existing validated intake; never start a transfer directly. */
export default function QuickIntake({ torrent = false }) {
  const { t } = useI18n();
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState(false);
  const label = t(torrent ? "add.torrentLink" : "add.downloadLink");
  const submit = (event) => {
    event.preventDefault();
    if ((torrent && classifyLink(value)?.kind !== "torrent") ||
        !openLinkIntake(value, useUIStore.getState(), { allowFile: !torrent })) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setValue("");
  };
  return (
    <div className="quick-intake-wrap">
      <form className="precision-intake" onSubmit={submit}>
        <LuLink aria-hidden="true" />
        <input aria-label={label} aria-invalid={invalid} dir="ltr" autoComplete="off"
          spellCheck={false} maxLength={8192} value={value} placeholder={label}
          onChange={(event) => { setValue(event.target.value); setInvalid(false); }} />
        <Button type="submit" variant="secondary" className="intake-submit" icon={LuArrowRight} aria-label={t(torrent ? "downloads.addTorrent" : "add.add")} title={t(torrent ? "downloads.addTorrent" : "add.add")} disabled={!value.trim()} />
      </form>
      {invalid && <p className="precision-intake-error" role="alert">{t("add.invalidUrl")}</p>}
    </div>
  );
}
