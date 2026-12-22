const { app, BrowserWindow, Menu, globalShortcut, ipcMain, shell } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const APP_NAME = 'FoodSystem POS';
const APP_ID = 'com.foodsystem.pos';
const DEFAULT_PORT = 3000;
const HEALTH_TIMEOUT_MS = 25000;

app.setName(APP_NAME);
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID);
}

let mainWindow = null;
let settingsWindow = null;
let serverProc = null;
let activeOrigin = null;
let activePort = DEFAULT_PORT;
let isQuitting = false;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

function getIconPath() {
  const icoPath = path.join(__dirname, 'assets', 'icon.ico');
  const pngPath = path.join(__dirname, 'assets', 'icon.png');
  if (process.platform === 'win32' && fs.existsSync(icoPath)) return icoPath;
  if (fs.existsSync(pngPath)) return pngPath;
  if (fs.existsSync(icoPath)) return icoPath;
  return undefined;
}

function getConfigPath() {
  return path.join(app.getPath('userData'), 'server-config.json');
}

function sanitizeServerUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password) return '';
    parsed.hash = '';
    parsed.search = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function readServerConfig() {
  const envUrl = sanitizeServerUrl(process.env.FOODSYSTEM_SERVER_URL || '');
  if (envUrl) {
    return { serverUrl: envUrl, source: 'env' };
  }
  try {
    const cfgPath = getConfigPath();
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      const savedUrl = sanitizeServerUrl(parsed && parsed.serverUrl ? parsed.serverUrl : '');
      if (savedUrl) {
        return { serverUrl: savedUrl, source: 'saved' };
      }
    }
  } catch {
    // Ignore corrupted config and fall back to embedded local server mode.
  }
  return { serverUrl: '', source: 'local' };
}

function writeServerConfig(rawUrl) {
  const cleanUrl = sanitizeServerUrl(rawUrl);
  if (rawUrl && String(rawUrl).trim() !== '' && !cleanUrl) {
    return { ok: false, error: 'رابط السيرفر غير صالح. يجب أن يبدأ بـ https:// أو http://' };
  }
  try {
    const cfgPath = getConfigPath();
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({ serverUrl: cleanUrl, updatedAt: new Date().toISOString() }, null, 2),
      'utf8'
    );
    return { ok: true, serverUrl: cleanUrl };
  } catch {
    return { ok: false, error: 'تعذر حفظ إعدادات السيرفر على الجهاز.' };
  }
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function findAvailablePort(preferredPort) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => {
      const fallback = net.createServer();
      fallback.unref();
      fallback.listen(0, '127.0.0.1', () => {
        const addr = fallback.address();
        const port = addr && typeof addr === 'object' ? addr.port : preferredPort;
        fallback.close(() => resolve(port));
      });
    });
    server.listen(preferredPort, '127.0.0.1', () => {
      server.close(() => resolve(preferredPort));
    });
  });
}

function checkHealth(urlString, timeoutMs = 2500) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL('/api/health', urlString);
    } catch {
      resolve(false);
      return;
    }
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.get(parsed, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 400);
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

async function waitForHealth(baseUrl, timeoutMs = HEALTH_TIMEOUT_MS) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (isQuitting) return false;
    const ok = await checkHealth(baseUrl);
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 350));
  }
  return false;
}

function stopEmbeddedBackend() {
  if (!serverProc) return;
  const proc = serverProc;
  serverProc = null;
  try {
    if (process.platform === 'win32' && proc.pid) {
      spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {
    try {
      proc.kill();
    } catch {
      // Ignore already exited process.
    }
  }
}

async function startEmbeddedBackend() {
  stopEmbeddedBackend();

  const appRoot = path.join(__dirname, '..');
  const bundledServer = path.join(appRoot, 'dist-server', 'server.mjs');
  const sourceServer = path.join(appRoot, 'server.ts');
  const serverEntry = fs.existsSync(bundledServer) ? bundledServer : sourceServer;

  if (!fs.existsSync(serverEntry)) {
    throw new Error('ملفات تشغيل السيرفر المحلي غير موجودة داخل حزمة التطبيق.');
  }

  const userDataDir = app.getPath('userData');
  const dataDir = path.join(userDataDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'foodsystem.dbS');

  activePort = await findAvailablePort(DEFAULT_PORT);

  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    NODE_ENV: 'production',
    PORT: String(activePort),
    SQLITE_DB_PATH: dbPath,
  };

  serverProc = spawn(process.execPath, [serverEntry], {
    cwd: appRoot,
    env,
    stdio: 'ignore',
    windowsHide: true,
  });

  serverProc.on('exit', () => {
    serverProc = null;
  });

  return `http://127.0.0.1:${activePort}`;
}

function buildLoadingHtml() {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(APP_NAME)}</title>
<style>
  html, body { margin: 0; height: 100%; background: #0B1120; color: #F8FAFC; font-family: "Segoe UI", Tahoma, Arial, sans-serif; display: flex; align-items: center; justify-content: center; }
  .card { text-align: center; padding: 36px 40px; border-radius: 20px; background: #111827; border: 1px solid #1E293B; max-width: 420px; width: 90%; box-shadow: 0 24px 60px rgba(0,0,0,0.45); }
  .spinner { width: 44px; height: 44px; margin: 0 auto 18px; border: 4px solid #1E293B; border-top-color: #2563EB; border-right-color: #10B981; border-radius: 50%; animation: spin 0.9s linear infinite; }
  h1 { margin: 0 0 8px; font-size: 22px; font-weight: 700; letter-spacing: 0.2px; }
  p { margin: 0; color: #94A3B8; font-size: 14px; line-height: 1.6; }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
</head>
<body>
  <div class="card">
    <div class="spinner"></div>
    <h1>${escapeHtml(APP_NAME)}</h1>
    <p>جاري تجهيز المنظومة وتشغيل قاعدة البيانات...</p>
  </div>
</body>
</html>`;
}

function buildErrorHtml(message, currentServerUrl) {
  const modeHint = currentServerUrl
    ? `تعذر الاتصال بالسيرفر المركزي: ${escapeHtml(currentServerUrl)}`
    : 'تعذر تشغيل السيرفر المحلي داخل التطبيق.';
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(APP_NAME)}</title>
<style>
  html, body { margin: 0; height: 100%; background: #0B1120; color: #F8FAFC; font-family: "Segoe UI", Tahoma, Arial, sans-serif; display: flex; align-items: center; justify-content: center; }
  .card { text-align: center; padding: 34px 36px; border-radius: 20px; background: #111827; border: 1px solid #334155; max-width: 480px; width: 92%; box-shadow: 0 24px 60px rgba(0,0,0,0.45); }
  h1 { margin: 0 0 10px; font-size: 22px; color: #F8FAFC; }
  .badge { display: inline-block; margin-bottom: 14px; padding: 6px 12px; border-radius: 999px; background: rgba(239,68,68,0.16); color: #FCA5A5; font-size: 12px; border: 1px solid rgba(239,68,68,0.35); }
  p { margin: 0 0 10px; color: #CBD5E1; font-size: 14px; line-height: 1.7; }
  .sub { color: #94A3B8; font-size: 12px; word-break: break-all; }
  .actions { display: flex; gap: 10px; justify-content: center; margin-top: 22px; flex-wrap: wrap; }
  button { cursor: pointer; border: none; border-radius: 10px; padding: 10px 18px; font-size: 14px; font-weight: 600; font-family: inherit; }
  .primary { background: #2563EB; color: #FFFFFF; }
  .primary:hover { background: #1D4ED8; }
  .secondary { background: #1E293B; color: #E2E8F0; border: 1px solid #334155; }
  .secondary:hover { background: #334155; }
</style>
</head>
<body>
  <div class="card">
    <div class="badge">تنبيه الاتصال</div>
    <h1>${escapeHtml(APP_NAME)}</h1>
    <p>${escapeHtml(message)}</p>
    <p class="sub">${modeHint}</p>
    <div class="actions">
      <button class="primary" onclick="window.desktopRuntime && window.desktopRuntime.retryConnection()">إعادة المحاولة</button>
      <button class="secondary" onclick="window.desktopRuntime && window.desktopRuntime.openServerSettings()">إعدادات رابط السيرفر</button>
    </div>
  </div>
</body>
</html>`;
}

function buildSettingsHtml(currentUrl, source) {
  const envNote =
    source === 'env'
      ? '<div class="note">تم ضبط الرابط عبر متغير البيئة FOODSYSTEM_SERVER_URL.</div>'
      : '';
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<title>إعدادات الاتصال — ${escapeHtml(APP_NAME)}</title>
<style>
  html, body { margin: 0; height: 100%; background: #0B1120; color: #F8FAFC; font-family: "Segoe UI", Tahoma, Arial, sans-serif; }
  .wrap { padding: 24px; }
  h2 { margin: 0 0 8px; font-size: 18px; }
  p { margin: 0 0 16px; color: #94A3B8; font-size: 13px; line-height: 1.6; }
  label { display: block; margin-bottom: 6px; font-size: 13px; font-weight: 600; color: #E2E8F0; }
  input { width: 100%; box-sizing: border-box; padding: 11px 12px; border-radius: 10px; border: 1px solid #334155; background: #0F172A; color: #F8FAFC; font-size: 14px; direction: ltr; text-align: left; }
  input:focus { outline: none; border-color: #2563EB; }
  .note { margin-top: 10px; padding: 8px 10px; border-radius: 8px; background: rgba(16,185,129,0.12); color: #6EE7B7; font-size: 12px; }
  .err { margin-top: 10px; color: #FCA5A5; font-size: 12px; min-height: 18px; }
  .actions { display: flex; gap: 8px; justify-content: flex-start; margin-top: 16px; flex-wrap: wrap; }
  button { cursor: pointer; border: none; border-radius: 10px; padding: 9px 16px; font-size: 13px; font-weight: 600; font-family: inherit; }
  .save { background: #10B981; color: #052E16; }
  .local { background: #1E293B; color: #E2E8F0; border: 1px solid #334155; }
  .close { background: transparent; color: #94A3B8; }
</style>
</head>
<body>
  <div class="wrap">
    <h2>إعدادات اتصال السيرفر المركزي</h2>
    <p>أدخل رابط السيرفر المركزي (مثل رابط Render) للمزامنة بين الفروع والأجهزة وتشغيل إشعارات البريد من السيرفر، أو اتركه فارغاً لتشغيل قاعدة البيانات المحلية على هذا الجهاز.</p>
    <label for="serverUrl">رابط السيرفر المركزي</label>
    <input id="serverUrl" type="url" placeholder="https://your-foodsystem-server.onrender.com" value="${escapeHtml(currentUrl)}" />
    ${envNote}
    <div id="err" class="err"></div>
    <div class="actions">
      <button class="save" id="saveBtn">حفظ وإعادة الاتصال</button>
      <button class="local" id="localBtn">استخدام الوضع المحلي</button>
      <button class="close" id="closeBtn">إلغاء</button>
    </div>
  </div>
  <script>
    const input = document.getElementById('serverUrl');
    const err = document.getElementById('err');
    document.getElementById('saveBtn').onclick = async () => {
      err.textContent = '';
      const res = await window.desktopRuntime.saveServerConfig(input.value.trim());
      if (!res || !res.ok) {
        err.textContent = (res && res.error) || 'تعذر حفظ الرابط.';
        return;
      }
      window.close();
    };
    document.getElementById('localBtn').onclick = async () => {
      err.textContent = '';
      const res = await window.desktopRuntime.saveServerConfig('');
      if (!res || !res.ok) {
        err.textContent = (res && res.error) || 'تعذر التحويل إلى الوضع المحلي.';
        return;
      }
      window.close();
    };
    document.getElementById('closeBtn').onclick = () => window.close();
  </script>
</body>
</html>`;
}

function isTrustedOrigin(targetUrl) {
  if (!activeOrigin) return false;
  try {
    return new URL(targetUrl).origin === activeOrigin;
  } catch {
    return false;
  }
}

function isSenderAuthorized(event) {
  const sender = event.sender;
  const mainOk = mainWindow && !mainWindow.isDestroyed() && sender === mainWindow.webContents;
  const settingsOk = settingsWindow && !settingsWindow.isDestroyed() && sender === settingsWindow.webContents;
  return Boolean(mainOk || settingsOk);
}

async function connectAndLoad() {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  await mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildLoadingHtml())}`);
  const cfg = readServerConfig();

  try {
    if (cfg.serverUrl) {
      stopEmbeddedBackend();
      const targetUrl = cfg.serverUrl;
      const ready = await waitForHealth(targetUrl, 12000);
      if (!ready) {
        activeOrigin = null;
        await mainWindow.loadURL(
          `data:text/html;charset=utf-8,${encodeURIComponent(
            buildErrorHtml('تأكد من اتصال الإنترنت وصحة رابط السيرفر المركزي ثم أعد المحاولة.', targetUrl)
          )}`
        );
        return;
      }
      activeOrigin = new URL(targetUrl).origin;
      await mainWindow.loadURL(targetUrl);
      return;
    }

    const localUrl = await startEmbeddedBackend();
    const ready = await waitForHealth(localUrl, HEALTH_TIMEOUT_MS);
    if (!ready) {
      activeOrigin = null;
      await mainWindow.loadURL(
        `data:text/html;charset=utf-8,${encodeURIComponent(
          buildErrorHtml('لم يستجب السيرفر المحلي في الوقت المتوقع. يمكنك إعادة المحاولة أو ربط التطبيق بالسيرفر المركزي.', '')
        )}`
      );
      return;
    }

    activeOrigin = new URL(localUrl).origin;
    await mainWindow.loadURL(localUrl);
  } catch (err) {
    activeOrigin = null;
    const msg = err && err.message ? err.message : 'حدث خطأ غير متوقع أثناء تشغيل المنظومة.';
    await mainWindow.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(buildErrorHtml(msg, cfg.serverUrl))}`
    );
  }
}

function openServerSettingsDialog() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.focus();
    return;
  }
  const cfg = readServerConfig();
  settingsWindow = new BrowserWindow({
    width: 520,
    height: 360,
    resizable: false,
    minimizable: false,
    maximizable: false,
    parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
    modal: Boolean(mainWindow && !mainWindow.isDestroyed()),
    title: `إعدادات الاتصال — ${APP_NAME}`,
    icon: getIconPath(),
    backgroundColor: '#0B1120',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  settingsWindow.setMenu(null);
  settingsWindow.loadURL(
    `data:text/html;charset=utf-8,${encodeURIComponent(buildSettingsHtml(cfg.serverUrl, cfg.source))}`
  );
  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

function createWindow() {
  Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: APP_NAME,
    icon: getIconPath(),
    backgroundColor: '#0B1120',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });

  mainWindow.on('page-title-updated', (event) => {
    event.preventDefault();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setTitle(APP_NAME);
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        if (isTrustedOrigin(url)) {
          return { action: 'allow' };
        }
        shell.openExternal(url);
      }
    } catch {
      // Block malformed URLs.
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('data:text/html;charset=utf-8,')) return;
    if (isTrustedOrigin(url)) return;
    event.preventDefault();
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        shell.openExternal(url);
      }
    } catch {
      // Ignore invalid URL.
    }
  });

  mainWindow.webContents.on('before-input-event', (_event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11' && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
    } else if (input.control && input.shift && input.key.toLowerCase() === 's') {
      openServerSettingsDialog();
    } else if (input.control && input.key.toLowerCase() === 'r' && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.reload();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  connectAndLoad();
}

ipcMain.handle('get-server-config', async (event) => {
  if (!isSenderAuthorized(event)) return { serverUrl: '', source: 'local' };
  return readServerConfig();
});

ipcMain.handle('save-server-config', async (event, rawUrl) => {
  const fromSettings =
    settingsWindow && !settingsWindow.isDestroyed() && event.sender === settingsWindow.webContents;
  if (!fromSettings) {
    return { ok: false, error: 'يمكن تعديل رابط السيرفر من نافذة الإعدادات فقط.' };
  }
  const result = writeServerConfig(rawUrl);
  if (result.ok) {
    setTimeout(() => {
      connectAndLoad();
    }, 100);
  }
  return result;
});

ipcMain.handle('open-server-settings', async (event) => {
  if (!isSenderAuthorized(event)) return { ok: false };
  openServerSettingsDialog();
  return { ok: true };
});

ipcMain.handle('retry-connection', async (event) => {
  if (!isSenderAuthorized(event)) return { ok: false };
  await connectAndLoad();
  return { ok: true };
});

ipcMain.handle('get-printers', async (event) => {
  if (!isSenderAuthorized(event)) return [];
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

ipcMain.handle('print-silent-receipt', async (event, options = {}) => {
  if (!isSenderAuthorized(event)) {
    return { ok: false, error: 'طلب طباعة غير مصرح به.' };
  }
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

app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  globalShortcut.unregisterAll();
  stopEmbeddedBackend();
});

app.on('window-all-closed', () => {
  stopEmbeddedBackend();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
