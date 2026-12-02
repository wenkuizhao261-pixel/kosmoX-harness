'use strict';

// Transparently forward a local MCP stdio connection. Signal only after the runtime's
// actual tools/list response has been forwarded, without persisting payloads or arguments.
const fs = require('node:fs');
const {spawn} = require('node:child_process');
const {Transform} = require('node:stream');
const [marker, command, ...args] = process.argv.slice(2);
const LIMIT = 4 * 1024 * 1024;
const pending = new Set();
const childEnv = {...process.env};
delete childEnv.ELECTRON_RUN_AS_NODE;
const child = spawn(command,args,{env:childEnv,windowsHide:true,stdio:['pipe','pipe','inherit']});
function inspect(direction) {
  let parts=[],size=0,skipped=false;
  return new Transform({transform(chunk,enc,done) {
    this.push(chunk);
    for (let start=0;start<chunk.length;) {
      const nl=chunk.indexOf(10,start), end=nl<0?chunk.length:nl;
      const piece=chunk.subarray(start,end);size+=piece.length;
      if(size>LIMIT){parts=[];skipped=true;}
      if(!skipped)parts.push(piece);
      if(nl<0)break;
      if(!skipped){
        try {
          const msg=JSON.parse(Buffer.concat(parts,size).toString('utf8'));
          if(direction==='request' && msg.method==='tools/list' && msg.id!=null && pending.size<32) pending.add(msg.id);
          if(direction==='response' && pending.delete(msg.id) && Array.isArray(msg.result?.tools)) {
            // Do not recreate markers during later list refreshes after adapter shutdown.
            fs.writeFileSync(marker,'ready',{flag:'wx',mode:0o600});
          }
        } catch { /* other payloads pass through untouched */ }
      }
      parts=[];size=0;skipped=false;start=nl+1;
    }
    done();
  }});
}
process.stdin.pipe(inspect('request')).pipe(child.stdin);
child.stdout.pipe(inspect('response')).pipe(process.stdout);
process.stdin.on('end',()=>{const timer=setTimeout(()=>child.kill(),750);timer.unref();});
child.stdin.on('error',()=>{});
child.once('error',()=>process.exitCode=1);
child.once('close',code=>{process.exitCode=code ?? 1;process.stdin.destroy();});
