const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { IMAGE_EXTENSIONS } = require('./document-media.cjs');

const VIEWER_CHROME_HEIGHT = 62;
const isImageName = name => IMAGE_EXTENSIONS.has(path.extname(name).toLowerCase());
const samePath = (left, right) => path.relative(left, right) === '';

function imageRects(area, aspects) {
  const count = aspects.length;
  if (!count) return [];
  if (count === 1) return [{ ...area, width: Math.max(1, Math.min(720, Math.floor(area.width / 2))) }];
  let rows = 1;
  if (count >= 4) {
    if (count % 2 === 0) {
      let best = Infinity;
      for (let columns = 1; columns <= count; columns++) {
        if (count % columns) continue;
        const candidateRows = count / columns;
        const score = Math.abs(Math.log((area.width / columns) / (area.height / candidateRows)));
        if (score < best) { best = score; rows = candidateRows; }
      }
    } else rows = Math.max(2, Math.round(Math.sqrt(count * area.height / area.width)));
  }
  const rects = [];
  let y = area.y;
  for (let row = 0; row < rows; row++) {
    const columns = Math.floor(count / rows) + (row < count % rows ? 1 : 0);
    const rowAspects = aspects.slice(rects.length, rects.length + columns);
    const rowHeight = Math.floor(area.height * (row + 1) / rows) - Math.floor(area.height * row / rows);
    const heightLimit = Math.max(1, rowHeight - VIEWER_CHROME_HEIGHT);
    let height = rowHeight;
    let widths = rowAspects.map((_, column) => Math.floor(area.width * (column + 1) / columns) - Math.floor(area.width * column / columns));

    if (rowAspects.every(aspect => aspect > 0) && area.width >= columns) {
      const totalAspect = rowAspects.reduce((sum, aspect) => sum + aspect, 0);
      const imageHeight = Math.min(heightLimit, area.width / totalAspect);
      let edge = 0;
      let remaining = area.width;
      widths = rowAspects.map((aspect, column) => {
        const left = Math.round(edge);
        edge += aspect * imageHeight;
        const remainingColumns = columns - column - 1;
        const roundedWidth = Math.round(edge) - left;
        const widthLimit = Math.floor(aspect * heightLimit);
        const width = Math.min(remaining - remainingColumns, Math.max(1, Math.min(roundedWidth, widthLimit)));
        remaining -= width;
        return width;
      });
      // Round up the available height so a rounded column can fit its full width.
      height = Math.min(rowHeight, VIEWER_CHROME_HEIGHT + Math.ceil(Math.max(...widths.map((width, column) => width / rowAspects[column]))));
    }

    let x = area.x;
    for (const width of widths) {
      rects.push({ x, y, width, height });
      x += width;
    }
    y += height;
  }
  return rects;
}
function comparisonDisplay(displays, host) {
  const others = displays.filter(display => display.id !== host.id);
  const left = others.filter(display => display.bounds.x < host.bounds.x).sort((a,b) => b.bounds.x - a.bounds.x);
  return left[0] || others.sort((a,b) => Math.abs(a.bounds.x - host.bounds.x) - Math.abs(b.bounds.x - host.bounds.x))[0] || host;
}
function createImageCompare({ BrowserWindow, screen, allowedPath, mainWindow }) {
  const entries = new Map();
  let displayId = null, closing = false, groupDrag = null;
  function endGroupDrag(contents, snap = true) {
    if (!groupDrag || (contents && groupDrag.owner !== contents)) return;
    const drag = groupDrag; groupDrag = null;
    clearInterval(drag.timer);
    if (snap) {
      const target = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      if (target.id !== drag.displayId) { displayId = target.id; arrange(); }
    }
  }
  function beginGroupDrag(contents) {
    if (groupDrag || !owns(contents)) return;
    const start = screen.getCursorScreenPoint();
    const windows = [...entries.values()].map(entry => entry.win).filter(win => !win.isDestroyed());
    for (const win of windows) { if (win.isMinimized()) win.restore(); if (win.isMaximized()) win.unmaximize(); }
    const drag = { owner: contents, start, displayId: screen.getDisplayNearestPoint(start).id, windows: windows.map(win => ({ win, rect: win.getBounds() })) };
    groupDrag = drag;
    drag.timer = setInterval(() => {
      if (!groupDrag || groupDrag.owner.isDestroyed?.()) { endGroupDrag(null, false); return; }
      const point = screen.getCursorScreenPoint();
      const dx = point.x - drag.start.x, dy = point.y - drag.start.y;
      for (const {win,rect} of drag.windows) if (!win.isDestroyed()) win.setBounds({ ...rect, x: rect.x + dx, y: rect.y + dy });
    }, 16);
    drag.timer.unref?.();
  }
  function display() {
    const displays = screen.getAllDisplays();
    let selected = displays.find(item => item.id === displayId);
    if (!selected) {
      const host = screen.getDisplayMatching(mainWindow().getBounds());
      selected = comparisonDisplay(displays, host);
      displayId = selected.id;
    }
    return selected;
  }
  function arrange() {
    if (!entries.size || closing || groupDrag) return;
    const viewers = [...entries.values()];
    const rects = imageRects(display().workArea, viewers.map(entry => entry.aspect));
    viewers.forEach(({ win }, index) => {
      if (win.isDestroyed()) return;
      if (win.isMinimized()) win.restore();
      if (win.isMaximized()) win.unmaximize();
      win.setBounds(rects[index]);
    });
  }
  function resolveImage(file) {
    if (!allowedPath(file) || !isImageName(file)) throw new Error('Ese archivo no es una imagen compatible.');
    const canonical = fs.realpathSync.native(file);
    if (!allowedPath(canonical) || !isImageName(canonical) || !fs.statSync(canonical).isFile()) throw new Error('Ese archivo no es una imagen compatible.');
    return canonical;
  }
  async function folderImages(folder) {
    if (!allowedPath(folder) || !samePath(folder, await fs.promises.realpath(folder))) return [];
    const files = await fs.promises.readdir(folder, { withFileTypes: true });
    return files.filter(file => file.isFile() && isImageName(file.name)).map(file => file.name).sort((a, b) => a.localeCompare(b));
  }
  function describe(entry, hasNeighbors) {
    return { image: pathToFileURL(entry.file).href, name: entry.name, revision: entry.revision, hasNeighbors };
  }
  async function browse(entry, direction) {
    if (direction !== -1 && direction !== 1) return null;
    const revision = entry.revision;
    const names = await folderImages(entry.folder).catch(() => []);
    if (entry.win.isDestroyed() || revision !== entry.revision) return null;
    const match = names.findIndex(name => name.localeCompare(entry.name) >= 0);
    const boundary = match < 0 ? names.length : match;
    const start = direction === 1 && names[boundary] !== entry.name ? boundary : boundary + direction;
    for (let offset = 0; offset < names.length; offset++) {
      const name = names[(start + direction * offset + names.length) % names.length];
      if (name === entry.name) break;
      let file;
      try { file = resolveImage(path.join(entry.folder, name)); } catch { continue; }
      if (!samePath(entry.folder, path.dirname(file))) continue;
      entry.file = file;
      entry.name = name;
      entry.revision++;
      return describe(entry, names.length > 1);
    }
    return { hasNeighbors: false };
  }
  async function open(file) {
    if (typeof file !== 'string' || !path.isAbsolute(file) || !allowedPath(file)) throw new Error('Elegí una imagen de Documentos.');
    const canonical = resolveImage(file);
    const existing = [...entries.values()].find(entry => samePath(entry.file, canonical) && !entry.win.isDestroyed());
    if (existing) { arrange(); existing.win.show(); existing.win.focus(); return { ok: true }; }
    if (entries.size >= 16) throw new Error('Cerrá alguna imagen antes de abrir otra: el comparador admite 16 ventanas.');
    const name = path.basename(file);
    const folder = fs.realpathSync.native(path.dirname(file));
    const win = new BrowserWindow({
      width: 640, height: 700, minWidth: 1, minHeight: VIEWER_CHROME_HEIGHT + 1,
      frame: false, hasShadow: false, titleBarStyle: 'hidden',
      titleBarOverlay: { height: 30, color: '#181e27', symbolColor: '#dfe6f0' },
      show: false, backgroundColor: '#10151d', title: `${name} · Comparar · DocsHub`,
      autoHideMenuBar: true, icon: path.join(__dirname, '../assets/docshub.png'),
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(__dirname, 'image-viewer-preload.cjs') }
    });
    require('./windows-identity.cjs').applyWindowsIdentity(win,path.resolve(__dirname,'..'));
    const viewerContents = win.webContents;
    viewerContents.on('will-navigate', event => event.preventDefault());
    viewerContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const entry = { win, file: canonical, folder, name, revision: 0, aspect: null };
    entries.set(viewerContents, entry);
    viewerContents.ipc.handle('image-compare-step', (event, direction) =>
      event.senderFrame === viewerContents.mainFrame ? browse(entry, direction) : null);
    viewerContents.ipc.on('image-compare-size', (event, revision, width, height) => {
      if (event.senderFrame !== viewerContents.mainFrame || revision !== entry.revision || win.isDestroyed()) return;
      const aspect = Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0 ? width / height : null;
      if (aspect === entry.aspect) return;
      entry.aspect = aspect;
      if (entries.size > 1) arrange();
    });
    win.setMenu(null);
    win.on('closed', () => { if (groupDrag?.owner === viewerContents) endGroupDrag(null, false); entries.delete(viewerContents); if (!entries.size) displayId = null; else arrange(); });
    try {
      const names = await folderImages(folder).catch(() => []);
      const view = describe(entry, names.some(fileName => fileName !== name));
      if (win.isDestroyed()) return { ok: true };
      await win.loadFile(path.join(__dirname, 'image-viewer.html'), {
        query: { ...view, revision: String(view.revision), hasNeighbors: String(view.hasNeighbors) }
      });
      arrange();
      for (const other of entries.values()) if (!other.win.isDestroyed()) other.win.showInactive();
      win.focus();
      return { ok: true };
    } catch (error) { win.close(); throw error; }
  }
  function closeAll() {
    endGroupDrag(null, false);
    closing = true;
    for (const { win } of [...entries.values()]) if (!win.isDestroyed()) win.close();
    entries.clear(); displayId = null; closing = false;
  }
  for (const event of ['display-metrics-changed','display-added','display-removed']) screen.on(event, arrange);
  const owns = contents => entries.has(contents);
  return { open, arrange, closeAll, owns, beginGroupDrag, endGroupDrag };
}
module.exports = { createImageCompare, imageRects, comparisonDisplay };
