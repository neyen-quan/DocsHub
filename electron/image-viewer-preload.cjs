const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('imageCompare', {
  step: direction => ipcRenderer.invoke('image-compare-step', direction),
  imageSize: (revision, width, height) => ipcRenderer.send('image-compare-size', revision, width, height),
  closeAll: () => ipcRenderer.send('close-image-comparisons'),
  beginGroupDrag: () => ipcRenderer.send('image-group-drag', 'start'),
  endGroupDrag: cancel => ipcRenderer.send('image-group-drag', cancel ? 'cancel' : 'end')
});
