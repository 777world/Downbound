import React,{useEffect,useState} from "react";
import {api} from "../api";
import {useI18n} from "../i18n/useI18n";
export default function TorrentPieceMap({item}){
 const {t}=useI18n();
 const [map,setMap]=useState(null);
 useEffect(()=>{
  let disposed=false,timer;
  const refresh=async()=>{try{const result=await api.invoke("torrent:piece-map",item.id);if(!disposed)setMap(result);}catch{if(!disposed)setMap(null);}finally{if(!disposed)timer=setTimeout(refresh,2000);}};
  refresh();return()=>{disposed=true;clearTimeout(timer);};
 },[item.id,item.status]);
 return <section className="experience-piece-map">
  <h3>{t("experience.pieces")}</h3>
  {map?<><p>{t("experience.piecesCount",{verified:map.verified,total:map.total})}</p><div className="experience-piece-grid" role="img" aria-label={t("experience.piecesCount",{verified:map.verified,total:map.total})}>{map.cells.map((cell,i)=><span key={i} title={cell.verified+"/"+cell.total} className={cell.verified===cell.total?"verified":cell.verified?"partial":""}/>)}</div><p>{t("experience.piecesNote")}</p></>:<p>{t("experience.piecesUnavailable")}</p>}
 </section>;
}
