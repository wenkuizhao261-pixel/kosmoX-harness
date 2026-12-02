'use strict';

const {spawnSync} = require('node:child_process');
const {setTimeout: delay} = require('node:timers/promises');

// Wait for the runtime binding of this process's WebView. A CDP target can exist
// before Tauri has installed its invoke bridge, especially on a cold Windows profile.
async function nativeWindow(chromium, child, portNumber) {
  const deadline = Date.now() + 150000;
  let browser;
  let last = 'WebView2 is starting';
  try {
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw Error('Isolated desktop exited before creating a window.');
      try {
        if (!browser || !browser.isConnected()) {
          browser = await chromium.connectOverCDP('http://127.0.0.1:' + portNumber, {timeout:3500});
        }
        for (const page of browser.contexts().flatMap(context=>context.pages())) {
          if (!/^https?:\/\/tauri\.localhost(?:[:/]|$)/.test(page.url()) || page.url().includes('/settings')) continue;
          const handle = await page.waitForFunction(
            () => typeof window.__TAURI_INTERNALS__?.invoke === 'function' && !window.__OS_WEB__,
            undefined, {timeout:3000, polling:250});
          await handle.dispose();
          return {browser,page};
        }
        last = 'Waiting for the native page';
      } catch (error) {
        last = String(error.message).split('\n')[0];
      }
      await delay(200);
    }
    throw Error('Could not connect to the isolated WebView: '+last);
  } catch (error) {
    if (browser) await Promise.race([browser.close().catch(()=>{}),delay(2500)]);
    throw error;
  }
}

async function closeOwnedWindow(child,browser) {
  if (child?.pid && child.exitCode === null) {
    spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      '[void](Get-Process -Id '+Number(child.pid)+').CloseMainWindow()'],{windowsHide:true,stdio:'ignore',timeout:4000});
  }
  if (browser) await Promise.race([browser.close().catch(()=>{}),delay(2500)]);
  const deadline = Date.now() + 10000;
  while (child && child.exitCode === null && Date.now() < deadline) await delay(100);
  if (child && child.exitCode === null) child.kill();
}

module.exports={nativeWindow,closeOwnedWindow};
