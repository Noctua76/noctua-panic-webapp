// Run the existing deployment preparation verbatim in an isolated directory; never deploy.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'aegis-ui-package-'));
try{
 for(const name of ['index.html','service-worker.js','questionnaire','reports.html','shift-video','vendor'])fs.cpSync(path.join(root,name),path.join(temp,name),{recursive:true});
 const workflow=fs.readFileSync(path.join(root,'.github/workflows/deploy-pages.yml'),'utf8');
 const source=workflow.split('      - name: Prepare deployment files\n        run: |\n')[1].split('      - name: Configure GitHub Pages')[0].split('\n').map(line=>line.startsWith('          ')?line.slice(10):line).join('\n');
 execFileSync('bash',['-eu','-c',source],{cwd:temp,env:{...process.env,GITHUB_RUN_NUMBER:'synthetic-ui',GITHUB_SHA:'a'.repeat(40)},stdio:'pipe',timeout:20000});
 const index=fs.readFileSync(path.join(temp,'_site/index.html'),'utf8');
 assert.ok(index.includes('questionnaire/guard-ui.css?v=deploy-synthetic-ui-aaaaaaa'));assert.ok(!index.includes('__BUILD_VERSION__'));
 assert.equal(fs.readFileSync(path.join(temp,'_site/questionnaire/guard-ui.css'),'utf8'),fs.readFileSync(path.join(root,'questionnaire/guard-ui.css'),'utf8'));
 assert.ok(fs.readFileSync(path.join(temp,'_site/service-worker.js'),'utf8').includes('deploy-synthetic-ui-aaaaaaa'));
 assert.ok(fs.readFileSync(path.join(temp,'_site/reports.html'),'utf8').includes('shift-video/client.js?v=deploy-synthetic-ui-aaaaaaa'));assert.ok(fs.existsSync(path.join(temp,'_site/vendor/livekit-client-2.26.3.umd.js')));
 console.log('VERSIONED_QUESTIONNAIRE_CSS_AND_DEPLOY_PACKAGE_PASS');
}finally{fs.rmSync(temp,{recursive:true,force:true});}
