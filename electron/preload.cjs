const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopRuntime', {
  platform: process.platform,
  isElectron: true,
  listPrinters: () => ipcRenderer.invoke('get-printers'),
  printSilentReceipt: (options) => ipcRenderer.invoke('print-silent-receipt', options),
});
