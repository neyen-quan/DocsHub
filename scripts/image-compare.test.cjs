const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { imageRects, comparisonDisplay, createImageCompare } = require('../electron/image-compare.cjs');

test('two tall photos use all the height and leave unused width on the right', () => {
  const area = { x: -1920, y: 30, width: 1920, height: 1062 };
  const rects = imageRects(area, [0.75, 0.75]);
  assert.deepEqual(rects, [
    { x: -1920, y: 30, width: 750, height: 1062 },
    { x: -1170, y: 30, width: 750, height: 1062 }
  ]);
});

test('three photos of mixed proportions fill the width at the greatest common height', () => {
  const area = { x: 0, y: 0, width: 1500, height: 900 };
  assert.deepEqual(imageRects(area, [0.5, 1.25, 0.75]), [
    { x: 0, y: 0, width: 300, height: 662 },
    { x: 300, y: 0, width: 750, height: 662 },
    { x: 1050, y: 0, width: 450, height: 662 }
  ]);
});

test('larger comparisons retain rows and fit every image on screen', () => {
  const area = { x: -1921, y: 21, width: 1921, height: 1061 };
  const aspects = [0.5, 0.8, 2, 1.36, 0.75, 0.8, 4, 1, 1.6, 0.6, 1, 1.25, 2, 0.75, 1, 0.5];
  for (let count = 4; count <= aspects.length; count++) {
    const rects = imageRects(area, aspects.slice(0, count));
    assert.equal(rects.length, count);
    for (const [index, rect] of rects.entries()) {
      assert.ok(rect.x >= area.x && rect.y >= area.y);
      assert.ok(rect.x + rect.width <= area.x + area.width && rect.y + rect.height <= area.y + area.height);
      assert.ok(rect.width / aspects[index] <= rect.height - 62);
      for (const previous of rects.slice(0, index)) {
        assert.ok(previous.y + previous.height <= rect.y || previous.x + previous.width <= rect.x);
      }
    }
  }
});

test('comparison chooses the next display to the left, retaining the host on one-monitor systems', () => {
  const right = { id: 2, bounds: { x: 1920 } };
  const left = { id: 1, bounds: { x: 0 } };
  assert.equal(comparisonDisplay([right, left], right), left);
  assert.equal(comparisonDisplay([right], right), right);
});

function fixture(t) {
  const requestedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docshub-compare-'));
  const root = fs.realpathSync.native(requestedRoot);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const windows = [];
  class Window extends EventEmitter {
    constructor() {
      super();
      const ipc = new EventEmitter();
      ipc.handle = ipc.on;
      this.webContents = Object.assign(new EventEmitter(), { ipc, mainFrame: {}, setWindowOpenHandler() {} });
      windows.push(this);
    }
    step(direction, senderFrame = this.webContents.mainFrame) {
      return this.webContents.ipc.listeners('image-compare-step')[0]({ senderFrame }, direction);
    }
    imageSize(revision, width, height) {
      this.webContents.ipc.emit('image-compare-size', { senderFrame: this.webContents.mainFrame }, revision, width, height);
    }
    setMenu() {}
    setIcon() {}
    setAppDetails() {}
    isDestroyed() { return Boolean(this.closed); }
    isMinimized() { return false; }
    isMaximized() { return false; }
    setBounds(bounds) { this.bounds = bounds; }
    async loadFile(_file, { query }) { this.image = query; }
    showInactive() {}
    show() {}
    focus() {}
    close() { this.closed = true; this.emit('closed'); }
  }
  const screen = new EventEmitter();
  const display = { id: 1, bounds: { x: 0 }, workArea: { x: 0, y: 0, width: 1500, height: 900 } };
  screen.getAllDisplays = () => [display];
  screen.getDisplayMatching = () => display;
  const ctrl = createImageCompare({
    BrowserWindow: Window, screen, mainWindow: () => ({ getBounds: () => display.workArea }),
    allowedPath: file => [root, requestedRoot].some(folder => {
      const relative = path.relative(folder, file);
      return !relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
    })
  });
  const makeFile = name => {
    const file = path.join(root, name);
    fs.writeFileSync(file, 'fixture');
    return file;
  };
  return { ctrl, windows, root, requestedRoot, makeFile };
}

test('each viewer browses its own folder in filename order and keeps its window', async t => {
  const { ctrl, windows, root, requestedRoot, makeFile } = fixture(t);
  fs.mkdirSync(path.join(root, 'sub.png'));
  makeFile('a.png');
  makeFile('b.txt');
  makeFile('c.JPG');
  makeFile('sub.png/one.webp');
  await ctrl.open(path.join(requestedRoot, 'a.png'));
  await ctrl.open(path.join(root, 'sub.png/one.webp'));
  const [first, second] = windows;
  assert.equal(first.image.hasNeighbors, 'true');
  assert.equal(second.image.hasNeighbors, 'false');
  first.imageSize(0, 50, 100);
  second.imageSize(0, 50, 100);
  const oldWidth = first.bounds.width;
  assert.equal(await first.step(1, {}), null);
  const next = await first.step(1);
  assert.equal(next.name, 'c.JPG');
  assert.match(next.image, /\/c\.JPG$/);
  first.imageSize(0, 150, 100);
  assert.equal(first.bounds.width, oldWidth);
  first.imageSize(next.revision, 150, 100);
  assert.ok(first.bounds.width > oldWidth);
  assert.equal(second.bounds.x, first.bounds.x + first.bounds.width);
  assert.equal((await first.step(1)).name, 'a.png');
  assert.equal((await first.step(-1)).name, 'c.JPG');
  assert.deepEqual(await second.step(1), { hasNeighbors: false });
  assert.equal(windows.length, 2);
});

test('opening an already displayed photo focuses it and closing one compacts the layout', async t => {
  const { ctrl, windows, makeFile } = fixture(t);
  const files = ['a.png', 'b.jpg', 'c.webp'].map(makeFile);
  for (const file of files) await ctrl.open(file);
  assert.deepEqual(windows.map(win => win.bounds.x), [0, 500, 1000]);
  await ctrl.open(files[0]);
  assert.equal(windows.length, 3);
  windows[1].close();
  assert.equal(windows[2].bounds.x, 750);
  assert.equal(ctrl.owns(windows[0].webContents), true);
  assert.equal(ctrl.owns({}), false);
  ctrl.closeAll();
  assert.equal(ctrl.owns(windows[0].webContents), false);
  assert.ok(windows.every(win => win.isDestroyed()));
});
