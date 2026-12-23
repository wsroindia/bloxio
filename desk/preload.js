const { contextBridge, ipcRenderer } = require('electron');
const on = (ch, fn) => ipcRenderer.on(ch, (e, d) => fn(d));
contextBridge.exposeInMainWorld('kfDesktop', {
  info: () => ipcRenderer.invoke('kf:info'),
  setupStatus: () => ipcRenderer.invoke('kf:setupStatus'),
  setup: () => ipcRenderer.invoke('kf:setup'),
  ports: () => ipcRenderer.invoke('kf:ports'),
  build: (opts) => ipcRenderer.invoke('kf:build', opts),
  monitorStart: (port, baud) => ipcRenderer.invoke('kf:monitorStart', { port, baud }),
  monitorSend: (text) => ipcRenderer.invoke('kf:monitorSend', text),
  monitorStop: () => ipcRenderer.invoke('kf:monitorStop'),
  docs: () => ipcRenderer.invoke('kf:docs'),
  openDoc: (name) => ipcRenderer.invoke('kf:openDoc', name),
  openExternal: (url) => ipcRenderer.invoke('kf:openExternal', url),
  onLog: (fn) => on('kf:log', fn),
  onBusy: (fn) => on('kf:busy', fn),
  onMonitor: (fn) => on('kf:monitor', fn),
  onPickPort: (fn) => on('kf:pickPort', fn),
  pickedPort: (id) => ipcRenderer.send('kf:pickedPort', id),
  onPickBle: (fn) => on('kf:pickBle', fn),
  pickedBle: (id) => ipcRenderer.send('kf:pickedBle', id),
  onNanoAlt: (fn) => on('kf:nanoAlt', fn)
});
