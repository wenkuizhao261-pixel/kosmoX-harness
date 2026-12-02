'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');

const LIMIT = 4 * 1024 * 1024;
const CANCELLED = { outcome: { outcome: 'cancelled' } };

function executableFor(env) {
  if (env.KOSMOX_OPENCODE) return env.KOSMOX_OPENCODE;
  if (process.platform !== 'win32') return 'opencode';
  const folders = (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  for (const folder of folders) {
    for (const name of ['opencode.exe','opencode-cli.exe']) {
      const file = path.join(folder.replace(/^"|"$/g, ''),name);
      if (fs.existsSync(file)) return file;
    }
  }
  const installed = env.LOCALAPPDATA && path.join(env.LOCALAPPDATA,'Programs','OpenCode','resources','opencode-cli.exe');
  if (installed && fs.existsSync(installed)) return installed;
  const local = 'E:/kosmox-opencode-native-2.2.5/app/resources/opencode-cli.exe';
  return fs.existsSync(local) ? local : 'opencode.exe';
}

function readableError(error, method) {
  const info = [error.message, typeof error.data === 'string' ? error.data : JSON.stringify(error.data || {})].join(' ');
  if (/authenticat|\b(401|403)\b|api.?key|credentials|unauthorized|登录/i.test(info) || error.code === -32000) {
    return new Error('OpenCode 需要可用的模型和登录配置。请在本机 OpenCode 中确认提供方、模型和登录状态。');
  }
  if (method === 'session/load') return new Error('OpenCode 无法读取这条原生会话。请核对当前本机配置和原生会话 ID。');
  return new Error('OpenCode 未完成请求（' + method + '，' + (error.code ?? 'unknown') + '）。请在本机 OpenCode 检查模型或会话状态。');
}

function createOpenCode({ project, onUpdate = () => {}, onPermission, env = process.env, executable, mcpServers = [] }) {
  const cwd = fs.realpathSync(project);
  if (!fs.statSync(cwd).isDirectory()) throw new Error('请选择本地项目目录。');
  const program = executable || executableFor(env);
  const pending = new Map();
  const permissions = new Set();
  let readyDir;
  const markers=[];
  function serversForSession() {
    return mcpServers.map((value,index)=>{
      if (!value.command) return value;
      readyDir ||= fs.mkdtempSync(path.join(os.tmpdir(),'kosmox-mcp-ready-'));
      const marker=path.join(readyDir,String(index));
      markers.push(marker);
      const runtimeEnv = (value.env || []).filter(pair=>pair.name!=='ELECTRON_RUN_AS_NODE');
      if (process.versions.electron) runtimeEnv.push({name:'ELECTRON_RUN_AS_NODE',value:'1'});
      return {...value,command:process.execPath,args:[path.join(__dirname,'mcp-ready.cjs'),marker,value.command,...(value.args || [])],env:runtimeEnv};
    });
  }
  async function waitForLocalTools() {
    const deadline=Date.now()+20000;
    while(markers.some(marker=>!fs.existsSync(marker))) {
      if (stopped) throw stopped;
      if (Date.now()>=deadline) throw new Error('OpenCode 尚未取得本地科研工具清单，请确认 KosmoX 的 Python 环境。');
      await delay(25);
    }
    // ACP 1 has no provider catalog-ready event. Allow the already delivered list
    // to propagate from the MCP client to OpenCode's prompt catalog.
    if(markers.length) await delay(120);
    if(stopped) throw stopped;
  }
  let child, stopped, ended, setup, opening, session, capabilities, agentInfo, promptBusy = false, nextId = 0;
  let linePieces = [], lineLength = 0;
  const emit = event => { try { onUpdate(event); } catch { /* UI callback cannot corrupt ACP state. */ } };

  function stop(error) {
    if (stopped) return;
    stopped = error;
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(error); }
    pending.clear();
    permissions.clear();
    linePieces = [];
    lineLength = 0;
    if (!closing) emit({ type:'error', text:error.message });
  }
  let closing = false;
  function send(message) {
    if (stopped) throw stopped;
    const data = JSON.stringify({jsonrpc:'2.0', ...message})+'\n';
    const bytes = Buffer.byteLength(data);
    if (bytes > LIMIT || child.stdin.writableLength + bytes > LIMIT * 2) throw new Error('单次发送的内容超过 OpenCode 适配器的消息上限。');
    child.stdin.write(data);
  }
  function rpc(method, params, timeout = 30000) {
    if (stopped) return Promise.reject(stopped);
    return new Promise((resolve,reject) => {
      const id = ++nextId;
      const timer = timeout ? setTimeout(() => {
        pending.delete(id);
        const error = new Error('OpenCode 未及时响应 '+method+'。');
        stop(error); child.kill(); reject(error);
      },timeout) : null;
      pending.set(id,{resolve,reject,timer,method});
      try { send({id,method,params}); }
      catch (err) { clearTimeout(timer);pending.delete(id);reject(err); }
    });
  }
  function handleUpdate({ sessionId, update: u } = {}) {
    if (!u || (session && session !== sessionId)) return;
    const common = {native_id:sessionId};
    switch (u.sessionUpdate) {
      case 'agent_message_chunk':
      case 'user_message_chunk':
        if (u.content?.type === 'text') emit({...common,type:u.sessionUpdate === 'user_message_chunk' ? 'user' : 'text',text:u.content.text});
        break;
      case 'tool_call':
      case 'tool_call_update':
        emit({...common,type:'tool',tool_id:u.toolCallId,title:u.title,kind:u.kind,status:u.status,
          text:u.title || u.status || '工具', ...(u.content ? {content:u.content} : {})});
        break;
      default:
        emit({...common,type:'status',text:u.sessionUpdate});
    }
  }
  async function requestPermission(id, params) {
    if (!session || params.sessionId !== session || !onPermission || permissions.size >= 16) {
      send({id,result:CANCELLED}); return;
    }
    const token = {id};
    permissions.add(token);
    let result=CANCELLED;
    try {
      const chosen = (await onPermission(params))?.outcome;
      if (chosen?.outcome === 'selected' && params.options?.some(o => o.optionId === chosen.optionId)) {
        result = {outcome:{outcome:'selected',optionId:chosen.optionId}};
      }
    } catch { /* denying is the ACP fallback */ }
    if (permissions.delete(token) && !stopped) send({id,result});
  }
  function onMessage(m) {
    if (m.method === 'session/update') { handleUpdate(m.params); return; }
    if (m.method) {
      if (m.id == null) return;
      if (m.method === 'session/request_permission') {
        requestPermission(m.id,m.params).catch(() => {});
      } else send({id:m.id,error:{code:-32601,message:'Client method unavailable'}});
      return;
    }
    const wait = pending.get(m.id);
    if (!wait) return;
    pending.delete(m.id); clearTimeout(wait.timer);
    if (m.error) wait.reject(readableError(m.error,wait.method));
    else wait.resolve(m.result);
  }
  function parseChunk(chunk) {
    if (stopped) return;
    try {
      let cursor = 0;
      while (cursor < chunk.length) {
        const newline = chunk.indexOf(10,cursor), end = newline < 0 ? chunk.length : newline;
        const part = chunk.subarray(cursor,end);
        lineLength += part.length;
        if (lineLength > LIMIT) throw new Error();
        linePieces.push(part);
        if (newline < 0) break;
        const text = Buffer.concat(linePieces,lineLength).toString('utf8').trim();
        linePieces=[]; lineLength=0; cursor=newline+1;
        if (text) onMessage(JSON.parse(text));
      }
    } catch {
      stop(new Error('OpenCode 返回了无法解析或过大的 ACP 消息。'));child.kill();
    }
  }
  function connect() {
    if (setup) return setup;
    child = spawn(program,['acp'],{cwd,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
    ended = new Promise(resolve=>child.once('close',resolve));
    child.once('error', () => stop(new Error('无法启动本机 OpenCode。请确认可执行文件位置或设置 KOSMOX_OPENCODE。')));
    child.once('close', () => stop(new Error('OpenCode 连接已关闭，可按原生会话 ID 重连。')));
    child.stdin.on('error',()=>stop(new Error('OpenCode 的输入连接已断开。')));
    child.stderr.resume();
    child.stdout.on('data',parseChunk);
    setup=rpc('initialize',{protocolVersion:1,clientInfo:{name:'KosmoX',version:'0.1'},clientCapabilities:{}}).then(hello=>{
      if (hello?.protocolVersion !== 1) throw new Error('此版本的 OpenCode 无法协商 ACP 1。');
      capabilities=hello.agentCapabilities || {}; agentInfo=hello.agentInfo;
    });
    return setup;
  }
  async function open(nativeId) {
    if (stopped || closing) throw stopped || new Error('OpenCode 连接已关闭。');
    if (opening) throw new Error('OpenCode 正在打开会话。');
    if (session) {
      if (nativeId && nativeId !== session) throw new Error('此连接已绑定另一条原生会话。');
      return {native_id:session,runtime:agentInfo,capabilities};
    }
    opening=true;
    try {
      await connect();
      const servers=serversForSession();
      if (nativeId) {
        if (!capabilities.loadSession) throw new Error('此 OpenCode 不支持加载原生会话。');
        await rpc('session/load',{sessionId:nativeId,cwd,mcpServers:servers});
        session=nativeId;
      } else {
        const result=await rpc('session/new',{cwd,mcpServers:servers});
        if (!result?.sessionId) throw new Error('OpenCode 未返回原生会话 ID。');
        session=result.sessionId;
      }
      await waitForLocalTools();
      return {native_id:session,runtime:agentInfo,capabilities};
    } catch(error) {
      await close();
      throw error;
    } finally {opening=false;}
  }
  async function prompt(text) {
    if (!session || opening || closing || stopped) throw stopped || new Error('请先打开 OpenCode 会话。');
    if (promptBusy) throw new Error('当前会话正在回答，可先等待或停止本轮。');
    if (typeof text !== 'string' || !text.trim()) throw new Error('请输入要发送的内容。');
    promptBusy=true;
    try {
      return await rpc('session/prompt',{sessionId:session,prompt:[{type:'text',text}]},0);
    } catch (error) {
      if (!stopped) emit({type:'error',text:error.message,native_id:session});
      throw error;
    } finally {promptBusy=false;}
  }
  async function cancel() {
    if (!session || !promptBusy || stopped || closing) return;
    for (const token of permissions) { permissions.delete(token); send({id:token.id,result:CANCELLED}); }
    send({method:'session/cancel',params:{sessionId:session}});
  }
  async function close() {
    if (closing) return ended;
    closing=true;
    if (!child) { stop(new Error('OpenCode 连接已关闭。')); return; }
    if (!stopped) {
      try {
        for (const token of permissions) send({id:token.id,result:CANCELLED});
        if (promptBusy && session) send({method:'session/cancel',params:{sessionId:session}});
      } catch { /* connection is already shutting down */ }
      stop(new Error('OpenCode 连接已关闭。'));
    }
    child.stdin.end();
    const timer=setTimeout(()=>child.kill(),1200);
    try { await ended; } finally {
      clearTimeout(timer);
      if(readyDir) {
        for(const marker of markers) {try {fs.unlinkSync(marker);} catch {}}
        try {fs.rmdirSync(readyDir);} catch {}
      }
    }
  }
  return {open,prompt,cancel,close};
}
module.exports={createOpenCode};
