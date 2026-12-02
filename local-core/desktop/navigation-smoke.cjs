'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');

async function topOfSurface(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    window.scrollTo(0, 0);
    for (const element of document.querySelectorAll('*')) {
      if (element.scrollTop) element.scrollTop = 0;
    }
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function captureLayouts(app, page, out, surface, prefix, layout) {
  const initial = await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].getContentSize());
  for (const [width,height] of [[1360,820],[1024,720]]) {
    await app.evaluate(({BrowserWindow}, size) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setContentSize(...size);
    }, [width,height]);
    await page.waitForFunction(size => window.innerWidth === size[0] && window.innerHeight === size[1], [width,height]);
    await topOfSurface(page);
    const measured = await page.evaluate(kind => {
      const rect = target => {
        const box = target?.getBoundingClientRect();
        return box && {x:box.x,y:box.y,right:box.right,bottom:box.bottom,width:box.width,height:box.height};
      };
      const tree = rect(document.querySelector('#recent-tree'));
      const center = rect(document.querySelector(kind==='studio' ? '#work-title' : '#example'));
      const assistant = rect(document.querySelector('#agent-open'));
      const scrollRoot = document.scrollingElement;
      return {width:innerWidth,height:innerHeight,scrollWidth:scrollRoot.scrollWidth,tree,center,assistant};
    }, surface);
    layout.push({surface,...measured});
    const filename = prefix+'-'+surface+'-'+width+'.png';
    await page.screenshot({path:path.join(out,filename),animations:'disabled'});
    assert.ok(measured.scrollWidth <= width+1, filename+' overflows the viewport horizontally');
    for (const [label,box] of [['project tree', measured.tree],['main action or Work title', measured.center]]) {
      assert.ok(box?.width>0 && box.height>0 && box.x>=-1 && box.right<=width+1 && box.y<height,
        filename+' hides '+label);
    }
    if (surface==='studio' && width===1360) {
      assert.ok(measured.tree.right<=measured.center.x+2, 'Tree overlaps research content');
      assert.ok(measured.center.right<=measured.assistant.x+2 && measured.assistant.right<=width+1 &&
        measured.assistant.y<height, 'Research content overlaps or hides the assistant');
    }
  }
  await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(...size),initial);
}

module.exports = {captureLayouts,topOfSurface};
