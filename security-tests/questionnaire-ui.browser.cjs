const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {generateKeyPairSync,privateDecrypt,createDecipheriv,constants,createHash,randomUUID}=require('node:crypto');
const puppeteer=require(process.env.AEGIS_PUPPETEER_MODULE||'puppeteer');
const root=process.env.AEGIS_GUARD_BASELINE||path.resolve(__dirname,'..'),before=Boolean(process.env.AEGIS_GUARD_BASELINE),output=process.env.AEGIS_QUESTIONNAIRE_SCREENSHOTS;
const {canonical}=require('../questionnaire/secure-engine');
const hash=v=>createHash('sha256').update(canonical(v)).digest('hex');
const questions=Array.from({length:3},(_,i)=>({id:'q'+(i+1),position:i+1,prompt:['Τι συνέβη στο σημείο;','Περιέγραψε τις ενέργειες που έγιναν.','Υπάρχουν επιπλέον παρατηρήσεις;'][i],type:i===0?'SHORT_TEXT':'LONG_TEXT',required:i<2,maxLength:i===0?120:5000,help:i===1?'Κατάγραψε μόνο τα απαραίτητα πραγματικά στοιχεία.':''}));
const snapshot={id:'11111111-1111-4111-8111-111111111111',digest:'synthetic-snapshot-digest',questions};
const pair=generateKeyPairSync('rsa',{modulusLength:3072}),identity={companyId:1,guardId:1,siteId:2,sessionId:3};
const keyInfo={version:1,algorithm:'RSA-OAEP-256+A256GCM',keyId:'synthetic-only',scope:'synthetic-tenant',publicKey:pair.publicKey.export({format:'jwk'}),identity};
function open(envelope){const dek=privateDecrypt({key:pair.privateKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from(envelope.wrappedKey,'base64'));const d=createDecipheriv('aes-256-gcm',dek,Buffer.from(envelope.iv,'base64'));d.setAAD(Buffer.from(canonical(envelope.aad)));d.setAuthTag(Buffer.from(envelope.tag,'base64'));return JSON.parse(Buffer.concat([d.update(Buffer.from(envelope.ciphertext,'base64')),d.final()]).toString());}
async function harness(){
 let offline=false,failSubmission=true,draft=null,receipt=null;const requests=[],external=[],errors=[];
 const index=fs.readFileSync(path.join(root,'index.html'),'utf8'),styles=index.match(/<style>[\s\S]*?<\/style>/)[0];
 const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://synthetic');
  if(url.pathname.startsWith('/api/')){
   assert.equal(req.headers.authorization,'Bearer SYNTHETIC-ONLY');requests.push({path:url.pathname,method:req.method});res.setHeader('Content-Type','application/json');
   if(offline){res.statusCode=503;return res.end(JSON.stringify({status:'error',code:'SYNTHETIC_OFFLINE'}));}
   let data={status:'ok'};
   if(url.pathname.endsWith('questionnaire-pending'))data.incidents=[];
   else if(url.pathname.endsWith('questionnaire-storage-key'))data={status:'ok',...keyInfo};
   else if(url.pathname.endsWith('/questionnaire'))data={status:'ok',state:'READY',protocolVersion:2,snapshot};
   else if(url.pathname.endsWith('/questionnaire-draft')&&req.method==='PUT'){
    let body='';for await(const chunk of req)body+=chunk;const packet=JSON.parse(body);draft=open(packet.envelope);
    receipt={status:'ok',protocolVersion:2,incidentId:9001,originalSessionId:3,draftId:packet.draftId,revision:packet.revision,snapshotId:snapshot.id,verifiedEnvelopeDigest:hash(packet.envelope),payloadDigest:hash(draft),state:'CHECKPOINTED'};data=receipt;
   }else if(url.pathname.endsWith('/questionnaire-draft'))data={status:'ok',draft,receipt};
   else if(url.pathname.endsWith('/questionnaire-submission')){
    let body='';for await(const chunk of req)body+=chunk;const payload=JSON.parse(body);assert.deepEqual(payload.omittedOptionalQuestionIds,['q3']);
    if(failSubmission){failSubmission=false;res.statusCode=503;data={status:'error',code:'SYNTHETIC_RETRY'};}
    else{const {clientSubmissionId,...final}=payload;assert.ok(clientSubmissionId);data={status:'ok',protocolVersion:2,responsesSaved:true,submissionId:randomUUID(),incidentId:9001,snapshotId:snapshot.id,snapshotDigest:snapshot.digest,questionCount:3,answeredCount:2,omittedOptionalQuestionIds:['q3'],payloadDigest:hash(final)};}
   }else{res.statusCode=404;data={status:'error',code:'SYNTHETIC_NOT_FOUND'};}
   return res.end(JSON.stringify(data));
  }
  if(url.pathname==='/harness'){
   res.setHeader('Content-Type','text/html');return res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${styles}${index.includes('questionnaire/guard-ui.css')?'<link rel="stylesheet" href="/questionnaire/guard-ui.css?v=SYNTHETIC-UI-REHEARSAL">':''}<main class="app"><section id="incident-assistant" class="hidden"></section></main><script src="/questionnaire/secure-engine.js"></script><script>window.showVisual=()=>{window.calls={update:0,submit:0,retry:0};window.AegisQuestionnaireEngine.Controller=class{constructor(o){window.renderView=o.onChange;}update(f,id,value){f.answers[id]=value;window.calls.update++;return Promise.resolve();}submit(){window.calls.submit++;return Promise.resolve();}initialize(){window.calls.retry++;return Promise.resolve();}}};window.setupReal=()=>{window.real=createSecureQuestionnaireUI({baseUrl:'/api',getHeaders:()=>({Authorization:'Bearer SYNTHETIC-ONLY'}),onComplete:()=>{window.completed=true}});window.real.setSession({guard:{id:1,site_id:2},session:{id:3}});};</script><script src="/questionnaire/guard-ui.js"></script>`);
  }
  const file=path.join(root,url.pathname);
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.statusCode=404;return res.end();}
  res.setHeader('Content-Type',file.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8');res.end(fs.readFileSync(file));
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
 const browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||await puppeteer.executablePath(),args:['--no-sandbox','--disable-dev-shm-usage']});
 const page=await browser.newPage();await page.setRequestInterception(true);page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.url().startsWith(origin)||/^(data:|about:)/.test(r.url()))r.continue();else{external.push(r.url());r.abort();}});
 return{page,origin,requests,external,errors,setOffline:v=>offline=v,close:async()=>{await browser.close();await new Promise(r=>server.close(r));}};
}
test('Guard questionnaire actual Chromium: default/custom cards, mobile layout, counters and state presentation',{timeout:90000},async()=>{
 const h=await harness();try{
  const {page,origin}=h;await page.goto(origin+'/harness');await page.evaluate(()=>{window.showVisual();window.ui=createSecureQuestionnaireUI({baseUrl:'/api',getHeaders:()=>({})});});
  const flow={key:'synthetic-flow',incidentId:9001,visible:true,state:'EDITING',snapshot,answers:{q1:'Συνθετικό συμβάν',q2:'Πρώτη γραμμή\nΔεύτερη γραμμή 😀'}};
  await page.evaluate(f=>{window.visualFlow=f;window.renderView({flows:[f]});},flow);
  if(output)fs.mkdirSync(output,{recursive:true});
  for(const width of [320,360,390,430]){
   await page.setViewport({width,height:900});if(output)await page.screenshot({path:path.join(output,`${before?'before':'after'}-guard-default-${width}.png`),fullPage:true});
   if(!before){const geometry=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth>innerWidth,count:document.querySelectorAll('.secure-questionnaire-question').length,controls:[...document.querySelectorAll('.secure-questionnaire-answer,.secure-questionnaire-actions button:not([hidden])')].every(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.height>=44;})}));assert.deepEqual(geometry,{overflow:false,count:3,controls:true});}
  }
  if(before)return;
  assert.equal(await page.$eval('[data-count="q2"]',e=>e.textContent),`${[...flow.answers.q2].length} / 5000`);
  await page.evaluate(()=>{window.visualFlow.answers.q1='Recovered 😀';window.renderView({flows:[window.visualFlow]});});
  assert.equal(await page.$eval('[data-count="q1"]',e=>e.textContent),'11 / 120');
  await page.$eval('[data-question="q1"]',e=>{e.value='😀'.repeat(140);e.dispatchEvent(new Event('input',{bubbles:true}));});assert.equal(await page.$eval('[data-count="q1"]',e=>e.textContent),'120 / 120');
  const custom=Array.from({length:12},(_,i)=>({...questions[i%3],id:'custom-'+i,position:i+1,prompt:i===0?'Custom '+ 'LONGUNBROKEN'.repeat(35):'Custom question '+(i+1),required:i%2===0}));
  // New incident = independent immutable snapshot, as the real controller requires.
  await page.evaluate(q=>{window.visualFlow={...window.visualFlow,key:'custom-flow',incidentId:9002,snapshot:{...window.visualFlow.snapshot,questions:q},answers:{}};window.renderView({flows:[window.visualFlow]});},custom);
  for(const width of [320,360,390,430]){await page.setViewport({width,height:900});assert.equal(await page.$$eval('.secure-questionnaire-question',es=>es.length),12);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);}
  if(output)await page.screenshot({path:path.join(output,'after-guard-custom-430.png'),fullPage:true});
  for(const state of ['SUBMITTING','RETRY_REQUIRED','RECOVERY_REQUIRED','DRAFT_CONFLICT','RETENTION_ONLY','RAM_ONLY']){
   await page.evaluate(state=>{window.visualFlow.state=state;window.visualFlow.submitting=state==='SUBMITTING';window.visualFlow.error=state==='RETRY_REQUIRED'?'REQUIRED_ANSWER_MISSING':null;window.renderView({flows:[window.visualFlow]});},state);
   assert.equal(await page.$eval('[data-submit]',e=>e.disabled),['SUBMITTING','DRAFT_CONFLICT','RETENTION_ONLY'].includes(state));
   if(state==='RETRY_REQUIRED'){assert.ok(await page.$eval('[data-error]',e=>!e.hidden));assert.ok(await page.$$eval('[aria-invalid="true"]',es=>es.length>0));}
  }
  await page.evaluate(()=>{window.visualFlow.snapshot=null;window.visualFlow.state='RECOVERY_REQUIRED';window.visualFlow.key='loading-flow';window.renderView({flows:[window.visualFlow]});});await page.click('[data-retry]');assert.equal(await page.evaluate(()=>window.calls.retry),1);
  await page.evaluate(()=>window.renderView({state:'CLEARED',flows:[]}));assert.equal(await page.$eval('#secure-incident-assistant',e=>e.textContent),'');
  assert.deepEqual(h.external,[]);assert.deepEqual(h.errors,[]);
 }finally{await h.close();}
});
test('Guard actual engine and WebCrypto: submission validation/retry, encrypted offline custody and authenticated recovery',{skip:before,timeout:90000},async()=>{
 const h=await harness();try{
  const {page,origin}=h;await page.goto(origin+'/harness');await page.evaluate(()=>{window.setupReal();window.real.queue({id:9001},{dueAt:Date.now()});});await page.waitForSelector('[data-question="q1"]');await page.waitForFunction(()=>[...window.real.flows.values()][0]?.state==='EDITING');
  await page.click('[data-submit]');await page.waitForFunction(()=>document.querySelector('[data-error]')?.textContent.includes('υποχρεωτικές'));
  await page.type('[data-question="q1"]','SYNTHETIC-RECOVERY-ONLY');await page.type('[data-question="q2"]','Line one\nLine two 😀');
  await page.waitForFunction(()=>document.querySelector('[data-status]')?.textContent.includes('server'));
  const stored=await page.evaluate(async()=>JSON.stringify(await window.real.store.list()));assert.ok(!stored.includes('SYNTHETIC-RECOVERY-ONLY'));assert.ok(stored.includes('ciphertext'));
  h.setOffline(true);await page.type('[data-question="q2"]',' offline');await page.waitForFunction(()=>document.querySelector('[data-status]')?.textContent.includes('συσκευή'));
  h.setOffline(false);await page.reload();await page.evaluate(()=>window.setupReal());
  await page.waitForFunction(()=>document.querySelector('[data-question="q1"]')?.value==='SYNTHETIC-RECOVERY-ONLY');
  assert.equal(await page.$eval('[data-count="q1"]',e=>e.textContent),'23 / 120');
  await page.click('[data-submit]');await page.waitForFunction(()=>document.querySelector('[data-submit]')?.textContent.includes('Επανάληψη υποβολής'));
  assert.ok(await page.$eval('[data-question="q1"]',e=>e.disabled||e.closest('fieldset').disabled));
  await page.click('[data-submit]');await page.waitForFunction(()=>window.completed===true);
  assert.equal(await page.$$eval('[data-question]',es=>es.length),0);
  await page.evaluate(()=>window.real.setSession(null));assert.equal(await page.$eval('#secure-incident-assistant',e=>e.textContent),'');
  assert.ok(h.requests.some(r=>r.path.endsWith('/questionnaire-submission')));assert.ok(h.requests.every(r=>/questionnaire/.test(r.path)));assert.deepEqual(h.external,[]);assert.deepEqual(h.errors,[]);
 }catch(error){console.log('SYNTHETIC_GUARD_DIAGNOSTIC '+JSON.stringify(await h.page.evaluate(()=>({flows:[...window.real.flows.values()].map(f=>({state:f.state,error:f.error,visible:f.visible,submitting:f.submitting})),panel:document.querySelector('#secure-incident-assistant')?.innerText}))));throw error;}finally{await h.close();}
});
test('PWA deploy styles use versioned assets and the unchanged network-only service worker',{skip:before,timeout:45000},async()=>{
 const h=await harness();try{
  await h.page.goto(h.origin+'/harness');const result=await h.page.evaluate(async()=>{await navigator.serviceWorker.register('/service-worker.js');await navigator.serviceWorker.ready;return {css:[...document.querySelectorAll('link[rel="stylesheet"]')].some(l=>l.href.includes('guard-ui.css?v=SYNTHETIC-UI-REHEARSAL')),cacheNames:await caches.keys()};});assert.equal(result.css,true);assert.deepEqual(result.cacheNames,[]);
  await h.page.reload();await h.page.waitForFunction(()=>navigator.serviceWorker.controller!==null);
  const css=await h.page.evaluate(async()=>({text:await (await fetch('/questionnaire/guard-ui.css?v=SYNTHETIC-UI-REHEARSAL')).text(),caches:await caches.keys()}));assert.ok(css.text.includes('.secure-questionnaire-answer'));assert.deepEqual(css.caches,[]);assert.deepEqual(h.external,[]);
 }finally{await h.close();}
});
