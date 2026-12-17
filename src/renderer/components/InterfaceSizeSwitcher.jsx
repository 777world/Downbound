import React, { useState } from "react";
import useQuickMenu from "./useQuickMenu";
import { LuALargeSmall, LuCheck, LuChevronDown } from "react-icons/lu";
import useSettingsStore from "../stores/useSettingsStore";
import useUIStore from "../stores/useUIStore";
import { errorMessage } from "../api";
import { useI18n } from "../i18n/useI18n";
const modes=["minimal","dense","compact","classic","comfortable"];
export default function InterfaceSizeSwitcher(){
 const {t}=useI18n();const size=useSettingsStore(s=>s.settings.interfaceSize||"classic");
 const [busy,setBusy]=useState(false);
 const {open,root,close,onKeyDown,menuId,triggerProps}=useQuickMenu();
 const choose=async(mode)=>{setBusy(true);try{await useSettingsStore.getState().save('interfaceSize',mode);close(true);}catch(e){useUIStore.getState().notify(errorMessage(e),'error');}finally{setBusy(false);}};
 return <div className="theme-switcher interface-size-switcher" ref={root} onKeyDown={onKeyDown}>
  <button type="button" className="theme-quick-button" aria-label={`${t('interface.title')}: ${t(`interface.${size}`)}`} title={t('interface.title')} {...triggerProps}><LuALargeSmall aria-hidden="true"/><span className="theme-quick-name">{t(`interface.${size}`)}</span><LuChevronDown className="theme-chevron" aria-hidden="true"/></button>
  {open&&<div className="theme-quick-menu interface-size-menu" role="menu" aria-label={t('interface.title')} id={menuId}>
   <div className="theme-menu-heading" role="none"><span>{t('interface.title')}</span></div><div className="theme-menu-list" role="none">{modes.map(mode=><button type="button" key={mode} role="menuitemradio" aria-checked={size===mode} disabled={busy} onClick={()=>choose(mode)}><span>{t(`interface.${mode}`)}</span>{size===mode&&<LuCheck aria-hidden="true"/>}</button>)}</div>
  </div>}
 </div>;
}
