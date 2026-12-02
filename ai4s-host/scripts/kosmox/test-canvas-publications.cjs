'use strict';
// Invoke with the existing desktop OpenCode executable, the 0.1.3 interpreter,
// and the local-core ACP adapter module. No cloud inference or desktop UI is required.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {spawnSync} = require('node:child_process');
const {randomUUID, createHash} = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const executable = path.resolve(process.argv[2]);
const python = path.resolve(process.argv[3]);
const {createOpenCode} = require(path.resolve(process.argv[4]));
const cli = path.resolve(process.argv[5] || path.join(root,'target/debug/osd.exe'));
const trial = fs.mkdtempSync(path.join(os.tmpdir(), 'kosmox-publication-'));
const state = path.join(trial,'state'), base = path.join(trial,'base'), project = path.join(base,'projects','Study');
const env={};
for(const k of ['SystemRoot','WINDIR','ComSpec','PATH','PATHEXT','ProgramFiles','ProgramFiles(x86)','SystemDrive'])if(process.env[k])env[k]=process.env[k];
for(const [key,sub] of Object.entries({HOME:'home',USERPROFILE:'home',LOCALAPPDATA:'local',APPDATA:'roaming',TEMP:'temp',TMP:'temp',
  OPENCODE_TEST_HOME:'home',XDG_CONFIG_HOME:'config',XDG_DATA_HOME:'data',XDG_STATE_HOME:'xdg-state',XDG_CACHE_HOME:'cache'})){
  env[key]=path.join(trial,sub);fs.mkdirSync(env[key],{recursive:true});
}
Object.assign(env,{OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_DEFAULT_PLUGINS:'1',OPENCODE_DISABLE_PROJECT_CONFIG:'1',
  CI:'1',DO_NOT_TRACK:'1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'localhost,127.0.0.1',
  KOSMOX_HOST_CLI:cli,KOSMOX_HOST_STATE:state,KOSMOX_PYTHON:python,OPENCODE_CONFIG:path.join(trial,'opencode-config.json')});
fs.mkdirSync(path.join(state,'runtime'),{recursive:true});fs.mkdirSync(project,{recursive:true});fs.writeFileSync(path.join(state,'runtime/base-workspace.txt'),base);
const science=(op,args)=>{const reply=spawnSync(python,['-I','-B','-m','kosmox','api',project],{env,cwd:trial,windowsHide:true,encoding:'utf8',input:JSON.stringify({api:1,id:1,op,args})+'\n'});
  assert.equal(reply.status,0,reply.stderr);const msg=JSON.parse(reply.stdout);assert.equal(msg.ok,true);return msg.data;};
science('project.open',{});const meta=JSON.parse(fs.readFileSync(path.join(project,'.kosmox/project.json')));
const host=randomUUID(); const marker=path.join(project,'.openscience');fs.mkdirSync(marker);
fs.writeFileSync(path.join(marker,'project.json'),JSON.stringify({id:host,name:'Study',version:1,createdAt:1}));
fs.writeFileSync(path.join(marker,'kosmox.json'),JSON.stringify({schema:'kosmox.ai4s-bridge/1',ai4s_project_id:host,project_id:meta.project_id,copy_id:meta.copy_id}));
const work=science('work.create',{title:'Canvas publications'}).work_id;
const file=path.join(project,'spectrum.svg'),target='agent-review', candidate='spectrum-01';
const first='<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 1L9 2"/></svg>';
const second=first.replace('L9 2','L9 6');const hash=s=>createHash('sha256').update(s).digest('hex');
fs.writeFileSync(file,first);
function query(page,after=0){
  const r=spawnSync(cli,['canvas-results','--state-dir',state,'--project',host,'--work',work,'--page',page,'--after',String(after)],{env,cwd:trial,windowsHide:true,encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
function reply(res,delta,why='stop'){
  res.writeHead(200,{'content-type':'text/event-stream'});
  for(const [part,finish_reason] of [[delta,null],[{},why]])res.write('data: '+JSON.stringify({id:'kx',object:'chat.completion.chunk',model:'local',created:1,choices:[{index:0,delta:part,finish_reason}]})+'\n\n');
  res.end('data: [DONE]\n\n');
}
function toolValue(msg){let v=msg.content;if(Array.isArray(v))v=v.find(p=>p.type==='text')?.text;try{return JSON.parse(v)}catch{return v}}
const stages=[],events=[]; let adapter,issue;
function fixture(input,res){
  if(!input.tools?.length)return reply(res,{role:'assistant',content:'Drawing result'});
  assert.ok(input.tools.some(t=>t.function.name==='kosmox_canvas_publish'),'Native tool unavailable');
  const results=Object.fromEntries(input.messages.filter(m=>m.role==='tool').map(m=>[m.tool_call_id,toolValue(m)]));
  function call(id,sequence,revision){
    return reply(res,{role:'assistant',tool_calls:[{index:0,id,type:'function',function:{name:'kosmox_canvas_publish',
      arguments:JSON.stringify({workId:work,pageId:target,objectId:candidate,sequence,path:'spectrum.svg',revision})}}]},'tool_calls');
  }
  if(!results.publish_1)return call('publish_1',1,hash(first));
  assert.equal(results.publish_1.sequence,1,JSON.stringify(results.publish_1));assert.equal(results.publish_1.material.revision.value,hash(first));
  if(!results.publish_2){
    stages.push(query(target));fs.writeFileSync(file,second);return call('publish_2',2,hash(second));
  }
  assert.equal(results.publish_2.sequence,2);if(!results.duplicate)return call('duplicate',2,hash(second));
  assert.equal(results.duplicate.replayed,true);if(!results.stale)return call('stale',1,hash(first));
  assert.match(JSON.stringify(results.stale),/Conflicting|out-of-order/);
  reply(res,{role:'assistant',content:'Two versions are stored in the designated Work.'});
}
async function main(){
  const server=http.createServer(async(req,res)=>{try{const chunks=[];for await(const c of req)chunks.push(c);fixture(JSON.parse(Buffer.concat(chunks).toString()),res);}
    catch(e){issue=e;reply(res,{role:'assistant',content:'The integration failed.'});}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  fs.writeFileSync(env.OPENCODE_CONFIG,JSON.stringify({model:'local/fixture',small_model:'local/fixture',enabled_providers:['local'],permission:'ask',
    plugin:[path.join(root,'runtime/osd-plugin')],provider:{local:{npm:'@ai-sdk/openai-compatible',name:'Local fixture',models:{fixture:{name:'Fixture'}},
      options:{apiKey:'fixture',baseURL:'http://127.0.0.1:'+server.address().port+'/v1'}}}}));
  adapter=createOpenCode({project,executable,env,
    onUpdate:e=>{if(e.type==='tool' && e.status)events.push(e.status);},
    onPermission:async r=>{const allow=r.options.find(o=>o.kind==='allow_once');return allow?{outcome:{outcome:'selected',optionId:allow.optionId}}:{outcome:{outcome:'cancelled'}};}});
  const deadline=setTimeout(()=>adapter.close().catch(()=>{}),70000);
  try{
    const session=await adapter.open();await adapter.prompt('Publish the current spectrum and the revised spectrum to the designated Work canvas.');
    if(issue)throw issue;
    assert.equal(stages.length,1);assert.equal(stages[0].frames[0].sequence,1);
    await adapter.close();adapter=null;
    fs.writeFileSync(file,'changed after session');
    const reopened=query(target),other=query('page-1');
    assert.deepEqual(other.frames,[]);assert.ok(other.pages.includes(target));
    assert.equal(reopened.frames.length,1);assert.equal(reopened.frames[0].sequence,2);
    assert.equal(reopened.frames[0].sessionId,session.native_id);
    assert.equal(reopened.frames[0].material.revision,hash(second));assert.deepEqual(query(target,reopened.frames[0].cursor).frames,[]);
    const report={status:'passed',surface:'Packaged OpenCode over ACP, actual KosmoX plugin and OS CLI, loopback deterministic model, no renderer',
      checks:['Headless native session created a destination for existing source bytes and published stage one before reopening',
        'Stage two kept the same candidate and old stages were rejected or idempotently replayed',
        'A new CLI reader retrieved the pinned second revision after the original agent closed and the working file changed',
        'A different page saw the available page name without receiving its candidate'],nativeToolEvents:events,first:stages[0].frames[0],final:reopened.frames[0]};
    fs.writeFileSync(path.join(root,'docs/kosmox-canvas-publication-acceptance.json'),JSON.stringify(report,null,2)+'\n');
    console.log(report.status,report.checks);
  }finally{clearTimeout(deadline);if(adapter)await adapter.close().catch(()=>{});server.closeAllConnections();await new Promise(r=>server.close(r));}
}
main().catch(err=>{console.error(err);process.exitCode=1;});
