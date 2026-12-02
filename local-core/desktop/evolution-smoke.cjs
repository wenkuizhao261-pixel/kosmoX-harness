'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kx-evolution-'));
const userData = path.join(scratch, 'profile');
const out = path.resolve(process.env.KOSMOX_SMOKE_OUT || path.join(__dirname, '../../outputs/work-evolution'));
fs.mkdirSync(out, {recursive:true});
const changes = [
  {focus:'比较正一阶边带的上下侧功率。', reason:'两份归档可分别给出相同单位的功率分数。'},
  {focus:'逐项复核正一阶边带的 TE 和 TM 分量。', reason:'合计功率无法区分出射偏振，需要分通道比较。'}
];
const report = {status:'running', changes, pageErrors:[]};
let app, page;

async function launch() {
  const env = {
    SystemRoot:process.env.SystemRoot, WINDIR:process.env.WINDIR, ComSpec:process.env.ComSpec,
    PATH:process.env.PATH, HOME:scratch, USERPROFILE:scratch, APPDATA:scratch, LOCALAPPDATA:scratch,
    TEMP:scratch, TMP:scratch, PYTHONUTF8:'1', PYTHONDONTWRITEBYTECODE:'1',
    HTTP_PROXY:'http://127.0.0.1:1', HTTPS_PROXY:'http://127.0.0.1:1', NO_PROXY:'localhost,127.0.0.1'
  };
  if (process.env.KOSMOX_PYTHON) env.KOSMOX_PYTHON = process.env.KOSMOX_PYTHON;
  app = await electron.launch({executablePath:process.env.KOSMOX_ELECTRON || require('electron'),
    args:['--user-data-dir='+userData,__dirname], cwd:__dirname, env});
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  const actualProfile = await app.evaluate(({app})=>app.getPath('userData'));
  assert.equal(path.resolve(actualProfile),path.resolve(userData));
  await page.locator('#shell[data-route="home"]').waitFor();
}

async function saveFocus({focus,reason}) {
  await page.locator('#edit-details > summary').click();
  await page.locator('#focus').fill(focus);
  await page.locator('#edit-reason').fill(reason);
  await page.locator('#work-edit button[type="submit"], #work-edit button:not([type])').click();
  await page.locator('#work-focus').filter({hasText:focus}).waitFor();
}

async function readTimeline() {
  await page.locator('#tab-activity').click();
  const list=page.locator('#evolution-list');
  await list.waitFor();
  for (const {focus,reason} of changes) {
    await list.filter({hasText:focus}).waitFor();
    await list.filter({hasText:reason}).waitFor();
  }
  return list.innerText();
}

async function close() {
  if (app) { await app.close(); app = null; }
}

async function main() {
  await launch();
  await page.locator('#example').click();
  await page.locator('#work-title').filter({hasText:'对照两份端口谱'}).waitFor();
  const opened=await page.evaluate(()=>window.kx.home());
  report.work_id=opened.work_id;
  report.project_id=opened.state.project.project_id;
  for (const change of changes) await saveFocus(change);
  const before=await readTimeline();
  await close();
  await launch();
  await page.locator('#overview [data-work-id="'+opened.work_id+'"]').first().click();
  await page.locator('#work-focus').filter({hasText:changes[1].focus}).waitFor();
  const reopened=await page.evaluate(()=>window.kx.home());
  assert.equal(reopened.work_id,opened.work_id);
  assert.equal(reopened.state.project.project_id,report.project_id);
  const after=await readTimeline();
  assert.equal(after,before);
  const history=await page.evaluate(work_id=>window.kx.call('research.evolution',{work_id}),opened.work_id);
  for (const change of changes) {
    const matches=history.events.filter(event=>event.reason===change.reason);
    assert.equal(matches.length,1);
    assert.ok(JSON.stringify(matches[0]).includes(change.focus));
  }
  report.events=history.events;
  report.sameHistoryAfterRestart=true;
  await page.locator('#evolution-list').scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(out,'work-evolution.png')});
  assert.deepEqual(report.pageErrors,[]);
  report.status='passed';
}

(async()=>{
  try {await main();}
  catch(error) { report.status='failed';report.error=String(error.stack || error);process.exitCode=1; }
  finally {
    await close();
    const receipt=path.join(out,'work-evolution.json');
    fs.writeFileSync(receipt,JSON.stringify(report,null,2)+'\n');
    console.log(report.status, receipt, report.error || '');
  }
})();
