const normalize = value => typeof value === "string" ? value.normalize("NFKC").trim().toLocaleLowerCase() : "";
export function searchActions(actions, query) {
  if (typeof query !== "string" || query.length > 160 || /[\p{Cc}\p{Bidi_Control}]/u.test(query)) return [];
  const words = normalize(query).split(/\s+/).filter(Boolean);
  return actions.filter(action => {
    const text = normalize([action.label, ...action.phrases].join(" "));
    return words.every(word => text.includes(word));
  });
}
export function addSpeedSample(history, speed, time, limit = 60) {
  if (!Number.isFinite(speed) || speed < 0 || !Number.isFinite(time) || time < 0 || !Number.isSafeInteger(limit) || limit < 2) return history;
  const last = history.at(-1);
  if (last && time - last.time < 900) return history;
  return [...history.slice(-(limit-1)), { speed, time }];
}


const validTime = value => {const time=Date.parse(value);return Number.isFinite(time)?time:null;};
export function captureActivity(previous,incoming,history,time=Date.now()){
  let next=history;
  for(const item of incoming){
    const before=previous.get(item.id);
    if(!before||before.status===item.status||typeof item.status!=="string")continue;
    if(next===history)next=new Map(history);
    next.set(item.id,[...(next.get(item.id)||[]).slice(-19),{key:"status."+item.status,time}]);
  }
  if(next.size>128){
    if(next===history)next=new Map(history);
    while(next.size>128)next.delete(next.keys().next().value);
  }
  return next;
}
export function transferTimeline(item,observed){
  const rows=[];
  const created=validTime(item.createdAt),completed=validTime(item.completedAt);
  if(created!==null)rows.push({key:"details.created",time:created});
  for(const event of observed)if(Number.isFinite(event.time)&&event.time>=0&&typeof event.key==="string"&&!(event.key==="status.completed"&&completed!==null))rows.push(event);
  if(completed!==null)rows.push({key:"details.completed",time:completed});
  return rows.sort((a,b)=>a.time-b.time).slice(-22);
}
