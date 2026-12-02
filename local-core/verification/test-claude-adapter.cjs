'use strict';
// Real native CLI, fresh profiles, local Anthropic Messages fixture.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const os=require('node:os');
const {randomUUID}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {createClaude}=require('../harness/claude.cjs');

const core=path.resolve(__dirname,'..'), temp=fs.mkdtempSync(path.join(os.tmpdir(),'kx-cl-'));
const home=path.join(temp,'profile'), project=path.join(temp,'project');
for(const p of [home,project]) fs.mkdirSync(p);
const marker='kx-marker-'+randomUUID();
let requested=0, recovered=false, sawTool=false, denied=false, blocking, seenBlock;
const startedBlock=new Promise(resolve=>{seenBlock=resolve;});
const env={PATH:process.env.PATH, SystemRoot:process.env.SystemRoot, WINDIR:process.env.WINDIR, ComSpec:process.env.ComSpec,
  HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,TMP:home,TEMP:home,CLAUDE_CONFIG_DIR:path.join(home,'claude'),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1', DISABLE_AUTOUPDATER:'1', DO_NOT_TRACK:'1',
  ANTHROPIC_API_KEY:'local-acceptance-fixture',ANTHROPIC_MODEL:'claude-sonnet-4-6',
  HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',ALL_PROXY:'http://127.0.0.1:1',NO_PROXY:'localhost,127.0.0.1'};
if(process.env.KOSMOX_CLAUDE) env.KOSMOX_CLAUDE=process.env.KOSMOX_CLAUDE;
const native='E:/ClaudeCode/npm-global/node_modules/@anthropic-ai/claude-code/bin/claude.exe';
const executable=env.KOSMOX_CLAUDE || (fs.existsSync(native)?native:undefined);
if(fs.existsSync('D:/Program Files/Git/bin/bash.exe')) env.CLAUDE_CODE_GIT_BASH_PATH='D:/Program Files/Git/bin/bash.exe';
const python=process.env.KOSMOX_PYTHON || path.join(core,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
function cli(...args) {
  const call=spawnSync(python,['-B','-m','kosmox',...args],{cwd:core,env,encoding:'utf8',windowsHide:true});
  assert.equal(call.status,0,call.stderr);
  return JSON.parse(call.stdout);
}
cli('init',project);
const work=cli('work',project,'Local verification').work_id;
const mcpServers=[{name:'kosmox',command:python,args:['-B','-m','kosmox','mcp',project,work],
  env:[{name:'PYTHONPATH',value:core}]}];

function message(res, data, content, stop) {
  const msg={id:'msg_'+randomUUID(),type:'message',role:'assistant',model:data.model,content:[],stop_reason:null,
    stop_sequence:null,usage:{input_tokens:12,output_tokens:6}};
  if (!data.stream) {res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({...msg,content:[content],stop_reason:stop}));}
  res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});
  const emit=(event,body)=>res.write('event: '+event+'\ndata: '+JSON.stringify({type:event,...body})+'\n\n');
  emit('message_start',{message:msg});
  const isTool=content.type==='tool_use';
  emit('content_block_start',{index:0,content_block:isTool?{...content,input:{}}:{type:'text',text:''}});
  emit('content_block_delta',{index:0,delta:isTool?{type:'input_json_delta',partial_json:JSON.stringify(content.input)}:{type:'text_delta',text:content.text}});
  emit('content_block_stop',{index:0});
  emit('message_delta',{delta:{stop_reason:stop,stop_sequence:null},usage:{output_tokens:6}});
  emit('message_stop',{});res.end();
}
const receipts=[];
const server=http.createServer(async(req,res)=>{
  try{
    if (req.url.startsWith('/v1/messages/count_tokens')) {res.writeHead(200,{'content-type':'application/json'});return res.end('{"input_tokens":10}');}
    if (!req.url.startsWith('/v1/messages')) {res.writeHead(404);return res.end();}
    let raw='';for await(const chunk of req) raw+=chunk;
    const data=JSON.parse(raw), history=data.messages, serialized=JSON.stringify(history);
    requested++;
    const last=history.at(-1)?.content;
    const text=typeof last==='string'?last:(last||[]).map(b=>b.text || '').join(' ');
    const toolResult=Array.isArray(last)?last.find(b=>b.type==='tool_result'):null;
    const toolName=data.tools?.find(t=>t.name.endsWith('kosmox_context'))?.name;
    if (text.includes('KX_BLOCK')) {blocking=res;seenBlock();return;}
    if (text.includes('KX_RESUME')) {recovered=serialized.includes(marker);return message(res,data,{type:'text',text:'HISTORY '+(recovered?'OK':'MISSING')},'end_turn');}
    if (toolResult && serialized.includes(marker)) {
      receipts.push({is_error:!!toolResult.is_error,tool_use_id:toolResult.tool_use_id});
      if(toolResult.is_error) denied=true; else sawTool=true;
      return message(res,data,{type:'text',text:'tool checked'},'end_turn');
    }
    if (text.includes('KX_TOOL') && toolName) return message(res,data,{type:'tool_use',id:'toolu_'+randomUUID(),name:toolName,input:{}},'tool_use');
    return message(res,data,{type:'text',text:text.includes('KX_TOOL')?'tool absent':marker},'end_turn');
  }catch(e){res.writeHead(500);res.end(e.message);}
});
async function main(){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  env.ANTHROPIC_BASE_URL='http://127.0.0.1:'+server.address().port;
  const update=[], approvals=[];
  let runtime=createClaude({project,env,executable,mcpServers,onUpdate:x=>update.push(x),onPermission:async req=>{
    approvals.push(req.toolCall.title);
    return {outcome:{outcome:'selected',optionId:'once'}};
  }});
  try{
    const opened=await runtime.open();
    const initial=await runtime.prompt('KX_FIRST');
    assert.equal(initial.stopReason,'end_turn');
    assert.ok(update.some(m=>m.type==='text' && m.text.includes(marker)));
    await runtime.prompt('KX_TOOL');
    assert.ok(update.some(m=>m.type==='tool'),'No real tool event');
    assert.ok(approvals.length===1,'Expected one native permission request; got '+approvals.length);
    assert.ok(sawTool,'The allowed call must have executed successfully');
    await runtime.close();
    const other=path.join(temp,'another-project');
    fs.mkdirSync(other);
    const unused=createClaude({project:other,env,executable});
    const empty=await unused.open();
    await unused.close();
    const emptyReceiver=createClaude({project:other,env,executable});
    const beforeEmpty=requested;
    try {
      await assert.rejects(async()=>{
        await emptyReceiver.open(empty.native_id);
        await emptyReceiver.prompt('KX_RESUME');
      },'The CLI must not silently replace an empty, unpersisted session with a different one');
    } finally {await emptyReceiver.close();}
    assert.equal(requested,beforeEmpty);
    const outsider=createClaude({project:other,env,executable});
    const beforeWrongScope=requested;
    try {
      await assert.rejects(async()=>{
        await outsider.open(opened.native_id);
        await outsider.prompt('KX_RESUME');
      },'A different project must not resume the first project conversation');
    } finally { await outsider.close(); }
    assert.equal(requested,beforeWrongScope,'A wrong-project resume must fail before sending any model input');
    runtime=createClaude({project,env,executable,mcpServers,onUpdate:x=>update.push(x)});
    const restored=await runtime.open(opened.native_id);
    assert.equal(restored.native_id,opened.native_id);
    await runtime.prompt('KX_RESUME');
    assert.ok(recovered,'Native session did not pass its first turn to the resumed model');
    await runtime.prompt('KX_TOOL');
    assert.ok(denied,'The adapter must refuse permission requests when no callback is installed');
    const busy=runtime.prompt('KX_BLOCK');
    await startedBlock;await runtime.cancel();
    const cancelled=await busy;assert.equal(cancelled.stopReason,'cancelled');
    blocking?.destroy();
    console.log(JSON.stringify({passed:true,session:opened.native_id,requests:requested,recovered,approvals,toolResults:receipts,
      toolUsable:sawTool,cancelled:cancelled.stopReason,historyReplay:opened.capabilities.historyReplay}));
  } finally{await runtime.close();}
}
const timer=setTimeout(()=>{console.error('CLI verification timed out');blocking?.destroy();process.exit(1);},75000);
main().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>{clearTimeout(timer);server.closeAllConnections();server.close();});
