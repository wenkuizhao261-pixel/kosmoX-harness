'use strict';

// Components for the project overview and persistent navigation rail.
window.workspaceHome = (() => {
  const paths = {
    home:'M3 10.5 12 3l9 7.5 M5 9v11h5v-6h4v6h5V9',
    folder:'M3 7V5h6l2 2h9v12H3z', open:'M3 16V5h6l2 2h9v3 M3 19l3-8h16l-3 8z',
    flask:'M9 3h6 M10 3v6L4.5 18a2 2 0 0 0 1.8 3h11.4a2 2 0 0 0 1.8-3L14 9V3 M8 14h8',
    arrow:'M5 12h14 M14 7l5 5-5 5', northeast:'M6 18 18 6 M8 6h10v10',
    work:'M4 5h16v14H4z M4 9h16 M8 9v10',
    chat:'M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4v-4H3V6a2 2 0 0 1 2-2z',
    chevron:'m9 5 7 7-7 7', down:'m6 9 6 6 6-6',
    pulse:'M2 13h5l3-8 4 14 3-8 2 2h3', clock:'M12 3a9 9 0 1 0 .01 0 M12 7v5l3 2',
    step:'m4 12 5 5L20 6', note:'M6 3h9l4 4v14H6z M14 3v5h5 M9 12h7 M9 16h5',
    orbit:'M21 12a9 9 0 1 1-7-8.8 M8 15l7-7 M11 8h4v4',
    grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z'
  };
  const namespace='http://www.w3.org/2000/svg';
  function icon(name) {
    const svg=document.createElementNS(namespace,'svg');
    for(const [key,value] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
      'stroke-width':'1.6','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(key,value);
    const p=document.createElementNS(namespace,'path');p.setAttribute('d',paths[name] || paths.folder);svg.append(p);return svg;
  }
  function el(tag,cls,text) {
    const element=document.createElement(tag);
    if(cls)element.className=cls;
    if(text!=null)element.textContent=text;
    return element;
  }
  function button(cls,label,fn) {
    const node=el('button',cls);
    node.type='button';node.setAttribute('aria-label',label);
    node.addEventListener('click',async()=>{
      node.disabled=true;
      try {await fn();} catch(error) {const box=document.getElementById('notice');box.hidden=false;box.textContent=error.message;}
      finally {node.disabled=false;}
    });
    return node;
  }
  const collapsed=new Set();
  const names={work:'工作',step:'研究步骤',note:'研究笔记',run:'运行',session:'会话',feedback:'结果反馈',validation:'科研核验'};
  const glyphs={work:'work',step:'step',note:'note',run:'pulse',session:'chat',feedback:'chat',validation:'step'};
  const stateText={succeeded:'完成',failed:'失败',unknown:'待核实',accepted:'已受理'};
  function time(value) {
    if(!value)return '';
    const date=new Date(value), now=new Date();
    if(!Number.isFinite(date.valueOf()))return '';
    return date.toDateString()===now.toDateString()
      ? '今天 '+date.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})
      : date.toLocaleDateString('zh-CN',{month:'short',day:'numeric'});
  }
  function addIcon(node,name,text) {
    node.append(icon(name),el('span','button-label',text));
  }
  function decorate() {
    const items=[['nav-home','home','首页'],['project-open','open','打开项目'],['example','flask','研究样例']];
    for(const [id,name,text] of items) {
      const btn=document.getElementById(id);
      btn.replaceChildren();addIcon(btn,name,text);
    }
    const mark=document.querySelector('.brand-mark');
    if(mark) {
      const svg=icon('orbit');
      svg.setAttribute('viewBox','0 0 32 32');
      svg.firstChild.setAttribute('d','M4 25V7h4v18z M10 17 21 5h6L15 17l12 10h-7z');
      svg.setAttribute('fill','currentColor');svg.setAttribute('stroke','none');mark.replaceChildren(svg);
    }
  }
  function renderTree(projects,ctx,open) {
    const container=document.getElementById('recent-tree');container.replaceChildren();
    if(!projects.length){container.append(el('p','rail-empty','打开项目后会显示在这里'));return;}
    for(const p of projects) {
      const group=el('div','tree-group'),groupHead=el('div','tree-head');
      const entries=el('div','tree-entries');
      const toggle=el('button','tree-toggle'); toggle.type='button';
      const setExpanded=()=>{
        const expanded=!collapsed.has(p.path);
        entries.hidden=!expanded;toggle.setAttribute('aria-expanded',String(expanded));
        toggle.setAttribute('aria-label',(expanded?'收起':'展开')+' '+p.name);
        toggle.replaceChildren(icon(expanded?'down':'chevron'));
      };
      toggle.onclick=()=>{collapsed.has(p.path)?collapsed.delete(p.path):collapsed.add(p.path);setExpanded();};
      setExpanded();
      const projectLink=button('tree-project',p.name,()=>open(p));
      addIcon(projectLink,'folder',p.name);projectLink.disabled=!p.available;projectLink.title=p.path;
      groupHead.append(toggle,projectLink);group.append(groupHead,entries);
      for(const work of p.works) {
        const wb=button('tree-work',work.title,()=>open(p,work));
        wb.dataset.workId=work.work_id; addIcon(wb,'work',work.title);
        if(ctx.route==='studio'&&p.path===ctx.path&&work.work_id===ctx.workId&&!ctx.session)wb.setAttribute('aria-current','page');
        entries.append(wb);
        for(const s of work.sessions) {
          const title=s.title===s.native_id ? work.title+' · '+s.runtime : s.title;
          const sb=button('tree-session',title,()=>open(p,work,s));
          sb.dataset.sessionId=s.native_id;sb.dataset.runtime=s.runtime;sb.title=title;
          addIcon(sb,'chat',title);
          if(ctx.route==='studio'&&p.path===ctx.path&&ctx.workId===work.work_id&&ctx.session===s.native_id)sb.setAttribute('aria-current','page');
          entries.append(sb);
        }
      }
      container.append(group);
    }
  }
  function heading(text,count) {
    const head=el('div','overview-section-heading');
    head.append(el('h2','',text));if(count!=null)head.append(el('span','section-count',count));
    return head;
  }
  function projectRow(p,open) {
    const w=p.works[0];
    const b=button('project-card',p.name,()=>open(p,w));
    b.dataset.projectPath=p.path;b.disabled=!p.available;
    const mark=el('span','project-symbol');mark.append(icon('folder'));
    const body=el('span','project-info');
    body.append(el('strong','project-name',p.name),el('span','project-current',p.available?(w?.focus||w?.title||'尚未创建研究工作'):'项目位置不可用'));
    const side=el('span','project-meta');
    side.append(el('span','project-time',time(w?.updated_at||p.opened_at)),icon('arrow'));
    b.append(mark,body,side);return b;
  }
  function render(data,ctx,open,{openProject,example}) {
    const projects=data.projects || [];
    renderTree(projects,ctx,open);
    const panel=document.getElementById('home-content');panel.replaceChildren();
    const bar=el('div','overview-bar');bar.append(icon('grid'),el('span','', '工作空间'),el('span','crumb-slash','/'),el('strong','','首页'));
    const date=el('time','overview-date',new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'long',day:'numeric',weekday:'long'}).format(new Date()));
    bar.append(date);panel.append(bar);
    const body=el('div','overview-body'),title=el('header','overview-heading');
    title.append(el('h1','','研究总览'));
    const act=button('home-open-button','打开本地项目',openProject);addIcon(act,'open','打开项目');title.append(act);
    body.append(title);
    const resumeProject=projects.find(p=>p.path===data.last?.path && p.available);
    const resumeWork=resumeProject?.works.find(w=>w.work_id===data.last?.work_id) || resumeProject?.works[0];
    if(resumeWork) {
      const featured=button('continue-work','继续 '+resumeWork.title,()=>open(resumeProject,resumeWork,resumeWork.sessions[0]));
      featured.dataset.workId=resumeWork.work_id;
      const inner=el('span','continue-body'),over=el('span','continue-label');
      over.append(icon('clock'),el('span','','继续上次的研究'));
      inner.append(over,el('strong','continue-title',resumeWork.title),el('span','continue-context',resumeWork.focus||resumeProject.name));
      const counts=el('span','continue-counts');
      for(const [name,count,kind] of [['运行',resumeWork.runs_count,'pulse'],['步骤',resumeWork.steps_count,'step'],['笔记',resumeWork.notes_count,'note']]) {
        const part=el('span');part.append(icon(kind),el('span','',count+(resumeWork.truncated?'+':'')+' '+name));counts.append(part);
      }
      inner.append(counts);
      const end=el('span','continue-arrow');end.append(icon('arrow'));
      featured.append(inner,end);body.append(featured);
    }
    const section=el('section','overview-section');
    section.append(heading('最近项目',projects.length));
    const grid=el('div','project-list');
    for (const p of projects) grid.append(projectRow(p,open));
    if(!projects.length) {
      const empty=el('div','project-empty');
      const art=el('span','empty-mark');art.append(icon('folder'));
      const copy=el('div','');copy.append(el('h3','','打开你的第一个研究项目'),el('p','','选择本机项目目录，或用端口谱样例开始。'));
      const demo=button('text-action','打开研究样例',example);demo.append(el('span','','打开研究样例'),icon('arrow'));
      empty.append(art,copy,demo);grid.append(empty);
    }
    section.append(grid);body.append(section);
    const activity=el('section','overview-section');
    activity.append(heading('研究进展'));
    const recent=projects.filter(p=>p.available).flatMap(p=>p.works.map(w=>({p,w})))
      .sort((a,b)=>Date.parse(b.w.updated_at)-Date.parse(a.w.updated_at)).slice(0,8);
    const events=recent.flatMap(({p,w})=>(w.activities?.length ? w.activities : [w.latest_activity]).map(a=>({p,w,a})))
      .sort((x,y)=>Date.parse(y.a?.created_at||y.w.updated_at)-Date.parse(x.a?.created_at||x.w.updated_at)).slice(0,8);
    if(!events.length) {
      const empty=el('p','activity-empty','已有工作的最近运行、笔记和会话会显示在这里。'); activity.append(empty);
    }
    for (const {p,w,a} of events) {
      const session=a?.type==='session'?w.sessions.find(s=>s.created_at===a.created_at):null;
      const b=button('progress-row',w.title,()=>open(p,w,session,a));
      b.dataset.workId=w.work_id;
      const badge=el('span','activity-icon');badge.append(icon(glyphs[a?.type]||'work'));
      b.dataset.activityKind=a?.type||'work';
      const text=el('span','activity-copy'),title=a?.type==='run'?'科研运行 · '+(stateText[a.status]||'已记录'):a?.title||'已创建工作';
      text.append(el('strong','',title),el('span','activity-sub',p.name+' / '+w.title));
      const meta=el('span','activity-meta',time(a?.created_at||w.updated_at));
      const action=el('span','activity-kind',names[a?.type]||'工作');
      b.append(badge,text,action,meta,icon('northeast'));activity.append(b);
    }
    body.append(activity);panel.append(body);
    document.getElementById('nav-home').setAttribute('aria-current',ctx.route==='home'?'page':'false');
  }
  return {decorate,render,icon};
})();
