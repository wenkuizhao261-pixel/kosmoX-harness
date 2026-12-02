'use strict';

// Each scenario starts with a new native desktop, native OpenCode and a disposable Work.
// The desktop build must carry its own verification identifier (never focus another singleton).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const net = require('node:net');
const {createHash} = require('node:crypto');
const {spawn,spawnSync} = require('node:child_process');
const {setTimeout:delay} = require('node:timers/promises');
const {nativeWindow,closeOwnedWindow}=require('./native-smoke-window.cjs');
const {chromium} = require(process.env.KOSMOX_PLAYWRIGHT || 'playwright-core');
const root = path.resolve(__dirname,'../..');
const exe = process.env.KOSMOX_PROMPT_EXE || path.join(root,'target/kosmox-canvas-session-fix/debug/ai4s-workbench.exe');
const python = path.join(root,'runtime/kosmox/.venv-0.1.10/Scripts/python.exe');
const output = path.resolve(process.argv[2] || path.join(root,'target/prompt-acceptance'));
const items=process.argv.slice(3).length ? process.argv.slice(3) : ['plain','quoted'];
fs.mkdirSync(output,{recursive:true});
const hash=value=>createHash('sha256').update(value).digest('hex');

async function listen(server) {
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  return server.address().port;
}
async function freePort(){
  const server=net.createServer();const port=await listen(server);await new Promise(resolve=>server.close(resolve));return port;
}
async function scenario(mode) {
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'kosmox-prompt-'));
  const questions=['Study prompt alpha','Study prompt beta'];
  const modelSeen=new Set();
  const answers=['LOCAL_REPLY_ALPHA','LOCAL_REPLY_BETA'];
  let modelSawBlock=false;
  const model=http.createServer(async(req,res)=>{
    if(req.method!=='POST'||req.url!=='/v1/chat/completions'){res.writeHead(404);res.end();return;}
    try{
      const chunks=[];for await (const c of req)chunks.push(c);
      const data=JSON.parse(Buffer.concat(chunks));
      const prompt=data.messages?.filter(m=>m.role==='user').at(-1)?.content;
      const latest=JSON.stringify(prompt??'');
      const i=questions.findIndex(q=>latest.includes(q));
      if(i>=0) {modelSeen.add(i);if(latest.includes('kosmox.context-block/1')&&latest.includes('signal.csv'))modelSawBlock=true;}
      const answer=i<0?'Study discussion':answers[i];
      const id='chatcmpl-local-canvastest';
      if(!data.stream){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({id,object:'chat.completion',created:1,model:'fixture',choices:[{index:0,message:{role:'assistant',content:answer},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}}));return;}
      res.writeHead(200,{'content-type':'text/event-stream'});
      const send=(delta,finish_reason)=>res.write('data: '+JSON.stringify({id,object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason}]})+'\n\n');
      send({role:'assistant',content:answer},null);
      await delay(180);
      send({},'stop');res.end('data: [DONE]\n\n');
    }catch{res.writeHead(400);res.end();}
  });
  let child,browser,page;
  const report={mode,status:'failed',profile,exeSha256:hash(fs.readFileSync(exe)),surface:'Windows Tauri WebView2, packaged OpenCode, loopback model',turns:[],errors:[]};
  try{
    const port=await listen(model);
    const debug=await freePort();
    const env={...process.env,KOSMOX_DESKTOP_PROFILE: profile,WEBVIEW2_USER_DATA_FOLDER:path.join(profile,'webview'),
      KOSMOX_PYTHON:python,OPENCODE_TEST_HOME:path.join(profile,'agent-home'),OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_MODELS_FETCH:'1',
      HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1,localhost',DO_NOT_TRACK:'1',
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-address=127.0.0.1 --remote-debugging-port='+debug+' --disable-background-networking --no-first-run'};
    // Restrict the sidecar to one local provider before it starts.
    const cfg=path.join(profile,'state/runtime/xdg-config/opencode');
    fs.mkdirSync(cfg,{recursive:true});
    const configuration={model:'localprobe/fixture',small_model:'localprobe/fixture',enabled_providers:['localprobe'],
      provider:{localprobe:{npm:'@ai-sdk/openai-compatible',name:'Loopback model',models:{fixture:{name:'Canvas fixture'}},
        options:{baseURL:'http://127.0.0.1:'+port+'/v1',apiKey:'fixture'}}}};
    const configFile=path.join(cfg,'opencode.json');
    fs.writeFileSync(configFile,JSON.stringify(configuration));
    env.OPENCODE_CONFIG=configFile;
    const fd=fs.openSync(path.join(profile,'desktop.log'),'a');
    try {child=spawn(exe,[],{env,cwd:path.dirname(exe),stdio:['ignore',fd,fd],windowsHide:false});}finally{fs.closeSync(fd);}
    ({browser,page}=await nativeWindow(chromium,child,debug));
    page.setDefaultTimeout(17000);
    page.on('pageerror',e=>report.errors.push(String(e.message).slice(0,200)));
    const invoke=(op,args)=>page.evaluate(([op,args])=>window.__TAURI_INTERNALS__.invoke(op,args),[op,args]);
    assert.equal(path.resolve(await invoke('workspace_base',{})),path.join(profile,'projects'));
    const project=await invoke('create_project',{name:'Prompt fixture'});
    assert.ok(fs.realpathSync(project.path).toLowerCase().startsWith(fs.realpathSync(profile).toLowerCase()+path.sep));
    const py=spawnSync(python,['-I','-B','-c','import sys;from pathlib import Path;from kosmox import core;print(core.create_work(Path(sys.argv[1]),"Prompt canvas")["work_id"])',project.path],{cwd:profile,env,encoding:'utf8',windowsHide:true});
    assert.equal(py.status,0);const workId=py.stdout.trim();report.work=workId;
    fs.writeFileSync(path.join(project.path,'signal.csv'),'freq,signal\n580,0.49\n585,0.88\n590,0.58\n');
    await page.goto(new URL('/',page.url()).href);
    if (await page.getByTestId('research-home-canvas').count()) {
      await page.getByTestId('research-home-canvas').locator('[data-project-id="'+project.id+'"]').first().click();
      await page.getByTestId('research-project-canvas').locator('[data-work-id="'+workId+'"]').first().click();
    } else {
      await page.getByRole('button',{name:/continue this work|继续这项研究/i}).first().click();
    }
    const work=page.getByTestId('work-view-workspace').filter({visible:true}).first();
    const canvas=work.getByTestId('dim0-work-canvas').filter({visible:true}).first();
    await canvas.waitFor({timeout:30000});
    const inner=canvas.frameLocator('iframe');
    await inner.getByRole('toolbar',{name:'Board toolbar'}).waitFor();
    await canvas.getByRole('button',{name:/new page|\+ page|新页/i}).click();
    const boardUrl=()=>canvas.locator('iframe').getAttribute('src',{timeout:500}).catch(()=>null);
    for(let i=0;i<80 && !(await boardUrl())?.includes('pageId=page-2');i++)await delay(100);
    assert.ok((await boardUrl())?.includes('pageId=page-2'),'Second page did not open');
    await canvas.getByRole('button',{name:/place workspace file|放入工作区文件/i}).click();
    await canvas.getByRole('dialog').getByRole('button',{name:'signal.csv',exact:true}).click();
    const table=inner.locator('[data-kosmox-dim0-node]').filter({has:inner.getByRole('gridcell')}).first();
    const cell=table.getByRole('gridcell',{name:'B3',exact:true});
    await cell.waitFor();
    const nodeId=await table.getAttribute('data-kosmox-dim0-node');
    let step=0;
    for(const question of questions){
      const quoted=(mode==='quoted')===(step===0);
      const input=page.locator('textarea:visible').last();
      await input.fill(question);
      if(quoted) {
        await cell.click();
        await canvas.getByRole('button',{name:/add selection to chat|将选区加入对话/i}).click();
        await page.getByTestId('canvas-context-chip').first().waitFor();
      }
      await page.getByRole('button',{name:/^(send|发送)$/i}).last().click();
      const turn={quoted,modelReceived:false,workVisible:false,nodeVisible:false,agentReply:false};
      report.turns.push(turn);
      for(let ticks=0;ticks<180;ticks++){
        turn.modelReceived=modelSeen.has(step);
        turn.workVisible=(await work.getAttribute('data-work',{timeout:300}).catch(()=>null))===workId;
        turn.nodeVisible=await inner.locator('[data-kosmox-dim0-node="'+nodeId+'"]').isVisible().catch(()=>false);
        turn.agentReply=await page.getByText(answers[step],{exact:true}).first().isVisible().catch(()=>false);
        if(turn.modelReceived && turn.agentReply) break;
        await delay(180);
      }
      await delay(300);
      turn.workVisible=(await work.getAttribute('data-work',{timeout:500}).catch(()=>null))===workId;
      turn.nodeVisible=await inner.locator('[data-kosmox-dim0-node="'+nodeId+'"]').isVisible().catch(()=>false);
      turn.route=new URL(page.url()).pathname;
      turn.canvasPage=await boardUrl();
      if(step===0)await page.screenshot({path:path.join(output,mode+'-after-first.png'),animations:'disabled'});
      assert.ok(turn.modelReceived,'Native conversation failed to reach local provider');
      assert.ok(turn.agentReply,'Agent response missing from the original chat');
      assert.ok(turn.workVisible && turn.nodeVisible,'Active Work canvas lost after sending the question');
      assert.ok(turn.canvasPage.includes('pageId=page-2'),'Selected page changed after sending');
      step++;
    }
    assert.ok(modelSawBlock,'The native model did not receive the selected material');
    const nativeId=new URL(page.url()).pathname.split('/').pop();
    const bound=await invoke('project_session_works',{id:project.id,runtime:'opencode',nativeId});
    assert.deepEqual(bound,[workId]);
    const toHome=page.getByTestId('canvas-shell-tools').locator('a[href="/"]');
    if(await toHome.count()){
      await toHome.click();
      await page.getByTestId('research-home-canvas').locator('[data-project-id="'+project.id+'"]').first().click();
      await page.getByTestId('research-project-canvas').locator('[data-work-id="'+workId+'"]').first().click();
      await page.waitForURL('**/live/'+nativeId);
      await inner.locator('[data-kosmox-dim0-node="'+nodeId+'"]').waitFor({state:'visible',timeout:20000});
      assert.ok((await boardUrl()).includes('pageId=page-2'));
      report.canvasRouteResumedSameSession=true;
    }
    await page.reload();
    await inner.locator('[data-kosmox-dim0-node="'+nodeId+'"]').waitFor({state:'visible',timeout:20000});
    assert.ok((await boardUrl()).includes('pageId=page-2'));
    report.reopen={matchedScope:true,retainedPage:'page-2',node:nodeId};
    assert.deepEqual(report.errors,[]);report.status='passed';
  } catch(error){
    report.error=String(error.message).slice(0,500);
    if(page){report.lastScreen=(await page.locator('body').innerText().catch(()=>'' )).slice(0,2500);await page.screenshot({path:path.join(output,mode+'-diagnostic.png')}).catch(()=>{});}
  } finally{
    await closeOwnedWindow(child,browser);
    model.closeAllConnections();await new Promise(resolve=>model.close(resolve));
    report.modelSawBlock=modelSawBlock;
    fs.writeFileSync(path.join(output,mode+'.json'),JSON.stringify(report,null,2)+'\n');
  }
  return report;
}
(async()=>{
  if(!fs.existsSync(exe))throw Error('Build the isolated canvas-session-fix Windows executable before running this test.');
  const owner=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    "$windows=Get-Process -Name 'ai4s-workbench' -ErrorAction SilentlyContinue; if($windows|Where-Object {$_.Path -eq $env:KOSMOX_TEST_EXE}){exit 10};exit 0"],
    {env:{...process.env,KOSMOX_TEST_EXE:path.resolve(exe)},windowsHide:true,stdio:'ignore'});
  assert.equal(owner.status,0,'The verification executable is already in use.');
  for(const mode of items){
    const result=await scenario(mode);console.log(result.mode,result.status,result.turns,result.error||'');
    if(result.status!=='passed')process.exitCode=1;
  }
})().catch(e=>{console.error(e.message);process.exitCode=1});
