import test from "node:test";
import assert from "node:assert/strict";
import { createLocaleResources } from "./locale-resources.mjs";
test("only the requested locale is loaded and concurrent requests share the same promise",async()=>{
  const english={name:"English"},french={name:"Français"};let calls=0,notifications=0,resolve;
  const store=createLocaleResources(english,{fr:()=>{calls++;return new Promise(r=>resolve=r);},ar:()=>{throw new Error("not requested");}});
  const unsubscribe=store.subscribe(()=>notifications++);
  assert.equal(store.getSnapshot("fr"),english);
  assert.equal(await store.ensure("en"),english);
  const first=store.ensure("fr"),second=store.ensure("fr");
  assert.equal(first,second);await Promise.resolve();assert.equal(calls,1);
  resolve({default:french});assert.equal(await first,french);
  assert.equal(store.getSnapshot("fr"),french);
  assert.equal(notifications,1);
  assert.equal(await store.ensure("fr"),french);
  assert.equal(calls,1);unsubscribe();
});
test("locale load failures preserve English and allow retry; unknown codes never import anything",async()=>{
  const english={name:"English"};let count=0;
  const store=createLocaleResources(english,{ja:async()=>{if(++count===1)throw Error("unavailable");return {default:{name:"Japanese"}};}});
  await assert.rejects(store.ensure("ja"),/unavailable/);
  assert.equal(store.getSnapshot("ja"),english);
  for(const key of ["constructor","__proto__",undefined,"unknown"])
    assert.equal(await store.ensure(key),english);
  assert.equal((await store.ensure("ja")).name,"Japanese");
  assert.equal(count,2);
});
test("out-of-order locale loads never overwrite the selected catalog",async()=>{
  let resolve;
  const store=createLocaleResources({name:"English"},{ar:()=>new Promise(r=>resolve=r),fr:async()=>({default:{name:"French"}})});
  const arabic=store.ensure("ar");
  await store.ensure("fr");
  resolve({default:{name:"Arabic"}});
  await arabic;
  assert.equal(store.getSnapshot("fr").name,"French");
  assert.equal(store.getSnapshot("ar").name,"Arabic");
});
