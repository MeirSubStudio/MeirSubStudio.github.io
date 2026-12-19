import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {AI_MODELS, DEFAULT_MODEL_ORDER, LEGACY_DEFAULT_MODEL_ORDER} from '../translator-engine.js';
import {catalogs, urls} from './fixtures.mjs';
const {chromium,firefox} = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root = process.env.SUBSTUDIO_TEST_ROOT || fileURLToPath(new URL('../', import.meta.url));
const proof = process.env.PROOF;
if (proof) await fs.mkdir(proof,{recursive:true});
const MIME={'.js':'text/javascript','.html':'text/html','.css':'text/css','.json':'application/json','.svg':'image/svg+xml'};
const server=http.createServer(async(req,res)=>{
 try {
   const file=path.resolve(root,'.'+new URL(req.url,'http://local').pathname.replace(/^\/$/,'/index.html'));
   if (!file.startsWith(path.resolve(root)+'/')) return res.writeHead(404).end();
   const content=await fs.readFile(file);
   res.writeHead(200,{'content-type':MIME[path.extname(file)]||'application/octet-stream'}).end(content);
 }catch {res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
const useFirefox=process.env.BROWSER==='firefox';
const browser=useFirefox?await firefox.launch({headless:true}):await chromium.launch({executablePath:process.env.CHROME || '/usr/bin/google-chrome-stable',headless:true,args:['--no-sandbox','--disable-background-networking']});
const catalog=catalogs(AI_MODELS), pref='meir_substudio_settings_free_v1';
const mockGemini='AQ.exampleOnlyFixtureNoRealAccountKey123';
const classic = 'openai-fast';
const [mistral,deepseek]=AI_MODELS.ovh;
const ms=AI_MODELS.modelscope[0];
const gem=AI_MODELS.gemini[0], groq=AI_MODELS.groq[0];
const ranked=(...rows)=>rows.map(([provider,model])=>({provider,model}));
const originalState={provider:'classic', autoFallback:true, rankedMode:true, orderVersion:2,
  modelOrder:ranked(['classic',classic],['gemini',gem],['pollinations',AI_MODELS.pollinations[0]],['ovh',mistral],['modelscope',ms],['ovh',deepseek],['groq',groq])};
const mock429={status:429,json:{error:{message:'rate limit'}},headers:{'Retry-After':'3600'}};
const mock404={status:404,json:{error:{message:'model not found'}}};
const mock401={status:401,json:{error:{message:'API key expired'}}};
const H='איפה הרכבת הבאה?';
const existing='שורה שכבר נשמרה ולא תישלח שוב.';
const time=(seconds)=>`00:${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')},000`;
const subtitle=({n=6,partial=true}={})=>Array.from({length:n},(_,i)=>`${i+1}\n${time(i*2)} --> ${time(i*2+1)}\n${i===0&&partial?existing:`Where is the next train? [synthetic-${i}]`}\n`).join('\n');
async function scenario(name, opts, test) {
 const context=await browser.newContext({viewport:opts.mobile?{width:390,height:844}:{width:1440,height:930},isMobile:!useFirefox&&!!opts.mobile,hasTouch:!!opts.mobile,serviceWorkers:'block'});
 const calls=[], dialogs=[], errs=[], external=[];
 if(opts.settings)await context.addInitScript(({pref,settings})=>{if(!localStorage.getItem(pref))localStorage.setItem(pref,JSON.stringify(settings));},{pref,settings:opts.settings});
 await context.route('**/*', async route=>{
  const req=route.request(), u=new URL(req.url());
  if(u.origin===origin)return route.continue();
  external.push([req.method(),u.hostname,u.pathname]);
  const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-expose-headers':'Retry-After, RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset'};
  if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
  const url=u.origin+u.pathname;
  if (Object.hasOwn(catalog,url)) return route.fulfill({json:catalog[url],headers});
  const gemini=u.hostname==='generativelanguage.googleapis.com'&&u.pathname.endsWith(':generateContent');
  if (req.method()!=='POST'||(![urls.ovhChat,urls.modelScopeChat,urls.pollChat,urls.classicChat].includes(url)&&!gemini))return route.abort();
  const body=req.postDataJSON();
  const payload=JSON.parse(gemini?body.contents[0].parts[0].text:body.messages[1].content);
  const model=gemini?u.pathname.split('/').at(-1).split(':')[0]:body.model;
  const rows=payload.translate_these_lines;
  calls.push({model,host:u.hostname,rows,payload});
  const resp=opts.reply?.(calls.at(-1),calls);
  const result=JSON.stringify(rows.map(({i})=>({i,he:H})));
  return route.fulfill({status:resp?.status||200,json:resp?.json||(gemini?{candidates:[{content:{parts:[{text:result}]},finishReason:'STOP'}]}:{choices:[{message:{content:result}}]}),headers:{...headers,...resp?.headers}});
 });
 const page=await context.newPage();
 page.setDefaultTimeout(8000);
 page.on('pageerror',err=>errs.push(String(err)));
 page.on('dialog',d=>{dialogs.push(d.message());void (opts.acceptDialogs && !(opts.cancelFirst && dialogs.length===1)?d.accept():d.dismiss());});
 const by=id=>page.locator('#'+id), click=id=>by(id).click(), check=p=>by('aiConsentOptions').locator(`input[value="${p}"]`).check();
 const open=async()=>{await click('btnOpenAiModal');};
 const primary=()=>page.locator('#aiTranslateModal :is(#btnAiStartRun,#btnAiResumeRun):visible');
 const snapshot=()=>page.evaluate(async()=>await (await import('/storage-db.js')).loadActiveSession());
 const archives=()=>page.evaluate(async()=>await (await import('/storage-db.js')).listProjectArchives());
 const shot=async(k)=>{if(proof)await page.screenshot({path:path.join(proof,`SubStudio-${k}.png`)});};
 const outcome=async(text)=>page.waitForFunction(t=>document.querySelector('#aiProgressLog').textContent.includes(t)&&document.querySelector('#btnAiCancelRun').classList.contains('hidden'),text,{timeout:45000});
 const load=async()=>{
  await page.goto(origin);
  await page.waitForFunction(()=>document.querySelector('#btnOpenAiModal').onclick);
  if(opts.gemini) await page.evaluate(k=>import('/translator-engine.js?v=1.8.46').then(m=>m.setTabAiCredential('gemini',k,{confirmFree:true})),mockGemini);
  await by('fileInputSubs').setInputFiles({name:'Synthetic.srt',mimeType:'text/plain',buffer:Buffer.from(subtitle(opts))});
  await page.waitForFunction(n=>+document.querySelector('#cueCountBadge').textContent===n,opts.n??6);
  for (let i=0;i<40;i++) {
   if ((await snapshot())?.cues?.length===(opts.n??6)) break;
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal((await snapshot())?.cues?.length,opts.n??6);
  await open();
 };
 try {
  await load();
  await test({page,context,by,click,open,primary,check,calls,dialogs,shot,outcome,snapshot,archives,external});
  assert.deepEqual(errs,[]); console.log('PASS',name,calls.map(c=>`${c.model}:${c.rows.length}`).join(', '));
 }finally{await context.close();}
}
try {
 if(process.env.SUBSTUDIO_BASELINE==='1') {
  await scenario('public 1.8.42 zero-start, saved Classic rank, no cloud opt-in',{settings:originalState,n:498,partial:false},async({by,click,calls,dialogs,shot})=>{
   await click('btnAiStartRun');
   assert.equal(await by('aiProgressLabel').innerText(),'התרגום לא התחיל');
   assert.match(await by('aiProgressLog').innerText(),/498/);
   assert.match(await by('aiFallbackList').innerText(),/Pollinations Classic.*HTTP 400/);
   assert.match(await by('aiFallbackList').innerText(),/OVHcloud.*נדרש אישור שיתוף בענן/);
   assert.equal(await by('aiRunChoice').isVisible(),false);
   assert.equal(await by('aiRunConsent').count(),0);
   assert.deepEqual(calls,[]); assert.deepEqual(dialogs,[]);
   await shot('1.8.42-reproduced');
  });
 } else {
  await scenario('fresh desktop, default order unchanged; no selection/cancel means no disclosure',{partial:false},async({by,click,primary,check,calls,dialogs,outcome,shot})=>{
   assert.equal(await primary().getAttribute('id'),'btnAiStartRun');
   assert.equal(await by('aiAdvanced').evaluate(e=>e.open),false);
   await shot('fresh-desktop');
   await primary().click();
   assert.equal(await by('btnAiConfirmProviders').isDisabled(),true);
   assert.equal(await by('aiConsentOptions').locator('input:checked').count(),0);
   await click('btnAiCancelConsent');
   assert.equal(await by('aiRunConsent').isVisible(),false); assert.deepEqual(calls,[]);
   await primary().click(); await check('ovh'); await click('btnAiConfirmProviders');
   await outcome('תורגמו 6 שורות');
   assert.deepEqual(calls.map(c=>c.model),[DEFAULT_MODEL_ORDER[0].model]); assert.deepEqual(dialogs,[]);
  });
  await scenario('screenshot state with blocked Classic and missing keys, recovered in-place',{settings:{...originalState,orderVersion:0,modelOrder:LEGACY_DEFAULT_MODEL_ORDER},n:498,partial:false,mobile:true},async({by,click,primary,check,calls,dialogs,shot})=>{
   await primary().click();
   assert.deepEqual(await by('aiConsentOptions').locator('input').evaluateAll(els=>els.map(x=>x.value)),['ovh']);
   assert.equal(await by('btnAiConfirmProviders').isDisabled(),true);
   await shot('blocked-classic-mobile');
   assert.match(await by('aiConsentUnavailable').innerText(),/Pollinations Classic[\s\S]*לא זמין/);
   assert.match(await by('aiConsentUnavailable').innerText(),/ModelScope[\s\S]*חסר מפתח/);
   assert.match(await by('aiConsentUnavailable').innerText(),/OVHcloud[\s\S]*נדרש אישור/);
   await check('ovh'); await click('btnAiConfirmProviders');
   await by('btnAiCancelRun').waitFor();
   await click('btnAiCancelRun');
   assert.deepEqual(dialogs,[]); assert(calls.every(c=>c.host===new URL(urls.ovhChat).host));
  });
  await scenario('configuration drift requires review, and a paid OpenRouter model is never offered',{
   settings:{...originalState,modelOrder:ranked(['classic',classic],['ovh',mistral],['openrouter','example/premium-model']),openrouterKey:'sk-or-v1-synthetic_key_0000000000000000'},
  },async({page,by,click,primary,check,calls})=>{
   await primary().click();
   assert.deepEqual(await by('aiConsentOptions').locator('input').evaluateAll(els=>els.map(x=>x.value)),['ovh']);
   await check('ovh');
   await page.evaluate(async (model) => (await import('/translator-engine.js?v=1.8.46')).saveAiSettings({modelOrder:[{provider:'ovh',model}]}),deepseek);
   await click('btnAiConfirmProviders');
   assert.match(await by('aiBatchNotice').textContent(),/המסלולים השתנו.*לא נשלחו כתוביות/);
   assert.deepEqual(calls,[]);
   await primary().click(); await check('ovh'); await page.keyboard.press('Escape');
   assert.equal(await by('aiRunConsent').isVisible(),false);
   assert.deepEqual(calls,[]);
  });
  await scenario('all routes unavailable, no false progress, no attempts',{settings:{...originalState,modelOrder:ranked(['classic',classic],['gemini',gem],['groq',groq])}},async({by,primary,calls,shot})=>{
   await primary().click();
   assert.equal(await by('btnAiConfirmProviders').isVisible(),false);
   assert.equal(await by('aiProgressLabel').textContent(),'התרגום לא התחיל');
   assert.match(await by('aiRunConsentIntro').innerText(),/לא נשלחו כתוביות/);
   assert.equal(await by('aiFallbackDetails').evaluate(e=>e.open),false);
   assert.deepEqual(calls,[]); await shot('nothing-runnable-desktop');
  });
  await scenario('same-provider model failure switches automatically without opt-in to anyone else',{
   settings:{...originalState,modelOrder:ranked(['classic',classic],['ovh',mistral],['ovh',deepseek],['modelscope',ms]),modelscopeKey:'dummy-fixture-only'},
   reply:c=>c.model===mistral?mock404:null,
  },async({by,click,primary,check,calls,dialogs,outcome,snapshot,shot})=>{
   assert.equal(await primary().getAttribute('id'),'btnAiResumeRun');
   await primary().click(); await check('ovh'); await shot('partial-desktop-approved'); await click('btnAiConfirmProviders');
   await outcome('תורגמו 5 שורות');
   assert.deepEqual(calls.map(c=>c.model),[mistral,deepseek]);
   assert(calls.every(c=>c.rows.length===5)); assert.deepEqual(dialogs,[]);
   assert.equal((await snapshot()).cues[0].text,existing);
  });
  await scenario('approved cross-provider fallback on provider quota; no completed rows even as context',{
   n:24, mobile:true, settings:{...originalState,modelOrder:ranked(['classic',classic],['gemini',gem],['ovh',mistral],['ovh',deepseek],['modelscope',ms]),modelscopeKey:'fixture-key-only'}, gemini:true,
   reply:(c,calls)=>c.model===gem&&calls.filter(x=>x.model===gem).length>1?mock429:c.model===mistral?mock429:null,
  },async({page,by,click,open,primary,check,calls,dialogs,outcome,snapshot,shot})=>{
   await shot('partial-mobile-normal');
   await by('aiAdvanced').locator(':scope > summary').click();
   await by('aiInstructionsSection').locator(':scope > summary').click();
   await by('aiBatchSize').selectOption('20');
   await by('aiAdvanced').locator(':scope > summary').click();
   await primary().click();
   for(const provider of ['gemini','ovh','modelscope'])await check(provider);
   const before=await page.evaluate(pref=>JSON.parse(localStorage.getItem(pref)),pref);
   await click('btnAiConfirmProviders'); await outcome('תורגמו 23 שורות');
   assert.deepEqual(calls.map(c=>[c.model,c.rows.length]),[[gem,20],[gem,3],[mistral,3],[ms,3]]);
   assert.deepEqual(dialogs,[]);
   const completedIds=new Set(calls[0].rows.map(x=>x.en));
   assert(calls.slice(1).every(c=>c.rows.every(x=>!completedIds.has(x.en))));
   // Pending neighbours may be contextual; completed rows may not be.
   for(const c of calls.slice(1)){
    const body=JSON.stringify(c.payload);
    assert(!body.includes(existing)); assert(!body.includes(H));
    for(const id of completedIds) assert(!body.includes(id));
   }
   assert.equal((await snapshot()).cues.filter(c=>c.text===H).length,23);
   assert.deepEqual(await page.evaluate(pref=>JSON.parse(localStorage.getItem(pref)),pref),before);
   await page.reload();
   await page.waitForFunction(()=>document.querySelector('#cueCountBadge').textContent==='24');
   await open(); await primary().click();
   assert.match(await by('aiBatchNotice').innerText(),/אין שורות מתאימות/);
   assert.equal(calls.length,4);
  });
  await scenario('runtime expired key and unapproved later provider',{
   settings:{...originalState,modelOrder:ranked(['gemini',gem],['ovh',mistral],['modelscope',ms]),modelscopeKey:'dummy-fixture-only'},gemini:true,
   reply:c=>c.model===gem?mock401:null,
  },async({by,primary,check,click,calls,dialogs,outcome})=>{
   await primary().click();await check('gemini');await click('btnAiConfirmProviders');
   await outcome('HTTP 401');
   assert.deepEqual(calls.map(c=>c.model),[gem]);
   assert.match(await by('aiProgressLog').innerText(),/לא נשאר מסלול מאושר/);
   assert.equal(await by('aiFallbackDetails').evaluate(e=>e.open),false);
   assert.equal(await by('aiStopActions').evaluate(e=>e.open),false);
   await primary().click();
   assert.equal(await by('aiConsentOptions').locator('input:checked').count(),0);
   await check('ovh');await click('btnAiConfirmProviders');
   await outcome('תורגמו 5 שורות');
   assert.deepEqual(calls.map(c=>c.model),[gem,mistral]); assert.deepEqual(dialogs,[]);
  });
  for(const mobile of [false,true]) await scenario('498 missing, screenshot-shaped chooser opens directly on named models',{mobile,n:498,partial:false,gemini:true,settings:{...originalState,modelscopeKey:'fixture-key-only',pollinationsKey:'sk_fixture_quest_only',openrouterKey:'sk-or-v1-fixture_not_a_real_key',modelOrder:ranked(['classic',classic],['gemini',gem],['pollinations',AI_MODELS.pollinations[0]],['ovh',mistral],['modelscope',ms],['openrouter',AI_MODELS.openrouter[0]],['ovh',deepseek])}},async({by,primary,check,calls,shot})=>{
   await primary().click();
   assert.match(await by('aiConsentCount').innerText(),/498/);
   assert.match(await by('aiConsentUnavailable').locator('li').first().innerText(),/openai-fast[\s\S]*HTTP 400/);
   assert.equal(await by('aiConsentOptions').locator('input:checked').count(),0);
   assert.equal(await by('btnAiConfirmProviders').isDisabled(),true);
   await shot(mobile?'1.8.46-mobile-open':'1.8.46-desktop-open');
   await check('ovh'); await check('gemini');
   assert.match(await by('aiConsentNext').innerText(),/gemini-3.5-flash-lite[\s\S]*#2/);
   await by('aiWorkspaceBody').evaluate(e=>e.scrollTop=0);
   await shot(mobile?'1.8.46-mobile-ready':'1.8.46-desktop-ready');
   assert.deepEqual(calls,[]);
  });
  const both = { ...originalState, orderVersion: 1, modelOrder:ranked(['classic',classic],['modelscope',ms],['gemini',gem],['ovh',mistral],['ovh',deepseek]), modelscopeKey:'fixture-key-only' };
  await scenario('454 pending; saved order defaults, keeps the skipped rank and matches every caption POST',{
   n:455,settings:both,gemini:true,
  },async({page,by,primary,check,click,calls,shot,outcome})=>{
   const read=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),pref);
   const before=await read();
   assert.deepEqual(before.modelOrder,both.modelOrder);
   await primary().click();
   assert.match(await by('aiConsentCount').innerText(),/454/);
   assert.match(await by('aiConsentSaved').innerText(),/Pollinations Classic/);
   assert.match(await by('aiConsentBlocked').innerText(),/#1.*HTTP 400/);
   assert.equal(await by('aiConsentOrder').isVisible(),true);
   assert.equal(await by('aiConsentModels').isVisible(),true);
   assert.match(await by('aiConsentUnavailable').locator('li').nth(1).innerText(), /ModelScope/);
   assert.equal(await by('aiConsentOptions').locator('input:checked').count(),0);
   await check('gemini');
   assert.match(await by('aiConsentNext').innerText(),/gemini-3.5-flash-lite[\s\S]*#3/);
   assert.match(await by('aiConsentBlocked').innerText(),/#2.*ModelScope.*לא סומן/);
   await check('modelscope');await check('ovh');
   assert.match(await by('aiConsentNext').innerText(),/ModelScope[\s\S]*#2/);
   await shot('1.8.46-desktop-saved');
   assert.equal(await by('aiConsentOrder').locator('input[value=saved]').isChecked(),true);
   const rows=by('aiConsentUnavailable').locator('li');
   assert.match(await rows.nth(0).innerText(),/Pollinations Classic/);
   assert.match(await rows.nth(1).innerText(),/ModelScope/);
   await by('aiConsentOrder').locator('input[value=hebrew]').check();
   assert.match(await by('aiConsentNext').innerText(),/gemini-3.5-flash-lite[\s\S]*#3/);
   assert.match(await by('aiConsentOrderNote').innerText(),/אין דירוג איכות מאומת/);
   await by('aiConsentOrder').locator('input[value=saved]').check();
   assert.match(await by('aiConsentNext').innerText(),/ModelScope[\s\S]*#2/);
   assert.deepEqual(calls,[]);
   await click('btnAiConfirmProviders');await outcome('תורגמו 454 שורות');
   assert(calls.length>=1&&calls.every(c=>c.model===ms));
   assert.match(await by('aiFallbackList').textContent(),/ModelScope.*בקשת תרגום.*#2/);
   assert.match(await by('aiFallbackList').textContent(),/לא נוסה.*Classic.*#1.*HTTP 400/);
   assert.deepEqual(await read(),before);
  });
  await scenario('mobile at 390 and 320 px, explicit trial order works this run only',{
   n:5,mobile:true,settings:both,gemini:true,
  },async({page,by,primary,check,click,calls,shot,outcome})=>{
   await primary().click(); await check('gemini');await check('modelscope');await check('ovh');
   assert.match(await by('aiConsentNext').innerText(),/ModelScope[\s\S]*#2/);
   await by('aiWorkspaceBody').evaluate(e=>e.scrollTop=0);
   await shot('1.8.46-mobile-saved');
   for (const width of [390,320]) {
    await page.setViewportSize({width,height:720});
    assert(await by('btnAiConfirmProviders').evaluate(e=>{const r=e.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth;}));
    assert(await by('aiRunConsentIntro').evaluate(e=>{const r=e.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight;}));
    assert(await by('aiWorkspaceBody').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
   }
   await page.setViewportSize({width:390,height:844});
   await by('aiConsentOrder').locator('input[value=hebrew]').check();
   assert.match(await by('aiConsentNext').innerText(),/gemini-3.5-flash-lite[\s\S]*#3/);
   await click('btnAiCancelConsent'); await primary().click();
   assert.equal(await by('aiConsentOptions').locator('input:checked').count(),0);
   assert.equal(await by('aiConsentOrder').locator('input[value=saved]').isChecked(),true);
   await by('aiConsentOrder').locator('input[value=hebrew]').check();
   await check('gemini'); await check('modelscope');
   await click('btnAiConfirmProviders');await outcome('תורגמו 4 שורות');
   assert.deepEqual(calls.map(c=>c.model),[gem]);
  });
  await scenario('stale and paid model IDs preserve visible rank but cannot run, editor changes real order',{
   settings:{...both,modelOrder:ranked(['gemini','gemini-older-unsupported'],['openrouter','example/paid-model'],['ovh',mistral],['gemini',gem])},gemini:true,
  },async({page,by,primary,check,click,calls,outcome})=>{
   await primary().click(); await check('ovh'); await check('gemini');
   assert.match(await by('aiConsentNext').innerText(),/OVHcloud[\s\S]*#3/);
   assert.match(await by('aiConsentSaved').innerText(),/gemini-older-unsupported/);
   assert.match(await by('aiConsentBlocked').innerText(),/#1.*המזהה השמור אינו נתמך/);
   assert.match(await by('aiConsentBlocked').innerText(),/#2.*example\/paid-model/);
   assert.equal(await by('aiConsentOptions').locator('input[value=openrouter]').count(),0);
   await click('btnAiConsentEditOrder');
   assert.equal(await by('aiOrderTitle').evaluate(e=>document.activeElement===e),true);
   await by('aiOrderList').locator('li').last().locator('[data-order-action=top]').click();
   assert.deepEqual(calls,[]);
   await page.reload(); await page.waitForFunction(()=>document.querySelector('#cueCountBadge').textContent==='6');
   await click('btnOpenAiModal'); await primary().click();
   await check('ovh'); await check('gemini');
   assert.match(await by('aiConsentSaved').innerText(),/gemini-3.5-flash-lite/);
   assert.match(await by('aiConsentNext').innerText(),/gemini-3.5-flash-lite[\s\S]*#1/);
   await click('btnAiConfirmProviders'); await outcome('תורגמו 5 שורות');
   assert.deepEqual(calls.map(c=>c.model),[gem]);
  });
  await scenario('top approved catalog route fails at preflight, real first POST is next approved route',{
   settings:{...both,modelOrder:ranked(['ovh','retired-catalog-model'],['gemini',gem],['modelscope',ms])},gemini:true,
  },async({by,primary,check,click,calls,outcome})=>{
   await primary().click(); await check('ovh'); await check('gemini');
   assert.match(await by('aiConsentNext').innerText(),/retired-catalog-model[\s\S]*#1/);
   await click('btnAiConfirmProviders'); await outcome('תורגמו 5 שורות');
   assert.deepEqual(calls.map(c=>c.model),[gem]);
   assert.match(await by('aiFallbackList').textContent(),/retired-catalog-model.*בדיקת גישה.*לא נשלחו/);
   assert.match(await by('aiFallbackList').textContent(),/Google Gemini.*בקשת תרגום.*#2/);
  });
  await scenario('fallback disabled keeps exactly the primary despite a higher trial suggestion',{
   n:3,settings:{...both,modelOrder:ranked(['modelscope',ms],['gemini',gem]),autoFallback:false},gemini:true,
  },async({by,primary,check,click,calls,outcome})=>{
   await primary().click();
   assert.equal(await by('aiConsentOrder').isVisible(),false);
   assert.deepEqual(await by('aiConsentOptions').locator('input').evaluateAll(e=>e.map(x=>x.value)),['modelscope']);
   await check('modelscope');await click('btnAiConfirmProviders');await outcome('תורגמו 2 שורות');
   assert.deepEqual(calls.map(c=>c.model),[ms]);
  });
  await scenario('malformed split stays on preferred model for nested groups, then fallback sees only unfinished source',{
   n:5,settings:{...both,modelOrder:ranked(['gemini',gem],['modelscope',ms])},gemini:true,
   reply:c=>c.model===gem&&c.rows.length>1?{json:{candidates:[{content:{parts:[{text:'[invalid output]'}]},finishReason:'STOP'}]}}:c.model===gem&&c.rows[0].en.includes('synthetic-4')?mock429:null,
  },async({by,primary,check,click,calls,outcome,snapshot})=>{
   await primary().click();await check('gemini');await check('modelscope');
   await click('btnAiConfirmProviders');await outcome('תורגמו 4 שורות');
   assert.deepEqual(calls.map(c=>[c.model,c.rows.length]),[[gem,4],[gem,2],[gem,1],[gem,1],[gem,2],[gem,1],[gem,1],[ms,1]]);
   assert.equal(calls.at(-1).rows[0].i,3);
   const backupBody=JSON.stringify(calls.at(-1).payload);
   for(const t of [existing,H,'synthetic-1','synthetic-2','synthetic-3']) assert(!backupBody.includes(t),`${t} leaked to backup`);
   assert.deepEqual((await snapshot()).cues.map(c=>c.text),[existing,H,H,H,H]);
  });
  await scenario('safe restart separate archive with cancel and no duplicate prompts for ranked path',{
   settings:{provider:'ovh',modelOrder:ranked(['ovh',mistral])},acceptDialogs:true,cancelFirst:true,
  },async({by,click,snapshot,archives,outcome,calls,dialogs})=>{
   const before=await snapshot();
   await by('aiAdvanced').locator('summary').first().click();
   await click('btnAiRestartCopy');
   await by('aiBatchNotice').getByText(/לא בוצע שינוי/).waitFor();
   assert.deepEqual(calls,[]); assert.deepEqual((await snapshot()).cues,before.cues); assert.deepEqual(await archives(),[]);
   await click('btnAiRestartCopy'); await outcome('תורגמו 5 שורות');
   const after=await snapshot();
   assert.notEqual(after.projectId,before.projectId);
   assert.deepEqual((await archives())[0].snapshot.cues,before.cues);
   assert.deepEqual(calls.map(c=>c.model),[mistral]);
   assert(dialogs[0].includes('בעותק נפרד'));
  });
 }
}finally {await browser.close();server.close();}
