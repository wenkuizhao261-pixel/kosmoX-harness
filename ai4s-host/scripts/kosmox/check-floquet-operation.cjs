'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');
const {spawnSync} = require('node:child_process');

module.exports = async function verifyFloquetOperation({page, profile, python, output}) {
  assert.ok(process.env.KOSMOX_FLOQUET_INPUT, 'Select the original Floquet input directory');
  const project = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('create_project', {name:'Floquet directionality'}));
  assert.ok(fs.realpathSync(project.path).toLowerCase().startsWith(fs.realpathSync(profile).toLowerCase() + path.sep));
  const members = ['arrays.npz','material.npz','request.json','result.json'];
  const archive = path.join(project.path, 'uniform_tensor');
  const source = name => path.join(process.env.KOSMOX_FLOQUET_INPUT, name);
  const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const original = Object.fromEntries(members.map(name => [name,digest(source(name))]));
  fs.mkdirSync(archive);
  for (const name of members) {
    const copy = path.join(archive, name);
    fs.copyFileSync(source(name), copy, fs.constants.COPYFILE_EXCL);
    assert.equal(digest(copy), original[name]);
  }
  function runPython(args, input) {
    const run = spawnSync(python, ['-I','-B','-X','utf8',...args], {encoding:'utf8',windowsHide:true,timeout:35000,input});
    assert.equal(run.status, 0, run.stderr || String(run.error));
    return JSON.parse(run.stdout);
  }
  const {work, step, input, expected, observer} = runPython(['-c', `
import sys, json
from pathlib import Path
from kosmox import service
import numpy as np
root, archive, connection = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
work = service.dispatch(root, "work.create", {"title":"Floquet +1, both polarizations"})["work_id"]
other = service.dispatch(root, "work.create", {"title":"Independent Work control"})["work_id"]
entry = service.dispatch(root, "input.register", {"archive":str(archive)})
step = service.dispatch(root, "step.begin", {"work_id":work, "title":"Check +1 sideband",
    "agreement":{"objective":"Calculate selected outgoing powers and directionality from the original port amplitudes."},
    "request_id":"floquet-v1-acceptance-task"})
service.dispatch(root, "session.bind", {"work_id":work, "runtime":"opencode",
    "native_id":"acceptance-independent-mcp", "connection_id":connection})
summary=json.loads((archive/"result.json").read_bytes())["summary"]
drive=next(i for i,p in enumerate(summary["inputs"]) if p["side"]=="upper" and p["polarization"]=="TE" and p["harmonic"]==0)
with np.load(archive/"arrays.npz",allow_pickle=False) as data:
    incident=float(summary["input_power"][drive])
    ports={side:float(sum(abs(data["outgoing"][i,drive])**2 for i,p in enumerate(summary["outputs"])
        if p["side"]==side and p["harmonic"]==1)/incident) for side in ["upper","lower"]}
ports["directionality"]=(ports["upper"]-ports["lower"])/(ports["upper"]+ports["lower"])
print(json.dumps(dict(work=work,step=step,input=entry,expected=ports,observer=dict(connection=connection,other=other))))
`,project.path,archive,randomUUID().replaceAll('-','')]);

  await page.goto(new URL('/',page.url()).href);
  await page.getByTestId('research-home-canvas').locator('[data-project-id="'+project.id+'"]').click();
  await page.getByTestId('research-project-canvas').locator('[data-work-id="'+work+'"]').click();
  const host = page.getByTestId('work-view-workspace').filter({visible:true}).first();
  assert.equal(await host.getAttribute('data-work'),work);
  const canvas = host.getByTestId('dim0-work-canvas');
  const board = canvas.frameLocator('iframe');
  const index = board.getByTestId('work-board-index');
  await index.getByRole('button',{name:/^运行科研能力$|^Run a capability$/i}).click();
  const dialog = host.getByRole('dialog',{name:/^运行科研能力$|^Run a capability$/i});
  const release = dialog.locator('code[title]').first();
  await release.waitFor();
  const releaseId = await release.getAttribute('title');
  assert.match(releaseId,/^[a-f0-9]{64}$/);
  const adopt = dialog.getByRole('button',{name:/在此 Work 中采用|Adopt this release/i});
  await adopt.click();
  await adopt.waitFor({state:'hidden'});
  await dialog.getByLabel(/已登记的输入版本|Registered input revision/i).selectOption(input.artifact_id+input.revision);
  const harmonic = dialog.getByLabel(/谐波阶次|Harmonic/i);
  await harmonic.selectOption('1');
  await dialog.getByLabel(/偏振|Polarization/i).selectOption('all');
  const task = dialog.getByLabel(/研究步骤及约定版本|Task and agreement version/i);
  await task.selectOption(step.step_id);
  assert.match(await task.locator('option:checked').innerText(),new RegExp(' · '+step.revision+'$'));
  await page.screenshot({path:path.join(output,'01-floquet-selected.png')});
  await dialog.getByRole('button',{name:/运行选定输入|Run selection/i}).click();
  const receiptView = dialog.locator('output');
  await receiptView.or(dialog.getByRole('alert')).first().waitFor({timeout:50000});
  assert.equal(await dialog.getByRole('alert').count(),0,await dialog.innerText());
  assert.match(await receiptView.innerText(),/成功|Succeeded/i);
  const runId = await receiptView.locator('code').innerText();
  assert.match(runId,/^[a-f0-9]{32}$/);
  await page.screenshot({path:path.join(output,'02-floquet-receipt.png')});

  const runDir = path.join(project.path,'.kosmox','works',work,'runs',runId);
  const receipt = JSON.parse(fs.readFileSync(path.join(runDir,'final','receipt.json'),'utf8'));
  const outputFile = path.join(runDir, receipt.output.file);
  const product = JSON.parse(fs.readFileSync(outputFile,'utf8'));
  assert.equal(receipt.status,'succeeded');
  assert.equal(receipt.work_id,work);
  assert.equal(receipt.agreement_ref.step_id,step.step_id);
  assert.equal(receipt.agreement_ref.revision,step.revision);
  assert.equal(receipt.operation_ref.release_id,releaseId);
  assert.equal(receipt.input.artifact_id,input.artifact_id);
  assert.equal(receipt.input.revision,input.revision);
  assert.deepEqual(receipt.input.selection,{harmonic:1,polarization:'all'});
  assert.equal(product.produced_by,runId);
  assert.deepEqual(product.result,receipt.result);
  assert.equal(digest(outputFile),receipt.output.revision);
  for (const key of ['upper','lower','directionality']) assert.ok(Math.abs(product.result[key]-expected[key]) < 1e-12,key);

  const rpc = {jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'kosmox_invocation',arguments:{run_id:runId}}};
  const get = (binding, opts=[]) => runPython(['-m','kosmox','mcp',project.path,binding,...opts],JSON.stringify(rpc)+'\n').result;
  const response = get(work,['--connection',observer.connection,'--runtime','opencode']);
  assert.equal(response.isError,undefined,JSON.stringify(response));
  const observed = JSON.parse(response.content[0].text);
  const {integration,request_id,...sameRun} = observed;
  const {request_id:internalRequest,...savedRun} = receipt;
  assert.match(internalRequest,/^invoke:[a-f0-9]{64}$/);
  assert.deepEqual(sameRun,savedRun);
  assert.equal(request_id,receipt.operation_ref.request_id);
  assert.equal(integration.status,'recorded',JSON.stringify(integration));
  assert.equal(integration.material.revision,receipt.output.revision);
  assert.equal(integration.check.verdict,'passed');
  assert.equal(get(observer.other).isError,true);
  assert.deepEqual(Object.fromEntries(members.map(name => [name,digest(source(name))])),original);
  fs.copyFileSync(outputFile,path.join(output,'output.json'));
  fs.writeFileSync(path.join(output,'floquet-operation.json'),JSON.stringify({
    status:'passed',archive_sha256:original,expected_from_original_arrays:expected,
    mcp_read:'Independent bound OpenCode connection; cross-Work read rejected',
    receipt:observed
  },null,2)+'\n');

  if (process.argv.includes('--domain-canvas')) {
    await require('./check-work-domain-canvas.cjs')({page, canvas, board, index, dialog, step, work, project, python, runId, integration, output});
  }
};
