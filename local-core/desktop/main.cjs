'use strict';
const {app,BrowserWindow,dialog,ipcMain,Menu,session}=require('electron');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {randomUUID}=require('node:crypto');
const {connect,python,root}=require('./backend.cjs');
const {createHarness}=require('../harness/index.cjs');
const {createRecentProjects}=require('./recent-projects.cjs');
const entry=path.join(__dirname,'index.html');
const visibleOps=new Set(['workspace.state','project.guide','capability.list','input.inspect','run.submit','run.get',
  'research.state','research.evolution','work.create','work.update','step.record','note.add','feedback.add','material.read','validation.record','work.handoff']);
const scoped=new Set(['run.submit','run.get','research.state','research.evolution','work.update','step.record','note.add','feedback.add','material.read','validation.record','work.handoff']);
let win,ctx,agent,recents,quitting=false,navigation=Promise.resolve();
const projectServices=new Map();
function navigate(action) {
  const current=navigation.then(action);
  navigation=current.catch(()=>{});
  return current;
}
async function remember() {
  return recents.remember(ctx.path,ctx.projectId,ctx.work,ctx.displayName);
}
async function detach() {
  const old=agent; agent=null;
  if(old) await old.runtime.close();
}
async function attachProject(project,existingWork=null,{registered=null,strict=false,displayName}={}) {
  const folder=await fs.realpath(project);
  const existing=projectServices.get(folder);
  const next={path:folder,work:null,api:existing || connect(folder),displayName};
  try {
    if(!registered) await next.api.call('project.open');
    let state=await next.api.call('workspace.state');
    next.projectId=state.project.project_id;
    if(registered && next.projectId!==registered.project_id) throw new Error('最近项目的身份已变化。');
    if(existingWork) {
      try {state=await next.api.call('workspace.state',{work_id:existingWork});}
      catch (error) {if(strict)throw error;existingWork=null;}
    }
    next.work=existingWork || state.works[0]?.work_id || null;
    await detach();
    projectServices.set(folder,next.api);
    ctx=next;
    await remember();
  } catch(e) {if(!existing && ctx!==next) await next.api.close();throw e;}
  return home();
}
async function home() {
  if(!ctx) return {path:null,work_id:null,state:null};
  const current=ctx;
  const state=await current.api.call('workspace.state', current.work?{work_id:current.work}:{});
  return {path:current.path,work_id:current.work,state:await recents.withSessionTitles(state)};
}
async function selectWork(id) {
  if(!ctx) throw new Error('请先打开项目。');
  await ctx.api.call('workspace.state',{work_id:id});
  if(id!==ctx.work) await detach();
  ctx.work=id;await remember();return home();
}
async function choose(kind) {
  const current=ctx, work=current?.work;
  if(kind!=='chooseProject' && !current) throw new Error('请先打开项目。');
  const {canceled,filePaths}=await dialog.showOpenDialog(win,{
    title:{chooseProject:'打开本地研究项目',chooseArchive:'选择科研归档目录',chooseMaterial:'选择研究材料'}[kind],
    properties:[kind==='chooseMaterial'?'openFile':'openDirectory']});
  if(canceled) return kind==='chooseProject'?{canceled:true}:null;
  if(kind==='chooseProject') return attachProject(filePaths[0]);
  if(kind==='chooseArchive') return current.api.call('input.register',{archive:filePaths[0]});
  if(!work) throw new Error('请先选择一项工作。');
  return current.api.call('material.attach',{work_id:work,path:filePaths[0]});
}
async function example() {
  const base=path.join(app.getPath('userData'),'研究样例');
  await fs.mkdir(base,{recursive:true});
  const project=await fs.mkdtemp(path.join(base,'端口谱-'));
  await attachProject(project,null,{displayName:'端口谱方向性研究示例'});
  const work=await ctx.api.call('work.create',{title:'对照两份端口谱'});
  for(const sample of ['uniform_scalar','uniform_tensor'])
    await ctx.api.call('input.register',{archive:path.join(root,'fixtures',sample)});
  return selectWork(work.work_id);
}
async function restore() {
  try {
    const [last]=await recents.saved();
    if(!last)return;
    const entry=await recents.requireEntry(last.path);
    await attachProject(entry.path,entry.work_id,{registered:entry,displayName:entry.name});
  } catch(e) {
    if(e.code!=='ENOENT') console.warn('无法恢复上次工作位置。');
  }
}
function permission(owner,request) {
  const denied={outcome:{outcome:'cancelled'}};
  if(quitting || agent!==owner || !win || win.isDestroyed()) return denied;
  const options=Array.isArray(request.options)?request.options:[];
  if(!options.length || options.length>8) return denied;
  return dialog.showMessageBox(win,{type:'question',title:owner.name+' 工具请求',
    message:String(request.toolCall?.title || '请求工具授权').slice(0,500),
    detail:owner.project,buttons:['取消',...options.map(o=>String(o.name || o.kind).slice(0,80))],
    defaultId:0,cancelId:0,noLink:true}).then(({response})=>agent===owner && response>0 && options[response-1]?
      {outcome:{outcome:'selected',optionId:options[response-1].optionId}}:denied);
}
async function openAgent(id,runtime='opencode') {
  if(!['opencode','codex'].includes(runtime)) throw new Error('该运行时尚未接入。');
  const current=ctx;
  if(!current?.work) throw new Error('请先选择一项工作。');
  const work=current.work;
  const bound=await current.api.call('workspace.state',{work_id:work});
  if(id && !bound.sessions.some(s=>s.runtime===runtime && s.native_id===id)) throw new Error('此工作没有关联该会话。');
  await detach();
  const owner={project:current.path,work,name:runtime==='codex'?'Codex':'OpenCode',runtimeId:runtime,connection:randomUUID().replaceAll('-','')};
  const server={name:'kosmox',command:python,args:['-m','kosmox','mcp',current.path,work,'--connection',owner.connection,'--runtime',runtime],
    env:[{name:'PYTHONPATH',value:root},{name:'PYTHONUTF8',value:'1'}]};
  owner.runtime=createHarness(runtime,{project:current.path,mcpServers:[server],
    onPermission:req=>permission(owner,req),onUpdate:event=>{
      if(agent===owner && win && !win.isDestroyed()) win.webContents.send('kosmox:agent',{...event,work_id:work});
    }});
  agent=owner;
  try {
    const opened=await owner.runtime.open(id);
    owner.id=opened.native_id;
    const title=(bound.work?.title || '研究会话')+' · '+owner.name;
    await current.api.call('session.bind',{work_id:work,runtime,native_id:owner.id,title:title.slice(0,240),connection_id:owner.connection});
    return opened;
  } catch(e){await detach();throw e;}
}
async function sendAgent(text,selection) {
  const owner=agent,current=ctx;
  if(!owner?.id || !current || owner.work!==current.work || owner.project!==current.path) throw new Error('请先开启本工作的会话。');
  if(typeof text!=='string' || !text.trim() || text.length>16000) throw new Error('请输入 1 至 16000 个字符。');
  const guide=await current.api.call('project.guide');
  const input={work_id:owner.work,project_id:guide.project_id,guide_revisions:guide.revisions};
  if(selection) {
    const {artifact_id,revision,harmonic,polarization}=selection;
    const data=await current.api.call('input.inspect',{artifact_id,revision});
    if(!data.rows.some(r=>r.harmonic===harmonic) || !['all','TE','TM'].includes(polarization)) throw new Error('选区或偏振无效。');
    input.selection={artifact_id,revision,representation:data.representation,harmonic,polarization};
  }
  if(owner!==agent) throw new Error('会话已切换，请从原工作发送。');
  await recents.setSessionTitle(current.projectId,owner.work,owner.runtimeId,owner.id,text);
  if(owner!==agent) throw new Error('会话已切换，请从原工作发送。');
  return owner.runtime.prompt('研究者的请求\n'+text+'\n\n〔KosmoX 工作上下文〕\n'+JSON.stringify(input)+'\n'+guide.standard+'\n'+guide.skill);
}
function userCall(op,args={}) {
  if(!ctx || !visibleOps.has(op) || !args || Array.isArray(args) || typeof args!=='object') throw new Error('此操作不可用。');
  if(scoped.has(op)) {
    if(!ctx.work || (args.work_id!==undefined && args.work_id!==ctx.work)) throw new Error('工作已切换，请回到原工作后操作。');
    if(op==='run.submit' && !args.work_id) throw new Error('执行请求缺少发起工作。');
    args={...args,work_id:ctx.work};
  }
  const response=ctx.api.call(op,args);
  return op==='workspace.state'?response.then(state=>recents.withSessionTitles(state)):response;
}
function dispatch(action,...args) {
  if(action==='home') return navigation.then(home);
  if(action==='overview') return navigation.then(()=>recents.overview());
  if(action==='openRecent') return navigate(async()=>{
    const [folder,id]=args;
    const entry=await recents.requireEntry(folder);
    if(id!=null && (typeof id!=='string' || !/^[a-f0-9]{32}$/.test(id))) throw new Error('工作标识无效。');
    return attachProject(entry.path,id || entry.work_id,{registered:entry,strict:!!id,displayName:entry.name});
  });
  if(action==='call') return userCall(...args);
  if(action==='agentOpen') return navigate(()=>openAgent(args[0],args[1]));
  if(action==='agentSend') return sendAgent(...args);
  if(action==='agentStop') return agent?.runtime.cancel();
  if(action==='selectWork') return navigate(()=>selectWork(args[0]));
  if(action==='example') return navigate(example);
  if(['chooseProject','chooseArchive','chooseMaterial'].includes(action)) return navigate(()=>choose(action));
  throw new Error('未知操作。');
}
app.whenReady().then(async()=>{
  Menu.setApplicationMenu(null);
  recents=createRecentProjects(app.getPath('userData'));
  session.defaultSession.setPermissionRequestHandler((_,__,cb)=>cb(false));
  await restore();
  win=new BrowserWindow({title:'KosmoX 工作台',width:1340,height:860,minWidth:860,minHeight:620,
    backgroundColor:'#f7f8f6',webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',e=>e.preventDefault());
  ipcMain.handle('kosmox',(event,action,...args)=>{
    if(quitting || event.sender!==win.webContents || event.senderFrame?.url!==pathToFileURL(entry).href)
      throw new Error('无效的工作台连接。');
    return dispatch(action,...args);
  });
  await win.loadFile(entry);
}).catch(async error=>{await dialog.showErrorBox('KosmoX 无法启动',error.message);app.quit();});
app.on('window-all-closed',()=>app.quit());
app.on('before-quit',event=>{
  if(quitting)return;
  quitting=true;event.preventDefault();
  Promise.allSettled([detach(), ...Array.from(projectServices.values(), api=>api.close()), recents?.settled()]).finally(()=>app.quit());
});
