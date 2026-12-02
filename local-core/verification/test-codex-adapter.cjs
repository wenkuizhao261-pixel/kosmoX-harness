'use strict';

// Run with node verification/test-codex-adapter.cjs. Codex keeps its own temporary
// profile. The only model endpoint is this process's loopback Responses fixture.
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {createCodex} = require('../harness/codex.cjs');

const core = path.resolve(__dirname,'..');
const python = process.env.KOSMOX_PYTHON || path.join(core,'.venv',process.platform === 'win32' ? 'Scripts/python.exe':'bin/python');
const executable = process.env.KOSMOX_CODEX || (process.platform === 'win32' ? 'codex.exe' : 'codex');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(),'kx-codex-'));
const profile = path.join(temporary,'profile'), project = path.join(temporary,'project');
const env = {PATH:process.env.PATH, SystemRoot:process.env.SystemRoot, WINDIR:process.env.WINDIR, ComSpec:process.env.ComSpec,
  HOME:profile, USERPROFILE:profile, CODEX_HOME:profile, APPDATA:profile, LOCALAPPDATA:profile, TEMP:temporary,TMP:temporary,
  HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',ALL_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1,localhost',
  PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1',PYTHONPATH:core};
const phrase = 'KX Codex native reply';
function cli(...args) {
  const r=spawnSync(python,['-B','-m','kosmox',...args],{cwd:core,env,encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
function responseObject(id,status,output=[]) {
  return {id,object:'response',created_at:0,status,model:'local-probe',output,
    error:null,usage:{input_tokens:5,output_tokens:5,total_tokens:10}};
}
async function main() {
  fs.mkdirSync(profile); cli('init',project);
  const work=cli('work',project,'codex-test').work_id;
  const mcpServers=[{name:'kosmox',command:python,args:['-B','-m','kosmox','mcp',project,work],
    env:[{name:'PYTHONPATH',value:core},{name:'PYTHONUTF8',value:'1'},{name:'PYTHONDONTWRITEBYTECODE',value:'1'}]}];
  let requests=0,startedCancellation, hold=false, rejectNext=false, boundWorkObserved=false;
  const provider=http.createServer(async(req,res)=>{
    if (!req.url?.endsWith('/responses')) {res.writeHead(404).end();return;}
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));
    requests++;
    if (rejectNext) {
      res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:{message:'intentional local failure',type:'invalid_request_error'}}));
      return;
    }
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
    const id='resp_'+requests;
    const message={type:'message',id:'msg_'+requests,status:'completed',role:'assistant',content:[{type:'output_text',text:phrase,annotations:[]}]};
    let sequence=0;
    const event=(type,fields)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,sequence_number:sequence++,...fields})+'\n\n');
    event('response.created',{response:responseObject(id,'in_progress')});
    if (hold) {startedCancellation?.();return;}
    if (requests===1) {
      const namespace=body.tools.find(t=>t.name==='mcp__kosmox');
      const context=namespace?.tools.find(t=>t.name==='kosmox_context') || body.tools.find(t=>t.name.endsWith('kosmox_context'));
      assert.ok(context,'Codex did not advertise the bound MCP tool');
      const tool={type:'function_call',name:context.name,arguments:'{}',call_id:'kx_scope',id:'fc_scope',status:'completed',
        ...(namespace ? {namespace:namespace.name} : {})};
      event('response.output_item.added',{output_index:0,item:{...tool,arguments:'',status:'in_progress'}});
      event('response.function_call_arguments.delta',{item_id:tool.id,output_index:0,delta:'{}'});
      event('response.output_item.done',{output_index:0,item:tool});
      event('response.completed',{response:responseObject(id,'completed',[tool])});res.end();return;
    }
    if (requests===2) {
      const result=body.input.find(item=>item.type==='function_call_output' && item.call_id==='kx_scope');
      boundWorkObserved=JSON.stringify(result || {}).includes(work);
    }
    event('response.output_item.added',{output_index:0,item:{...message,status:'in_progress',content:[]}});
    event('response.content_part.added',{item_id:message.id,output_index:0,content_index:0,part:{type:'output_text',text:'',annotations:[]}});
    event('response.output_text.delta',{item_id:message.id,output_index:0,content_index:0,delta:phrase});
    event('response.output_text.done',{item_id:message.id,output_index:0,content_index:0,text:phrase});
    event('response.output_item.done',{output_index:0,item:message});
    event('response.completed',{response:responseObject(id,'completed',[message])});res.end();
  });
  await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));
  fs.writeFileSync(path.join(profile,'config.toml'),[
    'model = "local-probe"', 'model_provider = "kosmox_fixture"', 'approval_policy = "on-request"',
    'sandbox_mode = "read-only"', '[analytics]', 'enabled = false',
    '[model_providers.kosmox_fixture]', 'name = "Local KosmoX verification"', 'wire_api = "responses"',
    'requires_openai_auth = false', 'supports_websockets = false',
    'base_url = "http://127.0.0.1:'+provider.address().port+'/v1"',
    'request_max_retries = 0', 'stream_max_retries = 0',
    '[projects.'+JSON.stringify(project)+']','trust_level = "trusted"','',
  ].join('\n'));
  const events=[],replay=[];
  let harness;
  const deadline=setTimeout(()=>{console.error('Timed out at '+requests+' local provider requests');harness?.close();provider.closeAllConnections();},70000);
  try {
    harness=createCodex({project,executable,env,mcpServers,onUpdate:e=>events.push(e)});
    const started=await harness.open(); assert.ok(started.native_id);
    const turn=await harness.prompt('local test question');
    assert.equal(turn.status,'completed');
    assert.ok(boundWorkObserved,'The tool reply must contain exactly the selected Work identity');
    assert.ok(events.some(e=>e.type==='tool' && e.text==='kosmox_context'));
    assert.equal(events.filter(e=>e.type==='text').map(e=>e.text).join(''),phrase);
    await harness.close();
    harness=createCodex({project,executable,env,mcpServers,onUpdate:e=>replay.push(e)});
    const resumed=await harness.open(started.native_id);
    assert.equal(resumed.native_id,started.native_id);
    assert.ok(replay.some(e=>e.type==='user' && e.text==='local test question'));
    assert.ok(replay.some(e=>e.type==='text' && e.text===phrase));
    hold=true;
    const reached=new Promise(resolve=>{startedCancellation=resolve;});
    const interruptible=harness.prompt('hold this turn');interruptible.catch(()=>{});
    await Promise.race([reached,interruptible.then(()=>{throw Error('turn finished without waiting');})]);
    await harness.cancel();
    assert.equal((await interruptible).status,'interrupted');
    hold=false;rejectNext=true;
    await assert.rejects(harness.prompt('exercise a provider error'),/Codex/);
    assert.ok(replay.some(e=>e.type==='error'));
    console.log(JSON.stringify({nativeThread:true,boundMcpToolCall:true,localProviderRequests:requests,reply:true,replay:true,interrupt:true,providerError:true}));
  } finally {
    clearTimeout(deadline);
    try { await harness?.close(); } finally {
      provider.closeAllConnections();
      await new Promise(resolve=>provider.close(resolve));
    }
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;}).finally(()=>{
  fs.rmSync(temporary,{recursive:true,force:true,maxRetries:12,retryDelay:150});
});
