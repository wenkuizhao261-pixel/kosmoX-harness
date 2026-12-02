'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');

// Fixtures contain no project data. Two different page colors make page selection observable.
module.exports=async function checkDocuments({page,canvas,editor,project,scope,report,profile,env}){
  assert.ok(fs.realpathSync(project.path).toLowerCase().startsWith(fs.realpathSync(profile).toLowerCase()+path.sep));
  const fixture=path.join(__dirname,'fixtures','canvas-pages');
  for(const name of ['pages.pdf','slides.pptx'])fs.copyFileSync(path.join(fixture,name),path.join(project.path,name),fs.constants.COPYFILE_EXCL);
  const cells=['value = 21','value * 2'].map((source,i)=>({id:'test-cell-'+i,cell_type:'code',metadata:{tags:['keep']},source,
    outputs:[],execution_count:null}));
  const original=JSON.stringify({nbformat:4,nbformat_minor:5,metadata:{kernelspec:{name:'python3',language:'python'},extra:'keep'},cells});
  fs.writeFileSync(path.join(project.path,'cells.ipynb'),original,{flag:'wx'});
  const native=(cmd,args)=>page.evaluate(([c,a])=>window.__TAURI_INTERNALS__.invoke(c,a),[cmd,args]);
  const previous=await canvas.getByRole('combobox').inputValue();
  await canvas.getByRole('button',{name:/\+ page|新页/i}).click();
  await page.waitForFunction(prior=>document.querySelector('[data-testid=dim0-work-canvas] iframe')?.src&&!document.querySelector('[data-testid=dim0-work-canvas] iframe').src.endsWith('pageId='+prior), previous);
  const partsPage=await canvas.getByRole('combobox').inputValue();
  async function add(file,position,run=false){
    await canvas.getByRole('button',{name:/place workspace file|放入工作区文件/i}).click();
    await canvas.getByRole('dialog').getByRole('button',{name:file,exact:true}).click();
    await canvas.getByTestId('canvas-part-number').fill(String(position));
    await canvas.getByRole('button',{name:run?/run cell and place output|运行单元并放置输出/i:/^place on canvas$|^放到画布$/i}).click();
    await canvas.getByRole('dialog').waitFor({state:'hidden',timeout:45000}).catch(async (err)=>{
      throw Error(String(err.message)+' '+(await canvas.getByRole('alert').allTextContents()).join(' '));
    });
  }
  await add('pages.pdf',2);
  await add('slides.pptx',2);
  await add('cells.ipynb',1,true);
  await add('cells.ipynb',2,true);
  const archive=await native('canvas_page_load',{...scope,pageId:partsPage});
  const serialized=JSON.stringify(archive);
  for(const term of ['kx-part:pdf:2:','kx-part:pptx:2:','kx-part:output:1:','kx-part:output:2:'])assert.ok(serialized.includes(term),term);
  assert.ok(serialized.includes('"content":"42"'),'one native Python kernel served both cells');
  assert.equal(fs.readFileSync(path.join(project.path,'cells.ipynb'),'utf8'),original);
  await canvas.getByRole('combobox').selectOption(previous);
  await editor.getByRole('toolbar',{name:'Board toolbar'}).waitFor();
  report.checks.push('The native desktop placed page two of a PDF and PowerPoint on the board, ran two notebook cells with shared state to produce 42, and preserved the notebook bytes.');
};
