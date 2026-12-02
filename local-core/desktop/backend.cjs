'use strict';
const {spawn} = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline');
const root = path.resolve(__dirname, '..');
const python = process.env.KOSMOX_PYTHON || path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

function connect(project) {
  const child = spawn(python, ['-u', '-m', 'kosmox', 'api', project], {
    cwd: root, windowsHide: true, stdio: ['pipe','pipe','pipe'],
    env: {...process.env, PYTHONUTF8:'1', PYTHONDONTWRITEBYTECODE:'1'}
  });
  let closed = false, failure = '', seq = 0;
  const pending = new Map();
  const done = new Promise(resolve => child.once('close',resolve));
  function stop(message) {
    closed = true;
    for (const waiter of pending.values()) {clearTimeout(waiter.timer); waiter.reject(new Error(message));}
    pending.clear();
  }
  child.stderr.on('data',chunk => {failure=(failure+chunk).slice(-1200);});
  child.once('error',()=>stop('无法启动本地内核。请先运行 uv sync --locked。'));
  child.once('close',()=>stop(failure || '本地内核连接已关闭。'));
  child.stdin.on('error',()=>stop('本地内核输入连接已关闭。'));
  readline.createInterface({input:child.stdout}).on('line',line=>{
    let message;
    try {message=JSON.parse(line);} catch {stop('内核返回了无法读取的响应。'); child.kill();return;}
    const waiter=pending.get(message.id);
    if(!waiter) return;
    clearTimeout(waiter.timer);pending.delete(message.id);
    if(message.ok) waiter.resolve(message.data);
    else waiter.reject(new Error((message.error?.message || '操作失败') + (message.error?.run_id ? ' · Run '+message.error.run_id : '')));
  });
  return {
    call(op,args={}) {
      if(closed) return Promise.reject(new Error('本地内核连接已关闭。'));
      const id=++seq;
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{pending.delete(id);reject(new Error('请求超时，可从原工作查询记录。'));},60000);
        pending.set(id,{resolve,reject,timer});
        child.stdin.write(JSON.stringify({api:1,id,op,args})+'\n');
      });
    },
    async close() {
      if(!closed) {child.stdin.end(); const timer=setTimeout(()=>child.kill(),1200); try {await done;} finally {clearTimeout(timer);}}
    }
  };
}
module.exports={connect,python,root};
