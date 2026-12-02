import { useCallback, useEffect, useState } from "react";
import { listSteps, readStep, type StepDetail, type StepSummary } from "@/lib/researchSteps";

export function useWorkCanvasSteps(projectId:string, workId:string, skip:boolean, updatedAt:string) {
  const [rows,setRows]=useState<StepSummary[]>([]);
  const [cursor,setCursor]=useState<string|null>(null);
  const [selected,select]=useState<StepSummary>();
  const [detail,setDetail]=useState<StepDetail>();
  const [ready,setReady]=useState(false);
  const [error,setError]=useState(false);
  const [busy,setBusy]=useState(false);
  const [generation,retry]=useState(0);
  const [page,setPage]=useState<{cursor:string; at:string}>();
  const activeCursor=page?.at===updatedAt?page.cursor:undefined;
  useEffect(()=>{
    if(skip)return;
    let alive=true;
    setBusy(true);setError(false);
    listSteps({projectId,workId},activeCursor).then(result=>{
      if(!alive)return;
      setRows(previous=>activeCursor?[...new Map([...previous,...result.steps].map(row=>[row.step_id,row])).values()]:result.steps);
      select(old=>old && (result.steps.find(step=>step.step_id===old.step_id) ?? old));
      setCursor(result.next_cursor);
      setReady(true);
    }).catch(()=>{if(alive)setError(true);}).finally(()=>{if(alive)setBusy(false);});
    return ()=>{alive=false;};
  },[projectId,workId,updatedAt,activeCursor,skip,generation]);
  useEffect(()=>{
    setDetail(undefined);
    if(!selected)return;
    let alive=true;
    readStep({projectId,workId},selected.step_id,selected.revision).then(value=>{
      if(alive && value.step_id===selected.step_id && value.revision===selected.revision)setDetail(value);
    }).catch(()=>{if(alive)setError(true);});
    return ()=>{alive=false;};
  },[projectId,workId,selected,generation,updatedAt]);
  const toggle=useCallback((row:StepSummary)=>select(old=>old?.step_id===row.step_id?undefined:row),[]);
  return {rows,ready,error,busy,detail,selected,toggle,hasMore:!!cursor,
    loadMore:()=>{if(cursor)setPage({cursor,at:updatedAt});},retry:()=>retry(n=>n+1)};
}
