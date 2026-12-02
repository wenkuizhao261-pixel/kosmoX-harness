// Exercise the real Windows desktop and OpenCode tools against two recorded Work samples.
// The source provider is scripted by default. The delegated reviewer uses its own configured ACP provider.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const {spawn, spawnSync} = require('node:child_process');
const {setTimeout:delay} = require('node:timers/promises');
const {nativeWindow,closeOwnedWindow} = require('./native-smoke-window.cjs');
const {chromium}=require(process.env.KOSMOX_PLAYWRIGHT || 'playwright-core');
const [exe,python,seedRoot,output]=process.argv.slice(2).map(s=>path.resolve(s));
const liveSource = process.env.KOSMOX_ROUTING_LIVE_SOURCE === '1';
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'kx-route-ui-'));
const report={status:'incomplete',profile,surface:'Tauri WebView2 and bundled OpenCode tool execution',source_provider:liveSource?'configured OpenCode model (Responses API)':'controlled tool-calling model',cases:[],screens:[],errors:[]};
fs.mkdirSync(output,{recursive:true});
const save=()=>fs.writeFileSync(path.join(output,'native-reopen.json'),JSON.stringify(report,null,2));
const load=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
async function listen(s){await new Promise((r,j)=>s.once('error',j).listen(0,'127.0.0.1',r));return s.address().port}
async function free(){const s=net.createServer(),n=await listen(s);await new Promise(r=>s.close(r));return n}
let active,child,browser,page;
const events=[];
function db(op,fields={}){
  const r=spawnSync(python,['-I','-B','-m','kosmox','api',active.desktop_path],{input:JSON.stringify({id:1,api:1,op,args:{...fields,work_id:active.work_id}})+'\n',encoding:'utf8',windowsHide:true,timeout:15000});
  const reply=JSON.parse(r.stdout);if(!reply.ok)throw Error(reply.error?.code);return reply.data;
}
function inspect() {return db('routing.get')}
const proxyToken=require('node:crypto').randomUUID();
const selectedCase=process.env.KOSMOX_ROUTING_CASE;
assert.ok(!selectedCase || ['goldstone','software-long-path'].includes(selectedCase));
let upstream,sourceModel;
function loadProvider(){
 const child=spawnSync(python,['-I','-B','-m','kosmox.review_profile','--private-pipe'],{input:'review-runtime\n',encoding:'utf8',windowsHide:true,timeout:8000});
 if (child.status!==0) throw Error('Configured source provider is unavailable.');
 const selected=JSON.parse(child.stdout), provider=selected.config.model_providers?.[selected.config.model_provider] || {};
 if(provider.wire_api && provider.wire_api!=='responses')throw Error('Live source verification requires a Responses provider.');
 sourceModel=selected.config.model;
 if(!sourceModel)throw Error('Choose a source model in the configured provider profile.');
 const target=new URL((provider.base_url||'https://api.openai.com/v1').replace(/\/$/,'')+'/responses');
 upstream=body=>fetch(target,{method:'POST',redirect:'error',headers:{authorization:'Bearer '+selected.env.OPENAI_API_KEY,'content-type':'application/json'},body});
}
const server=http.createServer(async(req,res)=>{
 try{
  if(liveSource){
   if(req.headers.authorization!=='Bearer '+proxyToken || req.method!=='POST' || req.url!=='/v1/responses'){res.writeHead(404);return res.end()}
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   const request=Buffer.concat(chunks), parsed=JSON.parse(request);
   for(const item of Array.isArray(parsed.input)?parsed.input:[]){
    if(item.type==='function_call' && typeof item.name==='string' && item.name.startsWith('kosmox_') && !events.some(e=>e.id===item.call_id)){
     events.push({case:active?.case,id:item.call_id,tool:item.name});
    }
   }
   if(parsed.model!==sourceModel){res.writeHead(400);return res.end()}
   const remote=await upstream(request);
   report.source_responses??=[];report.source_responses.push({case:active?.case,model:parsed.model,status:remote.status});save();
   res.writeHead(remote.status,{'content-type':remote.headers.get('content-type')||'application/json'});
   if(remote.body)for await(const bytes of remote.body)res.write(bytes);
   return res.end();
  }
  if(!req.url.endsWith('/chat/completions')){res.writeHead(404);return res.end()}
  const chunks=[];for await(const chunk of req) chunks.push(chunk);
  const data=JSON.parse(Buffer.concat(chunks)), tools=(data.tools||[]).map(t=>t.function?.name);
  const serialize=(value)=>JSON.stringify(value);
  let invoke=null, reply='Ready.', args={};
  if(active && tools.includes('kosmox_route_source')){
   const state=inspect(), msg=state.messages.filter(m=>m.text.includes(active.prompt)).at(-1);
   const assignment=state.assignments.find(a=>a.message_id===msg?.message_id);
   const attempt=state.attempts.find(t=>t.assignment_id===assignment?.assignment_id);
   if(msg && !events.some(e=>e.case===active.case && e.tool==='kosmox_route_source')){
    invoke='kosmox_route_source'; args={work_id:active.work_id};
   }else if(msg&&!assignment){
    invoke='kosmox_route_assign';args={work_id:active.work_id,conversation_id:msg.conversation_id,message_id:msg.message_id,step_id:active.step_id,
     agreement_revision:1,request_id:'native-source-assign',target_runtime:'cli-codex',target_adapter_id:'codex-acp',target_account_id:'default',plan_id:active.plan_id,plan_revision:active.plan_revision};
   }else if(assignment&&!attempt){
    invoke='kosmox_route_attempt';args={work_id:active.work_id,assignment_id:assignment.assignment_id,work_revision:0,request_id:'native-source-dispatch',
     evidence:[{kind:'material',material_id:active.material_id,revision:active.material_revision,locator:active.case==='goldstone'?'$.measurements':'$.observed'},
     {kind:'step',step_id:active.source_step_id,revision:1,check_id:active.check_id}]};
   }else reply=attempt?'已提交复核，结果将保存在此 Work。':'正在读取当前 Work。';
   if(invoke && events.filter(e=>e.case===active.case&&e.tool===invoke).length>=2){reply='未取得委派回执。';invoke=null}
  }
  events.push({case:active?.case,tool:invoke,tools_present:tools.includes('kosmox_route_assign')});
  const id='chatcmpl-'+events.length;
  const send=(delta,finish_reason)=>res.write('data: '+serialize({id,object:'chat.completion.chunk',created:1,model:'route-fixture',choices:[{index:0,delta,finish_reason}]})+'\n\n');
  res.writeHead(200,{'content-type':'text/event-stream'});send({role:'assistant'},null);
  if(invoke){send({tool_calls:[{index:0,id:'call_'+events.length,type:'function',function:{name:invoke,arguments:serialize(args)}}]},null);send({},'tool_calls')}
  else {send({content:reply},null);send({},'stop')}
  res.end('data: [DONE]\n\n');
 }catch{if(!res.headersSent)res.writeHead(500);res.end()}
});
let env;
async function openNative(){
 const port=await free();child=spawn(exe,[],{cwd:path.dirname(exe),env:{...env,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-address=127.0.0.1 --remote-debugging-port='+port},stdio:'ignore',windowsHide:true});
 ({browser,page}=await nativeWindow(chromium,child,port));page.setDefaultTimeout(20000);
 page.on('pageerror',e=>report.errors.push(e.message.slice(0,230)));
 await page.evaluate(()=>localStorage.setItem('ai4s.locale','zh-Hans'));await page.goto(new URL('/',page.url()).href);
 await page.setViewportSize({width:1440,height:900});
}
async function close(){await closeOwnedWindow(child,browser);browser=child=page=null}
async function enter(s){
 if(s.source_native_id){
   await page.goto(new URL('/live/'+encodeURIComponent(s.source_native_id), page.url()).href);
   await page.getByTestId('work-routing-panel').filter({visible:true}).first().waitFor({timeout:80000});
   return;
 }
 await page.goto(new URL('/',page.url()).href);
 await page.locator('[data-project-id="'+s.desktop_id+'"]').first().click();
 await page.locator('[data-work-id="'+s.work_id+'"]').first().click();
 await page.getByTestId('work-view-workspace').filter({visible:true}).waitFor();
}
async function screenshot(name){await page.screenshot({path:path.join(output,name),animations:'disabled'});report.screens.push(name)}
async function main(){
 const port=await listen(server); const config=path.join(profile,'state/runtime/xdg-config/opencode/opencode.json');fs.mkdirSync(path.dirname(config),{recursive:true});
 if(liveSource)loadProvider();
 const name=liveSource?sourceModel:'route-fixture';
 if(liveSource)fs.writeFileSync(config,JSON.stringify({model:'openai/'+name,small_model:'openai/'+name,enabled_providers:['openai'],provider:{openai:{options:{baseURL:'http://127.0.0.1:'+port+'/v1',apiKey:proxyToken},models:{[name]:{name,tool_call:true}}}}}));
 else fs.writeFileSync(config,JSON.stringify({model:'routing/'+name,small_model:'routing/'+name,enabled_providers:['routing'],provider:{routing:{npm:'@ai-sdk/openai-compatible',name:'Routing acceptance',options:{baseURL:'http://127.0.0.1:'+port+'/v1',apiKey:'fixture'},models:{[name]:{name,tool_call:true}}}}}));
 env={...process.env,KOSMOX_DESKTOP_PROFILE:profile,KOSMOX_PYTHON:python,WEBVIEW2_USER_DATA_FOLDER:path.join(profile,'webview'),OSD_STATE_DIR:path.join(profile,'state'),OPENCODE_CONFIG:config,OPENCODE_TEST_HOME:path.join(profile,'test-home'),OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',NO_PROXY:'127.0.0.1,localhost',DO_NOT_TRACK:'1'};
 await openNative();
 for(const tag of (selectedCase?[selectedCase]:['goldstone','software-long-path'])){
  assert.ok(fs.existsSync(path.join(seedRoot,tag,'seed.json')));
  // Create through the real application to obtain its project/copy binding; seed only evidence and agreements into that project.
  const pr=await page.evaluate(n=>window.__TAURI_INTERNALS__.invoke('create_project',{name:n}),tag==='goldstone'?'Goldstone routing':'Windows path review');
  const r=spawnSync(python,['-B',process.env.KOSMOX_ROUTING_SEED,tag,'--project',pr.path,'--output',path.join(output,tag),'--goldstone-source',path.join(seedRoot,'source-measurements','goldstone-full-spectrum.json')],{encoding:'utf8',windowsHide:true,timeout:120000});
  assert.equal(r.status,0,'seeding research records');
  const copy=load(path.join(output,tag,'seed.json')); active={...copy,desktop_id:pr.id,desktop_path:pr.path}; report.cases.push(active);save();
  await page.reload();await enter(active);
  const enabled=await page.evaluate(()=>window.__TAURI_INTERNALS__.invoke('routing_review_set_enabled',{enabled:true}));assert.ok(enabled.enabled);
  const panel=page.getByTestId('work-routing-panel').filter({visible:true}).first(); if(await panel.count()){await panel.locator('summary').click();}
  const input=page.locator('textarea:visible').last();const instruction=liveSource?'请让 Codex 独立复核这个 Work 已登记的对照结果，按现有计划和固定材料提交，复核意见交回这里。'+active.prompt:active.prompt; active.user_instruction=instruction;await input.fill(instruction);
  await page.getByRole('button',{name:/^(send|发送)$/i}).last().click();
  let state, attempt;
  for(let i=0;i<170;i++){state=inspect();attempt=state.attempts.at(-1); if(attempt && ['returned','failed','cancelled'].includes(attempt.state))break;
    if(i===28 && !liveSource && !attempt){report.diagnostic_tools=events.slice(-8);break}await delay(1200)}
  active.native_status=attempt?.state || 'missing-attempt';active.attempt=attempt?.attempt_id;active.messages=state.messages.length;active.tool_history=events.filter(e=>e.case===active.case);
  active.source_native_id=state.bindings.find(b=>b.binding_id===state.assignments.at(-1)?.source_binding_id)?.native_id;
  active.result=state.results.at(-1);active.deliveries=state.deliveries;active.failure_stage=attempt?.observations?.at(-1)?.receipt_ref;
  await screenshot(tag+'-desktop.png');save();
 }
 await close();await openNative();
 for(const s of report.cases){active=s;await enter(s);const state=inspect();const panel=page.getByTestId('work-routing-panel').filter({visible:true}).first();if(await panel.count() && !await panel.evaluate(el=>el.open)){await panel.locator('summary').click();} if(s.result){await panel.getByText(s.result.text,{exact:true}).first().waitFor({timeout:16000});}s.reopened=!!s.result && state.results.some(r=>r.result_id===s.result.result_id);await screenshot(s.case+'-reopened.png');}
 report.status=report.cases.every(x=>x.reopened&&x.native_status==='returned'&&x.deliveries.length===1)?'passed':'incomplete';save();
}
main().catch(e=>{report.error=String(e.message).slice(0,250)}).finally(async()=>{if(page && report.error){await screenshot('diagnostic.png').catch(()=>{})}save();await close().catch(()=>{});await new Promise(r=>server.close(r));console.log(report.status,report.error||'',output);if(report.status!=='passed')process.exitCode=1});
