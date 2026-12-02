'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

// A local provider that can only make one scientific call, using the selection actually sent by the UI.
function createProbe() {
  const probe = {requestId:randomUUID(), toolName:null, selection:null, resultText:null, error:null};
  probe.reply = (data, send) => {
    if (!data.tools?.length) return send({role:'assistant',content:'本地选区复核'});
    const id = 'kosmox_desktop_run';
    const result = data.messages.find(m=>m.role==='tool' && m.tool_call_id===id);
    if (result) {
      probe.resultText = typeof result.content==='string' ? result.content : JSON.stringify(result.content);
      return send({role:'assistant',content:'已收到方向性计算收据。'});
    }
    const names = data.tools.map(t=>t.function.name);
    const name = names.find(n=>n.endsWith('kosmox_run'));
    const useExecute = names.includes('execute') && JSON.stringify(data.messages).includes('tools.kosmox.kosmox_run(');
    assert.ok(name || useExecute, 'OpenCode did not advertise the project MCP tool');
    const userBlocks = data.messages.filter(m=>m.role==='user').flatMap(m=>(
      typeof m.content==='string' ? [m.content] : m.content.filter(x=>x.type==='text').map(x=>x.text)
    ));
    const header = '〔KosmoX 工作上下文〕';
    const line = userBlocks.flatMap(text=>text.split(header).slice(1)).at(-1)?.trimStart().split('\n')[0];
    assert.ok(line, 'The GUI did not hand over its research selection');
    const selected = JSON.parse(line).selection;
    assert.equal(selected.harmonic, 1);
    assert.equal(selected.polarization, 'all');
    assert.equal(selected.representation, 'floquet.periodic-ports@1');
    const {revision,artifact_id,harmonic,polarization} = selected;
    const args = {revision,artifact_id,harmonic,polarization,request_id:probe.requestId};
    probe.selection = selected;
    probe.toolName = name || 'tools.kosmox.kosmox_run';
    const payload = name ? args : {code:'return await tools.kosmox.kosmox_run('+JSON.stringify(args)+')'};
    send({role:'assistant',tool_calls:[{index:0,id,type:'function',function:{
      name:name || 'execute',arguments:JSON.stringify(payload)
    }}]}, 'tool_calls');
  };
  return probe;
}

async function installOneTimeChoice(app) {
  await app.evaluate(({dialog})=>{
    globalThis.kxTestPermissions = [];
    dialog.showMessageBox = async (_window, box) => {
      if (box.title !== 'OpenCode 工具请求') throw new Error('Unexpected non-tool dialog');
      const index = box.buttons.findIndex(label=>/allow once|允许一次|仅允许一次/i.test(label));
      if (index <= 0 || globalThis.kxTestPermissions.length !== 0) throw new Error('Unexpected permission choices or repeated request');
      globalThis.kxTestPermissions.push({title:box.title,choice:box.buttons[index]});
      return {response:index,checkboxChecked:false};
    };
  });
}

module.exports = {createProbe,installOneTimeChoice};
