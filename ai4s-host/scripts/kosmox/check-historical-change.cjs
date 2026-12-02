'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {spawnSync} = require('node:child_process');

// An explicitly selected historical archive, opened read-only, in a separate desktop profile.
module.exports = async function historicalChange({page, profile, python, output}) {
  assert.ok(process.env.KOSMOX_FLOQUET_ARCHIVE, 'Select the source archive');
  const files = ['docs/research/zhen_goldstone_claim_audit_20261122.md',
    'sptc_toolbox/results/zhen_open_sptc/zhen_goldstone_claim_audit_20261122/threshold_response.json'];
  const source = files.map(f => path.join(process.env.KOSMOX_FLOQUET_ARCHIVE, f));
  const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const expected = source.map(digest);
  const project = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('create_project', {name:'Floquet–Maxwell'}));
  assert.ok(fs.realpathSync(project.path).toLowerCase().startsWith(fs.realpathSync(profile).toLowerCase()+path.sep));
  for (const [i,f] of files.entries()) {
    const copy=path.join(project.path,f);
    fs.mkdirSync(path.dirname(copy),{recursive:true});
    fs.copyFileSync(source[i],copy,fs.constants.COPYFILE_EXCL);
  }
  const observation = '在九模和十七模模型的有限条纹折点处，轴向零场扰动仍然衰减。';
  const fixture = [
    'import sys, json','from pathlib import Path','from kosmox import service',
    'root=Path(sys.argv[1]); work=service.dispatch(root,"work.create",{"title":"有限条纹的起振条件"})["work_id"]',
    'def call(op,**args): return service.dispatch(root,op,{"work_id":work,**args})',
    'refs=[]',
    'for name,loc in zip(json.loads(sys.argv[2]),["lines 40-49","$.axial_onset"]):',
    ' m=call("material.attach",path=str(root/name));refs.append({"kind":"material","material_id":m["material_id"],"revision":m["revision"],"locator":loc})',
    'change=call("evolution.record",request_id="archive-fold-onset",kind="observation",source_at="2026-11-22",question="有限条纹折点是否也是轴向零场的起振门槛？",statement=sys.argv[3],scope="固定 F=1.2、奇／均泵峰值比 0.1，两种截断模型分别重调相位。",open_question="有限种子的制备路径仍待验证。",evidence=refs)',
    'call("note.add",text="复核归档文件的显示格式。")',
    'assert call("work.handoff")["headline"]["change_id"]==change["change_id"]'
  ].join('\n');
  const seeded=spawnSync(python,['-I','-B','-X','utf8','-c',fixture,project.path,JSON.stringify(files),observation],{encoding:'utf8',windowsHide:true});
  assert.equal(seeded.status,0,seeded.stderr);
  await page.goto(new URL('/',page.url()).href);
  const board = page.getByTestId('research-home-canvas');
  await board.getByText(observation,{exact:true}).first().waitFor();
  await page.screenshot({path:path.join(output,'01-floquet-home.png')});
  await board.getByRole('button',{name:/查看依据|view evidence|show evidence/i}).first().click();
  const thread = page.getByTestId('work-research-thread');
  await thread.getByRole('button',{name:/threshold_response\.json/}).click();
  await thread.getByText(/0\.007990211159226341/).first().waitFor();
  await page.screenshot({path:path.join(output,'02-floquet-source.png')});
  await thread.getByRole('button',{name:/返回|back/i}).click();
  await thread.getByRole('button',{name:/claim_audit_20261122\.md/}).click();
  await thread.getByText(/0\.639494%/).first().waitFor();
  assert.deepEqual(source.map(digest),expected);
};
