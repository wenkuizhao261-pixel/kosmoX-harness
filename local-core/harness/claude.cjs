'use strict';

// Native CLI stream-json transport; the runtime keeps the transcript in its own project store.
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const LIMIT = 4 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function locate(env) {
  if (env.KOSMOX_CLAUDE) return env.KOSMOX_CLAUDE;
  if (process.platform !== 'win32') return 'claude';
  for (const base of (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean)) {
    for (const name of ['claude.exe','node_modules/@anthropic-ai/claude-code/bin/claude.exe']) {
      const candidate = path.join(base.replace(/^"|"$/g,''),name);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  throw new Error('找不到 Claude Code。请将可执行程序加入 PATH 或设置 KOSMOX_CLAUDE。');
}

function createClaude({project,env=process.env,executable,onUpdate=()=>{},onPermission,mcpServers=[]}) {
  const cwd = fs.realpathSync(project);
  let child, ended, session, ready=false, closed=false, failed, active, buffer=Buffer.alloc(0);
  const pending = new Map(), permissions = new Set();

  function fail(error) {
    failed ||= error;
    for (const {reject,timer} of pending.values()) {clearTimeout(timer);reject(failed);}
    pending.clear();
    if (active) { active.reject(failed); active=null; }
  }
  function send(obj) {
    if (!child || closed || failed) throw failed || new Error('Claude Code 未连接。');
    const line = JSON.stringify(obj)+'\n';
    if (Buffer.byteLength(line) > LIMIT || child.stdin.writableLength>LIMIT) throw new Error('消息超出上限。');
    child.stdin.write(line);
  }
  function control(subtype, fields={}) {
    const id=randomUUID();
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(id);reject(new Error('Claude Code 控制请求超时。'));},15000);
      pending.set(id,{resolve,reject,timer});
      try {send({type:'control_request',request_id:id,request:{subtype,...fields}});}
      catch(e){clearTimeout(timer);pending.delete(id);reject(e);}
    });
  }
  async function permission(id,request) {
    const deny={behavior:'deny',message:'未获本次授权'};
    let response=deny;
    const requestingTurn=active;
    permissions.add(id);
    try {
      if (onPermission && active && request.subtype==='can_use_tool') {
        const answer=await onPermission({sessionId:session,toolCall:{
          title:request.tool_name,toolCallId:request.tool_use_id,rawInput:request.input},
          options:[{optionId:'once',kind:'allow_once',name:'仅此一次'}]});
        if (active===requestingTurn && !requestingTurn.cancelled && answer?.outcome?.outcome==='selected' && answer.outcome.optionId==='once')
          response={behavior:'allow',updatedInput:request.input};
      }
    } finally {
      if (permissions.delete(id) && !closed && !failed) send({type:'control_response',response:{
        subtype:'success',request_id:id,response}});
    }
  }
  function receive(msg) {
    if (msg.type==='control_response') {
      const reply=msg.response, item=pending.get(reply?.request_id);
      if (!item) return;
      pending.delete(reply.request_id); clearTimeout(item.timer);
      if (reply.subtype==='success') item.resolve(reply.response); else item.reject(new Error('Claude Code 拒绝控制请求。'));
      return;
    }
    if (msg.type==='control_request') {
      if (permissions.size>=16 || msg.request.subtype!=='can_use_tool') {
        send({type:'control_response',response:{subtype:'error',request_id:msg.request_id,error:'Unsupported control request'}});
      } else permission(msg.request_id,msg.request).catch(()=>{});
      return;
    }
    if (msg.type==='control_cancel_request') { permissions.delete(msg.request_id);return; }
    if (msg.session_id && msg.session_id!==session) throw new Error('Claude Code 会话身份不匹配。');
    if (msg.type==='assistant' || msg.type==='user') {
      for (const block of msg.message?.content || []) {
        const common={native_id:session,...(msg.parent_tool_use_id?{parent_tool_use_id:msg.parent_tool_use_id}:{})};
        if (block.type==='text') onUpdate({...common,type:msg.type==='user'?'user':'text',text:block.text});
        if (block.type==='tool_use') onUpdate({...common,type:'tool',tool_id:block.id,title:block.name,status:'in_progress',text:block.name});
        if (block.type==='tool_result') onUpdate({...common,type:'tool',tool_id:block.tool_use_id,
          status:block.is_error?'failed':'completed',text:block.is_error?'工具失败':'工具完成'});
      }
    }
    if (msg.type==='result' && active) {
      const task=active;active=null;
      if (task.cancelled) task.resolve({stopReason:'cancelled'});
      else if (msg.is_error || msg.subtype!=='success') task.reject(new Error('Claude Code 本轮未完成：'+String(msg.result || msg.subtype).slice(0,350)));
      else task.resolve({stopReason:'end_turn'});
    }
  }
  async function open(id) {
    if (closed || failed || child || (id && !UUID.test(id))) throw new Error('Claude Code 会话参数或连接状态无效。');
    session=id || randomUUID();
    const servers=Object.fromEntries(mcpServers.map(s=>[s.name,{type:'stdio',command:s.command,args:s.args || [],env:Object.fromEntries((s.env || []).map(e=>[e.name,e.value]))}]));
    const args=['--print','--verbose','--input-format','stream-json','--output-format','stream-json',
      '--replay-user-messages','--permission-prompt-tool','stdio','--permission-mode','default',
      '--strict-mcp-config','--mcp-config',JSON.stringify({mcpServers:servers}), ...(id?['--resume',id]:['--session-id',session])];
    const program=executable || locate(env);
    child=spawn(/\.(c?js|mjs)$/i.test(program)?'node':program,/\.(c?js|mjs)$/i.test(program)?[program,...args]:args,
      {cwd,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
    ended=new Promise(resolve=>child.once('close',resolve));
    child.once('error',error=>fail(error));
    child.once('close',()=>fail(new Error('Claude Code 连接已结束。')));
    child.stdin.on('error',e=>fail(e));
    child.stderr.resume();
    child.stdout.on('data',data=>{
      try{
        buffer=Buffer.concat([buffer,data]);
        for (let nl;(nl=buffer.indexOf(10))>=0;) {
          if (nl>LIMIT) throw new Error('Claude Code 响应过大。');
          const line=buffer.subarray(0,nl); buffer=buffer.subarray(nl+1);
          if (line.length) receive(JSON.parse(line));
        }
        if (buffer.length>LIMIT) throw new Error('Claude Code 响应过大。');
      } catch(error){ fail(error);child.kill(); }
    });
    try {
      await control('initialize');
      if (mcpServers.length) {
        const until=Date.now()+20000;
        for (;;) {
          const status=await control('mcp_status');
          if (mcpServers.every(s=>status.mcpServers?.some(v=>v.name===s.name && v.status==='connected'))) break;
          if (Date.now()>until) throw new Error('Claude Code 的项目 MCP 未就绪。');
          await new Promise(resolve=>setTimeout(resolve,150));
        }
      }
      ready=true;
      return {native_id:session,runtime:{name:'Claude Code'},capabilities:{
        resume:true,historyReplay:false,sessionPersistence:'after-first-turn'}};
    } catch(e){await close();throw e;}
  }
  function prompt(text) {
    if (!ready || closed || failed || active || typeof text!=='string' || !text.trim()) return Promise.reject(failed || new Error('Claude Code 当前无法接收此请求。'));
    return new Promise((resolve,reject)=>{
      active={resolve,reject,cancelled:false};
      try{send({type:'user',session_id:session,message:{role:'user',content:text},parent_tool_use_id:null});}
      catch(e){active=null;reject(e);}
    });
  }
  async function cancel(){
    if (!active || closed || failed) return;
    active.cancelled=true; await control('interrupt');
  }
  async function close(){
    if (closed) return ended;
    closed=true;permissions.clear();fail(new Error('Claude Code 连接已关闭。'));
    if (!child) return;
    child.stdin.end();
    const timer=setTimeout(()=>child.kill(),1200);
    try{await ended;}finally{clearTimeout(timer);}
  }
  return {open,prompt,cancel,close};
}
module.exports={createClaude};
