const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const { spawn } = require('node:child_process');

let mainWindow = null;
let serverProc = null;

function startEmbeddedBackend() {
  const userDataDir = app.getPath('userData');
  const dbPath = path.join(userDataDir, 'foodsystem-local.sqlite');
  const serverEntry = path.join(__dirname, '..', 'server.ts');

  serverProc = spawn(process.execPath, [serverEntry], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: '3000',
      SQLITE_DB_PATH: dbPath,
    },
    stdio: 'inherit',
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 720,
    title: 'FoodSystem — منظومة إدارة محلات المواد الغذائية',
    backgroundColor: '#0B1120',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadURL('http://127.0.0.1:3000');
}

ipcMain.handle('get-printers', async () => {
  if (!mainWindow || mainWindow.isDestroyed()) return [];
  try {
    const printers = await mainWindow.webContents.getPrintersAsync();
    return (printers || []).map((p) => ({
      name: p.name,
      displayName: p.displayName || p.name,
      isDefault: Boolean(p.isDefault),
    }));
  } catch {
    return [];
  }
});

ipcMain.handle('print-silent-receipt', async (_event, options = {}) => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return { ok: false, error: 'نافذة الطباعة غير متوفرة.' };
  }

  let printers = [];
  try {
    printers = await mainWindow.webContents.getPrintersAsync();
  } catch {
    return { ok: false, error: 'تعذر الوصول إلى قائمة الطابعات في النظام.' };
  }

  if (!printers || printers.length === 0) {
    return { ok: false, error: 'لا توجد طابعة متصلة بالنظام.' };
  }

  const requestedName =
    options.printerName && options.printerName !== 'الطابعة الافتراضية'
      ? String(options.printerName).trim()
      : '';

  if (requestedName && !printers.some((p) => p.name === requestedName)) {
    return { ok: false, error: `الطابعة المحددة (${requestedName}) غير متصلة.` };
  }

  if (typeof options.receiptHtml === 'string' && options.receiptHtml.trim().length > 0) {
    const printWin = new BrowserWindow({
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    try {
      await printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(options.receiptHtml)}`);
      return await new Promise((resolve) => {
        printWin.webContents.print(
          {
            silent: true,
            printBackground: true,
            preferCSSPageSize: true,
            margins: { marginType: 'none' },
            ...(requestedName ? { deviceName: requestedName } : {}),
          },
          (success, failureReason) => {
            if (!printWin.isDestroyed()) printWin.close();
            if (success) {
              resolve({ ok: true });
            } else {
              resolve({
                ok: false,
                error: failureReason || 'تعذر الطباعة على الطابعة الافتراضية.',
              });
            }
          }
        );
      });
    } catch {
      if (!printWin.isDestroyed()) printWin.close();
      return { ok: false, error: 'حدث خطأ أثناء تجهيز الإيصال للطباعة.' };
    }
  }

  return new Promise((resolve) => {
    mainWindow.webContents.print(
      {
        silent: true,
        printBackground: true,
        margins: { marginType: 'none' },
        ...(requestedName ? { deviceName: requestedName } : {}),
      },
      (success, failureReason) => {
        if (success) {
          resolve({ ok: true });
        } else {
          resolve({ ok: false, error: failureReason || 'تعذر الطباعة على الطابعة الافتراضية.' });
        }
      }
    );
  });
});

app.whenReady().then(() => {
  startEmbeddedBackend();
  setTimeout(createWindow, 1200);
});

app.on('window-all-closed', () => {
  if (serverProc) serverProc.kill();
  if (process.platform !== 'darwin') app.quit();
});
