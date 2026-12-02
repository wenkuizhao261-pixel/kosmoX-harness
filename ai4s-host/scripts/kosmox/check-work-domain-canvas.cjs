'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

module.exports = async function verifyDomainCanvas({page, canvas, board, index, dialog, step, work, project, python, runId, integration, output}) {
  await dialog.getByRole('button',{name:/^关闭$|^Close$/i}).click();
  await dialog.waitFor({state:'hidden'});
  const hold = canvas.getByRole('button',{name:/收集选区|Collect selection/i});
  const openPicker = index.getByRole('button',{name:/放置研究对象|Place research objects/i});
  async function place(pageId, cards) {
    await openPicker.click();
    const picker = canvas.getByRole('dialog',{name:/放置研究对象|Place research objects/i});
    for (const card of cards) await picker.getByRole('checkbox',{name:card}).check();
    await picker.getByRole('button',{name:/放置所选对象|Place selected/i}).click();
    await picker.waitFor({state:'hidden',timeout:25000});
    await board.getByRole('toolbar',{name:'Board toolbar'}).waitFor();
    await hold.waitFor();
    const envelope = await page.evaluate(({projectId,workId,pageId}) =>
      window.__TAURI_INTERNALS__.invoke('canvas_page_load',{projectId,workId,pageId}),{projectId:project.id,workId:work,pageId});
    const add = envelope.document.collections.find(([key]) => key==='oplog')[1]
      .flatMap(([,row]) => row.batch.ops).filter(op => op.type==='node.add' && op.node?.data?.properties?.kosmoxDomain);
    await index.getByRole('button',{name:/折叠工作索引|Fold.*index|Collapse.*index/i}).click();
    return add.map(op => op.node);
  }
  async function selectCards(nodes) {
    const world = board.locator('[data-canvas-host] > canvas + div').first();
    const transform = await world.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return {left:rect.left,top:rect.top,scale:rect.width/el.offsetWidth};
    });
    const frame = await canvas.locator('iframe').boundingBox();
    assert.ok(frame && transform.scale>0);
    for (const [i,node] of nodes.entries()) {
      if(i===1) await page.keyboard.down('Shift');
      await page.mouse.click(frame.x+transform.left+(node.x+40)*transform.scale,frame.y+transform.top+(node.y+75)*transform.scale);
    }
    if(nodes.length>1) await page.keyboard.up('Shift');
  }
  const before = await place('page-1', [/Check \+1 sideband/,/Directionality for harmonic 1/]);
  assert.equal(before.length,2);
  await selectCards(before);
  await hold.click();
  await hold.filter({hasText:/· 3/}).waitFor();
  await page.screenshot({path:path.join(output,'03-domain-cards-page-1.png')});

  await canvas.getByRole('button',{name:/新页|\+ Page/i}).click();
  await canvas.getByRole('combobox',{name:/画布页|Canvas page/i}).locator('option:checked').getByText(/第 2 页|Page 2/i).waitFor({state:'attached'});
  const afterward = await place('page-2', [/output\.json/]);
  assert.equal(afterward.length,1);
  await selectCards(afterward);
  await hold.click();
  await hold.filter({hasText:/· 4/}).waitFor();
  await canvas.getByRole('button',{name:/将选区加入对话|Add selection to chat/i}).click();
  const refs = page.getByTestId('work-agent-panel').getByTestId('canvas-context-chip');
  await refs.nth(1).waitFor();
  assert.equal(await refs.count(),2);
  await refs.first().locator('summary').click();
  await refs.nth(1).locator('summary').click();
  await refs.getByText(/Directionality for harmonic 1/).waitFor();
  await refs.getByText(/output\.json/).waitFor();
  await page.screenshot({path:path.join(output,'04-domain-cards-cross-page.png')});

  const read = spawnSync(python,['-I','-B','-X','utf8','-c', `
import json, sqlite3, sys
from pathlib import Path
root=Path(sys.argv[1])
[db]=root.rglob("collaboration.sqlite")
with sqlite3.connect(db.as_uri()+"?mode=ro",uri=True) as conn:
    print(json.dumps([json.loads(v[0]) for v in conn.execute("SELECT body FROM context_blocks ORDER BY rowid")]))
`,project.path],{encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(read.status,0,read.stderr);
  const [first, second] = JSON.parse(read.stdout);
  assert.deepEqual([first.pageId,second.pageId],['page-1','page-2']);
  assert.ok([first,second].every(value=>value.workId===work && Number.isInteger(value.pageRevision)));
  assert.deepEqual(new Set(first.refs.map(ref=>ref.domainRef.id)),new Set([step.step_id,'run.'+runId]));
  assert.deepEqual(first.edges.map(edge=>edge.domainRelation.kind),['evidence']);
  assert.deepEqual(second.refs.map(ref=>ref.domainRef.id),[integration.material.material_id]);
  assert.equal(second.refs[0].domainRef.revision,integration.material.revision);
  fs.writeFileSync(path.join(output,'domain-canvas-contexts.json'),JSON.stringify({status:'passed',blocks:[first,second]},null,2)+'\n');
};
