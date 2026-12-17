import React, {useState} from "react";
import {useI18n} from "../i18n/useI18n";
import {bytes} from "../utils/format";
import {Button, Select} from "./ui";

export default function MediaComparison({formats,selected,ffmpeg,onSelect}) {
 const {t}=useI18n();
 const [other,setOther]=useState("");
 const primary=formats.find(item=>item.formatId===selected);
 const alternatives=formats.filter(item=>item.formatId!==selected);
 if(!primary||!alternatives.length)return null;
 const alternative=alternatives.find(item=>item.formatId===other)||alternatives[0];
 const label=item=>[item.quality,item.ext?.toUpperCase(),item.fps>30?item.fps+" FPS":null,item.vcodec,item.acodec].filter(Boolean).join(" / ");
 const size=item=>item.filesize>0?(item.approximateSize?"~ ":"")+bytes(item.filesize)+(item.mergeAudio?" + "+t("media.audio"):""):t("media.unknownSize");
 const audio=item=>t(item.mergeAudio?"media.audioMerged":item.audioUnknown?"media.audioNotReported":item.hasVideo?(item.hasAudio?"media.videoAudio":"media.videoOnlyNoAudio"):"media.audioStream");
 return <details className="experience-media-compare">
   <summary>{t("experience.compare")}</summary>
   <Select value={alternative.formatId} aria-label={t("experience.compare")} onChange={e=>setOther(e.target.value)}>
     {alternatives.map(item=><option key={item.formatId} value={item.formatId}>{label(item)}</option>)}
   </Select>
   <div className="experience-comparison-grid">
   {[primary,alternative].map((item,index)=><div key={item.formatId}><strong>{item.quality} · {item.ext?.toUpperCase()}</strong><small>{item.fps>0?item.fps+" FPS":""}</small>
   <dl><div><dt>{t("media.fileSize")}</dt><dd>{size(item)}</dd></div><div><dt>{t("media.codecs")}</dt><dd>{[item.vcodec,item.acodec].filter(Boolean).join(" / ")||"—"}</dd></div><div><dt>{t("media.audio")}</dt><dd>{audio(item)}</dd></div></dl>
   {index===1&&<Button disabled={item.mergeAudio&&!ffmpeg} onClick={()=>onSelect(item.formatId)}>{t("media.applyQuality")}</Button>}</div>)}
   </div>
   <p>{t("media.formatFootnote")}</p>
 </details>;
}

