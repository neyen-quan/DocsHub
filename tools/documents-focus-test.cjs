// Runs against the packaged React UI, real folder IPC and native key events.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
module.exports=async function testDocumentsFocus(win,qa){
 const wc=win.webContents,project=path.join(qa,'focus-project');fs.mkdirSync(path.join(project,'child','grandchild'),{recursive:true});fs.mkdirSync(path.join(project,'empty'),{recursive:true});
 const run=async body=>{const value=await wc.executeJavaScript('(()=>{try{'+body+'}catch(e){return {__focusTestError:e.stack};}})()');if(value?.__focusTestError)throw Error(value.__focusTestError+'\nScript: '+body);return value;};
 const pane=i=>`document.querySelectorAll('.documents-page')[${i}]`;
 async function waitFor(expression){const until=Date.now()+15000;while(!await run('return !!('+expression+');')){if(Date.now()>until)throw Error('Navigation timeout: '+expression);await new Promise(r=>setTimeout(r,50));}}
 async function open(i,name){await waitFor(`Array.from(${pane(i)}.querySelectorAll('.file-row')).some(e=>e.querySelector('.document-file-label')?.textContent===${JSON.stringify(name)})`);await run(`const pane=${pane(i)},row=Array.from(pane.querySelectorAll('.file-row')).find(e=>e.querySelector('.document-file-label')?.textContent===${JSON.stringify(name)});if(!row)throw Error('Missing folder');row.focus();row.click();row.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,detail:2}));`);await waitFor(`${pane(i)}?.querySelector('.file-heading h1')?.textContent===${JSON.stringify(name)}`);assert.equal(await run(`return document.activeElement===${pane(i)};`),true,'pane must already have focus after double-click');}
 async function back(i,name){wc.sendInputEvent({type:'keyDown',keyCode:'Backspace'});wc.sendInputEvent({type:'keyUp',keyCode:'Backspace'});await waitFor(`${pane(i)}?.querySelector('.file-heading h1')?.textContent===${JSON.stringify(name)}`);}
 win.focus();wc.focus();await run(`Array.from(document.querySelectorAll('button.tab')).find(b=>b.textContent.trim()==='Documentos').click();`);await waitFor(`${pane(0)}`);
 await run(`Array.from(${pane(0)}.querySelectorAll('button')).find(b=>/Cambiar carpeta|Elegir carpeta/.test(b.textContent)).click();`);await waitFor(`${pane(0)}?.querySelector('.file-heading h1')?.textContent==='focus-project' && ${pane(0)}.querySelectorAll('.file-row').length===2`);
 for(const mode of ['Miniaturas','Lista']){
  await run(`Array.from(${pane(0)}.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(mode)}).click();`);
  await open(0,'child');await waitFor(`${pane(0)}.querySelector('.file-row')`);await open(0,'grandchild');await back(0,'child');await back(0,'focus-project');await waitFor(`${pane(0)}.querySelectorAll('.file-row').length===2`);await open(0,'empty');await back(0,'focus-project');
 }
 await run(`document.querySelector('button[aria-label="Agregar otra vista de Documentos"]').click();`);await waitFor(`document.querySelectorAll('.documents-page').length===2 && ${pane(1)}.querySelectorAll('.file-row').length===2`);
 await open(1,'child');assert.equal(await run(`return ${pane(0)}.querySelector('.file-heading h1').textContent;`),'focus-project');await back(1,'focus-project');
 await run(`${pane(1)}.querySelector('.searchbox input').focus();`);await wc.insertText('ab');wc.sendInputEvent({type:'keyDown',keyCode:'Backspace'});wc.sendInputEvent({type:'keyUp',keyCode:'Backspace'});await waitFor(`${pane(1)}.querySelector('.searchbox input').value==='a'`);assert.equal(await run(`return ${pane(1)}.querySelector('.file-heading h1').textContent;`),'focus-project');
 if(await run("return typeof window.workhub2.redoDocuments==='function';")){
  const source=path.join(project,'history.txt'),destination=path.join(project,'child'),target=path.join(destination,'history.txt');
  fs.writeFileSync(source,'Keyboard history fixture');
  const moved=await run(`return window.workhub2.moveFile(${JSON.stringify(source)},${JSON.stringify(destination)});`);
  assert.equal(moved.ok,true,moved.error);
  await run(`${pane(1)}.focus();`);
  const pressZ=modifiers=>{wc.sendInputEvent({type:'keyDown',keyCode:'Z',modifiers});wc.sendInputEvent({type:'keyUp',keyCode:'Z',modifiers});};
  pressZ(['control']);
  await waitFor(`document.querySelector('.document-status')?.textContent.startsWith('Operación deshecha:')`);
  assert.equal(fs.readFileSync(source,'utf8'),'Keyboard history fixture');
  assert.equal(fs.existsSync(target),false);
  pressZ(['control','shift']);
  await waitFor(`document.querySelector('.document-status')?.textContent.startsWith('Operación rehecha:')`);
  assert.equal(fs.readFileSync(target,'utf8'),'Keyboard history fixture');
  assert.equal(fs.existsSync(source),false);
  fs.writeFileSync(path.join(qa,'document-history-keys.json'),JSON.stringify({ok:true,undo:true,redo:true}));
 }
 fs.writeFileSync(path.join(qa,'navigation-focus.json'),JSON.stringify({ok:true,doubleClickThenNativeBackspace:true,previewsAndList:true,nestedAndEmptyFolders:true,splitIsolation:true,textEditing:true}));
};
