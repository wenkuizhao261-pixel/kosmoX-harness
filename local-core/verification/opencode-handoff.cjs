'use strict';

// node opencode-handoff.cjs [syntheticProjectDir [workId runId]]
// KOSMOX_OPENCODE can override the path of the Windows OpenCode CLI.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const project = fs.realpathSync(process.argv[2] || path.join(__dirname, '../../outputs/first-local-run/A'));
const binary = process.env.KOSMOX_OPENCODE || 'E:/kosmox-opencode-native-2.2.5/app/resources/opencode-cli.exe';
const records = path.join(project, '.kosmox');
function chooseId(directory, requested) {
  const ids = fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^[0-9a-f]{32}$/.test(entry.name)).map(entry => entry.name);
  if (requested) assert.ok(ids.includes(requested), 'The requested identity must belong to the selected project');
  else assert.equal(ids.length, 1, 'Supply the Work and Run ids to select a record');
  return requested || ids[0];
}
const work = chooseId(path.join(records, 'works'), process.argv[3]);
const runs = path.join(records, 'works', work, 'runs');
const run = chooseId(runs, process.argv[4]);
const targets = [path.join(records, 'guides', 'STANDARD.md'), path.join(records, 'guides', 'SKILL.md'),
  path.join(runs, run, 'final', 'receipt.json'), path.join(runs, run, 'final', 'output.json')];

function isolatedEnvironment(home) {
  const env = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, ComSpec: process.env.ComSpec,
    PATH: path.join(process.env.SystemRoot, 'System32'), USERPROFILE: home, HOME: home,
    LOCALAPPDATA: path.join(home,'local'), APPDATA:path.join(home,'roaming'),
    TEMP:path.join(home,'tmp'), TMP:path.join(home,'tmp'),
    XDG_CONFIG_HOME:path.join(home,'config'), XDG_DATA_HOME:path.join(home,'data'),
    XDG_STATE_HOME:path.join(home,'state'), XDG_CACHE_HOME:path.join(home,'cache'),
    OPENCODE_CONFIG:path.join(home,'probe.json'), OPENCODE_DISABLE_PROJECT_CONFIG:'1',
    OPENCODE_DISABLE_DEFAULT_PLUGINS:'1', OPENCODE_DISABLE_MODELS_FETCH:'1',
    OPENCODE_DISABLE_AUTOUPDATE:'1', OPENCODE_DISABLE_CLAUDE_CODE:'1', GIT_CONFIG_NOSYSTEM:'1',
    HTTP_PROXY:'http://127.0.0.1:1', HTTPS_PROXY:'http://127.0.0.1:1', ALL_PROXY:'http://127.0.0.1:1',
    NO_PROXY:'127.0.0.1,localhost', DO_NOT_TRACK:'1', CI:'1' };
  for(const key of ['TEMP','APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_STATE_HOME','XDG_CACHE_HOME'])
    fs.mkdirSync(env[key],{recursive:true});
  return env;
}

function startACP(env, updates) {
  const child = spawn(binary, ['acp'], {cwd:project, env, windowsHide:true, stdio:['pipe','pipe','pipe']});
  const pending = new Map();
  let nextId = 0, stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-1000); });
  const send = value => child.stdin.write(JSON.stringify(value) + '\n');
  readline.createInterface({input:child.stdout}).on('line', line => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.method === 'session/update') updates.push(msg.params.update);
    if (msg.method && msg.id != null)
      send({jsonrpc:'2.0',id:msg.id,error:{code:-32601,message:'No ACP client filesystem or permission grants'}});
    const waiter = pending.get(msg.id);
    if (!msg.method && waiter) {
      pending.delete(msg.id);
      clearTimeout(waiter.timer);
      if(msg.error) waiter.reject(new Error(JSON.stringify(msg.error)));
      else waiter.resolve(msg.result);
    }
  });
  function stopPending(error) {
    for (const item of pending.values()) {clearTimeout(item.timer);item.reject(error);}
    pending.clear();
  }
  child.on('error',stopPending);
  child.on('exit',code=>stopPending(new Error('OpenCode exited '+code+' '+stderr)));
  return {child, call(method, params) {
    const id=++nextId;
    return new Promise((resolve,reject) => {
      const timer=setTimeout(()=>reject(new Error(method+' timed out '+stderr)),30000);
      pending.set(id,{resolve,reject,timer});
      send({jsonrpc:'2.0',id,method,params});
    });
  }};
}

function sendCompletion(response, delta, reason) {
  response.writeHead(200,{'Content-Type':'text/event-stream'});
  const chunk=(change,finish)=>'data: '+JSON.stringify({
    id:'offline',object:'chat.completion.chunk',created:0,model:'probe',
    choices:[{index:0,delta:change,finish_reason:finish}]
  })+'\n\n';
  response.end(chunk(delta,null)+chunk({},reason)+'data: [DONE]\n\n');
}

async function main() {
  const meta=JSON.parse(fs.readFileSync(path.join(records,'project.json'),'utf8'));
  const observed=new Map(), issued=new Set(), updates=[];
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'kosmox-opencode-handoff-'));
  const env=isolatedEnvironment(profile);
  // The provider gets file paths only. The observer receives the file text exclusively
  // from tool-role messages emitted by OpenCode on its next completion request.
  const server=http.createServer(async(request,response)=>{
    try {
      assert.equal(request.url,'/v1/chat/completions');
      const chunks=[]; for await(const chunk of request) chunks.push(chunk);
      const payload=JSON.parse(Buffer.concat(chunks));
      const tool=payload.tools?.find(entry=>entry.function?.name==='read');
      if (!tool) return sendCompletion(response,{role:'assistant',content:'KosmoX handoff'},'stop');
      for(const message of payload.messages.filter(entry=>entry.role==='tool')) {
        if (!issued.has(message.tool_call_id)) continue;
        const content=Array.isArray(message.content)
          ? message.content.map(part=>part.text || '').join('\n') : message.content;
        observed.set(message.tool_call_id,content);
      }
      const index=observed.size;
      if(index===targets.length) return sendCompletion(response,{role:'assistant',content:'Reading complete.'},'stop');
      const id='read_kx_'+index;
      assert.ok(!issued.has(id),'Missing native tool result for '+id);
      issued.add(id);
      sendCompletion(response,{role:'assistant',tool_calls:[{index:0,id,type:'function',
        function:{name:'read',arguments:JSON.stringify({path:targets[index]})}}]},'tool_calls');
    } catch(error) {
      response.writeHead(400);response.end(error.message);
    }
  });
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  const model='kxlocal/probe';
  const baseURL='http://127.0.0.1:'+server.address().port+'/v1';
  fs.writeFileSync(env.OPENCODE_CONFIG,JSON.stringify({
    model,small_model:model,enabled_providers:['kxlocal'],permission:{'*':'deny',read:'allow'},
    provider:{kxlocal:{name:'Offline fixture',npm:'@ai-sdk/openai-compatible',options:{baseURL,apiKey:'fixture'},
      models:{probe:{name:'Offline tool driver'}}}}
  }));
  const acp=startACP(env,updates);
  try {
    const hello=await acp.call('initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'kosmox-handoff',version:'1'}});
    const session=await acp.call('session/new',{cwd:project,mcpServers:[]});
    const turn=await acp.call('session/prompt',{sessionId:session.sessionId,prompt:[{type:'text',text:'Read the pinned KosmoX project guidance and the saved result from its original work.'}]});
    assert.equal(turn.stopReason,'end_turn');
    assert.equal(observed.size,targets.length,'Expected four native Read results; saw '+JSON.stringify(updates.map(u=>[u.sessionUpdate,u.title,u.status])));
    const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
    const contents=targets.map((file,index)=>{
      const actual=observed.get('read_kx_'+index);
      const lines=[...actual.matchAll(/^\s*\d+:\s?(.*)$/gm)].map(match=>match[1].replace(/\r$/,''));
      assert.ok(lines.length,'No numbered file content in '+file+' response: '+actual.slice(0,350));
      const text=lines.join('\n').trimEnd();
      assert.equal(text,fs.readFileSync(file,'utf8').replace(/\r\n/g,'\n').trimEnd(),'Partial or mismatched tool result '+file);
      return text;
    });
    const receipt=JSON.parse(contents[2]),output=JSON.parse(contents[3]);
    assert.equal(receipt.run_id,run); assert.equal(receipt.work_id,work);
    assert.equal(receipt.project_id,meta.project_id); assert.equal(output.project_id,meta.project_id);
    assert.equal(receipt.status,'succeeded'); assert.equal(output.produced_by,run);
    assert.equal(output.artifact_id,receipt.output.artifact_id); assert.deepEqual(output.result,receipt.result);
    assert.equal(sha256(fs.readFileSync(targets[3])),receipt.output.revision);
    for(const file of targets.slice(0,2)) assert.equal(sha256(fs.readFileSync(file)),meta.guides[path.basename(file)]);
    const completed=new Set(updates.filter(u=>u.sessionUpdate==='tool_call_update' && u.status==='completed').map(u=>u.toolCallId));
    assert.ok(completed.size>=4,'Expected ACP notifications for completed tools');
    console.log(JSON.stringify({passed:true,runtime:hello.agentInfo,session_id:session.sessionId,provider:'loopback-tool-driver',profile,
      project_id:receipt.project_id,work_id:receipt.work_id,run_id:receipt.run_id,input:receipt.input,
      output:receipt.output,directionality:receipt.result.directionality,pinned_guides:meta.guides,
      verified_native_reads:targets.map(file=>path.relative(project,file)),completed_tool_calls:completed.size},null,2));
  } finally {
    acp.child.stdin.end();const timer=setTimeout(()=>acp.child.kill(),750);timer.unref();
    server.closeAllConnections();server.close();
  }
}
main().catch(error=>{console.error(JSON.stringify({passed:false,error:error.message}));process.exitCode=1;});
