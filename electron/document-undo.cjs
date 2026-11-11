const fs = require('node:fs/promises');
const sync = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

async function exists(file) {
  try { await fs.lstat(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function isDirectory(file) {
  try { return (await fs.stat(file)).isDirectory(); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function signature(file) {
  const hash = crypto.createHash('sha256');
  async function walk(current, relative) {
    const stat = await fs.lstat(current);
    hash.update(JSON.stringify([relative, stat.isDirectory() ? 'dir' : stat.isSymbolicLink() ? 'link' : 'file']));
    if (stat.isSymbolicLink()) hash.update(await fs.readlink(current));
    else if (stat.isDirectory()) {
      for (const name of (await fs.readdir(current)).sort()) await walk(path.join(current, name), path.join(relative, name));
    } else {
      for await (const chunk of sync.createReadStream(current)) hash.update(chunk);
    }
  }
  await walk(file, '');
  return hash.digest('hex');
}

const copyOptions = { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true };

async function move(source, target) {
  if (await exists(target)) throw Error(`Ya existe “${path.basename(target)}” en el destino.`);
  try { await fs.rename(source, target); }
  catch (error) {
    if (error.code !== 'EXDEV') throw error;
    await fs.cp(source, target, copyOptions);
    try { await fs.rm(source, { recursive: true }); }
    catch (error) { await fs.rm(target, { recursive: true, force: true }); throw error; }
  }
}

function createDocumentUndo(root) {
  const journal = path.join(root, 'history.json');
  let history = { undo: [], redo: [] };
  try {
    const saved = JSON.parse(sync.readFileSync(journal, 'utf8'));
    if (Array.isArray(saved)) history.undo = saved;
    else if (Array.isArray(saved?.undo) && Array.isArray(saved?.redo)) history = saved;
  } catch {}

  async function save(next) {
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(journal + '.tmp', JSON.stringify(next));
    await fs.rename(journal + '.tmp', journal);
    history = next;
  }
  async function backup(file) {
    await fs.mkdir(root, { recursive: true });
    const target = path.join(root, crypto.randomUUID());
    await fs.cp(file, target, copyOptions);
    return target;
  }
  async function describe(entry) { return { ...entry, signature: await signature(entry.target) }; }
  async function commit(entries) {
    if (!entries.length) return;
    const discarded = history.redo.flat();
    await save({ undo: [...history.undo, entries], redo: [] });
    for (const { redoFile } of discarded) {
      if (redoFile) await fs.rm(redoFile, { recursive: true, force: true }).catch(() => {});
    }
  }

  // Check the whole batch first. On a failed move or journal write, reverse
  // the steps already completed without replacing any unexpected files.
  async function apply(steps, next) {
    const completed = [];
    try {
      for (const [source, target] of steps) {
        await move(source, target);
        completed.push([target, source]);
      }
      await save(next);
    } catch (error) {
      try { for (const [source, target] of completed.reverse()) await move(source, target); }
      catch (rollbackError) { throw Error(`${error.message} No se pudo revertir toda la operación: ${rollbackError.message}`); }
      throw error;
    }
  }

  async function undo() {
    const entries = history.undo.at(-1);
    if (!entries?.length) return { ok: false, error: 'No hay movimientos ni copias para deshacer.' };
    const undone = [];
    for (const e of entries) {
      if (!await exists(e.target) || await signature(e.target) !== e.signature) throw Error(`No puedo deshacer: “${path.basename(e.target)}” fue modificado, movido o eliminado después.`);
      if (e.operation === 'move') {
        if (await exists(e.source)) throw Error(`No puedo deshacer: ya existe “${path.basename(e.source)}” en su ubicación original.`);
        if (!await isDirectory(path.dirname(e.source))) throw Error('La carpeta original ya no está disponible.');
      }
      if (e.backup && !await exists(e.backup)) throw Error('No está disponible el respaldo necesario para deshacer.');
      undone.push({
        ...e,
        // Copies may come from temporary files (ZIP extraction or an editor).
        // Keep the actual result so redo can restore those exact bytes.
        redoFile: e.operation === 'move' ? null : path.join(root, crypto.randomUUID()),
        restoredSignature: e.backup ? await signature(e.backup) : null
      });
    }
    const steps = [...undone].reverse().flatMap(e => [
      [e.target, e.redoFile || e.source],
      ...(e.backup ? [[e.backup, e.target]] : [])
    ]);
    await apply(steps, { undo: history.undo.slice(0, -1), redo: [...history.redo, undone] });
    return { ok: true, reverted: entries.length };
  }

  async function redo() {
    const entries = history.redo.at(-1);
    if (!entries?.length) return { ok: false, error: 'No hay operaciones para rehacer.' };
    const steps = [];
    for (const e of entries) {
      const source = e.redoFile || e.source;
      if (!await exists(source) || await signature(source) !== e.signature) throw Error(`No puedo rehacer: “${path.basename(e.target)}” fue modificado, movido o eliminado después de deshacer.`);
      if (!await isDirectory(path.dirname(e.target))) throw Error('La carpeta de destino ya no está disponible.');
      if (e.backup) {
        if (!await exists(e.target) || await signature(e.target) !== e.restoredSignature) throw Error(`No puedo rehacer: “${path.basename(e.target)}” cambió en el destino después de deshacer.`);
        if (await exists(e.backup)) throw Error('No puedo rehacer: el espacio para el respaldo está ocupado.');
        steps.push([e.target, e.backup]);
      } else if (await exists(e.target)) {
        throw Error(`No puedo rehacer: ya existe “${path.basename(e.target)}” en el destino.`);
      }
      steps.push([source, e.target]);
    }
    const redone = entries.map(({ redoFile, restoredSignature, ...entry }) => entry);
    await apply(steps, { undo: [...history.undo, redone], redo: history.redo.slice(0, -1) });
    return { ok: true, redone: entries.length };
  }

  return { backup, describe, commit, undo, redo };
}
module.exports = { createDocumentUndo, signature };
