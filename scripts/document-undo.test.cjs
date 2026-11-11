const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs/promises');const path=require('node:path');const os=require('node:os');const {createDocumentUndo}=require('../electron/document-undo.cjs');
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'docshub-undo-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));const store=path.join(root,'undo');return{root,store,undo:createDocumentUndo(store)};}
test('move can be undone after restarting, restoring an entire directory subtree',async t=>{const h=await fixture(t),source=path.join(h.root,'original'),target=path.join(h.root,'moved');await fs.mkdir(path.join(source,'sub'),{recursive:true});await fs.writeFile(path.join(source,'sub','file.txt'),'bytes');await fs.rename(source,target);await h.undo.commit([await h.undo.describe({source,target,operation:'move'})]);assert.equal((await createDocumentUndo(h.store).undo()).ok,true);assert.equal(await fs.readFile(path.join(source,'sub','file.txt'),'utf8'),'bytes');await assert.rejects(fs.stat(target));});
test('copy undo restores a replaced destination and preserves the original',async t=>{const h=await fixture(t),source=path.join(h.root,'source'),target=path.join(h.root,'target');await fs.writeFile(source,'new');await fs.writeFile(target,'old');const backup=await h.undo.backup(target);await fs.copyFile(source,target);await h.undo.commit([await h.undo.describe({source,target,backup,operation:'copy'})]);await h.undo.undo();assert.equal(await fs.readFile(target,'utf8'),'old');assert.equal(await fs.readFile(source,'utf8'),'new');});
test('later changes block the whole batch before removing any copies',async t=>{const h=await fixture(t),a=path.join(h.root,'a'),b=path.join(h.root,'b');await fs.writeFile(a,'first');await fs.writeFile(b,'second');await h.undo.commit([await h.undo.describe({target:a,operation:'copy'}),await h.undo.describe({target:b,operation:'copy'})]);await fs.writeFile(b,'edited');await assert.rejects(h.undo.undo(),/modificado/);assert.equal(await fs.readFile(a,'utf8'),'first');assert.equal(await fs.readFile(b,'utf8'),'edited');});
test('move undo refuses to overwrite a new original-path file',async t=>{const h=await fixture(t),source=path.join(h.root,'source'),target=path.join(h.root,'target');await fs.writeFile(target,'moved');await h.undo.commit([await h.undo.describe({source,target,operation:'move'})]);await fs.writeFile(source,'later');await assert.rejects(h.undo.undo(),/ya existe/);assert.equal(await fs.readFile(source,'utf8'),'later');assert.equal(await fs.readFile(target,'utf8'),'moved');});
test('undo follows reverse action order and reports empty history',async t=>{const h=await fixture(t),a=path.join(h.root,'a'),b=path.join(h.root,'b');for(const target of [a,b]){await fs.writeFile(target,'copy');await h.undo.commit([await h.undo.describe({target,operation:'copy'})]);}await h.undo.undo();assert.ok(await fs.stat(a));await assert.rejects(fs.stat(b));await h.undo.undo();assert.equal((await h.undo.undo()).ok,false);});

test('legacy undo history can redo a directory move after reopening DocsHub', async t => {
  const h = await fixture(t);
  const source = path.join(h.root, 'original'), target = path.join(h.root, 'moved');
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'file.txt'), 'contents');
  await fs.rename(source, target);
  await fs.mkdir(h.store);
  await fs.writeFile(path.join(h.store, 'history.json'), JSON.stringify([
    [await h.undo.describe({ source, target, operation: 'move' })]
  ]));

  await createDocumentUndo(h.store).undo();
  const reopened = createDocumentUndo(h.store);
  assert.deepEqual(await reopened.redo(), { ok: true, redone: 1 });
  assert.equal(await fs.readFile(path.join(target, 'file.txt'), 'utf8'), 'contents');
  await assert.rejects(fs.stat(source), { code: 'ENOENT' });
  await reopened.undo();
  assert.equal(await fs.readFile(path.join(source, 'file.txt'), 'utf8'), 'contents');
});

test('redo restores exact copies, including replaced files and copies with no original left', async t => {
  const h = await fixture(t);
  const source = path.join(h.root, 'temporary'), target = path.join(h.root, 'target');
  const second = path.join(h.root, 'second');
  await fs.writeFile(source, 'edited bytes');
  await fs.writeFile(target, 'old bytes');
  const backup = await h.undo.backup(target);
  await fs.copyFile(source, target);
  await fs.copyFile(source, second);
  await h.undo.commit([
    await h.undo.describe({ source, target, backup, operation: 'copy' }),
    await h.undo.describe({ source, target: second, operation: 'copy' })
  ]);
  await fs.unlink(source);

  await h.undo.undo();
  assert.equal(await fs.readFile(target, 'utf8'), 'old bytes');
  await assert.rejects(fs.stat(second), { code: 'ENOENT' });
  await fs.writeFile(second, 'new occupant');
  await assert.rejects(h.undo.redo(), /ya existe/);
  assert.equal(await fs.readFile(second, 'utf8'), 'new occupant');
  assert.equal(await fs.readFile(target, 'utf8'), 'old bytes');

  await fs.unlink(second);
  await fs.writeFile(target, 'later edit');
  await assert.rejects(h.undo.redo(), /cambió en el destino/);
  assert.equal(await fs.readFile(target, 'utf8'), 'later edit');
  await fs.writeFile(target, 'old bytes');
  assert.deepEqual(await h.undo.redo(), { ok: true, redone: 2 });
  assert.equal(await fs.readFile(target, 'utf8'), 'edited bytes');
  assert.equal(await fs.readFile(second, 'utf8'), 'edited bytes');
  await h.undo.undo();
  assert.equal(await fs.readFile(target, 'utf8'), 'old bytes');
  await assert.rejects(fs.stat(second), { code: 'ENOENT' });
});

test('redo refuses to move a file edited after undo', async t => {
  const h = await fixture(t);
  const source = path.join(h.root, 'source'), target = path.join(h.root, 'target');
  await fs.writeFile(target, 'moved bytes');
  await h.undo.commit([await h.undo.describe({ source, target, operation: 'move' })]);
  await h.undo.undo();
  await fs.writeFile(source, 'edited bytes');
  await assert.rejects(h.undo.redo(), /modificado/);
  assert.equal(await fs.readFile(source, 'utf8'), 'edited bytes');
  await assert.rejects(fs.stat(target), { code: 'ENOENT' });
});

test('redo follows undo order and a new action discards the old branch', async t => {
  const h = await fixture(t);
  const [a, b, c] = ['a', 'b', 'c'].map(name => path.join(h.root, name));
  async function copy(target) {
    await fs.writeFile(target, path.basename(target));
    await h.undo.commit([await h.undo.describe({ target, operation: 'copy' })]);
  }
  await copy(a);
  await copy(b);
  await h.undo.undo();
  await h.undo.undo();
  await h.undo.redo();
  assert.equal(await fs.readFile(a, 'utf8'), 'a');
  await assert.rejects(fs.stat(b), { code: 'ENOENT' });
  await copy(c);
  assert.equal((await h.undo.redo()).ok, false);
  assert.deepEqual(await fs.readdir(h.store), ['history.json']);
  await h.undo.undo();
  assert.equal(await fs.readFile(a, 'utf8'), 'a');
  await assert.rejects(fs.stat(c), { code: 'ENOENT' });
});
