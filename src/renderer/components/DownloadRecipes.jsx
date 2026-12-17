import React,{useState} from "react";
import {Button,Select} from "./ui";
import {useI18n} from "../i18n/useI18n";
import useSettingsStore from "../stores/useSettingsStore";
import {MAX_RECIPES} from "../../shared/download-recipes.mjs";
import {errorMessage} from "../api";
export default function DownloadRecipes({folder,queueId,startPaused,onApply,disabled}) {
 const {t}=useI18n();
 const recipes=useSettingsStore(s=>s.settings.downloadRecipes)||[];
 const [name,setName]=useState(""),[selected,setSelected]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState("");
 async function save(remove=false){
  setBusy(true);setError("");
  try{
   const current=useSettingsStore.getState().settings.downloadRecipes||[];
   const title=name.trim();
   const next=remove?current.filter(r=>r.name!==selected):[...current,{name:title,folder,queueId,startPaused}];
   await useSettingsStore.getState().save("downloadRecipes",next);
   setSelected(remove?"":title);setName("");
  }catch(e){setError(errorMessage(e));}finally{setBusy(false);}
 }
 return <details className="experience-recipes">
  <summary>{t("experience.recipes")}</summary>
  <p>{t("experience.recipeNote")}</p>
  <div className="experience-recipe-row"><Select aria-label={t("experience.recipes")} value={selected} disabled={disabled||busy} onChange={e=>setSelected(e.target.value)}><option value="">{t("experience.chooseRecipe")}</option>{recipes.map(r=><option key={r.name} value={r.name}>{r.name}</option>)}</Select>
  <Button disabled={!selected||disabled||busy} onClick={()=>{const recipe=recipes.find(r=>r.name===selected);if(recipe)onApply(recipe);}}>{t("workflow.apply")}</Button>
  <Button disabled={!selected||disabled||busy} onClick={()=>save(true)}>{t("experience.removeRecipe")}</Button></div>
  <div className="experience-recipe-row"><input value={name} maxLength={60} aria-label={t("experience.recipeName")} placeholder={t("experience.recipeName")} onChange={e=>setName(e.target.value)} disabled={disabled||busy}/><Button disabled={disabled||busy||!name.trim()||recipes.length>=MAX_RECIPES} onClick={()=>save()}>{t("experience.saveRecipe")}</Button></div>
  {error&&<p role="alert">{error}</p>}
 </details>;
}
