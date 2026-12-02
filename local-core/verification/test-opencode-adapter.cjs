'use strict';

// node verification/test-opencode-adapter.cjs
// KOSMOX_OPENCODE and KOSMOX_PYTHON can select other local executables.
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {createHarness} = require('../harness/index.cjs');

const core = path.resolve(__dirname,'..');
const python = process.env.KOSMOX_PYTHON || path.join(core,'.venv',process.platform === 'win32' ? 'Scripts/python.exe':'bin/python');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'kosmox-harness-'));
const project = path.join(tmp,'A'), other = path.join(tmp,'B');
const home = path.join(tmp,'home');
const env = {SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,ComSpec:process.env.ComSpec,
  PATH:process.platform==='win32'?path.join(process.env.SystemRoot,'System32'):'/usr/bin:/bin',
  HOME:home,USERPROFILE:home,XDG_DATA_HOME:path.join(home,'data'),XDG_CACHE_HOME:path.join(home,'cache'),
  XDG_CONFIG_HOME:path.join(home,'config'),XDG_STATE_HOME:path.join(home,'state'),APPDATA:path.join(home,'roaming'),
  LOCALAPPDATA:path.join(home,'local'),TEMP:path.join(home,'temp'),TMP:path.join(home,'temp'),
  OPENCODE_CONFIG:path.join(home,'loopback.json'),OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',
  OPENCODE_DISABLE_DEFAULT_PLUGINS:'1',OPENCODE_DISABLE_CLAUDE_CODE:'1',OPENCODE_DISABLE_PROJECT_CONFIG:'1',
  GIT_CONFIG_NOSYSTEM:'1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',ALL_PROXY:'http://127.0.0.1:1',
  NO_PROXY:'127.0.0.1,localhost',DO_NOT_TRACK:'1',CI:'1',PYTHONPATH:core,PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1'};
for(const key of ['XDG_DATA_HOME','XDG_CACHE_HOME','XDG_CONFIG_HOME','XDG_STATE_HOME','TEMP','APPDATA','LOCALAPPDATA'])
  fs.mkdirSync(env[key],{recursive:true});
function cli(...args) {
  const result=spawnSync(python,['-B','-m','kosmox',...args],{cwd:core,env,encoding:'utf8',windowsHide:true});
  if(result.error) throw result.error;
  assert.equal(result.status,0,result.stderr);
  return JSON.parse(result.stdout);
}

function answer(res, delta, finish='stop') {
  res.writeHead(200,{'content-type':'text/event-stream'});
  const emit=(body,reason)=>res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:0,model:'probe',
    choices:[{index:0,delta:body,finish_reason:reason}]})+'\n\n');
  emit(delta,null);emit({},finish);res.end('data: [DONE]\n\n');
}
async function main() {
  const a=cli('init',project);
  cli('init',other);
  const work=cli('work',project,'边带对照').work_id, workB=cli('work',other,'边带对照').work_id;
  const artifact=cli('register',project,path.join(core,'fixtures/uniform_tensor'));
  const connectionId=randomUUID().replaceAll('-','');
  function bind(nativeId) {
    const request={api:1,id:1,op:'session.bind',args:{work_id:work,runtime:'opencode',native_id:nativeId,connection_id:connectionId}};
    const result=spawnSync(python,['-B','-m','kosmox','api',project],{
      input:JSON.stringify(request)+'\n',cwd:core,env,encoding:'utf8',windowsHide:true
    });
    assert.equal(result.status,0,result.stderr);
    const response=JSON.parse(result.stdout);
    assert.equal(response.ok,true,JSON.stringify(response.error));
  }
  const mcpServers=[{name:'kosmox',command:python,args:['-B','-m','kosmox','mcp',project,work,'--connection',connectionId],env:[
    {name:'PYTHONPATH',value:core},{name:'PYTHONUTF8',value:'1'},{name:'PYTHONDONTWRITEBYTECODE',value:'1'}
  ]}];
  const updates=[],replay=[],requestId=randomUUID(),phrase='KX independent tool return';
  let toolResult='',toolName='',providerError='',providerCalls=0,denyTurn=false;
  let providerStarted;
  const heldRequest=new Promise(ok=>{providerStarted=ok;});
  const permissions = [];
  const server=http.createServer(async(req,res)=>{
    try {
      const body=[];for await(const chunk of req)body.push(chunk);
      const data=JSON.parse(Buffer.concat(body));
      providerCalls++;
      if (!data.tools?.length) return answer(res,{role:'assistant',content:'KosmoX review'});
      const userRequest=data.messages.filter(m=>m.role==='user').at(-1);
      if(JSON.stringify(userRequest).includes('KX wait for interrupt')) {providerStarted();return;}
      if(JSON.stringify(userRequest).includes('KX test provider login')) {
        res.writeHead(401,{'content-type':'application/json'});
        res.end(JSON.stringify({error:{code:'invalid_api_key',message:'Authentication required'}}));
        return;
      }
      const named=data.tools.map(t=>t.function.name);
      const direct=named.find(name=>name.endsWith('kosmox_run'));
      const codeMode=named.includes('execute') && data.messages.some(m=>JSON.stringify(m).includes('tools.kosmox.kosmox_run('));
      toolName=direct || (codeMode && 'tools.kosmox.kosmox_run');
      assert.ok(toolName,'Project MCP tool missing from OpenCode catalog: '+named.join(', '));
      const toolCallId=denyTurn?'kx_deny_receipt':'kx_run_receipt';
      const result=data.messages.find(m=>m.role==='tool' && m.tool_call_id===toolCallId);
      if (!result) {
        const args={artifact_id:artifact.artifact_id,revision:artifact.revision,harmonic:1,polarization:'all',request_id:denyTurn?'deny-'+requestId:requestId};
        const invocation=direct?args:{code:'return await tools.kosmox.kosmox_run('+JSON.stringify(args)+')'};
        return answer(res,{role:'assistant',tool_calls:[{index:0,id:toolCallId,type:'function',
          function:{name:direct || 'execute',arguments:JSON.stringify(invocation)}}]},'tool_calls');
      }
      toolResult=typeof result.content==='string'?result.content:JSON.stringify(result.content);
      return answer(res,{role:'assistant',content:phrase});
    } catch(error) {providerError=error.message;res.writeHead(400);res.end(error.message);}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const provider={kxlocal:{name:'Offline test',npm:'@ai-sdk/openai-compatible',
    options:{baseURL:'http://127.0.0.1:'+server.address().port+'/v1',apiKey:'offline-fixture'},models:{probe:{name:'Fixture'}}}};
  fs.writeFileSync(env.OPENCODE_CONFIG,JSON.stringify({model:'kxlocal/probe',small_model:'kxlocal/probe',enabled_providers:['kxlocal'],
    permission:'ask',provider}));
  const options={project,env,mcpServers,executable:process.env.KOSMOX_OPENCODE,
    onPermission(request) {
      permissions.push(request);
      const choice=request.options.find(option=>option.kind==='allow_once');
      assert.ok(choice,'Expected test permission with a one-time grant');
      return {outcome:{outcome:'selected',optionId:choice.optionId}};
    }};
  let first=createHarness('opencode',{...options,onUpdate:event=>updates.push(event)}), second;
  try {
    const session=await first.open();
    bind(session.native_id);
    const pending=first.prompt('在当前 Work 对指定输入的正一阶做方向性分析。');
    await assert.rejects(first.prompt('重复提交'),/正在回答/);
    const turn=await pending.catch(error=>{throw new Error([error.message,providerError].filter(Boolean).join(' '));});
    assert.equal(turn.stopReason,'end_turn');
    const runs=cli('show',project,work).runs;
    assert.equal(runs.length,1,'Tool result: '+toolResult.slice(0,350));
    const receipt=cli('show',project,work,runs[0]);
    assert.ok(toolResult.includes(receipt.run_id),'Runtime did not receive the actual Run id');
    assert.ok(toolResult.includes(receipt.output.revision),'Runtime did not receive the actual output revision');
    assert.equal(receipt.project_id,a.project_id);assert.equal(receipt.work_id,work);
    assert.equal(receipt.input.revision,artifact.revision);assert.equal(receipt.request_id,requestId);
    assert.equal(receipt.session_ref.native_id,session.native_id);
    assert.ok(Math.abs(receipt.result.directionality + 0.0396767529953359)<1e-12);
    assert.deepEqual(cli('show',other,workB).runs,[]);
    assert.ok(updates.some(u=>u.type==='tool' && u.status==='completed'));
    assert.equal(permissions.length,1,'Expected a native permission round trip');
    const emitted=updates.filter(u=>u.type==='text').map(u=>u.text).join('');
    assert.ok(emitted.includes(phrase));
    await first.close();
    const before=providerCalls;
    second=createHarness('opencode',{...options,onPermission:undefined,onUpdate:event=>replay.push(event)});
    const recovered=await second.open(session.native_id);
    bind(recovered.native_id);
    assert.equal(recovered.native_id,session.native_id);
    assert.ok(replay.some(u=>u.type==='user'));
    assert.ok(replay.filter(u=>u.type==='text').map(u=>u.text).join('').includes(phrase));
    assert.equal(providerCalls,before);
    assert.deepEqual(cli('show',project,work).runs,runs);
    denyTurn=true;
    await second.prompt('请尝试运行新的检查。');
    assert.deepEqual(cli('show',project,work).runs,runs,'Without a permission handler the tool must never run');
    const held=second.prompt('KX wait for interrupt');
    await providerStartedWithin(heldRequest);
    await second.cancel();
    const canceled=await held;
    assert.equal(canceled.stopReason,'cancelled');
    await assert.rejects(second.prompt('KX test provider login'),/OpenCode.+(登录|模型)/);
    console.log(JSON.stringify({passed:true,runtime:session.runtime,native_id:session.native_id,project_id:a.project_id,
      work_id:work,run_id:receipt.run_id,input_revision:artifact.revision,output_revision:receipt.output.revision,
      mcp_tool:toolName,completed_tool_updates:updates.filter(u=>u.type==='tool' && u.status==='completed').length,
      original_permission_requests:permissions.length,default_denied:true,cancel_stop_reason:canceled.stopReason,
      provider_401_reported:true,session_origin:receipt.session_ref.native_id,
      recovered_without_resubmit:true,provider:'loopback deterministic driver',temporary:tmp},null,2));
  } finally {
    await first.close();
    if(second) await second.close();
    server.closeAllConnections();server.close();
  }
}
async function providerStartedWithin(started) {
  let timer;
  try {
    await Promise.race([started,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Waiting prompt did not reach the provider')),10000);})]);
  } finally {clearTimeout(timer);}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
