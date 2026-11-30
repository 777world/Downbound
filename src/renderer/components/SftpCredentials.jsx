import React from "react";
import { Field } from "./ui";
import { useI18n } from "../i18n/useI18n";

export const emptySftpAuth = () => ({ username: "", password: "", hostFingerprint: "" });
export function sftpAuthReady(auth) {
  return Boolean(auth.username.trim() && auth.password && /^SHA256:[A-Za-z0-9+/]{43}$/.test(auth.hostFingerprint));
}
export default function SftpCredentials({ value, onChange, disabled, prefix = "sftp" }) {
  const { t } = useI18n();
  const update = key => event => onChange({ ...value, [key]: event.target.value });
  return (
    <>
      <Field label={t("sftp.username")} id={prefix+"-username"}>
        <input id={prefix+"-username"} value={value.username} onChange={update("username")} disabled={disabled} autoComplete="off" maxLength={256} required />
      </Field>
      <Field label={t("sftp.password")} id={prefix+"-password"}>
        <input id={prefix+"-password"} type="password" value={value.password} onChange={update("password")} disabled={disabled} autoComplete="new-password" maxLength={4096} required />
      </Field>
      <Field label={t("sftp.fingerprint")} id={prefix+"-fingerprint"} hint={t("sftp.fingerprintNote")}>
        <input id={prefix+"-fingerprint"} dir="ltr" value={value.hostFingerprint} onChange={update("hostFingerprint")} disabled={disabled} placeholder="SHA256:..." autoComplete="off" spellCheck={false} maxLength={50} required />
      </Field>
      <p>{t("sftp.sessionNote")}</p>
    </>
  );
}
