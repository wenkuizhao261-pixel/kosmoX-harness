import type {ResearchWork} from "./kosmoxResearch";
import type {StepSummary} from "./researchSteps";
import type {WorkState} from "./workState";

type Revision = string | number;
export type DomainObject = {
  kind: string; id: string; revision: Revision; title: string; status?: string; locator?: string;
  links: {kind:string; id:string; revision?:Revision; relation:"links"|"evidence"|"revises"|"next"}[];
};
export function domainObjects(state:WorkState, work:ResearchWork, tasks:StepSummary[]) {
  const rows = new Map<string,DomainObject>();
  const key=(obj:{kind:string;id:string;revision:Revision})=>JSON.stringify([obj.kind,obj.id,obj.revision]);
  const add=(obj:DomainObject)=>{rows.set(key(obj),obj);return obj;};
  const claims=work.changes??[];
  for(const task of tasks) add({kind:"step",id:task.step_id,revision:task.revision,title:task.title,status:task.status,links:[]});
  for(const item of state.items){
    const obj=add({kind:item.kind,id:item.id,revision:state.revision,title:item.text,status:item.status,links:[]});
    for(const link of item.links||[])obj.links.push({...link,revision:state.revision,relation:"links"});
  }
  for(const change of claims) {
    const obj=add({kind:"change",id:change.change_id,revision:change.change_id,title:change.statement,status:change.standing,links:[]});
    if(change.previous_change_id)obj.links.push({kind:"change",id:change.previous_change_id,revision:change.previous_change_id,relation:"revises"});
    if(change.next_step_id)obj.links.push({kind:"step",id:change.next_step_id,relation:"next"});
  }
  for(const record of [...state.items,...claims]){
    const obj="change_id" in record?rows.get(key({kind:"change",id:record.change_id,revision:record.change_id})):
      rows.get(key({kind:record.kind,id:record.id,revision:state.revision}));
    if(!obj) continue;
    for(const ref of record.evidence||[]) {
      const target=ref.kind==="change"?{kind:"change",id:ref.change_id,revision:ref.change_id,title:ref.change_id}:
        ref.kind==="step"?{kind:"step",id:ref.step_id,revision:ref.revision,title:ref.title}:
        ref.kind==="run"?{kind:"run",id:ref.run_id,revision:ref.run_id,title:ref.run_id}:
        {kind:"material",id:ref.material_id,revision:ref.revision,title:ref.name};
      if(!rows.has(key(target)))add({...target,links:[]});
      obj.links.push({kind:target.kind,id:target.id,revision:target.revision,relation:"evidence",
        ...("locator" in ref && ref.locator?{locator:ref.locator}:{})});
    }
  }
  return [...rows.values()];
}

type Row = [unknown, Record<string,any>];
export type PageArchive = {schema:string;workId:string;pageId:string;collections:[string,Row[]][]};
export function appendDomainPlacements(archive:PageArchive, scope: {projectId:string;copyId:string;workId:string;pageId:string},
  selected:DomainObject[], label:(kind:string)=>string, position:{x:number;y:number}) {
  if(archive.schema!=="kosmox.dim0.archive/1" || scope.workId!==archive.workId || scope.pageId!==archive.pageId)
    throw Error("Invalid board scope");
  if(!selected.length || selected.length>48) throw Error("Select up to 48 objects");
  const board="kx-"+encodeURIComponent(scope.workId)+"."+encodeURIComponent(scope.pageId);
  const table=(name:string)=>archive.collections.find(([id])=>id===name)?.[1];
  if(!table("boards")?.some(([key])=>key===board)) throw Error("Board unavailable");
  const snapshots=table("snapshots")||[], oplog=table("oplog")||[];
  const snapshot=snapshots.find(([id])=>id===board)?.[1];
  const seq=Math.max(snapshot?.seq??0,...oplog.filter(([key])=>Array.isArray(key)&&key[0]===board).map(([,rec])=>rec.seq));
  if(!Number.isSafeInteger(seq) || seq<0) throw Error("Invalid board revision");
  const ops:Record<string,unknown>[]=[];
  const records=selected.map((obj,index)=>{
    const id=crypto.randomUUID(), x=position.x+310*(index%3), y=position.y+162*Math.floor(index/3);
    const binding={schema:"kosmox.domain-ref/1",projectId:scope.projectId,copyId:scope.copyId,workId:scope.workId,
      kind:obj.kind,id:obj.id,revision:obj.revision};
    const legend=label(obj.kind)+(obj.status?" · "+label(obj.status):"");
    ops.push({type:"node.add",node:{id,type:"rect",x,y,w:274,h:126,angle:0,z:100+index,groups:[],
      content:legend+"\n"+obj.title,style:{fillStyle:"solid",strokeWidth:1,roundness:10,fontSize:15},
      data:{noteType:"note",styleType:"rectangle",version:1,graphUid:id,label:{markdown:legend},properties:{kosmoxDomain:binding}}}});
    return {obj,id,binding};
  });
  for(const {obj,id,binding} of records){
    for(const link of obj.links){
      const target=records.find(({obj:b})=>b.kind===link.kind&&b.id===link.id&&(link.revision==null||link.revision===b.revision));
      if(!target)continue;
      ops.push({type:"edge.add",edge:{id:crypto.randomUUID(),source:{nodeId:id,localOffset:{x:137,y:63}},
        target:{nodeId:target.id,localOffset:{x:137,y:63}},pathStyle:"bezier",groups:[],content:label(link.relation),
        data:{kosmoxRelation:{kind:link.relation,source:binding,target:target.binding,...("locator" in link ? {locator:link.locator}:{})}}}});
    }
  }
  const batch={id:crypto.randomUUID(),ts:Date.now(),clientId:"kosmox-domain",origin:"local",ops};
  const row:Row=[[board,seq+1],{boardId:board,seq:seq+1,batch}];
  const collections:PageArchive["collections"]=archive.collections.map(([name,rows])=>[name,name==="oplog"?[...rows,row]:rows]);
  if(!table("oplog"))collections.push(["oplog",[row]]);
  if(!table("snapshots"))collections.push(["snapshots",[]]);
  return {...archive,collections};
}
