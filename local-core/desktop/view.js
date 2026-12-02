'use strict';

const $ = id => document.getElementById(id);
const api = window.kx;
const statuses = {active:'进行中', paused:'暂停', completed:'已完成', archived:'已归档',
  succeeded:'已完成', failed:'失败', unknown:'待核实', accepted:'已受理'};
const drafts = new Map();
const conversations = new Map();
let projectPath = null, workId = null, state = {}, research = null;
let input = null, selectedRun = null, pin = null, nativeId = null, sending = false, agentConnected = false;
let generation = 0, inspection = 0, runRead = 0;
let openingAgent = false, replaying = false, chartPositions = [];
let route = 'home', overviewRequest = 0, routeRequest=0, activeTab='spectrum';
let overviewData={projects:[]};
function paintOverview() {
  window.workspaceHome.render(overviewData,{route,path:projectPath,workId,session:nativeId},
    openListed,{openProject:()=>openFromChooser(false),example:()=>openFromChooser(true)});
}
async function syncOverview() {
  const query=++overviewRequest;
  const updated=await api.overview();
  if(query===overviewRequest) {overviewData=updated;paintOverview();}
}
function showRoute(next) {
  route=next;
  $('shell').dataset.route=route;
  paintOverview();
}
function studioTab(tab,focusTab=false) {
  const choices=Array.from(document.querySelectorAll('[data-studio-tab]'));
  if(!choices.some(x=>x.dataset.studioTab===tab))return;
  activeTab=tab;
  for(const b of choices) {
    const active=b.dataset.studioTab===tab;
    b.setAttribute('aria-selected',String(active));b.tabIndex=active?0:-1;
    if(active&&focusTab)b.focus();
  }
  for(const p of document.querySelectorAll('[data-studio-panel]'))p.hidden=p.dataset.studioPanel!==tab;
  if(tab==='spectrum')requestAnimationFrame(drawChart);
}
async function openListed(project,work,session,activity) {
  if(sending || openingAgent)throw new Error('研究助手正在处理请求，请在本轮结束或停止后切换工作。');
  const move=++routeRequest;
  const h=await api.openRecent(project.path,work?.work_id);
  if(move!==routeRequest)return;
  // opening a project rebinds the native adapter even when the Work stayed the same.
  agentConnected=false;
  showRoute('studio');studioTab('spectrum');
  await setHome(h);
  if(move!==routeRequest)return;
  if(session)await openAgent(session.native_id);
  else if(activity && ['run','validation','feedback','note','step'].includes(activity.type)) {
    studioTab('activity');
    if(activity.run_id)await loadRun(activity.run_id);
  }
  await syncOverview();
}
async function openFromChooser(sample) {
  if(sending || openingAgent)throw new Error('研究助手正在处理请求，请先停止或等本轮结束。');
  const move=++routeRequest;
  const h=sample?await api.example():await api.chooseProject();
  if(move!==routeRequest || !h?.path || h.canceled)return;
  agentConnected=false;showRoute('studio');studioTab('spectrum');
  await setHome(h);await syncOverview();
}
const contextKey = () => JSON.stringify([projectPath, workId]);
const short = value => String(value || '').slice(0, 9);
const fmt = value => value == null ? '未定义' : Number(value).toPrecision(7);
const mLabel = n => Number(n) > 0 ? '+' + n : String(n);
const call = (op, args={}) => api.call(op, args);
const current = (version, work) => version === generation && work === workId;
function notice(message='') { $('notice').textContent = message; $('notice').hidden = !message; }
function option(value, text) { return new Option(text, value); }
function row(text, action, selected=false) {
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'row' + (selected ? ' selected' : ''); button.textContent = text;
  handle(button, 'click', action); return button;
}
function item(label, text) {
  const wrap = document.createElement('div'), title = document.createElement('strong'), body = document.createElement('span');
  wrap.className = 'item'; title.textContent = label; body.textContent = text || '';
  wrap.append(title, body); return wrap;
}
function handle(element, event, action) {
  element.addEventListener(event, async e => {
    e.preventDefault();
    const button = e.submitter || (element.tagName === 'BUTTON' ? element : null);
    if (button) button.disabled = true;
    notice();
    try { await action(); }
    catch (error) { notice(String(error.message || error)); }
    finally { if (button) button.disabled = false; controls(); }
  });
}
function controls() {
  $('agent-open').disabled = !workId || sending || openingAgent;
  $('agent-send').disabled = !workId || !agentConnected || sending || !$('agent-input').value.trim();
  $('agent-stop').disabled = !sending;
  $('session').disabled = sending || openingAgent || !(state.sessions || []).length;
  $('unpin').disabled = !pin;
  $('work-create').querySelector('button').disabled = !projectPath;
}
function rememberDraft() {
  if (workId) drafts.set(contextKey(), {text:$('agent-input').value, pin, nativeId});
}
function renderChip() {
  $('selection-chip').hidden = !pin;
  if (pin) $('selection-text').textContent = '固定选区 · m=' + mLabel(pin.harmonic) + ' · ' + pin.polarization + ' · ' + short(pin.revision);
}
function renderMessages() {
  const messages = conversations.get(nativeId) || [];
  $('messages').replaceChildren(...messages.map(msg => {
    const text = msg.type === 'user' && !msg.local ? researchQuestion(msg.text) : msg.text;
    return text ? item(({text:'助手', user:'你', tool:'工具', status:'状态', error:'错误'})[msg.type] || '', text) : null;
  }).filter(Boolean));
  if (messages.length) $('messages').scrollTop = $('messages').scrollHeight;
}
function renderNavigation() {
  $('project-path').textContent = projectPath || '';
  $('project-path').title = projectPath || '';
  $('work-count').textContent = String((state.works || []).length);
  $('work-list').replaceChildren();
  $('welcome').hidden = !!workId;
  $('work-area').hidden = !workId;
  if (!workId) {
    $('welcome').querySelector('h1').textContent = projectPath ? '选择或创建 Work' : '打开研究项目';
    $('welcome').querySelector('p').textContent = projectPath ? '从左侧选择已有工作，或输入研究问题创建 Work。' : '选择本机项目目录，或打开含真实张量谱与标量谱的样例。';
  }
  $('guide-open').disabled = !projectPath;
  controls();
}
function renderNotes() {
  $('work-title').textContent = research.title;
  $('work-badge').textContent = statuses[research.status] || research.status;
  $('work-focus').textContent = research.focus;
  if (!$('edit-details').open) {
    $('edit-title').value = research.title; $('focus').value = research.focus; $('status').value = research.status;
    $('edit-reason').value = '';
    $('edit-basis').replaceChildren(option('', '选择依据'), ...(state.runs || []).map(run =>
      option(run.run_id, (statuses[run.status] || run.status) + ' · m=' + mLabel(run.input.selection.harmonic) + ' · ' + short(run.run_id))));
  }
  $('step-list').replaceChildren(...research.steps.map(s => item(s.title, s.objective + (s.outcome ? '\n结果 · ' + s.outcome : ''))));
  $('note-list').replaceChildren(...research.notes.map(n => item('笔记', n.text)));
  $('material-list').replaceChildren(...research.materials.map(m => row(m.name + ' · ' + m.bytes + ' 字节 · ' + short(m.revision), async () => {
    const key = contextKey();
    const result = await call('material.read', {work_id:workId, material_id:m.material_id, revision:m.revision});
    if (key !== contextKey()) return;
    $('material-preview').hidden = false;
    $('material-preview').textContent = result.preview === null ? '二进制文件 · ' + result.bytes + ' 字节' : result.preview + (result.truncated ? '\n（仅显示开头）' : '');
  })));
}
function renderEvolution(history) {
  const list = $('evolution-list');
  list.replaceChildren();
  const labels = {work_revision:'工作修订', step:'研究步骤', validation:'科研核验', note:'研究笔记'};
  const fields = {focus:'关注点', status:'状态', title:'标题'};
  const lines = [];
  for (const event of [...history.events].reverse()) {
    const card = document.createElement('article');
    const head = document.createElement('header'), time = document.createElement('time');
    time.dateTime = event.at;
    time.textContent = new Date(event.at).toLocaleString('zh-CN', {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
    head.append(document.createTextNode(labels[event.kind] || event.kind),time);
    card.append(head);
    if(event.kind==='work_revision' && event.previous && event.current) {
      for (const field of Object.keys(fields)) {
        const before=event.previous[field], after=event.current[field];
        if (before===after) continue;
        const format = value => (field==='status'?statuses[value]:null) || value || '未填写';
        card.append(item(fields[field],format(before)+' → '+format(after)));
      }
    } else {
      card.append(item(event.title,event.detail));
    }
    if(event.reason) card.append(item('调整理由',event.reason));
    if(event.run_id){
      const link=row('查看相关运行 · '+short(event.run_id),async()=>{
        await loadRun(event.run_id);
        $('run-detail').scrollIntoView({block:'start',behavior:'smooth'});
      });
      link.classList.add('basis-link');card.append(link);
    }
    lines.push(card);
  }
  if(!lines.length) {
    list.textContent='尚无工作修订、步骤、核验或笔记。';
  } else {
    list.append(...lines.slice(0,3));
    if(lines.length>3) {
      const more=document.createElement('details'),caption=document.createElement('summary');
      caption.textContent='展开更早的 '+(lines.length-3)+' 条';more.append(caption,...lines.slice(3));list.append(more);
    }
    if(history.truncated) list.append(document.createTextNode('当前展示最近 40 条记录。'));
  }
}
function renderRuns() {
  const runs = state.runs || [];
  $('run-list').replaceChildren(...runs.map(r => row((statuses[r.status] || r.status) + ' · m=' + mLabel(r.input.selection.harmonic) +
    ' · ' + short(r.run_id) + (r.result ? ' · D=' + fmt(r.result.directionality) : ''), () => loadRun(r.run_id), r.run_id === selectedRun)));
  if (!runs.length) $('run-list').textContent = '尚无运行记录';
  $('feedback-list').replaceChildren(...(state.feedback || []).map(f => item('反馈 · ' + short(f.run_id), f.text)));
  const verdict = {passed:'通过',failed:'不通过',undetermined:'未确定'};
  const checks = (research?.validations || []).filter(v => v.run_id === selectedRun);
  $('validation-list').replaceChildren(...checks.map(v => item('核验 · ' + verdict[v.verdict],
    v.criterion + '\n观察 · ' + v.observed + (v.limitations ? '\n限制 · ' + v.limitations : ''))));
  if (research?.truncated?.validations) $('validation-list').append(item('', '此处显示近期核验记录。'));
}
async function loadRun(id) {
  const version = generation, owner = workId, ticket = ++runRead;
  const receipt = await call('run.get', {work_id:owner, run_id:id});
  if (!current(version, owner) || ticket !== runRead) return;
  if (selectedRun !== id) { $('validation-form').reset(); $('validation-details').open = false; }
  selectedRun = id; renderRuns();
  const result = receipt.result;
  const lines = ['运行 ' + id, '状态 · ' + (statuses[receipt.status] || receipt.status)];
  if (result) lines.push('上侧功率分数 ' + result.upper, '下侧功率分数 ' + result.lower, '方向性 ' + (result.directionality ?? '未定义'));
  if (receipt.error) lines.push('诊断 · ' + receipt.error);
  lines.push('输入修订 · ' + receipt.input.revision, '选区 · m=' + mLabel(receipt.input.selection.harmonic) + ' / ' + receipt.input.selection.polarization,
    '方法 · ' + receipt.method.id + ' @ ' + receipt.method.revision);
  if (receipt.output) lines.push('输出修订 · ' + receipt.output.revision);
  $('receipt').textContent = lines.join('\n'); $('run-detail').hidden = false;
}
function highlight() {
  for (const tr of $('data-rows').rows) tr.classList.toggle('active', tr.dataset.harmonic === $('harmonic').value);
  drawChart();
}
function drawChart() {
  const canvas = $('direction-chart'), rows = input?.rows;
  if (!rows?.length) return;
  const selected = rows.find(r => String(r.harmonic) === $('harmonic').value);
  if (!selected) return;
  const label = 'm = ' + mLabel(selected.harmonic) + '，D = ' + fmt(selected.directionality);
  $('chart-reading').textContent = label;
  canvas.setAttribute('aria-valuemin', rows[0].harmonic);
  canvas.setAttribute('aria-valuemax', rows.at(-1).harmonic);
  canvas.setAttribute('aria-valuenow', selected.harmonic);
  canvas.setAttribute('aria-valuetext', label);
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  const left = 48, right = width - 24, top = 15, bottom = height - 27;
  const hmin = rows[0].harmonic, hmax = rows.at(-1).harmonic;
  const ds = rows.map(r => r.directionality).filter(Number.isFinite);
  const min=Math.min(0,...ds), max=Math.max(0,...ds);
  const range=max-min || 1;
  const base=10**Math.floor(Math.log10(range/3));
  const step=[1,2,2.5,5,10].map(n=>n*base).find(n=>n>=range/4) || 10*base;
  let lo=Math.floor(min/step)*step, hi=Math.ceil(max/step)*step;
  if(lo===hi){lo-=step;hi+=step;}
  const x = h => hmin === hmax ? (left + right) / 2 : left + (h-hmin)/(hmax-hmin)*(right-left);
  const y = d => bottom - (d-lo)/(hi-lo)*(bottom-top);
  ctx.font = '11px "IBM Plex Mono", Consolas, monospace'; ctx.textAlign = 'right';
  for (let index=0;index<=Math.round((hi-lo)/step);index++) {
    const tick=Number((lo+index*step).toPrecision(8));
    ctx.strokeStyle = Math.abs(tick)<step*.001 ? '#b2aca1' : '#e6e2d9';
    ctx.beginPath(); ctx.moveTo(left, y(tick)); ctx.lineTo(right, y(tick)); ctx.stroke();
    ctx.fillStyle = '#736e64'; ctx.fillText(tick.toFixed(Math.min(4,Math.max(0,1-Math.floor(Math.log10(step))))).replace(/(\.\d*?[1-9])0+$|\.0+$/,'$1'), left-7, y(tick)+3);
  }
  ctx.textAlign = 'center'; chartPositions = rows.map(r => ({x:x(r.harmonic), harmonic:r.harmonic}));
  const stride = Math.max(1, Math.ceil(rows.length / Math.max(2, Math.floor((right-left)/32))));
  rows.forEach((r,i) => { if (i % stride === 0 || i === rows.length-1) ctx.fillText(mLabel(r.harmonic), x(r.harmonic), height-8); });
  ctx.fillText('m', width-7, height-8);
  const activeX=x(selected.harmonic);
  ctx.save();ctx.setLineDash([3,4]);ctx.strokeStyle='#bd8e73';ctx.beginPath();ctx.moveTo(activeX,top);ctx.lineTo(activeX,bottom);ctx.stroke();ctx.restore();
  ctx.beginPath(); ctx.strokeStyle = '#6d7167'; ctx.lineWidth = 1.8;
  let connected = false;
  for (const r of rows) {
    if (!Number.isFinite(r.directionality)) { connected = false; continue; }
    if (connected) ctx.lineTo(x(r.harmonic),y(r.directionality)); else ctx.moveTo(x(r.harmonic),y(r.directionality));
    connected = true;
  }
  ctx.stroke();
  for (const r of rows) {
    if (!Number.isFinite(r.directionality)) continue;
    if(r===selected){ctx.fillStyle='#ecddd2';ctx.beginPath();ctx.arc(x(r.harmonic),y(r.directionality),9,0,2*Math.PI);ctx.fill();}
    ctx.beginPath(); ctx.arc(x(r.harmonic),y(r.directionality),r === selected ? 5 : 3.4,0,2*Math.PI);
    ctx.fillStyle = r === selected ? '#a05034' : '#fffefb'; ctx.fill();
    ctx.lineWidth=1.5;ctx.strokeStyle=r===selected?'#a05034':'#666b63';ctx.stroke();
  }
}
function selectHarmonic(value) {
  $('harmonic').value = String(value); highlight();
}
async function inspect(archive, preferredHarmonic) {
  const ticket = ++inspection, version = generation, owner = workId;
  input = null; $('data-pane').hidden = true; $('spectrum-info').textContent = '';
  if (!archive) { $('spectrum-info').textContent = '选择本地 Floquet 谱归档以查看数据。'; return; }
  const result = await call('input.inspect', {artifact_id:archive.artifact_id, revision:archive.revision});
  if (!current(version, owner) || ticket !== inspection) return;
  input = result;
  $('spectrum-info').textContent = result.representation + ' · 修订 ' + short(result.revision);
  $('harmonic').replaceChildren(...result.rows.map(r => option(String(r.harmonic), mLabel(r.harmonic))));
  const harmonic = result.rows.find(r => r.harmonic === Number(preferredHarmonic ?? 1)) || result.rows[0];
  if (harmonic) $('harmonic').value = String(harmonic.harmonic);
  $('data-rows').replaceChildren(...result.rows.map(r => {
    const tr = document.createElement('tr'); tr.dataset.harmonic = String(r.harmonic);
    for (const value of [mLabel(r.harmonic),fmt(r.upper),fmt(r.lower),fmt(r.directionality)]) {
      const td = document.createElement('td'); td.textContent = value; tr.append(td);
    }
    tr.addEventListener('click', () => selectHarmonic(r.harmonic)); return tr;
  }));
  $('data-pane').hidden = false; highlight();
}
function selection() {
  if (!input) throw new Error('请先选择谱归档。');
  return {artifact_id:input.artifact_id, revision:input.revision, harmonic:Number($('harmonic').value), polarization:$('polarization').value};
}
async function refresh(preferred=null) {
  const owner = workId, version = generation;
  if (!owner) { renderNavigation(); return; }
  const [next, info, history] = await Promise.all([call('workspace.state', {work_id:owner}), call('research.state', {work_id:owner}), call('research.evolution', {work_id:owner})]);
  if (!current(version, owner)) return;
  state = next; research = info;
  renderNavigation(); renderNotes(); renderRuns(); renderEvolution(history);
  $('session').replaceChildren(option('', '选择以接续'), ...(state.sessions || []).map(s => option(s.native_id, s.title || s.runtime)));
  $('session').value = agentConnected ? nativeId || '' : '';
  const archives = state.inputs || [];
  const desired = preferred || input || archives.find(a => a.name === 'uniform_tensor') || archives[0];
  const index = archives.findIndex(a => a.artifact_id === desired?.artifact_id && a.revision === desired?.revision);
  $('spectrum').replaceChildren(...archives.map((a,i) => option(i, a.name + ' · ' + short(a.revision))));
  $('spectrum').disabled = !archives.length;
  $('spectrum').selectedIndex = index >= 0 ? index : 0;
  const chosen = archives[$('spectrum').selectedIndex];
  if (!input || input.artifact_id !== chosen?.artifact_id || input.revision !== chosen?.revision) await inspect(chosen);
}
async function setHome(home) {
  if (!home) return;
  const sameWork = projectPath === home.path && workId === home.work_id && !!workId;
  rememberDraft(); generation++; inspection++; runRead++;
  projectPath = home.path; workId = home.work_id; state = home.state || {};
  input = null; research = null; selectedRun = null;
  if (!sameWork) { sending = false; agentConnected = false; }
  const draft = drafts.get(contextKey()) || {};
  pin = draft.pin || null; nativeId = draft.nativeId || null; $('agent-input').value = draft.text || '';
  $('edit-details').open = false; $('run-detail').hidden = true; $('data-pane').hidden = true;
  if(!workId)document.querySelector('.rail-create').open=true;
  $('material-preview').hidden = true; $('guide').textContent = ''; $('agent-status').textContent = nativeId ? (agentConnected ? '已连接 · ' : '从会话列表接续 · ') + short(nativeId) : '';
  for (const id of ['step-form','note-form','feedback-form']) $(id).reset();
  $('session').replaceChildren(option('', '选择以接续')); $('polarization').value = 'all';
  renderNavigation(); renderChip(); renderMessages();
  if (workId) await refresh();
}
async function openAgent(id) {
  if (openingAgent || sending) return;
  const version = generation, owner = workId;
  agentConnected = false; openingAgent = true; replaying = Boolean(id);
  nativeId = id || null;
  if (id) conversations.delete(id);
  $('agent-status').textContent = id ? '正在恢复会话记录…' : '正在连接研究助手…';
  controls(); renderMessages();
  try {
    const runtime = id ? state.sessions.find(s=>s.native_id===id)?.runtime : $('runtime').value;
    if(!runtime) throw new Error('请从本工作的已有会话继续。');
    $('runtime').value=runtime;
    const result = await api.agentOpen(id,runtime);
    if (!current(version, owner)) return;
    nativeId = result.native_id; agentConnected = true; $('agent-status').textContent = '已连接 · ' + (result.runtime?.name||runtime);
    renderMessages(); await refresh();await syncOverview();
  } catch (error) {
    if (current(version,owner)) $('agent-status').textContent = '连接失败，可重新开启或接续会话。';
    throw error;
  } finally { openingAgent = false; replaying = false; controls(); }
}
const click = (id, action) => handle($(id), 'click', action);
const form = (id, action) => handle($(id), 'submit', action);
click('example',()=>openFromChooser(true));
click('project-open',()=>openFromChooser(false));
click('nav-home',async()=>{routeRequest++;showRoute('home');await syncOverview();});
form('work-create', async () => { const work = await call('work.create', {title:$('new-title').value}); $('new-title').value=''; await setHome(await api.selectWork(work.work_id));studioTab('spectrum');await syncOverview(); });
for(const tab of document.querySelectorAll('[data-studio-tab]')){
  tab.addEventListener('click',()=>studioTab(tab.dataset.studioTab));
  tab.addEventListener('keydown',event=>{
    const ids=['spectrum','activity','materials'];
    const next=event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0;
    if(next){event.preventDefault();studioTab(ids[(ids.indexOf(activeTab)+next+ids.length)%ids.length],true);}
  });
}
click('guide-open', async () => { const data = await call('project.guide'); $('guide').textContent = data.standard + '\n\n' + data.skill; });
form('work-edit', async () => {
  const reason=$('edit-reason').value.trim(), basis=$('edit-basis').value;
  await call('work.update',{work_id:workId, expected_revision:research.work_revision,title:$('edit-title').value,focus:$('focus').value,status:$('status').value,
    ...(reason?{reason}:{}),...(basis?{basis_run_id:basis}:{})});
  $('edit-details').open=false; await refresh();
});
click('archive-open', async () => { const a = await api.chooseArchive(); if (a) await refresh(a); });
handle($('spectrum'), 'change', () => inspect(state.inputs[$('spectrum').selectedIndex]));
$('harmonic').addEventListener('change',highlight);
const chart = $('direction-chart');
chart.addEventListener('click', e => {
  if (!chartPositions.length) return;
  const pointer = e.clientX - chart.getBoundingClientRect().left;
  const point = chartPositions.reduce((best, p) => Math.abs(pointer - p.x) < Math.abs(pointer - best.x) ? p : best);
  selectHarmonic(point.harmonic);
});
chart.addEventListener('keydown', e => {
  const rows = input?.rows;
  if (!rows?.length) return;
  const index = rows.findIndex(r => String(r.harmonic) === $('harmonic').value);
  const next = {ArrowLeft:index-1, ArrowRight:index+1, Home:0, End:rows.length-1}[e.key];
  if (next === undefined) return;
  e.preventDefault();
  selectHarmonic(rows[Math.min(rows.length-1,Math.max(0,next))].harmonic);
});
if (window.ResizeObserver) new ResizeObserver(drawChart).observe(chart);
click('pin', () => { pin = selection(); renderChip(); });
click('unpin', () => { pin = null; renderChip(); });
click('run', async () => {
  const owner = workId, version=generation;
  const result = await call('run.submit', {work_id:owner,request_id:crypto.randomUUID(), ...selection()});
  if (current(version,owner)) { await refresh(); await loadRun(result.run_id); studioTab('activity');await syncOverview(); }
});
click('refresh', refresh.bind(null,null));
form('feedback-form', async () => { await call('feedback.add', {work_id:workId,run_id:selectedRun,text:$('feedback-text').value}); $('feedback-form').reset(); await refresh(); });
form('validation-form', async () => {
  const owner = workId, run = selectedRun, version = generation;
  if (!run) throw new Error('请先选择要核验的运行。');
  await call('validation.record', {work_id:owner, run_id:run, criterion:$('criterion').value,
    observed:$('observed').value, verdict:$('verdict').value, limitations:$('limitations').value});
  if (!current(version,owner)) return;
  if (selectedRun === run) { $('validation-form').reset(); $('validation-details').open = false; }
  await refresh();
});
form('step-form', async () => { const outcome=$('step-outcome').value.trim(); await call('step.record',{work_id:workId,title:$('step-title').value,objective:$('step-objective').value,...(outcome ? {outcome} : {})}); $('step-form').reset(); await refresh(); });
form('note-form', async () => { await call('note.add',{work_id:workId,text:$('note-text').value}); $('note-form').reset(); await refresh(); });
click('material-add', async () => { if (await api.chooseMaterial()) await refresh(); });
click('agent-open', () => openAgent());
handle($('session'), 'change', () => $('session').value && openAgent($('session').value));
$('agent-input').addEventListener('input', controls);
click('agent-stop', () => api.agentStop());
const questionStart = '研究者的请求\n';
const contextStart = '\n\n〔KosmoX 工作上下文〕\n';
const oldStart = 'KosmoX 项目研究指导\n';
function researchQuestion(raw) {
  if (!raw || questionStart.startsWith(raw) || oldStart.startsWith(raw)) return '';
  if (raw.startsWith(oldStart)) {
    const marker = '\n' + questionStart;
    const begin = raw.lastIndexOf(marker);
    return begin < 0 ? '' : raw.slice(begin + marker.length);
  }
  if (!raw.startsWith(questionStart)) return raw;
  const prompt = raw.slice(questionStart.length);
  const end = prompt.lastIndexOf(contextStart);
  if (end >= 0) return prompt.slice(0, end);
  // Do not briefly paint a fragmented envelope marker while ACP streams it.
  for (let n = Math.min(contextStart.length - 1, prompt.length); n > 0; n--)
    if (prompt.endsWith(contextStart.slice(0, n))) return prompt.slice(0, -n);
  return prompt;
}
function appendMessage(id, event) {
  if (!id) return;
  const messages = conversations.get(id) || [];
  const previous = messages.at(-1);
  const isChunk = event.type === 'text' || (event.type === 'user' && !event.local);
  if (isChunk && previous?.type === event.type && !previous.local) previous.text += event.text || '';
  else messages.push({type:event.type, text:event.text || '', local:Boolean(event.local)});
  conversations.set(id,messages);
  if (id === nativeId) renderMessages();
}
api.onAgent(event => {
  if (event.work_id && event.work_id !== workId) return;
  if (event.type === 'status') {
    if (!replaying && sending) $('agent-status').textContent = '助手正在处理…';
  }
  else if (event.type === 'user' && sending) return;
  else {
    if (!replaying && sending && event.type === 'tool') $('agent-status').textContent = '调用工具 · ' + (event.text || '');
    if (!replaying && sending && event.type === 'text') $('agent-status').textContent = '正在回复…';
    appendMessage(event.native_id || nativeId, event);
  }
});
form('agent-form', async () => {
  const text = $('agent-input').value.trim(), owner = workId, version=generation;
  if (!text || !agentConnected || sending) return;
  const fixed = pin ? {...pin} : null;
  sending = true; $('agent-status').textContent = '已发送，等待研究助手…';
  controls(); appendMessage(nativeId,{type:'user',text,local:true});
  try {
    await api.agentSend(text, fixed);
    if (current(version,owner)) { if ($('agent-input').value.trim() === text) $('agent-input').value=''; if (pin && JSON.stringify(pin) === JSON.stringify(fixed)) pin = null; renderChip(); await refresh(); }
  } catch (error) {
    if (current(version,owner)) appendMessage(nativeId,{type:'error',text:error.message || String(error)});
    throw error;
  } finally { if (current(version,owner)) { sending=false; $('agent-status').textContent='已连接'; controls();await syncOverview(); } }
});
window.workspaceHome.decorate();
showRoute('home');
studioTab('spectrum');
syncOverview().catch(error=>notice(error.message));
