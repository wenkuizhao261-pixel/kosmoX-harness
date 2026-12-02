'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');
const navigation = require('./navigation-smoke.cjs');

const mcpMode = process.argv.includes('--mcp');
const probe = mcpMode ? require('./smoke-mcp.cjs').createProbe() : null;
const marker = mcpMode ? '已收到方向性计算收据。' : '已看到固定选区。';
const note = '复核张量薄板的正一阶方向性。';
const feedback = '正一阶两侧功率均非零，已核对归一化。';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kx-ui-'));
const out = process.env.KOSMOX_SMOKE_OUT || path.join(scratch, 'evidence');
const userData = path.join(scratch, 'u');
const coreDir = path.resolve(__dirname, '..');
const report = { status: 'running', started: new Date().toISOString(), evidence: out, scratch, provider: 'loopback response fixture', stages: [], errors: [] };
report.layouts = [];
fs.mkdirSync(out, { recursive: true });
const jsonFile = path.join(out, mcpMode ? 'desktop-mcp.json' : 'desktop-smoke.json');

function profile(port) {
  const home = path.join(scratch, 'h');
  const env = {
    SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, ComSpec: process.env.ComSpec,
    PATH: process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32') : '/usr/bin:/bin',
    HOME: home, USERPROFILE: home, XDG_DATA_HOME: path.join(home, 'd'), XDG_CONFIG_HOME: path.join(home, 'c'),
    XDG_CACHE_HOME: path.join(home, 'cache'), XDG_STATE_HOME: path.join(home, 's'), TEMP: path.join(home, 't'),
    TMP: path.join(home, 't'), APPDATA: path.join(home, 'a'), LOCALAPPDATA: path.join(home, 'l'),
    OPENCODE_CONFIG: path.join(home, 'offline.json'), OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    OPENCODE_DISABLE_CLAUDE_CODE: '1', GIT_CONFIG_NOSYSTEM: '1', CI: '1', DO_NOT_TRACK: '1',
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1',
    NO_PROXY: '127.0.0.1,localhost', PYTHONPATH: coreDir, PYTHONDONTWRITEBYTECODE: '1', PYTHONUTF8: '1',
    KOSMOX_PYTHON: process.env.KOSMOX_PYTHON || path.join(coreDir, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  };
  if (process.env.KOSMOX_OPENCODE) env.KOSMOX_OPENCODE = process.env.KOSMOX_OPENCODE;
  if (process.platform !== 'win32') {
    for (const key of ['DISPLAY','WAYLAND_DISPLAY','XAUTHORITY','XDG_RUNTIME_DIR']) if (process.env[key]) env[key] = process.env[key];
  }
  for (const key of ['HOME','APPDATA','LOCALAPPDATA','XDG_DATA_HOME','XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_STATE_HOME','TEMP']) fs.mkdirSync(env[key], {recursive:true});
  fs.writeFileSync(env.OPENCODE_CONFIG, JSON.stringify({
    model: 'kxlocal/probe', small_model: 'kxlocal/probe', enabled_providers: ['kxlocal'], permission: 'ask',
    provider: {kxlocal: {name:'KosmoX Test', npm:'@ai-sdk/openai-compatible',
      options:{baseURL:'http://127.0.0.1:'+port+'/v1', apiKey:'offline-fixture'}, models:{probe:{name:'Fixture'}}}}
  }));
  return env;
}

let fixtureRequests = 0;
const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) { res.writeHead(404); res.end(); return; }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  fixtureRequests++;
  res.writeHead(200, {'content-type':'text/event-stream'});
  const send = (delta, finish_reason) => res.write('data: '+JSON.stringify({id:'mock',object:'chat.completion.chunk',model:'probe',created:0,choices:[{index:0,delta,finish_reason}]})+'\n\n');
  const complete = (delta,finish='stop')=>{ send(delta,null); send({},finish); };
  if (probe) {
    try { probe.reply(JSON.parse(Buffer.concat(chunks)), complete); }
    catch (error) { probe.error = error.message; complete({role:'assistant',content:'测试输入无效'}); }
  } else complete({role:'assistant',content:marker});
  res.end('data: [DONE]\n\n');
});

let app, page;
async function launch(env) {
  const executablePath = process.env.KOSMOX_ELECTRON || require('electron');
  app = await electron.launch({executablePath, args:['--user-data-dir='+userData, __dirname], cwd:__dirname, env, timeout:30000});
  page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', e => report.errors.push(String(e.message)));
  await page.locator('#example').waitFor();
  const actual = await app.evaluate(({app}) => app.getPath('userData'));
  assert.equal(path.resolve(actual).toLowerCase(), path.resolve(userData).toLowerCase(), 'Electron must only read the new test userData');
}
async function close() { if (app) { await app.close(); app = null; page = null; } }
async function see(id, text) {
  await page.locator('#'+id).filter({hasText:text}).waitFor({state:'visible'});
}
async function state() { return page.evaluate(() => window.kx.home()); }
async function screenshot(name) { await page.screenshot({path:path.join(out, mcpMode ? name.replace('desktop-','desktop-mcp-') : name)}); }
async function layouts(surface) {
  await navigation.captureLayouts(app,page,out,surface,mcpMode?'mcp':'desktop',report.layouts);
}
async function homeRoute() {
  await page.locator('#shell[data-route="home"]').waitFor();
  assert.equal(await page.locator('#agent-open').isVisible(), false);
}
async function openNativeFromTree(id) {
  const selector='#recent-tree [data-session-id="'+id+'"]';
  const button = page.locator(selector);
  await button.waitFor({state:'attached'});
  if (!await button.isVisible()) {
    await page.locator('#recent-tree .tree-group').filter({has:button}).locator('button[aria-expanded="false"]').click();
  }
  await button.click();
  await page.locator('#shell[data-route="studio"]').waitFor();
  await see('agent-status','已连接');
  await see('messages',marker);
}
function step(name) { report.stages.push(name); }

async function main() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const env = profile(server.address().port);
  await launch(env);
  await homeRoute();
  await layouts('empty');
  await page.locator('#example').click();
  await page.locator('#shell[data-route="studio"]').waitFor();
  await see('work-title', '对照两份端口谱');
  await page.waitForFunction(() => Array.from(document.querySelector('#spectrum').options).some(o => o.text.includes('uniform_tensor')));
  const option = await page.locator('#spectrum option').filter({hasText:'uniform_tensor'}).getAttribute('value');
  await page.locator('#spectrum').selectOption(option);
  await page.locator('#data-pane').waitFor();
  await page.locator('#harmonic').selectOption('1');
  await page.locator('#polarization').selectOption('all');
  await page.locator('#run').click();
  await page.locator('#tab-activity').click();
  await see('receipt', '方向性');
  const first = await state();
  const record = first.state.runs[0];
  assert.equal(first.state.runs.length, 1);
  assert.equal(first.state.inputs.find(i => i.artifact_id===record.input.artifact_id).name, 'uniform_tensor');
  assert.deepEqual(record.input.selection, {harmonic:1,polarization:'all'});
  assert.ok(Math.abs(record.result.directionality - (-0.0396767529953359)) < 1e-12);
  assert.equal(record.status,'succeeded');
  report.project = first.path;
  report.work_id = first.work_id;
  report.run_id = record.run_id;
  report.harmonic = record.input.selection.harmonic;
  report.result = record.result;
  await screenshot('desktop-run.png');
  step('在张量谱的 +1 边带运行方向性分析并取得原始收据');

  await page.locator('#feedback-text').fill(feedback);
  await page.locator('#feedback-form button').click();
  await see('feedback-list', feedback);
  await page.locator('#note-text').fill(note);
  await page.locator('#note-form button').click();
  await see('note-list', note);
  step('保存 Run 反馈、Work 笔记');

  await page.locator('#tab-spectrum').click();
  await page.locator('#agent-open').click();
  await see('agent-status', '已连接');
  const session = (await state()).state.sessions[0];
  assert.ok(session.native_id && session.runtime==='opencode');
  report.native_session = session.native_id;
  if (mcpMode) await require('./smoke-mcp.cjs').installOneTimeChoice(app);
  await page.locator('#pin').click();
  await see('selection-chip','+1');
  await page.locator('#agent-input').fill(mcpMode ? '请调用已安装的研究工具，计算这个固定选区的方向性。' : '请确认已收到这次固定选区。');
  await page.locator('#agent-send').click();
  await see('messages', marker);
  assert.ok(fixtureRequests > 0);
  let runIDs = [record.run_id];
  if (probe) {
    assert.equal(probe.error, null);
    const after = await state();
    assert.equal(after.state.runs.length, 2);
    const other = after.state.runs.find(r=>r.run_id!==record.run_id);
    const receipt = await page.evaluate(({work_id,run_id})=>window.kx.call('run.get',{work_id,run_id}),
      {work_id:first.work_id,run_id:other.run_id});
    assert.equal(receipt.actor, 'harness:opencode');
    assert.equal(receipt.work_id, first.work_id);
    assert.equal(receipt.project_id,first.state.project.project_id);
    assert.deepEqual(receipt.session_ref,{runtime:'opencode',native_id:session.native_id,session_id:session.session_id});
    assert.equal(receipt.request_id,probe.requestId);
    assert.equal(receipt.status, 'succeeded');
    assert.equal(probe.selection.revision,record.input.revision);
    assert.equal(probe.selection.artifact_id,record.input.artifact_id);
    assert.deepEqual(receipt.input,record.input);
    assert.deepEqual(receipt.result,record.result);
    assert.ok(probe.resultText.includes(receipt.run_id) && probe.resultText.includes(receipt.output.revision));
    report.permissions = await app.evaluate(()=>globalThis.kxTestPermissions);
    assert.equal(report.permissions.length,1);
    report.tool = probe.toolName;
    report.mcp_receipt = receipt;
    runIDs = [record.run_id,receipt.run_id].sort();
    step('真实 ACP 请求工具权限，经 MCP 执行，并将原生会话与第二个 Run 关联');
  }
  await screenshot('desktop-agent.png');
  step('真实 OpenCode 创建原生会话，固定选区交给本机回复服务');
  await page.locator('#nav-home').click();
  await homeRoute();
  await page.locator('#recent-tree [data-session-id="'+session.native_id+'"]').waitFor({state:'attached'});
  await page.locator('#overview [data-project-path]').first().waitFor();
  assert.ok((await page.locator('#overview [data-project-path]').evaluateAll(nodes=>nodes.map(node=>node.dataset.projectPath))).includes(first.path));
  await page.locator('#overview .progress-row[data-work-id="'+first.work_id+'"][data-activity-kind="note"]').waitFor();
  await page.locator('#overview .progress-row[data-work-id="'+first.work_id+'"][data-activity-kind="run"]').first().waitFor();
  await layouts('home');
  const continued = page.locator('#overview .continue-work[data-work-id="'+first.work_id+'"]');
  await continued.click();
  await page.locator('#shell[data-route="studio"]').waitFor();
  await see('agent-status','已连接');
  await see('messages',marker);
  assert.equal(await page.locator('#session').inputValue(),session.native_id);
  await page.locator('#tab-spectrum').click();
  await layouts('studio');
  step('总览显示已进行的研究，继续上次的研究会打开原会话和工作');
  await close();
  const requestsBeforeRestart = fixtureRequests;

  await launch(env);
  await homeRoute();
  await openNativeFromTree(session.native_id);
  await see('work-title','对照两份端口谱');
  await page.locator('#tab-activity').click();
  await see('feedback-list',feedback);
  await see('note-list',note);
  const reopened = await state();
  assert.equal(reopened.work_id, first.work_id);
  assert.equal(reopened.path, first.path);
  assert.deepEqual(reopened.state.runs.map(r => r.run_id).sort(), runIDs);
  assert.equal(reopened.state.feedback[0].run_id, record.run_id);
  await page.locator('#run-list button').filter({hasText:record.run_id.slice(0,9)}).click();
  await see('receipt', record.run_id);
  assert.equal(fixtureRequests,requestsBeforeRestart);
  assert.deepEqual((await state()).state.runs.map(r=>r.run_id).sort(),runIDs);
  report.reopened_run_ids = runIDs;
  step('重开同一项目，找回原 Run、反馈、笔记和原生会话历史');
  await screenshot('desktop-reopened.png');
  assert.deepEqual(report.errors, []);
  report.status = 'passed';
}

(async () => {
  try { await main(); } catch (error) {
    report.status = 'failed'; report.failure = String(error.stack || error); report.fixture_error = probe?.error;
    if (page && !page.isClosed()) {
      report.notice = await page.locator('#notice').textContent().catch(()=>'');
      report.agentStatus = await page.locator('#agent-status').textContent().catch(()=>'');
      await screenshot('desktop-failure.png').catch(()=>{});
    }
    process.exitCode = 1;
  } finally {
    await close().catch(()=>{});
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    report.fixture_requests = fixtureRequests;
    fs.writeFileSync(jsonFile, JSON.stringify(report,null,2)+'\n');
    console.log(jsonFile,report.status, report.failure || '');
  }
})();
