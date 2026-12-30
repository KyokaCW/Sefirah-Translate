// node --experimental-default-type=module --test tests/reader.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {MODELS, DEFAULTS, saveSettings, reserveRequest, getUsage} from '../src/background/store.js';
import {generate} from '../src/background/gemini.js';
import {imageSystem} from '../src/background/prompt.js';
function storage() {
  const values = {};
  return {get:async k=>({[k]:structuredClone(values[k])}),set:async d=>Object.assign(values,structuredClone(d)),remove:async k=>delete values[k]};
}
globalThis.chrome = {storage:{session:storage(),local:storage()},runtime:{}};
await chrome.storage.session.set({apiKey:'fixture'});
test('privacy and opt-in defaults',()=>{
  assert.equal(DEFAULTS.pageText,false);
  assert.equal(DEFAULTS.retryBubble,false);
  assert.equal(DEFAULTS.offscreen,false);
});
test('source detection',()=>assert.match(imageSystem('tr'),/Korean, Japanese and Chinese/));
test('single request test mode', async()=>{
  let count=0;
  globalThis.fetch=async()=>{count++;return Response.json({},{status:503})};
  await assert.rejects(generate({model:DEFAULTS.model,test:true}),{code:'server'});
  assert.equal(count,1);
});
test('daily fallback stops after Helium',async()=>{
  const models=[];
  globalThis.fetch=async url=>{
    models.push(url.split('/').pop().split(':')[0]);
    return Response.json({error:{details:[{violations:[{quotaId:'PerDay'}]}]}},{status:429});
  };
  await assert.rejects(generate({model:DEFAULTS.model}),{code:'quota'});
  await assert.rejects(generate({model:DEFAULTS.model}),{code:'quota'});
  assert.deepEqual(models,['gemini-3.5-flash-lite','gemini-3.1-flash-lite','gemini-helium']);
  assert.equal(MODELS[models[2]].next,undefined);
});
test('parallel reservations obey local cap',async()=>{
  const {requests}=await getUsage();
  await saveSettings({dailyLimit:requests+2});
  const result=await Promise.all(Array.from({length:6},()=>reserveRequest(DEFAULTS.model)));
  assert.equal(result.filter(Boolean).length,2);
});
test('abort during reservation restores both counters without sending',async()=>{
  await chrome.storage.session.remove('busy');
  await saveSettings({dailyLimit:100});
  const before=await getUsage();
  const controller=new AbortController();
  const write=chrome.storage.local.set;
  chrome.storage.local.set=async d=>{await write(d);controller.abort()};
  let sent=0;
  globalThis.fetch=async()=>{sent++};
  try {
    await assert.rejects(generate({model:DEFAULTS.model,signal:controller.signal}),{code:'cancelled'});
    assert.equal(sent,0);
    assert.deepEqual(await getUsage(),before);
  } finally {chrome.storage.local.set=write}
});

import {compare} from '../src/popup/releases.js';
test('compare stable versions numerically, reject ambiguous tags',()=>{
  assert.equal(compare('v0.10.0','0.7.0'),1);
  assert.equal(compare('v0.6.0','0.7.0'),-1);
  assert.equal(compare('0.7.0.0','0.7.0'),0);
  assert.throws(()=>compare('0.8.0-beta','0.7.0'));
});

test('503 retries primary, then temporarily falls back and recovers',async()=>{
  const {clearBusy,notice,available} = await import('../src/background/gemini.js');
  const clock=Date.now;
  const seen=[];
  await clearBusy();
  globalThis.fetch=async url=>{
    seen.push(url.split('/').pop().split(':')[0]);
    if (seen.length<3) return Response.json({},{status:503});
    return Response.json({candidates:[{content:{parts:[{text:'[]'}]}}]});
  };
  try {
    await generate({model:DEFAULTS.model});
    assert.deepEqual(seen,[DEFAULTS.model,DEFAULTS.model,'gemini-3.1-flash-lite']);
    assert.match(await notice(DEFAULTS.model),/503/);
    Date.now=()=>clock()+61000;
    assert.equal(await available(DEFAULTS.model),DEFAULTS.model);
  } finally { Date.now=clock; await clearBusy(); }
});

test('empty balloon box cannot borrow neighbouring ink',async()=>{
  await import('../src/content/geometry.js');
  await import('../src/content/mask.js');
  const width=300,height=160,data=new Uint8ClampedArray(width*height*4).fill(255);
  for(let x=136;x<180;x+=12) for(let y=62;y<78;y++)
    data.fill(0,4*(width*y+x),4*(width*y+x+7));
  const img={width,height,data};
  const block={original:'STOP',type:'speech',lines:1,box:{x0:70,x1:120,y0:60,y1:80}};
  assert.equal(WTC.analyze(img,block),null);
  assert.ok(WTC.analyze(img,{...block,box:{x0:134,x1:182,y0:60,y1:80}})?.patch);
});

test('parallel fallback gives the new model its own retry',async()=>{
  const {clearBusy}=await import('../src/background/gemini.js');
  const seen=[];
  await clearBusy();
  globalThis.fetch=async url=>{
    seen.push(url.split('/').pop().split(':')[0]);
    if (seen.length===1) await chrome.storage.session.set({busy:{[DEFAULTS.model]:{until:Date.now()+60000,why:'503'}}});
    if (seen.length<3) return Response.json({},{status:503});
    return Response.json({candidates:[{content:{parts:[{text:'[]'}]}}]});
  };
  try {
    await generate({model:DEFAULTS.model});
    assert.deepEqual(seen,[DEFAULTS.model,'gemini-3.1-flash-lite','gemini-3.1-flash-lite']);
  } finally {await clearBusy()}
});
