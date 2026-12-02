'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const {createHash} = require('node:crypto');
const {spawn,spawnSync} = require('node:child_process');
const {setTimeout:delay} = require('node:timers/promises');
const {chromium} = require(process.env.KOSMOX_PLAYWRIGHT || 'playwright-core');

const {nativeWindow,closeOwnedWindow}=require('./native-smoke-window.cjs');
const {workTools}=require('./work-navigation.cjs');
const root=path.resolve(__dirname,'../..');
const exe=path.join(root,'target/kosmox-structured-desktop/debug/ai4s-workbench.exe');
const python=path.join(root,'runtime/kosmox/.venv-0.1.8/Scripts/python.exe');
const output=path.resolve(process.argv[2] || path.join(root,'target/canvas-desktop-acceptance'));
const historical = process.argv.includes('--floquet');
const workState = process.argv.includes('--work-state');
if (historical) fs.mkdirSync(output,{recursive:true});
const profile=fs.mkdtempSync(path.join(historical ? output : os.tmpdir(),'kosmox-canvas-navigation-'));
const proof={status:'failed',checks:[],settings:[],resources:[],errors:[],profile};
let child,browser,page;
const sections=['general','appearance','agents','memory','network','connectors','browser','computer','compute','remote','privacy'];
async function port(){
  const server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const n=server.address().port;await new Promise(resolve=>server.close(resolve));return n;
}
async function launch(){
  const n=await port();
  const env={...process.env,KOSMOX_DESKTOP_PROFILE:profile,WEBVIEW2_USER_DATA_FOLDER:path.join(profile,'webview'),KOSMOX_PYTHON:python,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-address=127.0.0.1 --remote-debugging-port='+n+' --disable-background-networking --no-first-run',
    OPENCODE_TEST_HOME:path.join(profile,'agent-home'),OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',DO_NOT_TRACK:'1'};
  const fd=fs.openSync(path.join(profile,'native.log'),'a');
  try{child=spawn(exe,[],{env,cwd:path.dirname(exe),stdio:['ignore',fd,fd]});}finally{fs.closeSync(fd);}
  ({browser,page}=await nativeWindow(chromium,child,n));
  page.on('pageerror',err=>proof.errors.push(err.message));page.setDefaultTimeout(12000);
}
async function seed(name,works){
  const project=await page.evaluate(name=>window.__TAURI_INTERNALS__.invoke('create_project',{name}),name);
  assert.ok(fs.realpathSync(project.path).toLowerCase().startsWith(fs.realpathSync(profile).toLowerCase()+path.sep));
  const seed=[
    'import json, sys','from pathlib import Path','from kosmox import core, service',
    'root=Path(sys.argv[1]); ids=[]',
    'for title, note in json.loads(sys.argv[2]):',
    ' w=core.create_work(root,title)["work_id"];ids.append(w)',
    ' service.dispatch(root,"note.add",{"work_id":w,"text":note})',
    'print(json.dumps(ids))'
  ].join('\n');
  const result=spawnSync(python,['-I','-B','-c',seed,project.path,JSON.stringify(works)],{encoding:'utf8',windowsHide:true});
  assert.equal(result.status,0,result.stderr);
  return {project,ids:JSON.parse(result.stdout)};
}
async function home(){await page.locator('header a[href="/"], [data-testid="canvas-shell-tools"] a[href="/"]').first().click();await page.getByTestId('research-home-canvas').waitFor();}
async function main(){
  fs.mkdirSync(output,{recursive:true});proof.exeSha256=createHash('sha256').update(fs.readFileSync(exe)).digest('hex');
  await launch();
  if (process.argv.includes('--floquet-operation')) {
    await require('./check-floquet-operation.cjs')({page,profile,python,output});
    assert.deepEqual(proof.errors,[]);
    proof.status='passed';
    proof.checks.push('Ran the fixed archive from the native Work board and retrieved its receipt from an independent Work-bound MCP connection.');
    return;
  }
  if (workState) {
    await require('./check-work-state.cjs')({page,profile,python,output});
    assert.deepEqual(proof.errors,[]);
    proof.status='passed';
    proof.checks.push('Opened versioned Work state from the board, read pinned evidence, accepted a proposal and reopened the committed state.');
    return;
  }
  if (historical) {
    await require('./check-historical-change.cjs')({page, profile, python, output});
    proof.status = 'passed';
    fs.writeFileSync(path.join(root,'target/floquet-profile.txt'),profile+'\n','utf8');
    proof.checks.push('A historical result stayed visible after a later routine entry. Opened the report lines and JSON evidence in the native desktop.');
    return;
  }
  const add=await seed('光谱对照',[['采样窗口复核','第二组拟合已完成，短波段的偏差仍需核对。'],['端口功率归一化','已记录归一化常数和复核条件。']]);
  await seed('图像标定',[['标尺与像素','已取得两种倍率下的标定图像。']]);
  // Recreate the binding retained in the previous desktop sample. No native session
  // or conversation exists for this producer.
  const invalidRef='synthetic-native-producer';
  const legacy=spawnSync(python,['-I','-B','-c','import sys;from pathlib import Path;from kosmox import service;service.dispatch(Path(sys.argv[1]),"session.bind",{"work_id":sys.argv[2],"runtime":"opencode","native_id":sys.argv[3]})',add.project.path,add.ids[0],invalidRef],{encoding:'utf8',windowsHide:true});
  assert.equal(legacy.status,0,legacy.stderr);
  const invalidRequests=[];
  page.on('request',req=>{if(decodeURI(req.url()).includes('/session/'+invalidRef))invalidRequests.push(req.method());});
  await page.goto(new URL('/',page.url()).href);
  const board=page.getByTestId('research-home-canvas');
  const project=page.getByTestId('home-project-list').locator('[data-project-id="'+add.project.id+'"]').first();
  await project.waitFor();await board.getByText('采样窗口复核',{exact:true}).first().waitFor();
  await page.screenshot({path:path.join(output,'01-home.png')});
  const nav=page.getByTestId('home-project-list');
  assert.equal(await board.getAttribute('data-layout'),'structured');
  assert.ok(await nav.isVisible(),'Desktop navigation opens on the left');
  const navBox=await nav.boundingBox(),homeBox=await board.boundingBox();
  assert.ok(navBox && homeBox && navBox.x<45 && navBox.x+navBox.width<=homeBox.x+3,'Navigation and overview must not overlap');
  await board.locator('textarea').waitFor();
  await page.getByTestId('home-settings-link').waitFor();
  await project.click();
  await workTools(page,add.ids[0],async projectBoard=>{
    assert.ok(!(await projectBoard.innerText()).includes('标尺与像素'));
    await page.screenshot({path:path.join(output,'02-project.png')});
  });
  const workspace=page.getByTestId('work-view-workspace').filter({visible:true}).first();
  const canvas=workspace.getByTestId('dim0-work-canvas');
  const inside=canvas.frameLocator('iframe');
  await inside.getByRole('toolbar',{name:'Board toolbar'}).waitFor();
  await inside.getByTestId('work-board-index').waitFor();
  assert.equal(await workspace.getAttribute('data-work'),add.ids[0]);
  const hide=page.getByTestId('work-agent-hide'), show=page.getByTestId('work-agent-open');
  if(!await hide.isVisible()) await show.click();
  await hide.click();await show.waitFor();await show.click();await hide.waitFor();
  const agentBox=await page.getByTestId('work-agent-panel').boundingBox();
  const boardBox=await canvas.boundingBox();
  assert.ok(agentBox && boardBox && agentBox.x < 50 && agentBox.x + agentBox.width <= boardBox.x + 2,
    'The left conversation clears the active board and its tools');
  fs.writeFileSync(path.join(add.project.path,'window.csv'),'wavelength_nm,reference,measured\n575,0.41,0.39\n580,0.67,0.61\n585,0.88,0.93\n590,0.52,0.55\n');
  fs.writeFileSync(path.join(add.project.path,'spectrum.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="300" height="170" viewBox="0 0 300 170"><rect width="300" height="170" fill="#f8faf6"/><g fill="#24433e" font-family="sans-serif"><text x="20" y="24" font-size="13">Sampling window comparison</text><text x="112" y="155" font-size="10">Wavelength (nm)</text></g><path d="M28 43v88h240" fill="none" stroke="#83938a"/><path d="M30 123L66 112 100 87 133 48 158 55 202 90 239 108 265 120" fill="none" stroke="#4d746c" stroke-width="2.5"/><path d="M30 125L66 115 102 95 139 58 162 43 205 87 244 107 265 119" fill="none" stroke="#82799b" stroke-width="2.5"/></svg>');
  for(const name of ['spectrum.svg','window.csv']){
    await canvas.getByRole('button',{name:/place workspace file|放入工作区文件/i}).click();
    const dialog=canvas.getByRole('dialog');await dialog.getByRole('button',{name,exact:true}).click();await dialog.waitFor({state:'hidden'});
  }
  await inside.getByRole('gridcell',{name:'B4',exact:true}).waitFor();
  assert.equal(await inside.getByRole('gridcell',{name:'B4',exact:true}).innerText(),'0.88');
  await page.getByTestId('work-atlas-toggle').click();
  await inside.getByTestId('work-board-index').getByRole('button',{name:/研究脉络|research thread/i}).waitFor();
  await page.screenshot({path:path.join(output,'03-work.png')});
  proof.checks.push('Home sections and the directory remain reachable. Inside a Work the conversation floats on the left and the Dim0 board stays interactive.');
  assert.ok(!new URL(page.url()).pathname.includes(invalidRef));
  // Restore an old saved trace tab exactly as it was stored, then follow the normal navigation.
  await page.evaluate(({id,work,ref})=>{
    const key='kosmox.viewWorkspace.v1.'+JSON.stringify(['project',id,work]);
    const tab=JSON.stringify(['trace',ref]);
    localStorage.setItem(key,JSON.stringify({tabs:[{id:'canvas',view:{kind:'canvas'},pinned:false},{id:tab,view:{kind:'trace',sessionId:ref},pinned:true}],primary:tab,secondary:null,focus:'primary'}));
  },{id:add.project.id,work:add.ids[0],ref:invalidRef});
  await page.goto(new URL('/',page.url()).href);
  await project.click();await workTools(page,add.ids[0]);
  await workspace.getByTestId('trace-history-unavailable').waitFor();
  assert.ok(!/Failed to load messages|expected a string starting/i.test(await workspace.innerText()));
  assert.equal(await workspace.getByRole('button',{name:/将这段轨迹加入草稿|add.*excerpt/i}).count(),0);
  assert.deepEqual(invalidRequests,[]);
  await page.screenshot({path:path.join(output,'07-trace.png')});
  await workspace.getByTestId('trace-return').click();await inside.getByRole('toolbar',{name:'Board toolbar'}).waitFor();
  proof.checks.push('An old synthetic OpenCode binding and saved trace tab produce no invalid session requests or quotable error message; return opens the Work board.');
  await home();
  for(const route of ['files','notebooks','runs','skills','projects','history']){
    await page.getByTestId('home-more-menu').click();
    await page.getByRole('menu').locator('a[href="/'+route+'"]').click();
    if(route==='history' && await page.getByRole('region',{name:/All sessions|全部会话|所有会话/i}).count()){
      await page.getByRole('region',{name:/All sessions|全部会话|所有会话/i}).waitFor();
      await home();proof.resources.push(route);continue;
    }
    const surface=page.getByTestId('resource-canvas');await surface.waitFor();
    assert.equal(await surface.getAttribute('data-resource'),route);
    if(route==='files'){
      await surface.getByRole('button',{name:/Zoom out|缩小/i}).click();
      await surface.getByRole('button',{name:/恢复画布视野|Restore canvas view/i}).click();
    }
    await home();proof.resources.push(route);
  }
  await page.getByTestId('home-settings-link').click();
  const settings=page.getByTestId('settings-canvas');await settings.waitFor();
  await page.screenshot({path:path.join(output,'04-settings.png')});
  for(const section of sections){
    await settings.locator('[href="/settings/'+section+'"]').click();
    await page.waitForURL('**/settings/'+section);
    await page.locator('h1:visible').first().waitFor();
    if(section==='appearance'){
      await page.getByTestId('settings-section-view').waitFor();
      const pref=page.getByTestId('settings-section-view');
      await page.screenshot({path:path.join(output,'05-appearance.png')});
      const dark=pref.getByRole('button',{name:/^(深色|Dark)$/i});
      await dark.click();
      await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
      await page.screenshot({path:path.join(output,'06-appearance-dark.png')});
      await pref.getByRole('button',{name:/^(浅色|Light)$/i}).click();
    }
    proof.settings.push(section);
  }
  await settings.getByTestId('settings-categories').locator('a[href="/"]').click();
  await board.locator('textarea').waitFor();
  assert.equal(proof.settings.length,11);assert.deepEqual(proof.errors,[]);
  proof.checks.push('All 11 native settings sections, six resource views and the existing project directory are reachable from the board.');
  proof.status='passed';
}
main().catch(async err=>{
  proof.error=err.message;
  if(page){proof.lastScreen=(await page.locator('body').innerText().catch(()=>'' )).slice(0,2200);await page.screenshot({path:path.join(profile,'failure.png')}).catch(()=>{});}
  process.exitCode=1;
}).finally(async()=>{
  await closeOwnedWindow(child,browser);
  fs.writeFileSync(path.join(output,'canvas-navigation.json'),JSON.stringify(proof,null,2)+'\n');console.log(proof);
});
