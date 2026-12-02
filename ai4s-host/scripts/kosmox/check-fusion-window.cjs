'use strict';

// Exercise the packaged Windows WebView and real project service with a synthetic Work.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const {spawn,spawnSync} = require('node:child_process');
const {setTimeout:delay} = require('node:timers/promises');
const {chromium} = require(process.env.KOSMOX_PLAYWRIGHT || 'playwright-core');
const root=path.resolve(__dirname,'../..');
const exe=path.join(root,'target/kosmox-fusion-v1/debug/ai4s-workbench.exe');
const python=path.join(root,'runtime/kosmox/.venv-0.1.10/Scripts/python.exe');
const output=path.resolve(process.argv[2]||path.join(root,'target/fusion-acceptance'));
fs.mkdirSync(output,{recursive:true});
const profile=fs.mkdtempSync(path.join(output,'test-profile-'));
const env={...process.env,KOSMOX_DESKTOP_PROFILE:profile,WEBVIEW2_USER_DATA_FOLDER:path.join(profile,'webview'),
  KOSMOX_PYTHON:python,OPENCODE_TEST_HOME:path.join(profile,'agent-home'),OPENCODE_DISABLE_AUTOUPDATE:'1',
  OPENCODE_DISABLE_MODELS_FETCH:'1',DO_NOT_TRACK:'1'};
// Use the same local Python fallback as the isolated fusion launcher.
const pathKey=Object.keys(env).find(name=>name.toUpperCase()==='PATH')||'PATH';
env[pathKey]=path.dirname(python)+path.delimiter+(env[pathKey]||'');
const report={status:'failed',surface:'Tauri WebView2',syntheticProject:true,checks:[]};
let child,browser,page;
async function freePort(){
  const server=net.createServer();
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
  const value=server.address().port;
  await new Promise(ok=>server.close(ok));
  return value;
}
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
async function launch(){
  const port=await freePort();
  env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-address=127.0.0.1 --remote-debugging-port='+port+' --disable-background-networking --no-first-run';
  const fd=fs.openSync(path.join(profile,'desktop.log'),'a');
  try {child=spawn(exe,[],{env,cwd:path.dirname(exe),stdio:['ignore',fd,fd],windowsHide:false});}finally{fs.closeSync(fd);}
  const deadline=Date.now()+45000;
  while(Date.now()<deadline){
    if(child.exitCode!==null)throw Error('Desktop exited: '+child.exitCode);
    try{
      if(!browser){
        const endpoint=await fetch('http://127.0.0.1:'+port+'/json/version',{signal:AbortSignal.timeout(500)}).then(r=>r.json());
        const url=new URL(endpoint.webSocketDebuggerUrl);url.hostname='127.0.0.1';
        browser=await chromium.connectOverCDP(url.href,{timeout:3000});
      }
      for(const candidate of browser.contexts().flatMap(context=>context.pages())){
        if(await candidate.evaluate(()=>typeof window.__TAURI_INTERNALS__?.invoke==='function' && !window.__OS_WEB__)){
          if((await candidate.url()).includes('/settings'))continue;
          page=candidate;page.setDefaultTimeout(12000);return;
        }
      }
    }catch{}
    await delay(250);
  }
  throw Error('Native WebView unavailable');
}
async function main(){
  report.exeSha256=digest(fs.readFileSync(exe));await launch();
  const invoke=(cmd,args={})=>page.evaluate(([cmd,args])=>window.__TAURI_INTERNALS__.invoke(cmd,args),[cmd,args]);
  assert.equal(path.resolve(await invoke('workspace_base')),path.join(profile,'projects'));
  const project=await invoke('create_project',{name:'KosmoX optical comparison'});
  assert.ok(fs.realpathSync(project.path).toLowerCase().startsWith(fs.realpathSync(profile).toLowerCase()+path.sep));
  const research=spawnSync(python,['-I','-B','-c',
    'import json,sys,importlib.metadata;from pathlib import Path;from kosmox import core;w=core.create_work(Path(sys.argv[1]),"Optical transmission");print(json.dumps([importlib.metadata.version("kosmox-local-core"),w["work_id"]]))',project.path],
    {env,cwd:profile,encoding:'utf8',windowsHide:true});
  assert.equal(research.status,0,research.stderr);
  [report.coreVersion,report.work]=JSON.parse(research.stdout);
  assert.equal(report.coreVersion,'0.1.10');
  const name='signal.csv';
  const records=Array.from({length:1260},(_,r)=>Array.from({length:18},(_,c)=>{
    if(r<4 && c<2)return [['wavelength_nm','signal'],['580','0.49'],['585','0.88'],['590','0.58']][r][c];
    return r+':'+c;
  }).join(','));
  const csv=records.join('\r\n');
  fs.writeFileSync(path.join(project.path,name),csv,{flag:'wx'});
  const scope={projectId:project.id,workId:report.work};
  assert.ok(process.env.KOSMOX_TEST_SPECTRUM,'Set KOSMOX_TEST_SPECTRUM to the uniform_tensor fixture');
  const archive=path.join(project.path,'observed-spectrum');
  fs.mkdirSync(archive);
  for(const file of ['request.json','result.json','arrays.npz','material.npz']){
    fs.copyFileSync(path.join(process.env.KOSMOX_TEST_SPECTRUM,file),path.join(archive,file));
  }
  const step=await invoke('project_step_write',{...scope,stepId:null,change:{action:'begin',request_id:'fusion-step',title:'Measure transmission',agreement:{objective:'Compare the selected harmonic',completion_standard:'Return a finite normalized directionality.'}}});
  const input=await invoke('register_project_spectrum',{...scope,path:'observed-spectrum'});
  const intent={...scope,artifactId:input.artifact_id,revision:input.revision,harmonic:1,polarization:'all',requestId:'fusion-accepted-run',stepId:step.step_id,agreementRevision:1};
  const receipt=await invoke('run_project_spectrum',intent);
  assert.equal(receipt.status,'succeeded');
  assert.equal(receipt.agreement_ref.step_id,step.step_id);
  assert.equal(receipt.agreement_ref.revision,1);
  assert.ok(Math.abs(receipt.result.directionality+0.0396767529953359)<1e-12);
  const repeat=await invoke('run_project_spectrum',intent);
  assert.equal(repeat.run_id,receipt.run_id);
  report.run={runId:receipt.run_id,workId:report.work,agreement:receipt.agreement_ref,directionality:receipt.result.directionality};
  report.checks.push('Native Tauri and the installed research core ran +1 directionality under working agreement revision 1 and reused the same Run when retried');
  await page.goto(new URL('/',page.url()).href);
  await page.getByRole('button',{name:/continue this work|继续这项研究/i}).first().click();
  const work=page.getByTestId('work-view-workspace').filter({visible:true}).first();
  await work.waitFor();
  await page.waitForFunction(id=>[...document.querySelectorAll('[data-testid="work-view-workspace"]')].some(e=>e.offsetWidth && e.dataset.work===id),report.work);
  assert.equal(await work.getAttribute('data-work'),report.work);
  const canvas=work.getByTestId('dim0-work-canvas').filter({visible:true}).first();
  if(!await canvas.isVisible())await work.getByRole('button',{name:/^(Canvas|画布)$/i}).first().click();
  const editor=canvas.frameLocator('iframe');
  await editor.getByRole('toolbar',{name:'Board toolbar'}).waitFor();
  assert.equal(await editor.locator('title').innerText(),'KosmoX Canvas');
  const icon=await editor.locator('link[rel="icon"]').getAttribute('href');
  assert.equal(icon,'./brand/favicon.svg');
  // The same CLI transport is used by the native OpenCode publication tool.
  const producedName='sample.py', resultFile=path.join(project.path,producedName), outcome='publish-sample';
  // Ask the same local runtime to create a conversation that can be reopened later.
  const origin=new URL(await invoke('start_runtime'));
  assert.ok(['127.0.0.1','localhost'].includes(origin.hostname));
  const runtimePassword=await invoke('runtime_password');
  const create=await fetch(new URL('/api/session',origin),{method:'POST',headers:{'content-type':'application/json',
    authorization:'Basic '+Buffer.from('opencode:'+runtimePassword).toString('base64')},
    body:JSON.stringify({title:'Optical transmission review',location:{directory:project.path}})});
  assert.ok(create.ok,'Could not create the sample conversation');
  const producer=(await create.json()).data.id;assert.match(producer,/^ses/);
  const binding=spawnSync(python,['-I','-B','-c',
    'from pathlib import Path;import sys;from kosmox import service;service.dispatch(Path(sys.argv[1]),"session.bind",{"work_id":sys.argv[2],"runtime":"opencode","native_id":sys.argv[3]})',
    project.path,report.work,producer],{env,cwd:profile,encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(binding.status,0,binding.stderr);
  const publish=(sequence,value)=>{
    const source='transmission = '+value+'\n';
    fs.writeFileSync(resultFile,source);
    const frame={pageId:'page-1',objectId:outcome,sequence,path:producedName,revision:digest(Buffer.from(source)),sessionId:producer};
    const proc=spawnSync(path.join(path.dirname(exe),'osd.exe'),['canvas-publish','--project',project.id,'--work',report.work,'--state-dir',path.join(profile,'state')],{
      env,cwd:profile,input:JSON.stringify(frame),encoding:'utf8',windowsHide:true,timeout:20000});
    assert.equal(proc.status,0,proc.stderr);return JSON.parse(proc.stdout);
  };
  const first=publish(1,'0.42');
  const code=editor.locator('[data-kosmox-dim0-node]').filter({hasText:'transmission'});
  await code.filter({hasText:'0.42'}).first().waitFor({timeout:16000});
  const placement=await code.filter({hasText:'0.42'}).first().getAttribute('data-kosmox-dim0-node');
  const second=publish(2,'0.76');
  const revised=editor.locator('[data-kosmox-dim0-node="'+placement+'"]');
  await revised.filter({hasText:'0.76'}).waitFor({timeout:16000});
  assert.equal(await code.count(),1);assert.equal(first.objectId,second.objectId);
  report.checks.push('Publishing two revisions through the native output CLI updated one existing board placement without manual file import');
  const text=page.locator('textarea:visible').last();
  await text.fill('Compare this measurement with the reference.');
  await canvas.getByRole('button',{name:/place workspace file|放入工作区文件/i}).click();
  await canvas.getByRole('dialog').getByRole('button',{name,exact:true}).click();
  await canvas.getByRole('dialog').waitFor({state:'hidden'});
  const sheet=editor.locator('[data-kosmox-dim0-node]').filter({has:editor.getByRole('gridcell')}).first();
  const cell=sheet.getByRole('gridcell',{name:'B3',exact:true});
  await cell.waitFor();
  assert.equal(await cell.innerText(),'0.88');
  await cell.click({force:true});
  const collect=canvas.getByRole('button',{name:/^Collect selection|^收集选区/i}).first();
  await collect.click();await collect.click();assert.match(await collect.innerText(),/1\s*$/);
  const jump=sheet.locator('input[type=number]');await jump.fill('1233');await jump.press('Enter');
  const scroller=sheet.locator('.kx-scroll');await scroller.evaluate(el=>{el.scrollLeft=15*112;});
  await sheet.getByRole('gridcell',{name:'P1234',exact:true}).click();
  await sheet.getByRole('gridcell',{name:'Q1235',exact:true}).click({modifiers:['Shift']});
  await collect.click();
  const firstPage=await canvas.getByRole('combobox').inputValue();
  await canvas.getByRole('button',{name:/\+ page|新页/i}).click();
  await page.waitForFunction(prior=>document.querySelector('[data-testid="dim0-work-canvas"] select')?.value!==prior,firstPage);
  await canvas.getByRole('button',{name:/place workspace file|放入工作区文件/i}).click();
  await canvas.getByRole('dialog').getByRole('button',{name,exact:true}).click();
  await canvas.getByRole('dialog').waitFor({state:'hidden'});
  await editor.getByRole('gridcell',{name:'B4',exact:true}).click();
  await collect.click();
  assert.equal(await page.getByTestId('canvas-context-chip').count(),0,'Collect must not attach or send automatically');
  await canvas.getByRole('button',{name:/add selection to chat|将选区加入对话/i}).click();
  const chips=page.getByTestId('canvas-context-chip');
  await chips.nth(1).waitFor();
  for(const chip of await chips.all())await chip.locator('summary').click();
  const quoted=(await chips.allInnerTexts()).join('\n');
  assert.ok(quoted.includes(name) && quoted.includes('0.88') && quoted.includes('0.58') && quoted.includes('table-range'),quoted);
  assert.equal(await text.inputValue(),'Compare this measurement with the reference.');
  report.checks.push('Collected source data on two canvas pages, preserved both snapshots, and attached them to one existing draft');
  report.checks.push('Isolated native Windows research desktop created and entered a Work using research core 0.1.10',
    'Original Board toolbar and KosmoX title and icon appeared inside the native workbench',
    'A file from the scoped project rendered as a dimensional data table',
    'Selecting 0.88 added an expandable reference to the existing Agent composer and kept its typed question');
  await page.screenshot({path:path.join(output,'fusion-workbench.png'),animations:'disabled'});
  await require('./check-fusion-documents.cjs')({page,workbench:work,canvas,editor,project,scope,report,profile,output,env});
  fs.writeFileSync(path.join(root,'target/kosmox-fusion-v1/sample-profile.txt'),profile+'\r\n');
  report.status='passed';
}
main().catch(async e=>{
  report.error=String(e.message).slice(0,1200);process.exitCode=1;
  if(page)await page.screenshot({path:path.join(profile,'failure.png')}).catch(()=>{});
}).finally(async()=>{
  if(child?.pid && child.exitCode===null){
    spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command','[void](Get-Process -Id '+Number(child.pid)+').CloseMainWindow()'],{windowsHide:true,stdio:'ignore'});
  }
  if(browser)await browser.close().catch(()=>{});
  fs.writeFileSync(path.join(output,'native-workbench.json'),JSON.stringify(report,null,2)+'\n');
  console.log(report);
});
