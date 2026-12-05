const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const puppeteer=require(process.env.AEGIS_PUPPETEER_MODULE||'puppeteer');
const root=path.resolve(__dirname,'..'),output=process.env.AEGIS_HEADER_SCREENSHOTS;
const baseline=execFileSync('git',['show','07ee48b366636de578fc29222630c853ad733106:index.html'],{cwd:root,encoding:'utf8'});
test('header edit preserves every application script and all markup outside the header',()=>{
 const next=fs.readFileSync(path.join(root,'index.html'),'utf8');
 const scripts=s=>s.match(/<script\b[^>]*>[\s\S]*?<\/script>/g);
 const outside=s=>s.replace(/<style>[\s\S]*?<\/style>/,'').replace(/<header class="app-header"[\s\S]*?<\/header>/,'');
 assert.deepEqual(scripts(next),scripts(baseline));assert.equal(outside(next),outside(baseline));
 for(const id of ['guardInfo','guardName','guardSite','gpsStatus','guardLogoutBtn','systemStatus','headerClock'])assert.equal((next.match(new RegExp('id="'+id+'"','g'))||[]).length,1);
});
test('actual application Chromium: header responsive layout, long identities, status, GPS, session and logout',{timeout:90000},async()=>{
 let before=false,healthy=true;const external=[],calls=[],errors=[];
 const server=http.createServer((req,res)=>{const u=new URL(req.url,'http://synthetic');if(u.pathname==='/config.js'){res.setHeader('Content-Type','text/javascript');return res.end('window.AEGIS_CONFIG={backendBase:location.origin+"/api"}');}if(u.pathname.startsWith('/api/')){calls.push({url:u.pathname.slice(4),method:req.method});res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({status:healthy?'ok':'error',incidents:[]}));}let f=path.join(root,u.pathname==='/'?'index.html':decodeURIComponent(u.pathname));if(!f.startsWith(root+path.sep)||!fs.existsSync(f)||!fs.statSync(f).isFile()){res.statusCode=404;return res.end();}res.setHeader('Content-Type',f.endsWith('.html')?'text/html':f.endsWith('.css')?'text/css':f.endsWith('.js')?'text/javascript':f.endsWith('.png')?'image/png':'application/octet-stream');res.end(before&&f.endsWith('/index.html')?baseline:fs.readFileSync(f));});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
 const browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||await puppeteer.executablePath(),args:['--no-sandbox','--disable-dev-shm-usage']});
 try{
 const page=await browser.newPage();page.on('pageerror',e=>errors.push(e.message));await page.setRequestInterception(true);
 page.on('request',r=>{if(r.url().startsWith(origin)||r.url().startsWith('data:'))return r.continue();if(r.url().startsWith('http://localhost:5000/')){calls.push({url:new URL(r.url()).pathname,method:r.method()});return r.respond({status:200,headers:{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET,POST,OPTIONS'},contentType:'application/json',body:JSON.stringify({status:healthy?'ok':'error',incidents:[]})});}external.push(r.url());r.abort();});
 await page.evaluateOnNewDocument(()=>{localStorage.setItem('aegis_guard_session',JSON.stringify({guard:{id:9001,full_name:'Demo Guard',site_id:9002,site_code:'DEMO-001',site_location:'Athens · Synthetic site'},session:{id:9003},guard_session_token:'SYNTHETIC-ONLY'}));Object.defineProperty(navigator,'geolocation',{value:{watchPosition:()=>1,getCurrentPosition:()=>{},clearWatch:()=>{}}});});
 if(output)fs.mkdirSync(output,{recursive:true});
 for(const prior of [true,false]){
 before=prior;await page.goto(origin+'/index.html');await page.waitForSelector('#mainApp:not(.hidden)');await page.waitForFunction(()=>document.querySelector('#systemStatus').classList.contains('online'));await page.evaluate(()=>setGuardGpsStatus('Live · 26m'));
 for(const width of (prior?[390,1440]:[320,360,390,430,768,900,1440])){
 await page.setViewport({width,height:960});
 if(output&&[390,1440].includes(width))await page.screenshot({path:path.join(output,`${prior?'before':'after'}-${width}.png`),fullPage:true});
 if(prior)continue;
 const geometry=await page.evaluate(()=>{const h=document.querySelector('.app-header'),els=[...h.querySelectorAll('.header-left,.header-right,#guardName,#guardSite,#gpsStatus,#guardLogoutBtn')],rs=els.map(e=>{let r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom}});return {width:innerWidth,boxes:rs,overflows:[...h.querySelectorAll('*')].filter(e=>e.scrollWidth>e.clientWidth+1&&getComputedStyle(e).display!=='inline').map(e=>e.className),logoutHeight:document.querySelector('#guardLogoutBtn').getBoundingClientRect().height,brandLines:document.querySelector('.header-text strong').getBoundingClientRect().height/parseFloat(getComputedStyle(document.querySelector('.header-text strong')).lineHeight)};});
 assert.ok(geometry.boxes.every(r=>r.left>=0&&r.right<=width),JSON.stringify(geometry));assert.deepEqual(geometry.overflows,[]);assert.ok(geometry.logoutHeight>=44);assert.ok(geometry.brandLines<1.1);
 for(let i=0;i<geometry.boxes.length;i++)for(let j=i+1;j<geometry.boxes.length;j++){let a=geometry.boxes[i],b=geometry.boxes[j];assert.ok(!(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1),'header overlap');}
 }
 }
 await page.evaluate(()=>{const d=JSON.parse(localStorage.getItem('aegis_guard_session'));d.guard.full_name='ΣυνθετικόΜεγάλοΌνομαΧωρίςΚενά'.repeat(6);d.guard.site_location='Πολύ μεγάλη συνθετική τοποθεσία '.repeat(15);showMainApp(d);});
 for(const width of [320,360,390,430,900,1440]){await page.setViewport({width,height:960});assert.equal(await page.evaluate(()=>{const h=document.querySelector('.app-header');return [...h.querySelectorAll('*')].some(e=>e.getBoundingClientRect().right>innerWidth+1||e.scrollWidth>e.clientWidth+1&&getComputedStyle(e).display!=='inline')}),false);if(output&&[320,1440].includes(width))await page.screenshot({path:path.join(output,`after-long-${width}.png`),fullPage:true});}
 healthy=false;await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await page.waitForFunction(()=>document.querySelector('#systemStatus').classList.contains('offline'));
 healthy=true;await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await page.waitForFunction(()=>document.querySelector('#systemStatus').classList.contains('online'));
 await page.evaluate(()=>setGuardGpsStatus('Send failed'));assert.equal(await page.$eval('#gpsStatus',e=>e.textContent),'Send failed');
 await page.focus('#guardLogoutBtn');assert.equal(await page.$eval('#guardLogoutBtn',e=>e===document.activeElement),true);
 await page.keyboard.press('Enter');await page.waitForSelector('#loginScreen:not(.hidden)');assert.equal(await page.evaluate(()=>localStorage.getItem('aegis_guard_session')),null);
 assert.ok(calls.some(x=>x.url==='/guard/logout'));assert.ok(!calls.some(x=>/panic|alert|sms|voice|openai|push\/send/.test(x.url)));assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 }finally{await browser.close();await new Promise(r=>server.close(r));}
});
