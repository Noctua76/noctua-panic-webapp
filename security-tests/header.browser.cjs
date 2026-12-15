const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const puppeteer=require(process.env.AEGIS_PUPPETEER_MODULE||'puppeteer');
const root=path.resolve(__dirname,'..'),output=process.env.AEGIS_HEADER_SCREENSHOTS;
const baseline=execFileSync('git',['show','07ee48b366636de578fc29222630c853ad733106:index.html'],{cwd:root,encoding:'utf8'});
const approved=execFileSync('git',['show','4fbf45f45943dc9feac866d2701a8280f0df6a64:index.html'],{cwd:root,encoding:'utf8'});
const releaseBaseline=approved.replace('Security (V2)','Security (v2.1.0)').replace('src="config.js"','src="config.js?v=__BUILD_VERSION__"');
test('release references and surface colors preserve the production markup and application scripts',()=>{
 const next=fs.readFileSync(path.join(root,'index.html'),'utf8');
 const scripts=s=>s.match(/<script\b[^>]*>[\s\S]*?<\/script>/g);
 const outside=s=>s.replace(/<style>[\s\S]*?<\/style>/,'').replace(/<header class="app-header"[\s\S]*?<\/header>/,'');
 const expected=approved.replace('--card:#11141f;','--card:#11141f;\n      --guard-surface:#03040f;').replace('background:rgba(3,4,15,.74);','background:var(--guard-surface);').replace('  background:rgba(255,255,255,.04);\n  color:var(--muted);\n  font-size:12px;\n  font-weight:700;','  background:var(--guard-surface);\n  color:var(--muted);\n  font-size:12px;\n  font-weight:700;').replace('      background:\n        radial-gradient(circle at 0 0,rgba(255,255,255,.04),transparent 55%),\n        radial-gradient(circle at 100% 100%,rgba(255,75,75,.18),transparent 55%),\n        linear-gradient(145deg,#080914,#131627);','      background:var(--guard-surface);');
 const previousRelease=next.replace('Security (v2.1.0)','Security (V2)').replace('src="config.js?v=__BUILD_VERSION__"','src="config.js"');
 assert.equal(previousRelease,expected,'only the approved surface colors change apart from the release references');
 assert.deepEqual(scripts(previousRelease),scripts(baseline));assert.equal(outside(previousRelease),outside(baseline));
 assert.match(next,/Security \(v2\.1\.0\)/);
 assert.match(next,/src="config\.js\?v=__BUILD_VERSION__"/);
 for(const id of ['guardInfo','guardName','guardSite','gpsStatus','guardLogoutBtn','systemStatus','headerClock'])assert.equal((next.match(new RegExp('id="'+id+'"','g'))||[]).length,1);
});
test('actual application Chromium: uniform opaque surfaces, unchanged layout, long identities and existing controls',{timeout:90000},async()=>{
 let before=false,healthy=true;const external=[],calls=[],errors=[];
 const config=fs.readFileSync(path.join(root,'config.js'),'utf8').replace('"http://localhost:5000"','location.origin+"/api"');
 const server=http.createServer((req,res)=>{const u=new URL(req.url,'http://synthetic');if(u.pathname==='/config.js'){res.setHeader('Content-Type','text/javascript');return res.end(config);}if(u.pathname==='/runtime-version.js'){res.setHeader('Content-Type','text/javascript');return res.end('window.AEGIS_RUNTIME_VERSION="deploy-123-123abcd"');}if(u.pathname.startsWith('/api/')){calls.push({url:u.pathname.slice(4),method:req.method});res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({status:healthy?'ok':'error',incidents:[]}));}let f=path.join(root,u.pathname==='/'?'index.html':decodeURIComponent(u.pathname));if(!f.startsWith(root+path.sep)||!fs.existsSync(f)||!fs.statSync(f).isFile()){res.statusCode=404;return res.end();}res.setHeader('Content-Type',f.endsWith('.html')?'text/html':f.endsWith('.css')?'text/css':f.endsWith('.js')?'text/javascript':f.endsWith('.png')?'image/png':'application/octet-stream');res.end(before&&f.endsWith('/index.html')?releaseBaseline:fs.readFileSync(f));});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
 const browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||await puppeteer.executablePath(),args:['--no-sandbox','--disable-dev-shm-usage']});
 try{
 const page=await browser.newPage();page.on('pageerror',e=>errors.push(e.message));await page.setRequestInterception(true);
 page.on('request',r=>{if(r.url().startsWith(origin)||r.url().startsWith('data:'))return r.continue();if(r.url().startsWith('http://localhost:5000/')){calls.push({url:new URL(r.url()).pathname,method:r.method()});return r.respond({status:200,headers:{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET,POST,OPTIONS'},contentType:'application/json',body:JSON.stringify({status:healthy?'ok':'error',incidents:[]})});}external.push(r.url());r.abort();});
 await page.evaluateOnNewDocument(()=>{const RealDate=Date;window.Date=class extends RealDate{constructor(...a){super(...(a.length?a:['2026-12-05T19:00:00Z']))}static now(){return new RealDate('2026-12-05T19:00:00Z').getTime()}};localStorage.setItem('aegis_guard_session',JSON.stringify({guard:{id:9001,full_name:'Demo Guard',site_id:9002,site_code:'DEMO-001',site_location:'Athens · Synthetic site'},session:{id:9003},guard_session_token:'SYNTHETIC-ONLY'}));Object.defineProperty(navigator,'geolocation',{value:{watchPosition:()=>1,getCurrentPosition:()=>{},clearWatch:()=>{}}});});
 if(output)fs.mkdirSync(output,{recursive:true});
 const previousLayout=new Map(),proof=[];
 for(const prior of [true,false]){
 before=prior;await page.goto(origin+'/index.html');await page.waitForSelector('#mainApp:not(.hidden)');await page.waitForFunction(()=>document.querySelector('#systemStatus').classList.contains('online'));await page.evaluate(()=>setGuardGpsStatus('Live · 26m'));
 for(const width of [320,360,390,430,768,900,1440]){
 await page.setViewport({width,height:960});
 if(output&&[390,1440].includes(width))await page.screenshot({path:path.join(output,`${prior?'before':'after'}-${width}.png`),fullPage:true});
 const geometryProof=await page.evaluate(()=>Object.fromEntries(['.app-header','.app-main','.action-switch','.alert-panel','.app-footer','#guardLogoutBtn','#guardName','#guardSite','#gpsStatus'].map(s=>{const r=document.querySelector(s).getBoundingClientRect();return [s,{x:r.x,y:r.y,width:r.width,height:r.height}]})));
 if(prior)previousLayout.set(width,geometryProof);else{assert.deepEqual(geometryProof,previousLayout.get(width),'layout unchanged at '+width);proof.push({width,layoutUnchanged:true});
 const colors=await page.evaluate(()=>{const selectors=['.app-header','.action-tab:not(.active)','.alert-panel'];return selectors.flatMap(s=>[...document.querySelectorAll(s)].map(e=>{const c=getComputedStyle(e);return {background:c.backgroundColor,image:c.backgroundImage}}))});
 assert.ok(colors.every(c=>c.background==='rgb(3, 4, 15)'&&c.image==='none'),'opaque uniform surfaces at '+width);
 }
 if(prior)continue;
 const layout=await page.evaluate(()=>{const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return {left:r.left,width:r.width,center:r.left+r.width/2,top:r.top,bottom:r.bottom}};return {header:rect('.app-header'),panic:rect('.alert-panel'),actions:rect('.action-switch'),hint:rect('.hint-text'),main:rect('.app-main'),guard:rect('#guardName'),site:rect('#guardSite'),gps:rect('#gpsStatus')}});
 assert.ok(Math.abs(layout.header.width-layout.panic.width)<.01,'header/Panic exact outer width');
 for(const key of ['panic','actions','hint'])assert.ok(Math.abs(layout.header.center-layout[key].center)<.01,'shared center axis '+key);
 assert.ok(layout.guard.bottom<=layout.site.top&&layout.site.bottom<=layout.gps.top,'stacked identity at every viewport');
 if(width>=900){assert.ok(layout.hint.top-layout.header.bottom<=20,'no excessive desktop header gap');proof.push({width,header:layout.header,panic:layout.panic,stacked:true,sharedCenter:true});}
 const geometry=await page.evaluate(()=>{const h=document.querySelector('.app-header'),els=[...h.querySelectorAll('.header-left,.header-right,#guardName,#guardSite,#gpsStatus,#guardLogoutBtn')],rs=els.map(e=>{let r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom}});return {width:innerWidth,boxes:rs,overflows:[...h.querySelectorAll('*')].filter(e=>e.scrollWidth>e.clientWidth+1&&getComputedStyle(e).display!=='inline').map(e=>e.className),logoutHeight:document.querySelector('#guardLogoutBtn').getBoundingClientRect().height,brandLines:document.querySelector('.header-text strong').getBoundingClientRect().height/parseFloat(getComputedStyle(document.querySelector('.header-text strong')).lineHeight)};});
 assert.ok(geometry.boxes.every(r=>r.left>=0&&r.right<=width),JSON.stringify(geometry));assert.deepEqual(geometry.overflows,[]);assert.ok(geometry.logoutHeight>=44);assert.ok(geometry.brandLines<1.1);
 for(let i=0;i<geometry.boxes.length;i++)for(let j=i+1;j<geometry.boxes.length;j++){let a=geometry.boxes[i],b=geometry.boxes[j];assert.ok(!(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1),'header overlap');}
 }
 }
 assert.match(await page.$eval('.app-footer',e=>e.textContent),/\(v2\.1\.0\)/);
 await page.evaluate(()=>InstallUI.showManualInstructions());
 assert.equal(await page.$eval('.pwa-runtime-version',e=>e.textContent.trim()),'Guard Web App v2.1.0 · build 123');
 await page.evaluate(()=>InstallUI.hide());
 // Opaque surface pixels must be independent of the page backdrop.
 const originalBackdrop=await page.evaluate(()=>({body:document.body.style.background,html:document.documentElement.style.background}));
 const surfacePixels=new Map();
 for(const backdrop of ['#ffffff','#ff00ff']){
 await page.evaluate(c=>{document.body.style.background=c;document.documentElement.style.background=c},backdrop);
 const points=await page.evaluate(()=>[...document.querySelectorAll('.app-header,.action-tab:not(.active),.alert-panel')].map(e=>{const r=e.getBoundingClientRect();return {x:Math.floor(r.left+8),y:Math.floor(r.top+r.height/2),width:1,height:1}}));
 for(const clip of points){const shot=await page.screenshot({clip});const rgba=await page.evaluate(async s=>{const bytes=Uint8Array.from(atob(s),x=>x.charCodeAt(0)),im=await createImageBitmap(new Blob([bytes],{type:'image/png'})),c=new OffscreenCanvas(1,1),ctx=c.getContext('2d');ctx.drawImage(im,0,0);return [...ctx.getImageData(0,0,1,1).data]},Buffer.from(shot).toString('base64'));assert.ok(rgba[3]===255&&rgba.slice(0,3).every((v,i)=>Math.abs(v-[3,4,15][i])<=2),'surface remains deep blue');const key=JSON.stringify(clip);if(surfacePixels.has(key))assert.deepEqual(rgba,surfacePixels.get(key),'same surface pixel under both backdrops');else surfacePixels.set(key,rgba);}
 proof.push({backdrop,opaqueSurfacePixelMatch:true,surfaces:points.length});
 }
 await page.evaluate(c=>{document.body.style.background=c.body;document.documentElement.style.background=c.html},originalBackdrop);
 await page.evaluate(()=>{const d=JSON.parse(localStorage.getItem('aegis_guard_session'));d.guard.full_name='ΣυνθετικόΜεγάλοΌνομαΧωρίςΚενά'.repeat(6);d.guard.site_location='Πολύ μεγάλη συνθετική τοποθεσία '.repeat(15);showMainApp(d);});
 for(const width of [320,360,390,430,900,1440]){await page.setViewport({width,height:960});assert.equal(await page.evaluate(()=>{const h=document.querySelector('.app-header');return [...h.querySelectorAll('*')].some(e=>e.getBoundingClientRect().right>innerWidth+1||e.scrollWidth>e.clientWidth+1&&getComputedStyle(e).display!=='inline')}),false);if(output&&[320,1440].includes(width))await page.screenshot({path:path.join(output,`after-long-${width}.png`),fullPage:true});}
 if(output)fs.writeFileSync(path.join(output,'responsive-preservation.json'),JSON.stringify(proof,null,2));
 healthy=false;await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await page.waitForFunction(()=>document.querySelector('#systemStatus').classList.contains('offline'));
 healthy=true;await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await page.waitForFunction(()=>document.querySelector('#systemStatus').classList.contains('online'));
 await page.evaluate(()=>setGuardGpsStatus('Send failed'));assert.equal(await page.$eval('#gpsStatus',e=>e.textContent),'Send failed');
 await page.focus('#guardLogoutBtn');assert.equal(await page.$eval('#guardLogoutBtn',e=>e===document.activeElement),true);
 await page.keyboard.press('Enter');await page.waitForSelector('#loginScreen:not(.hidden)');assert.equal(await page.evaluate(()=>localStorage.getItem('aegis_guard_session')),null);
 assert.ok(calls.some(x=>x.url==='/guard/logout'));assert.ok(!calls.some(x=>/panic|alert|sms|voice|openai|push\/send/.test(x.url)));assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 }finally{await browser.close();await new Promise(r=>server.close(r));}
});
