import {useEffect, type Dispatch, type RefObject, type SetStateAction} from "react";
import {invoke} from "@tauri-apps/api/core";

type Frame = {objectId:string;sequence:number;material:{path:string;mime:string;revision:string};cursor:number};
type Parameters = {projectId:string;workId:string;pageId:string;ready:boolean;
  frame:RefObject<HTMLIFrameElement>;post:(data:Record<string,unknown>)=>void;
  setPages:Dispatch<SetStateAction<string[]>>;setError:Dispatch<SetStateAction<string>>};
async function dataURL(bytes:ArrayBuffer, type:string):Promise<string> {
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result));
    reader.onerror=()=>reject(Error("读取画布图像失败"));
    reader.readAsDataURL(new Blob([bytes],{type}));
  });
}
export function useCanvasPublications({projectId,workId,pageId,ready,frame,post,setPages,setError}:Parameters) {
  useEffect(()=>{
    if(!ready)return;
    let active=true,timer:ReturnType<typeof setTimeout>|undefined,cursor=0;
    let cancelPending:(()=>void)|undefined;
    async function place(result:Frame) {
      const bytes=await invoke<ArrayBuffer>("canvas_material_revision_read",{projectId,workId,path:result.material.path,revision:result.material.revision});
      const material=result.material.mime.startsWith("image/")
        ? {...result.material,url:await dataURL(bytes,result.material.mime)}
        : {...result.material,content:/\.(csv|tsv|xlsx)$/i.test(result.material.path)?" ":new TextDecoder().decode(bytes)};
      if(!active)return;
      const id=crypto.randomUUID();
      await new Promise<void>((resolve,reject)=>{
        const finish=(error?:string)=>{
          window.clearTimeout(deadline);window.removeEventListener("message",receive);
          cancelPending=undefined;
          if(error)reject(Error(error));else resolve();
        };
        const receive=(e:MessageEvent)=>{
          const m=e.data;
          if(e.origin!==location.origin || e.source!==frame.current?.contentWindow || m?.channel!=="kosmox.dim0/v1" ||
             m.workId!==workId || m.pageId!==pageId || m.id!==id)return;
          if(m.type==="placed")finish();else if(m.type==="error")finish(String(m.error));
        };
        const deadline=window.setTimeout(()=>finish("画布暂未确认工具结果"),10000);
        cancelPending=()=>finish();window.addEventListener("message",receive);
        post({channel:"kosmox.dim0/v1",type:"put",id,objectId:result.objectId,sequence:result.sequence,material});
      });
    }
    async function poll(){
      try {
        const response=await invoke<{pages:string[];frames:Frame[]}>("canvas_publications",{projectId,workId,pageId,after:cursor});
        if(!active)return;
        setPages(prior=>{
          const additions=response.pages.filter(p=>!prior.includes(p));
          return additions.length?[...prior,...additions]:prior;
        });
        for(const result of response.frames){
          if(!active)return;
          await place(result);cursor=result.cursor;
        }
      }catch(e){if(active)setError(String(e));}
      finally{if(active)timer=setTimeout(()=>void poll(),1400);}
    }
    void poll();
    return ()=>{active=false;if(timer)clearTimeout(timer);cancelPending?.();};
  },[projectId,workId,pageId,ready,frame,post,setPages,setError]);
}
