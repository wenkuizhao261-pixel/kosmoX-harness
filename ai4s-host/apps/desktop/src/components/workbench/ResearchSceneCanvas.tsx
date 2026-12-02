import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Canvas } from "@canvas-harness/react";
import { asEdgeId, asNodeId, createCanvasStore, defineNode, hitTestPoint, screenToWorld } from "@canvas-harness/core";
import { wrapSceneText, type ResearchScene, type ResearchSceneItem } from "@/lib/projectResearchScene";
import css from "./ProjectResearchFocus.module.css";
import { ResearchMapNode } from "./ResearchMapNode";

const mapType=defineNode({type:"research-map-entry",view:ResearchMapNode,lod:{minZoomForReact:.25},
  drawPlaceholder(ctx,node){
    ctx.strokeStyle="#89978f";ctx.strokeRect(0,0,node.w,node.h);
    ctx.fillStyle="#66746e";ctx.font="15px sans-serif";ctx.fillText((node.content||"").split("\n")[0],8,23,node.w-16);
  }});

// A research lens lives only in memory. The actual project board stays mounted
// behind this view, so reading a judgment cannot publish, move or delete a placement.
export function ResearchSceneCanvas({scene,onOpen,target,overview=false}:{
  scene:ResearchScene;onOpen:(row:ResearchSceneItem)=>void;target:string;overview?:boolean;
}) {
  const host=useRef<HTMLDivElement>(null);
  const visibleArea=useRef<HTMLDivElement>(null);
  const manuallyPositioned=useRef(false);
  const start=useRef<{x:number;y:number;button?:HTMLButtonElement}>();
  const handledPointer=useRef<number>();
  const lastTarget=useRef<string>();
  const [area,setArea]=useState({left:0,top:0,width:800,hostWidth:800});
  const [dark,setDark]=useState(document.documentElement.dataset.theme==="dark");
  const store=useMemo(()=>createCanvasStore({nodeTypes:[mapType]}),[]);
  const byId=useMemo(()=>new Map(scene.items.map(item=>[item.id,item])),[scene]);
  const panTool="pan";
  const paper={color:dark?"#222428":"#eeeff1",pattern:"dots" as const,gap:24};
  useLayoutEffect(()=>{
    const el=host.current;
    const safe=visibleArea.current;
    if (!el || !safe) return;
    const measure=()=>{
      if(safe.offsetWidth<=0)return;
      const next={left:safe.offsetLeft,top:safe.offsetTop,width:safe.offsetWidth,hostWidth:el.clientWidth};
      setArea(old=>manuallyPositioned.current && old.hostWidth===next.hostWidth ||
        old.left===next.left && old.top===next.top && old.width===next.width && old.hostWidth===next.hostWidth ? old : next);
    };
    measure();
    const resize=new ResizeObserver(measure);resize.observe(el);resize.observe(safe);
    const theme=new MutationObserver(()=>setDark(document.documentElement.dataset.theme==="dark"));
    theme.observe(document.documentElement,{attributes:true,attributeFilter:["data-theme"]});
    return ()=>{resize.disconnect();theme.disconnect();};
  },[]);
  useLayoutEffect(()=>{
    const width=area.width;
    const col=width>=620 ? 2 : 1;
    const gap=col===2 ? Math.min(92,width*.075) : 26;
    const w=Math.max(150,Math.min(overview?302:360,(width-40-gap*(col-1))/col));
    const shownColumns=col===2 && scene.items.some(item=>item.column===1 || item.source || item.stateSource || item.trace) ? 2 : 1;
    const inset=Math.max(18,Math.min(88,(width-w*shownColumns-gap*(shownColumns-1))/2));
    const y=[area.top+16,area.top+16];
    store.batch(()=>{
      const selected=store.getSelection();
      for(const edge of store.getAllEdges())store.removeEdge(edge.id);
      for(const node of store.getAllNodes())store.removeNode(node.id);
      for(const item of scene.items) {
        const slot=col===2 && (item.source || item.stateSource || item.trace || item.column===1) ? 1 : 0;
        const nodeWidth=item.projectRoot ? Math.min(width-2*inset,w*1.5) :
          item.openWork && !item.text ? Math.min(w,Math.max(184,32+Array.from(item.title).reduce((n,c)=>n+(c.charCodeAt(0)>255?17:9),0))) : w;
        const content=wrapSceneText(item.title+"\n"+item.text,Math.max(4,Math.floor((nodeWidth-36)/16)));
        const lines=Math.max(1,content.trim().split("\n").length-1);
        const h=item.projectRoot ? 92 : Math.min(180,Math.max(item.session?106:96,68+Math.min(4,lines)*25));
        store.addNode({id:asNodeId(item.id),type:"research-map-entry",x:area.left+inset+slot*(w+gap),y:y[slot],w:nodeWidth,h,
          angle:0,groups:[],locked:true,content,style:{fontFamily:"sans-serif",fontSize:"M",textAlign:"left",autoFit:false,
            textColor:dark?"#ededf1":"#292a2d",...(item.type==="rect"?{backgroundColor:dark?"#343539":"#fcfcfa",strokeColor:dark?"#8d8d92":"#a0a0a4",roundness:12}:{} )}});
        y[slot]+=h+(overview?32:26);
        if(item.projectRoot)y[1]=y[0];
      }
      for(const [index,link] of scene.links.entries()){
        const a=store.getNode(asNodeId(link.from)),b=store.getNode(asNodeId(link.to));
        if(!a||!b)continue;
        const adjacent=a.x!==b.x;
        const forward=b.y>=a.y;
        store.addEdge({id:asEdgeId("relation."+index),groups:[],locked:true,z:-1,
          pathStyle:"bezier",style:{strokeColor:byId.get(link.to)?.related && byId.get(link.from)?.related?"#578773":dark?"#727874":"#b0b8b1",targetArrowhead:overview?"none":"arrow",fontSize:"S",textColor:dark?"#ededf1":"#393b3f"},
          source:{nodeId:a.id,localOffset:adjacent?{x:a.x<b.x?a.w:0,y:a.h/2}:{x:a.w/2,y:forward?a.h:0}},
          target:{nodeId:b.id,localOffset:adjacent?{x:a.x<b.x?0:b.w,y:b.h/2}:{x:b.w/2,y:forward?0:b.h}},
          });
      }
      if(selected.length)store.setSelection(selected.filter(id=>store.getNode(asNodeId(id))||store.getEdge(asEdgeId(id))));
    });
  },[store,scene,byId,area,dark,overview]);
  useEffect(()=>{
    if(!target || lastTarget.current===target)return;
    const safe=visibleArea.current, node=store.getNode(asNodeId(target));
    if(!safe||!node)return;
    lastTarget.current=target;
    const camera=store.getCamera();
    // Leave the opening composition visible. Bring the requested record back
    // into view only if it is outside the visible region.
    const screenX=(node.x-camera.x)*camera.z,screenY=(node.y-camera.y)*camera.z;
    if(screenX<safe.offsetLeft || screenX>safe.offsetLeft+safe.offsetWidth-48 ||
       screenY<safe.offsetTop || screenY>safe.offsetTop+safe.offsetHeight-48)
      store.setCamera({x:node.x-(safe.offsetLeft+24)/camera.z,y:node.y-(safe.offsetTop+24)/camera.z,z:camera.z});
  },[target,store,scene,area]);
  return <div className={css.board} ref={host} data-testid={overview?"project-overview-native":"research-focus-native"}
    onWheelCapture={()=>{manuallyPositioned.current=true;}}
    onPointerMoveCapture={event=>{
      const from=start.current;
      if(from && !from.button && event.buttons && Math.hypot(event.clientX-from.x,event.clientY-from.y)>5)manuallyPositioned.current=true;
    }}
    onPointerDownCapture={event=>{
      const button=(event.target as Element).closest<HTMLButtonElement>("button[data-scene-item]");
      start.current={x:event.clientX,y:event.clientY,button:button??undefined};
      if(button && event.button===0){event.stopPropagation();button.focus({preventScroll:true});}
    }}
    onPointerCancelCapture={()=>{start.current=undefined;}}
    onClickCapture={event=>{
      if(event.detail && handledPointer.current && Date.now()-handledPointer.current<800){
        event.stopPropagation();handledPointer.current=undefined;
      }
    }}
    onPointerUpCapture={event=>{
      const origin=start.current;
      start.current=undefined;
      if(event.button!==0 || !origin || Math.hypot(event.clientX-origin.x,event.clientY-origin.y)>5)return;
      if(origin.button){
        event.stopPropagation();
        const item=byId.get(origin.button.dataset.sceneItem!);
        if(item && (event.target as Element).closest("button")===origin.button){
          handledPointer.current=Date.now();onOpen(item);
        }
        return;
      }
      const rect=event.currentTarget.getBoundingClientRect(), camera=store.getCamera();
      const hit=hitTestPoint(store,screenToWorld({x:event.clientX-rect.left,y:event.clientY-rect.top},camera),camera.z);
      const item=hit && scene.items.find(row=>row.id===hit.nodeId);
      if(item)onOpen(item);
    }}>
    <div aria-hidden="true" ref={visibleArea} className={css.safeArea}/>
    <Canvas store={store} tool={panTool} maxDpr={2} background={paper} renderCustomNodeView={id=>{
      const item=byId.get(id);return item?<ResearchMapNode item={item} onOpen={()=>onOpen(item)}/>:null;
    }}/>
  </div>;
}

