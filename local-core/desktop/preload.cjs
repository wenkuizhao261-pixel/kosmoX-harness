'use strict';
const {contextBridge,ipcRenderer}=require('electron');
const invoke=(action,...args)=>ipcRenderer.invoke('kosmox',action,...args);
contextBridge.exposeInMainWorld('kx',{
  overview:()=>invoke('overview'), openRecent:(folder,workId)=>invoke('openRecent',folder,workId),
  home:()=>invoke('home'), example:()=>invoke('example'), chooseProject:()=>invoke('chooseProject'),
  selectWork:id=>invoke('selectWork',id), chooseMaterial:()=>invoke('chooseMaterial'),
  chooseArchive:()=>invoke('chooseArchive'), call:(op,args={})=>invoke('call',op,args),
  agentOpen:(id,runtime)=>invoke('agentOpen',id,runtime), agentSend:(text,selection)=>invoke('agentSend',text,selection),
  agentStop:()=>invoke('agentStop'), onAgent:fn=>{
    const listener=(_,event)=>fn(event);
    ipcRenderer.on('kosmox:agent',listener);
    return ()=>ipcRenderer.removeListener('kosmox:agent',listener);
  }
});
