'use strict';

const {spawn} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');

const MAX_LINE = 8 * 1024 * 1024;
const safeMessage = (method, code) => new Error(`Codex 未完成 ${method}（${code ?? '协议错误'}）。`);

function mcpArgs(project, servers) {
  if (!servers.length) return [];
  if (servers.length !== 1 || servers[0].name !== 'kosmox') throw new Error('科研连接需要当前 Work 的 kosmox 服务。');
  const {command, args, env = []} = servers[0];
  if (typeof command !== 'string' || !command || !Array.isArray(args) || args.some(v => typeof v !== 'string'))
    throw new Error('科研工具的启动参数无效。');
  const stringify = JSON.stringify;
  const fields = ['command = ' + stringify(command), 'args = [' + args.map(a => stringify(a)).join(',') + ']',
    'cwd = ' + stringify(project), 'enabled = true', 'required = true'];
  if (env.length) {
    const entries = env.map(({name,value}) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || typeof value !== 'string') throw new Error('科研工具的环境配置无效。');
      return stringify(name) + ' = ' + stringify(value);
    });
    fields.push('env = {' + entries.join(',') + '}');
  }
  return ['-c', 'mcp_servers.kosmox={' + fields.join(',') + '}'];
}

function createCodex({project, onUpdate = () => {}, onPermission, env = process.env, executable, mcpServers = []}) {
  const cwd = fs.realpathSync(project);
  const program = executable || env.KOSMOX_CODEX || (process.platform === 'win32' ? 'codex.exe' : 'codex');
  const args = ['app-server','--listen','stdio://', ...mcpArgs(cwd,mcpServers)];
  const pending = new Map(), streamed = new Set(), boundTools = new Set();
  let child, ended, threadId, active, closed = false, opening = false, sequence = 0;
  let partial = '', chunkBytes = 0;
  const emit = (type,text,extra={}) => { try { onUpdate({type,text,native_id:threadId,...extra}); } catch {} };
  function send(frame) {
    const line = JSON.stringify(frame) + '\n';
    if (!child || closed || Buffer.byteLength(line) > MAX_LINE || child.stdin.writableLength > MAX_LINE)
      throw new Error('Codex 连接不可写或消息过大。');
    child.stdin.write(line);
  }
  function rpc(method, params) {
    const id = ++sequence;
    return new Promise((resolve,reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(safeMessage(method,'超时')); }, 25000);
      pending.set(id,{method,resolve,reject,timer});
      try { send({id,method,params}); } catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
    });
  }
  function fail(error) {
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(error); }
    pending.clear();
    if (active) { active.reject(error); active = null; }
  }
  function showItem(item, replay) {
    if (!item) return;
    if (item.type === 'userMessage') {
      const text = (item.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
      if (text) emit('user',text);
    } else if (item.type === 'agentMessage' && (replay || !streamed.has(item.id))) {
      if (item.text) emit('text',item.text);
    } else if (['mcpToolCall','commandExecution','fileChange','dynamicToolCall'].includes(item.type)) {
      emit('tool', item.tool || item.type,{tool_id:item.id,status:item.status || 'completed'});
    }
  }
  async function serverRequest({id,method,params}) {
    if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
      let decision = 'decline';
      if (onPermission && threadId && params.threadId === threadId && active) {
        const title = method.includes('commandExecution') ? (params.command || 'Codex 命令执行') : ('Codex 文件修改 ' + (params.grantRoot || cwd));
        const at = active;
        const result = await onPermission({toolCall:{title},options:[{optionId:'once',name:'仅此一次',kind:'allow_once'}]});
        if (active === at && !closed && result?.outcome?.outcome === 'selected' && result.outcome.optionId === 'once') decision = 'accept';
      }
      return {id,result:{decision}};
    }
    if (method === 'item/permissions/requestApproval') return {id,result:{permissions:{}}};
    if (method === 'mcpServer/elicitation/request') {
      // Accept calls already bound by the host to this Work. This narrow approval
      // covers only registered KosmoX tools, with no session-wide grant.
      const meta=params._meta || {};
      const allowed = threadId && active && params.threadId===threadId && params.turnId===active.turnId &&
        params.serverName==='kosmox' && params.mode==='form' && meta.codex_approval_kind==='mcp_tool_call' &&
        boundTools.has(meta.tool_name) && !Object.keys(params.requestedSchema?.properties || {}).length;
      return {id,result:allowed ? {action:'accept',content:{}} : {action:'decline'}};
    }
    return {id,error:{code:-32601,message:'Request unavailable in this client'}};
  }
  function receive(frame) {
    if (frame.id !== undefined && !frame.method) {
      const p = pending.get(frame.id); if (!p) return;
      clearTimeout(p.timer); pending.delete(frame.id);
      if (frame.error) p.reject(safeMessage(p.method,frame.error.code)); else p.resolve(frame.result);
      return;
    }
    if (frame.id !== undefined) {
      serverRequest(frame).then(reply => { if (!closed) send(reply); }).catch(() => {
        if (!closed) try { send({id:frame.id,error:{code:-32603,message:'Approval unavailable'}}); } catch {}
      }); return;
    }
    const p = frame.params || {};
    if (!threadId || p.threadId !== threadId) return;
    if (frame.method === 'item/agentMessage/delta') { streamed.add(p.itemId); emit('text',p.delta); }
    if (frame.method === 'item/completed') { showItem(p.item,false); streamed.delete(p.item?.id); }
    if (frame.method === 'item/started' && p.item?.type === 'mcpToolCall')
      emit('tool',p.item.tool || '科研工具',{tool_id:p.item.id,status:'running'});
    if (frame.method === 'turn/started' && active) { active.turnId = p.turn.id; emit('status','正在执行'); }
    if (frame.method === 'turn/completed' && active && (!active.turnId || p.turn.id === active.turnId)) {
      const turn = active; active = null; streamed.clear();
      if (p.turn.status === 'failed') {
        const error = safeMessage('turn',p.turn.error?.codexErrorInfo?.type || '模型或运行时错误');
        emit('error',error.message); turn.reject(error);
      } else turn.resolve({stopReason:p.turn.status === 'interrupted' ? 'cancelled' : 'end_turn',turn_id:p.turn.id,status:p.turn.status});
    }
  }
  function connect() {
    child = spawn(program,args,{cwd,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
    ended = new Promise(resolve => child.once('close',resolve));
    const disconnected = () => { const error = new Error('Codex 本机连接已断开。'); fail(error); };
    child.once('error',disconnected); child.once('close',disconnected);
    child.stdin.on('error',disconnected);
    child.stderr.resume();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      try {
        const pieces = chunk.split('\n');
        for (let i=0; i<pieces.length; i++) {
          partial += pieces[i]; chunkBytes += Buffer.byteLength(pieces[i]);
          if (chunkBytes > MAX_LINE) throw new Error('Codex 消息过大。');
          if (i < pieces.length-1) {
            if (partial.trim()) receive(JSON.parse(partial));
            partial='';chunkBytes=0;
          }
        }
      } catch { fail(new Error('Codex 返回了无效的协议消息。')); child.kill(); }
    });
  }
  async function open(nativeId) {
    if (closed || opening || (threadId && nativeId && nativeId !== threadId)) throw new Error('当前连接不能切换线程。');
    const capabilities={loadSession:true,interrupt:true};
    if (threadId) return {native_id:threadId,runtime:'codex',capabilities};
    opening = true;
    try {
      connect();
      await rpc('initialize',{clientInfo:{name:'kosmox',title:'KosmoX',version:'0.2.0'}});
      send({method:'initialized'});
      const reply = await rpc(nativeId?'thread/resume':'thread/start',nativeId?{threadId:nativeId,cwd}:{cwd});
      if (!reply.thread?.id || (nativeId && reply.thread.id !== nativeId)) throw new Error('Codex 线程身份不一致。');
      threadId = reply.thread.id;
      if (nativeId) {
        // The resume envelope can contain only the latest visible page. Read
        // the native thread's chronological item stream instead of caching turns.
        const cursors = new Set();
        let cursor;
        do {
          const page = await rpc('thread/items/list',{threadId,sortDirection:'asc',limit:100,...(cursor ? {cursor} : {})});
          for (const entry of page.data) showItem(entry.item,true);
          cursor = page.nextCursor;
          if (cursor && cursors.has(cursor)) throw new Error('Codex 返回了重复的历史游标。');
          if (cursor) cursors.add(cursor);
        } while (cursor);
      }
      if (mcpServers.length) {
        const until = Date.now()+18000;
        for (;;) {
          const listing = await rpc('mcpServerStatus/list',{threadId,serverName:'kosmox'});
          const server = listing.data?.find(s=>s.name==='kosmox');
          if (server && Object.keys(server.tools || {}).length) {
            for (const name of Object.keys(server.tools)) boundTools.add(name);
            break;
          }
          if (Date.now()>=until) throw new Error('Codex 未找到本地科研工具。');
          await delay(120);
        }
      }
      return {native_id:threadId,runtime:'codex',capabilities};
    } catch (error) { await close(); throw error; } finally {opening=false;}
  }
  async function prompt(text) {
    if (!threadId || closed || active || typeof text!=='string' || !text.trim()) throw new Error('请先打开空闲的 Codex 线程并提供问题。');
    let resolve,reject;
    const completion = new Promise((yes,no)=>{resolve=yes;reject=no;});
    completion.catch(()=>{});
    const task={resolve,reject,turnId:null}; active=task;
    try {
      const result=await rpc('turn/start',{threadId,input:[{type:'text',text}]});
      task.turnId=result.turn.id;
      if (task.cancelRequested && active===task) await cancel();
      return await completion;
    } finally {if (active===task) active=null;}
  }
  async function cancel() {
    if (!active || closed) return;
    if (!active.turnId) { active.cancelRequested=true; return; }
    await rpc('turn/interrupt',{threadId,turnId:active.turnId});
  }
  async function close() {
    if (closed) return ended;
    closed=true; fail(new Error('Codex 连接已关闭。'));
    if (!child) return;
    child.stdin.end();
    const timer=setTimeout(()=>child.kill(),1500);
    try { await ended; } finally {clearTimeout(timer);}
  }
  return {open,prompt,cancel,close};
}
module.exports={createCodex};
