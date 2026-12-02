const fs=require('node:fs'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),assert=require('node:assert/strict');
const {chromium}=require(process.env.KOSMOX_PLAYWRIGHT || 'playwright-core');
const {nativeWindow,closeOwnedWindow}=require('./native-smoke-window.cjs');
const [exe,python,trial]=process.argv.slice(2).map(p=>path.resolve(p));
const record=JSON.parse(fs.readFileSync(path.join(trial,'native-reopen.json'),'utf8'));
let child,browser,page;
const result={status:'incomplete',setup:'Restart existing test profile. No new research or model request.',cases:[]};
const save=()=>fs.writeFileSync(path.join(trial,'verified-desktop.json'),JSON.stringify(result,null,2));
async function main(){
 const srv=net.createServer();await new Promise(r=>srv.listen(0,'127.0.0.1',r));const port=srv.address().port;await new Promise(r=>srv.close(r));
 const profile=record.profile;
 child=spawn(exe,[],{cwd:path.dirname(exe),stdio:'ignore',windowsHide:true,env:{...process.env,KOSMOX_DESKTOP_PROFILE:profile,KOSMOX_PYTHON:python,
 WEBVIEW2_USER_DATA_FOLDER:path.join(profile,'webview'),OPENCODE_TEST_HOME:path.join(profile,'test-home'),OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',
 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-address=127.0.0.1 --remote-debugging-port='+port}});
 ({page,browser}=await nativeWindow(chromium,child,port));await page.setViewportSize({width:1440,height:900});page.setDefaultTimeout(25000);
 for(const s of record.cases){
 const receiptPath=path.join(trial,s.case,'codex-review.json');
 const proof=fs.existsSync(receiptPath) ? JSON.parse(fs.readFileSync(receiptPath,'utf8')) :
    {state:s.native_status,source_native_id:s.source_native_id,attempt_id:s.attempt,result:s.result,delivery:s.deliveries?.[0]};assert.equal(proof.state,'returned');
 await page.goto(new URL('/live/'+encodeURIComponent(proof.source_native_id),page.url()).href);
 const panel=page.getByTestId('work-routing-panel').filter({visible:true}).first();
 await panel.waitFor({timeout:80000});if(!(await panel.evaluate(el=>el.open)))await panel.locator('summary').click();
 await panel.getByText(proof.result.text,{exact:true}).first().waitFor({timeout:20000});
 await panel.getByText(proof.result.text,{exact:true}).first().scrollIntoViewIfNeeded();
 const filename=s.case+'-review-reopened.png';await page.screenshot({path:path.join(trial,filename),animations:'disabled'});
 result.cases.push({case:s.case,work:s.work_id,attempt:proof.attempt_id,result:proof.result.result_id,recipient:proof.delivery.recipient_binding_id,filename});save();
 }
 result.status='passed';
}
main().catch(e=>{result.error=e.message.slice(0,450)}).finally(async()=>{if(result.error && page){await page.screenshot({path:path.join(trial,'reopen-debug.png')}).catch(()=>{});result.visible=(await page.locator('body').innerText().catch(()=>'' )).slice(0,1000)} save();await closeOwnedWindow(child,browser);console.log(result.status,result.error||'');if(result.status!=='passed')process.exitCode=1});
