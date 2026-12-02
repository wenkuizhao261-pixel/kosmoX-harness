'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');

const MAX_PROJECTS = 12;
const MAX_WORKS = 32;
const MAX_ENTRIES = 128;
const ID = /^[a-f0-9]{32}$/;
const samePath = (a,b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : '';
function displaySessions(entry,workId,workTitle,rows) {
  return rows.map(row=>{
    const local=entry?.titles?.find(s=>s.work_id===workId && s.runtime===row.runtime && s.native_id===row.native_id);
    const fallback=(workTitle || '研究会话')+' · '+(iso(row.created_at)?new Date(row.created_at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):row.runtime);
    return {...row,title:local?.title || (row.title && row.title!==row.native_id ? row.title : fallback)};
  });
}

async function jsonAt(file, limit=65536) {
  if (!samePath(await fs.realpath(file),file)) throw new Error('此项目记录不可用。');
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > limit) throw new Error('此项目记录不可用。');
  const data = await fs.readFile(file,'utf8');
  if (Buffer.byteLength(data)>limit) throw new Error('记录超出读取范围。');
  return JSON.parse(data);
}

async function directories(folder, pattern=ID, limit=MAX_ENTRIES) {
  const items=[];
  let seen=0, truncated=false;
  try {
    if (!samePath(await fs.realpath(folder),folder)) throw new Error('此项目记录不可用。');
    const dir=await fs.opendir(folder);
    for await (const entry of dir) {
      if (++seen>limit*4 || items.length>=limit) {truncated=true;break;}
      if (entry.isDirectory() && pattern.test(entry.name)) items.push(entry.name);
    }
  } catch (error) {if (error.code!=='ENOENT') throw error;}
  return {items,truncated};
}
async function projectIdentity(folder) {
  if (!samePath(folder,await fs.realpath(folder))) throw new Error('项目位置已变化。');
  const row=await jsonAt(path.join(folder,'.kosmox','project.json'));
  if (row.schema!=='kosmox.project/1' || !ID.test(row.project_id)) throw new Error('项目记录不可用。');
  return row.project_id;
}

async function summarizeWork(folder,projectId,id,budget) {
  const read=async file=>{
    if (--budget.left<0) throw new Error('已达到本次读取上限。');
    const row=await jsonAt(path.join(folder,file));
    if (row.project_id!==projectId || row.work_id!==id) throw new Error('记录与当前工作不一致。');
    return row;
  };
  const base=await read('work.json');
  const summary={work_id:id,title:base.title,focus:'',status:'active',updated_at:iso(base.created_at),
    runs_count:0,steps_count:0,notes_count:0,sessions:[],activities:[],truncated:false};
  function activity(type,title,at,detail={}) {
    if (!iso(at)) return;
    const event={type,title:String(title||'').slice(0,240),created_at:at,...detail};
    summary.activities.push(event);
    if (!summary.latest_activity || Date.parse(at)>=Date.parse(summary.latest_activity.created_at)) {
      summary.latest_activity=event;
      summary.updated_at=at;
    }
  }
  activity('work','创建工作',base.created_at);
  const revisions=await directories(path.join(folder,'research','revisions'),/^[0-9]+$/);
  if (revisions.truncated) summary.truncated=true;
  else if (revisions.items.length) {
    const latest=Math.max(...revisions.items.map(Number));
    const revision=await read(path.join('research','revisions',String(latest),'record.json'));
    summary.title=revision.title;summary.focus=revision.focus;summary.status=revision.status;
    activity('work','更新工作',revision.updated_at);
  }
  const collections=[
    ['runs','run','runs_count'],['research/steps','step','steps_count'],
    ['research/notes','note','notes_count'],['sessions','session'],['feedback','feedback'],
    ['research/validations','validation']
  ];
  for(const [dir,type,countKey] of collections) {
    const {items,truncated}=await directories(path.join(folder,dir));
    summary.truncated ||= truncated;
    if(countKey) summary[countKey]=items.length;
    for(const key of items) {
      if (budget.left<=0) {summary.truncated=true;break;}
      try {
        let row;
        if (type==='run') {
          try {row=await read(path.join(dir,key,'final','receipt.json'));}
          catch(e) {if(e.code!=='ENOENT')throw e;row=await read(path.join(dir,key,'request.json'));}
          if(row.run_id!==key)throw new Error('运行身份不一致。');
          activity(type,'科研运行',row.finished_at||row.requested_at,{run_id:key,status:row.status==='accepted'?'unknown':row.status});
        } else {
          row=await read(path.join(dir,key,'record.json'));
          const label=row.title || row.text || row.criterion || ({feedback:'成果反馈',session:'Agent 会话'}[type]);
          activity(type,label,row.created_at);
          if(type==='session' && row.session_id===key && typeof row.native_id==='string' && typeof row.runtime==='string')
            summary.sessions.push({runtime:row.runtime,native_id:row.native_id,title:row.title||row.runtime,created_at:row.created_at});
        }
      } catch {summary.truncated=true;}
    }
  }
  summary.sessions.sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at));
  summary.activities.sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at));
  summary.activities=summary.activities.slice(0,8);
  return summary;
}

function createRecentProjects(profile) {
  const location=path.join(profile,'recent-projects.json');
  const legacy=path.join(profile,'last-project.json');
  let loaded,entries=[],pending=Promise.resolve();
  async function persist() {
    await fs.mkdir(profile,{recursive:true});
    const temp=location+'.'+randomUUID()+'.tmp';
    try {
      await fs.writeFile(temp,JSON.stringify({version:1,projects:entries}),{flag:'wx'});
      await fs.rename(temp,location);
    } finally {await fs.rm(temp,{force:true});}
  }
  function load() {
    loaded ||= (async()=>{
      try {
        const prior=await jsonAt(location,128*1024);
        if(prior.version!==1 || !Array.isArray(prior.projects)) throw new Error('最近项目记录格式不符。');
        entries=prior.projects.slice(0,MAX_PROJECTS).filter(entry=>typeof entry?.path==='string' && path.isAbsolute(entry.path));
      } catch(error) {
        if(error.code!=='ENOENT') throw error;
        try {
          const prior=await jsonAt(legacy);
          if (typeof prior.path!=='string' || !path.isAbsolute(prior.path)) return;
          const id=await projectIdentity(prior.path).catch(()=>null);
          entries=[{path:prior.path,name:path.basename(prior.path),project_id:id,work_id:ID.test(prior.work_id)?prior.work_id:null,
            opened_at:(await fs.stat(legacy)).mtime.toISOString()}];
          await persist();
        } catch(e) {if(e.code!=='ENOENT') throw e;}
      }
    })();
    return loaded;
  }
  function remember(folder,projectId,workId,name) {
    const task=pending.then(async()=>{
      await load();
      const old=entries.find(entry=>samePath(entry.path,folder));
      entries=[{path:folder,name:name || (old?.project_id===projectId && old.name) || path.basename(folder) || folder,
        project_id:projectId,work_id:workId,opened_at:new Date().toISOString(),titles:old?.project_id===projectId?old.titles:[]},
        ...entries.filter(entry=>!samePath(entry.path,folder))].slice(0,MAX_PROJECTS);
      await persist();
    });
    pending=task.catch(()=>{});
    return task;
  }
  async function saved() {await pending;await load();return entries.slice();}
  function setSessionTitle(projectId,workId,runtime,nativeId,text) {
    const title=[...text.trim().replace(/\s+/g,' ')].slice(0,48).join('');
    if(!title)return Promise.resolve();
    const task=pending.then(async()=>{
      await load();
      const entry=entries.find(row=>row.project_id===projectId);
      if(!entry)return;
      const titles=entry.titles || [];
      if(titles.some(row=>row.work_id===workId && row.runtime===runtime && row.native_id===nativeId))return;
      entry.titles=[{work_id:workId,runtime,native_id:nativeId,title},...titles].slice(0,64);
      await persist();
    });
    pending=task.catch(()=>{});
    return task;
  }
  async function withSessionTitles(state) {
    if(!state?.work || !Array.isArray(state.sessions))return state;
    const entry=(await saved()).find(row=>row.project_id===state.project.project_id);
    return {...state,sessions:displaySessions(entry,state.work.work_id,state.work.title,state.sessions)};
  }
  async function requireEntry(candidate) {
    if(typeof candidate!=='string') throw new Error('请从最近项目中选择。');
    const entry=(await saved()).find(item=>samePath(item.path,candidate));
    if(!entry) throw new Error('请从最近项目中选择。');
    const current=await projectIdentity(entry.path).catch(()=>null);
    if(!current || !entry.project_id || current!==entry.project_id) throw new Error('最近项目的位置或身份已变化。');
    return entry;
  }
  async function overview() {
    const values=await saved(),projects=[];
    for(const entry of values) {
      const row={path:entry.path,name:entry.name,project_id:entry.project_id,opened_at:entry.opened_at,works:[],available:false};
      try {
        const id=await projectIdentity(entry.path);
        if(!entry.project_id || entry.project_id!==id) throw new Error('项目身份已变化。');
        row.available=true;
        const base=path.join(entry.path,'.kosmox','works');
        const listing=await directories(base,ID,MAX_WORKS),budget={left:512};
        row.truncated=listing.truncated;
        for(const work of listing.items) {
          if(budget.left<=0){row.truncated=true;break;}
          try {
            const summary=await summarizeWork(path.join(base,work),id,work,budget);
            summary.sessions=displaySessions(entry,work,summary.title,summary.sessions);
            for (const event of summary.activities) {
              if(event.type!=='session')continue;
              const session=summary.sessions.find(s=>s.created_at===event.created_at);
              if(session)event.title=session.title;
            }
            row.works.push(summary);
          }
          catch {row.truncated=true;}
        }
        row.works.sort((a,b)=>Date.parse(b.updated_at)-Date.parse(a.updated_at));
      } catch {row.available=false;}
      projects.push(row);
    }
    const last=values[0];
    return {projects,last:last?{path:last.path,work_id:last.work_id,project_id:last.project_id}:null};
  }
  return {overview,remember,requireEntry,saved,setSessionTitle,withSessionTitles,settled:()=>pending};
}
module.exports={createRecentProjects,projectIdentity};
