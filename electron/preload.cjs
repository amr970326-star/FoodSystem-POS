const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopRuntime', {
  platform: process.platform,
  isElectron: true,
  listPrinters: () => ipcRenderer.invoke('get-printers'),
  printSilentReceipt: (options) => ipcRenderer.invoke('print-silent-receipt', options),
  getServerConfig: () => ipcRenderer.invoke('get-server-config'),
  saveServerConfig: (serverUrl) => ipcRenderer.invoke('save-server-config', serverUrl),
  openServerSettings: () => ipcRenderer.invoke('open-server-settings'),
  retryConnection: () => ipcRenderer.invoke('retry-connection'),
});
