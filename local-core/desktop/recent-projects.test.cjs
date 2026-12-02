'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {connect,root}=require('./backend.cjs');
const {createRecentProjects}=require('./recent-projects.cjs');

test('recent projects migrate, distinguish names, track real Work progress and survive restart',async t=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'kosmox-recents-'));
  const profile=path.join(temp,'profile');
  await fs.mkdir(profile);
  const [a,b,hidden]=['one','two','hidden'].map(s=>path.join(temp,s,'共享项目'));
  const [pa,pb,ph]=[a,b,hidden].map(connect);
  t.after(async()=>{
    await Promise.all([pa.close(),pb.close(),ph.close()]);
    await fs.rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:60});
  });
  const [A,B]=await Promise.all([pa.call('project.open'),pb.call('project.open'),ph.call('project.open')]);
  const wa=await pa.call('work.create',{title:'同名课题'}),wb=await pb.call('work.create',{title:'同名课题'});
  await fs.writeFile(path.join(profile,'last-project.json'),JSON.stringify({path:a,work_id:wa.work_id}));
  const history=createRecentProjects(profile);
  assert.deepEqual((await history.overview()).projects.map(p=>p.path),[a]);
  await assert.rejects(history.requireEntry(hidden));
  await history.remember(b,B.project_id,wb.work_id,'端口谱方向性研究示例');
  await history.remember(a,A.project_id,wa.work_id);
  await pa.call('work.update',{work_id:wa.work_id,expected_revision:1,focus:'复核正一阶',status:'paused'});
  await pa.call('step.record',{work_id:wa.work_id,title:'对照',objective:'核对归档'});
  const input=await pa.call('input.register',{archive:path.join(root,'fixtures','uniform_tensor')});
  const run=await pa.call('run.submit',{work_id:wa.work_id,request_id:'recent-project-test',
    artifact_id:input.artifact_id,revision:input.revision,harmonic:1});
  await pa.call('session.bind',{work_id:wa.work_id,runtime:'opencode',native_id:'ses_local',title:'接续会话'});
  await pa.call('note.add',{work_id:wa.work_id,run_id:run.run_id,text:'下次从这个结果继续'});
  const reopened=createRecentProjects(profile);
  const view=await reopened.overview();
  assert.equal(view.projects.length,2);
  assert.deepEqual(view.last,{path:a,project_id:A.project_id,work_id:wa.work_id});
  const aw=view.projects[0].works[0];
  assert.equal(aw.title,'同名课题');
  assert.equal(aw.focus,'复核正一阶');
  assert.equal(aw.status,'paused');
  assert.deepEqual([aw.runs_count,aw.steps_count,aw.notes_count],[1,1,1]);
  assert.equal(aw.sessions[0].native_id,'ses_local');
  assert.equal(aw.latest_activity.title,'下次从这个结果继续');
  await reopened.setSessionTitle(A.project_id,wa.work_id,'opencode','ses_local','请解释正一阶');
  await reopened.setSessionTitle(A.project_id,wa.work_id,'opencode','ses_local','第二个问题');
  const titled=await createRecentProjects(profile).overview();
  assert.equal(titled.projects[0].works[0].sessions[0].title,'请解释正一阶');
  const nativeOnly=await reopened.withSessionTitles({project:A,work:wa,
    sessions:[{runtime:'codex',native_id:'thread123',title:'thread123',created_at:new Date().toISOString()}]});
  assert.match(nativeOnly.sessions[0].title,/同名课题/);
  assert.doesNotMatch(nativeOnly.sessions[0].title,/thread123/);
  assert.deepEqual(view.projects[1].works[0].sessions,[]);
  assert.equal((await reopened.requireEntry(b)).name,'端口谱方向性研究示例');

  await fs.rename(b,b+'-removed');
  let unreachable=(await reopened.overview()).projects.find(p=>p.path===b);
  assert.equal(unreachable.available,false);
  assert.deepEqual(unreachable.works,[]);
  assert.equal(await fs.stat(b).then(()=>true,()=>false),false);
  await fs.rename(hidden,b);
  await assert.rejects(reopened.requireEntry(b));
  unreachable=(await reopened.overview()).projects.find(p=>p.path===b);
  assert.equal(unreachable.available,false);
  assert.deepEqual(unreachable.works,[]);
});
