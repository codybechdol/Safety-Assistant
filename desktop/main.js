const { app, BrowserWindow, ipcMain, dialog, shell, session, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const dns = require('dns');

try {
  dns.setDefaultResultOrder('ipv4first');
} catch {
  // Ignore if setDefaultResultOrder is not supported in environment
}

app.setAppUserModelId('com.safetyassistant.desktop');

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1024,
    minHeight: 700,
    title: 'Safety Assistant (Offline Field App)',
    backgroundColor: '#1e293b',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      plugins: true
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  // Enable Ctrl+R / F5 refresh and F12 / Ctrl+Shift+I for DevTools
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r')) {
      mainWindow.reload();
    }
    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
      mainWindow.webContents.toggleDevTools();
    }
  });

  // Forward renderer console logs to terminal for fast debugging
  mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
    const src = sourceId ? path.basename(sourceId) : 'renderer';
    if (level >= 2) {
      console.warn(`[Renderer Warn/Err ${level}] ${message} (${src}:${line})`);
    }
  });

  // Remove default menu for sleek app interface
  mainWindow.setMenuBarVisibility(false);
}

app.whenReady().then(async () => {
  try {
    if (session && session.defaultSession) {
      await session.defaultSession.clearStorageData({
        storages: ['serviceworkers', 'cachestorage']
      });

      // Auto-approve geolocation and media permissions in desktop app
      session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
        callback(true);
      });
      if (session.defaultSession.setPermissionCheckHandler) {
        session.defaultSession.setPermissionCheckHandler(() => true);
      }

      // Ensure embedded iframes (Google Maps, ArcGIS, JM Test) are permitted without X-Frame-Options blocks
      session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
        const responseHeaders = Object.assign({}, details.responseHeaders);
        delete responseHeaders['x-frame-options'];
        delete responseHeaders['X-Frame-Options'];
        delete responseHeaders['frame-options'];
        callback({ cancel: false, responseHeaders });
      });
    }
  } catch (e) {
    console.warn('Session configuration warning:', e);
  }

  createWindow();

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', function () {
  if (process.platform !== 'darwin') app.quit();
});

// IPC Handlers for Local Data Files
const USER_DATA_DIR = path.join(app.getPath('userData'), 'SafetyAssistantData');
if (!fs.existsSync(USER_DATA_DIR)) {
  fs.mkdirSync(USER_DATA_DIR, { recursive: true });
}

const LOCAL_SNAPSHOT_PATH = path.join(USER_DATA_DIR, 'local_snapshot.json');
const LOCAL_OUTBOX_PATH = path.join(USER_DATA_DIR, 'sync_outbox.json');
const LOCAL_BACKUPS_DIR = path.join(USER_DATA_DIR, 'backups');
if (!fs.existsSync(LOCAL_BACKUPS_DIR)) {
  fs.mkdirSync(LOCAL_BACKUPS_DIR, { recursive: true });
}

let lastAutoLocalBackupMs = 0;

async function writeRollingLocalBackup(snapshot, label = 'auto') {
  try {
    if (!snapshot || !snapshot.tables) return null;
    const now = new Date();
    const pad = (n) => (n < 10 ? '0' + n : String(n));
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
    const revStr = (snapshot && snapshot.revision) ? `_Rev${snapshot.revision}` : '';
    const verStr = (snapshot && snapshot.version) ? `_v${snapshot.version}` : '';
    const filename = `SafetyAssistant_Backup_${stamp}${revStr}${verStr}_${label}.json`;
    const fullPath = path.join(LOCAL_BACKUPS_DIR, filename);
    const jsonStr = JSON.stringify(snapshot);
    await fs.promises.writeFile(fullPath, jsonStr, 'utf8');

    // Prune older local backups beyond newest 25 files
    const entries = await fs.promises.readdir(LOCAL_BACKUPS_DIR);
    const jsonFiles = [];
    for (const f of entries) {
      if (f.endsWith('.json')) {
        const fPath = path.join(LOCAL_BACKUPS_DIR, f);
        try {
          const st = await fs.promises.stat(fPath);
          jsonFiles.push({ name: f, path: fPath, mtimeMs: st.mtimeMs });
        } catch {}
      }
    }
    if (jsonFiles.length > 25) {
      jsonFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (let i = 25; i < jsonFiles.length; i++) {
        try { await fs.promises.unlink(jsonFiles[i].path); } catch {}
      }
    }
    return { filename, path: fullPath, sizeKb: parseFloat((Buffer.byteLength(jsonStr) / 1024).toFixed(1)) };
  } catch (err) {
    console.warn('Error writing rolling local backup:', err);
    return null;
  }
}

ipcMain.handle('get-local-snapshot', async () => {
  try {
    if (fs.existsSync(LOCAL_SNAPSHOT_PATH)) {
      const data = fs.readFileSync(LOCAL_SNAPSHOT_PATH, 'utf8');
      return JSON.parse(data);
    }
    return null;
  } catch (err) {
    console.error('Error reading local snapshot:', err);
    return null;
  }
});

ipcMain.handle('save-local-snapshot', async (event, snapshot) => {
  try {
    await fs.promises.writeFile(LOCAL_SNAPSHOT_PATH, JSON.stringify(snapshot, null, 2), 'utf8');
    const nowMs = Date.now();
    if (nowMs - lastAutoLocalBackupMs > 15 * 60 * 1000) {
      lastAutoLocalBackupMs = nowMs;
      writeRollingLocalBackup(snapshot, 'auto');
    }
    return { success: true };
  } catch (err) {
    console.error('Error saving local snapshot:', err);
    return { success: false, error: err.message };
  }
});

ipcMain.handle('create-local-backup', async (event, { snapshot, label }) => {
  try {
    const snapToSave = snapshot || (fs.existsSync(LOCAL_SNAPSHOT_PATH) ? JSON.parse(fs.readFileSync(LOCAL_SNAPSHOT_PATH, 'utf8')) : null);
    const res = await writeRollingLocalBackup(snapToSave, label || 'sync');
    lastAutoLocalBackupMs = Date.now();
    return { success: !!res, ...(res || {}) };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('list-local-backups', async () => {
  try {
    if (!fs.existsSync(LOCAL_BACKUPS_DIR)) return { success: true, backups: [] };
    const entries = await fs.promises.readdir(LOCAL_BACKUPS_DIR);
    const list = [];
    for (const f of entries) {
      if (!f.endsWith('.json')) continue;
      const fPath = path.join(LOCAL_BACKUPS_DIR, f);
      try {
        const st = await fs.promises.stat(fPath);
        list.push({
          filename: f,
          createdAt: new Date(st.mtimeMs).toISOString(),
          timestampMs: st.mtimeMs,
          sizeKb: parseFloat((st.size / 1024).toFixed(1))
        });
      } catch {}
    }
    list.sort((a, b) => b.timestampMs - a.timestampMs);
    return { success: true, backups: list, folderPath: LOCAL_BACKUPS_DIR };
  } catch (err) {
    return { success: false, error: err.message, backups: [] };
  }
});

ipcMain.handle('restore-local-backup', async (event, filename) => {
  try {
    const safeName = path.basename(String(filename || ''));
    const fPath = path.join(LOCAL_BACKUPS_DIR, safeName);
    if (!fs.existsSync(fPath)) {
      return { success: false, error: 'Local backup file not found.' };
    }
    const content = await fs.promises.readFile(fPath, 'utf8');
    const snap = JSON.parse(content);
    if (!snap || !snap.tables) {
      return { success: false, error: 'Invalid backup file (missing tables).' };
    }
    await fs.promises.writeFile(LOCAL_SNAPSHOT_PATH, JSON.stringify(snap, null, 2), 'utf8');
    return { success: true, snapshot: snap, restoredFrom: safeName };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('get-local-outbox', async () => {
  try {
    if (fs.existsSync(LOCAL_OUTBOX_PATH)) {
      const data = fs.readFileSync(LOCAL_OUTBOX_PATH, 'utf8');
      return JSON.parse(data);
    }
    return [];
  } catch (err) {
    console.error('Error reading local outbox:', err);
    return [];
  }
});

ipcMain.handle('save-local-outbox', async (event, outbox) => {
  try {
    await fs.promises.writeFile(LOCAL_OUTBOX_PATH, JSON.stringify(outbox, null, 2), 'utf8');
    return { success: true };
  } catch (err) {
    console.error('Error saving local outbox:', err);
    return { success: false, error: err.message };
  }
});

ipcMain.handle('force-focus-window', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.blur();
      mainWindow.focus();
      if (mainWindow.webContents) {
        mainWindow.webContents.focus();
      }
    } catch (e) {}
  }
  return true;
});

ipcMain.on('show-native-alert-sync', (event, message) => {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      dialog.showMessageBoxSync(mainWindow, {
        type: 'info',
        title: 'Safety Assistant',
        message: String(message ?? ''),
        buttons: ['OK']
      });
      mainWindow.blur();
      mainWindow.focus();
      if (mainWindow.webContents) mainWindow.webContents.focus();
    }
  } catch (e) {}
  event.returnValue = true;
});

ipcMain.on('show-native-confirm-sync', (event, message) => {
  let result = 0;
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      result = dialog.showMessageBoxSync(mainWindow, {
        type: 'question',
        title: 'Confirm',
        message: String(message ?? ''),
        buttons: ['OK', 'Cancel'],
        defaultId: 0,
        cancelId: 1
      });
      mainWindow.blur();
      mainWindow.focus();
      if (mainWindow.webContents) mainWindow.webContents.focus();
    }
  } catch (e) {}
  event.returnValue = (result === 0);
});

ipcMain.handle('select-snapshot-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [{ name: 'JSON/Text Snapshot', extensions: ['json', 'txt'] }]
  });
  if (!result.canceled && result.filePaths.length > 0) {
    try {
      const content = fs.readFileSync(result.filePaths[0], 'utf8');
      return JSON.parse(content);
    } catch (e) {
      return { error: e.message };
    }
  }
  return null;
});

// Native HTTPS Sync Bridge (bypasses browser CORS & redirects seamlessly)
const https = require('https');
const zlib = require('zlib');

function makeGoogleAppsScriptRequest(targetUrl, method = 'GET', data = null, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    function requestWithRedirect(currentUrl, currentMethod, currentData, redirectCount = 0) {
      if (redirectCount > 5) {
        return resolve({
          success: false,
          statusCode: 504,
          error: 'The Google Apps Script server redirected too many times.'
        });
      }

      const parsedUrl = new URL(currentUrl);
      const isPost = currentMethod === 'POST';
      const postBody = currentData ? (typeof currentData === 'string' ? currentData : JSON.stringify(currentData)) : null;

      const options = {
        hostname: parsedUrl.hostname,
        path: parsedUrl.pathname + parsedUrl.search,
        method: currentMethod,
        family: 4,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) SafetyAssistant/2026.1 Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'application/json, text/plain, */*',
          'Accept-Encoding': 'gzip, deflate'
        }
      };

      if (isPost && postBody) {
        options.headers['Content-Type'] = 'text/plain;charset=utf-8';
        options.headers['Content-Length'] = Buffer.byteLength(postBody);
      }

      let inactivityTimer = null;
      let req = null;
      const resetInactivity = () => {
        if (inactivityTimer) clearTimeout(inactivityTimer);
        inactivityTimer = setTimeout(() => {
          if (req) req.destroy(new Error(`Sync network request timed out: no response data received for 60 seconds.`));
        }, Math.max(60000, timeoutMs || 60000));
      };

      req = https.request(options, (res) => {
        // Automatically follow Google Apps Script 302/307 redirects to echo URL
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          if (inactivityTimer) clearTimeout(inactivityTimer);
          let redirectUrl = res.headers.location;
          if (!redirectUrl.startsWith('http')) {
            redirectUrl = new URL(redirectUrl, currentUrl).href;
          }

          // Consume redirect body stream so underlying socket is cleanly handled
          res.resume();

          // If a POST request redirects back to the script exec URL (rather than the usercontent echo URL),
          // it indicates that Google Apps Script failed to complete the POST execution (gateway timeout / busy).
          if ((redirectCount > 0 || isPost) && redirectUrl.includes('script.google.com') && redirectUrl.includes('/exec')) {
            return resolve({
              success: false,
              statusCode: 504,
              error: 'The Google Apps Script server timed out or is busy while processing this batch.'
            });
          }

          return requestWithRedirect(redirectUrl, 'GET', null, redirectCount + 1);
        }

        resetInactivity();

        const rawChunks = [];
        res.on('data', (chunk) => {
          resetInactivity();
          rawChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        res.on('end', () => {
          if (inactivityTimer) clearTimeout(inactivityTimer);
          // If Google's usercontent echo server returned transient 404, retry after a short delay
          if (res.statusCode === 404 && currentUrl.includes('googleusercontent.com') && redirectCount < 4) {
            console.warn(`[DesktopBridge] Google echo server returned transient 404 on ${currentUrl.substring(0, 60)}..., retrying in 1.2s (attempt ${redirectCount + 1})...`);
            setTimeout(() => {
              requestWithRedirect(currentUrl, 'GET', null, redirectCount + 1);
            }, 1200);
            return;
          }

          let responseBody = '';
          try {
            const fullBuffer = Buffer.concat(rawChunks);
            const enc = (res.headers['content-encoding'] || '').toLowerCase();
            if (enc === 'gzip') {
              responseBody = zlib.gunzipSync(fullBuffer).toString('utf8');
            } else if (enc === 'deflate') {
              responseBody = zlib.inflateSync(fullBuffer).toString('utf8');
            } else {
              responseBody = fullBuffer.toString('utf8');
            }
          } catch (decompErr) {
            responseBody = Buffer.concat(rawChunks).toString('utf8');
          }

          try {
            const json = JSON.parse(responseBody);
            resolve({ success: true, statusCode: res.statusCode, data: json });
          } catch {
            let errorMsg = 'Web App returned non-JSON response.';
            if (res.statusCode === 404) {
              errorMsg = 'Google Apps Script Web App returned 404 Not Found. The server may have timed out or the deployment URL is invalid.';
            } else if (res.statusCode >= 500) {
              errorMsg = `Google Apps Script server error (HTTP ${res.statusCode}). The script may have timed out or exceeded memory limits.`;
            } else if (responseBody.includes('Google Docs - Exception') || responseBody.includes('exceeded maximum execution time') || responseBody.includes('Timed out')) {
              errorMsg = 'The Google Apps Script server timed out while processing.';
            } else if (responseBody.includes('ServiceLogin') || responseBody.includes('accounts.google.com')) {
              errorMsg = 'Google returned a login page. Please verify in Google Sheets: Extensions > Apps Script > Deploy > Manage deployments, and ensure "Who has access" is set to "Anyone".';
            } else {
              errorMsg = `The Google Apps Script server returned a non-JSON response (HTTP ${res.statusCode}).`;
            }
            resolve({ success: false, statusCode: res.statusCode, raw: responseBody, error: errorMsg });
          }
        });
      });

      const effectiveTimeout = Math.max(timeoutMs || 60000, 300000);
      req.setTimeout(effectiveTimeout, () => {
        if (inactivityTimer) clearTimeout(inactivityTimer);
        req.destroy(new Error(`Sync network request timed out after ${effectiveTimeout / 1000} seconds.`));
      });

      req.on('error', (err) => {
        if (inactivityTimer) clearTimeout(inactivityTimer);
        reject(err);
      });

      if (isPost && postBody) {
        req.write(postBody);
      }
      req.end();
    }

    requestWithRedirect(targetUrl, method, data);
  });
}

ipcMain.handle('send-sync-request', async (event, { url, method, body, timeoutMs }) => {
  try {
    return await makeGoogleAppsScriptRequest(url, method, body, timeoutMs);
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('open-external', async (event, url) => {
  if (url && (url.startsWith('https://') || url.startsWith('http://'))) {
    shell.openExternal(url);
  }
  return { success: true };
});

ipcMain.handle('open-pdf-externally', async (event, { base64Data, filename }) => {
  try {
    const tempDir = path.join(app.getPath('temp'), 'SafetyAssistant');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    const safeName = (filename || 'document.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
    const filePath = path.join(tempDir, safeName);
    const rawB64 = (base64Data || '').includes('base64,') ? base64Data.split('base64,')[1] : base64Data;
    const buffer = Buffer.from(rawB64, 'base64');
    fs.writeFileSync(filePath, buffer);
    await shell.openPath(filePath);
    return { success: true, filePath };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('save-pdf-to-file', async (event, { base64Data, defaultFilename }) => {
  try {
    const { filePath, canceled } = await dialog.showSaveDialog(mainWindow, {
      title: 'Save PDF Document',
      defaultPath: defaultFilename || 'SafetyDocument.pdf',
      filters: [{ name: 'PDF Document', extensions: ['pdf'] }]
    });
    if (canceled || !filePath) return { success: false, canceled: true };
    const rawB64 = (base64Data || '').includes('base64,') ? base64Data.split('base64,')[1] : base64Data;
    const buffer = Buffer.from(rawB64, 'base64');
    fs.writeFileSync(filePath, buffer);
    return { success: true, filePath };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('save-html-to-pdf', async (event, { htmlContent, defaultFilename }) => {
  try {
    const { filePath, canceled } = await dialog.showSaveDialog(mainWindow, {
      title: 'Archive Safety Summary PDF',
      defaultPath: defaultFilename || `Safety_Assistant_Weekly_Summary_${new Date().toISOString().split('T')[0]}.pdf`,
      filters: [{ name: 'PDF Document', extensions: ['pdf'] }]
    });
    if (canceled || !filePath) return { success: false, canceled: true };

    const printWin = new BrowserWindow({
      show: false,
      webPreferences: { nodeIntegration: false, contextIsolation: true }
    });
    await printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(htmlContent)}`);
    const pdfBuffer = await printWin.webContents.printToPDF({
      printBackground: true,
      pageSize: 'Letter',
      margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 }
    });
    printWin.close();
    fs.writeFileSync(filePath, pdfBuffer);
    return { success: true, filePath };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('render-html-to-pdf-base64', async (event, { htmlContent }) => {
  let tmpHtmlPath = '';
  let printWin = null;
  try {
    const tmpDir = app.getPath('temp');
    tmpHtmlPath = path.join(tmpDir, `sa_report_card_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.html`);
    await fs.promises.writeFile(tmpHtmlPath, String(htmlContent || ''), 'utf8');

    printWin = new BrowserWindow({
      show: false,
      webPreferences: { nodeIntegration: false, contextIsolation: true }
    });
    await printWin.loadFile(tmpHtmlPath);
    const pdfBuffer = await printWin.webContents.printToPDF({
      printBackground: true,
      pageSize: 'Letter',
      margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 }
    });
    return {
      success: true,
      base64Data: pdfBuffer.toString('base64'),
      byteLength: pdfBuffer.length
    };
  } catch (err) {
    return { success: false, error: err.message };
  } finally {
    if (printWin && !printWin.isDestroyed()) {
      try { printWin.close(); } catch {}
    }
    if (tmpHtmlPath) {
      fs.promises.unlink(tmpHtmlPath).catch(() => {});
    }
  }
});

// ==========================================
// Cert Photo Vault & Document Proof IPC Handlers
// ==========================================
const CERT_PHOTOS_DIR = path.join(USER_DATA_DIR, 'cert_photos');
if (!fs.existsSync(CERT_PHOTOS_DIR)) {
  fs.mkdirSync(CERT_PHOTOS_DIR, { recursive: true });
}

const CERT_SCAN_CACHE_DIR = path.join(USER_DATA_DIR, 'cert_scanner_cache');
if (!fs.existsSync(CERT_SCAN_CACHE_DIR)) {
  fs.mkdirSync(CERT_SCAN_CACHE_DIR, { recursive: true });
}

ipcMain.handle('get-cached-cert-attachment', async (event, { messageId, attIdx }) => {
  try {
    const cacheFilePath = path.join(CERT_SCAN_CACHE_DIR, `cert_${messageId}_${attIdx}.json`);
    if (fs.existsSync(cacheFilePath)) {
      const content = await fs.promises.readFile(cacheFilePath, 'utf8');
      const data = JSON.parse(content);
      return { exists: true, ...data };
    }
    return { exists: false };
  } catch (err) {
    return { exists: false, error: err.message };
  }
});

ipcMain.handle('save-cached-cert-attachment', async (event, { messageId, attIdx, data }) => {
  try {
    const cacheFilePath = path.join(CERT_SCAN_CACHE_DIR, `cert_${messageId}_${attIdx}.json`);
    await fs.promises.writeFile(cacheFilePath, JSON.stringify(data));
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('download-cert-attachment', async (event, { url, messageId, attIdx, expectedSize }) => {
  const cacheFilePath = path.join(CERT_SCAN_CACHE_DIR, `cert_${messageId}_${attIdx}.json`);
  if (fs.existsSync(cacheFilePath)) {
    try {
      const content = await fs.promises.readFile(cacheFilePath, 'utf8');
      const data = JSON.parse(content);
      return { success: true, ...data, fromCache: true };
    } catch (e) {
      console.warn('Cache read error, re-fetching:', e);
    }
  }

  return new Promise((resolve) => {
    const startTime = Date.now();
    let inactivityTimer = null;
    let totalBytesReceived = 0;

    function resetInactivity(reqObj) {
      if (inactivityTimer) clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(() => {
        reqObj.destroy(new Error(`Download stalled: no data received for 60 seconds.`));
      }, 60000);
    }

    function doRequest(curUrl, m, bodyData, redirectCount = 0) {
      if (redirectCount > 5) {
        if (inactivityTimer) clearTimeout(inactivityTimer);
        return resolve({ success: false, error: 'Too many redirects.' });
      }

      const parsed = new URL(curUrl);
      const isPost = m === 'POST';
      const postBody = bodyData ? (typeof bodyData === 'string' ? bodyData : JSON.stringify(bodyData)) : null;

      const opt = {
        hostname: parsed.hostname,
        path: parsed.pathname + parsed.search,
        method: m,
        family: 4,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) SafetyAssistant/2026.1',
          'Accept': 'application/json, text/plain, */*'
        }
      };

      if (isPost && postBody) {
        opt.headers['Content-Type'] = 'text/plain;charset=utf-8';
        opt.headers['Content-Length'] = Buffer.byteLength(postBody);
      }

      const req = https.request(opt, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          if (inactivityTimer) clearTimeout(inactivityTimer);
          let red = res.headers.location;
          if (!red.startsWith('http')) red = new URL(red, curUrl).href;
          res.resume();
          return doRequest(red, 'GET', null, redirectCount + 1);
        }

        resetInactivity(req);
        let data = '';
        const targetTotal = expectedSize || (res.headers['content-length'] ? parseInt(res.headers['content-length'], 10) : 0);

        res.on('data', (chunk) => {
          resetInactivity(req);
          totalBytesReceived += chunk.length;
          data += chunk;

          const elapsedSec = (Date.now() - startTime) / 1000;
          const speedKbps = elapsedSec > 0 ? (totalBytesReceived / 1024 / elapsedSec).toFixed(1) : '0';
          let pct = 0;
          if (targetTotal > 0) {
            const estPayloadSize = targetTotal * 1.35;
            pct = Math.min(99, Math.round((totalBytesReceived / estPayloadSize) * 100));
          }

          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('cert-attachment-download-progress', {
              messageId,
              attIdx,
              bytesReceived: totalBytesReceived,
              totalBytes: targetTotal,
              speedKbps,
              pct
            });
          }
        });

        res.on('end', () => {
          if (inactivityTimer) clearTimeout(inactivityTimer);
          try {
            const json = JSON.parse(data);
            if (json.success && json.base64Data) {
              fs.promises.writeFile(cacheFilePath, JSON.stringify(json)).catch(err => {
                console.warn('Failed to write cert attachment cache:', err);
              });
              resolve({ success: true, ...json, fromCache: false });
            } else {
              resolve({ success: false, error: json.error || 'Invalid response from server' });
            }
          } catch (e) {
            resolve({ success: false, error: 'Failed to parse JSON response: ' + e.message });
          }
        });
      });

      req.on('error', (err) => {
        if (inactivityTimer) clearTimeout(inactivityTimer);
        resolve({ success: false, error: err.message });
      });

      resetInactivity(req);
      if (isPost && postBody) {
        req.write(postBody);
      }
      req.end();
    }

    doRequest(url, 'POST', { action: 'getCertEmailAttachment', messageId, attIdx });
  });
});

ipcMain.handle('select-cert-photo-file', async () => {
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Certification Photo or Document',
      properties: ['openFile'],
      filters: [
        { name: 'Images & PDFs', extensions: ['jpg', 'jpeg', 'png', 'webp', 'pdf', 'heic', 'heif', 'bmp'] }
      ]
    });
    if (!result.canceled && result.filePaths && result.filePaths.length > 0) {
      const srcPath = result.filePaths[0];
      const buffer = await fs.promises.readFile(srcPath);
      const ext = path.extname(srcPath).toLowerCase() || '.jpg';
      let mime = 'image/jpeg';
      if (ext === '.png') mime = 'image/png';
      else if (ext === '.webp') mime = 'image/webp';
      else if (ext === '.pdf') mime = 'application/pdf';
      else if (ext === '.heic' || ext === '.heif') mime = 'image/heic';
      return {
        success: true,
        originalPath: srcPath,
        fileName: path.basename(srcPath),
        base64Data: `data:${mime};base64,${buffer.toString('base64')}`
      };
    }
    return { success: false, canceled: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('save-cert-photo', async (event, { employeeName, certType, base64Data, originalPath, fileName: origFileName }) => {
  try {
    const safeEmp = String(employeeName || 'Employee').replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeCert = String(certType || 'Cert').replace(/[^a-zA-Z0-9_-]/g, '_');
    const timestamp = Date.now();
    let ext = '.jpg';

    if (originalPath) {
      ext = path.extname(originalPath).toLowerCase() || '.jpg';
    } else if (origFileName) {
      ext = path.extname(origFileName).toLowerCase() || '.jpg';
    } else if (base64Data) {
      if (base64Data.startsWith('data:image/png')) ext = '.png';
      else if (base64Data.startsWith('data:image/webp')) ext = '.webp';
      else if (base64Data.startsWith('data:application/pdf') || base64Data.includes('application/pdf')) ext = '.pdf';
      else if (base64Data.startsWith('data:image/heic') || base64Data.startsWith('data:image/heif')) ext = '.heic';
    }

    const fileName = `${safeEmp}_${safeCert}_${timestamp}${ext}`;
    const targetPath = path.join(CERT_PHOTOS_DIR, fileName);

    if (originalPath && fs.existsSync(originalPath)) {
      await fs.promises.copyFile(originalPath, targetPath);
    } else if (base64Data) {
      const rawBase64 = base64Data.includes('base64,') ? base64Data.split('base64,')[1] : base64Data;
      const buffer = Buffer.from(rawBase64, 'base64');
      await fs.promises.writeFile(targetPath, buffer);
    } else {
      return { success: false, error: 'No image data provided' };
    }

    return {
      success: true,
      fileName,
      fullPath: targetPath
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('get-cert-photo', async (event, { fileName, fullPath }) => {
  try {
    const targetPath = fullPath || (fileName ? path.join(CERT_PHOTOS_DIR, fileName) : null);
    if (!targetPath || !fs.existsSync(targetPath)) {
      return { exists: false };
    }
    const buffer = await fs.promises.readFile(targetPath);
    const ext = path.extname(targetPath).toLowerCase();
    let mime = 'image/jpeg';
    if (ext === '.png') mime = 'image/png';
    else if (ext === '.webp') mime = 'image/webp';
    else if (ext === '.pdf') mime = 'application/pdf';
    else if (ext === '.heic' || ext === '.heif') mime = 'image/heic';

    return {
      exists: true,
      fullPath: targetPath,
      fileName: path.basename(targetPath),
      base64Data: `data:${mime};base64,${buffer.toString('base64')}`
    };
  } catch (err) {
    return { exists: false, error: err.message };
  }
});

ipcMain.handle('open-cert-photo-externally', async (event, { fileName, fullPath }) => {
  try {
    const targetPath = fullPath || (fileName ? path.join(CERT_PHOTOS_DIR, fileName) : null);
    if (targetPath && fs.existsSync(targetPath)) {
      await shell.openPath(targetPath);
      return { success: true };
    }
    return { success: false, error: 'File does not exist' };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('show-cert-photo-in-folder', async (event, { fileName, fullPath }) => {
  try {
    const targetPath = fullPath || (fileName ? path.join(CERT_PHOTOS_DIR, fileName) : null);
    if (targetPath && fs.existsSync(targetPath)) {
      shell.showItemInFolder(targetPath);
      return { success: true };
    }
    return { success: false, error: 'File does not exist' };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('delete-cert-photo', async (event, { fileName, fullPath }) => {
  try {
    const targetPath = fullPath || (fileName ? path.join(CERT_PHOTOS_DIR, fileName) : null);
    if (targetPath && fs.existsSync(targetPath)) {
      await fs.promises.unlink(targetPath);
      return { success: true };
    }
    return { success: false, error: 'File does not exist' };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Optical Character Recognition (OCR) via Tesseract.js
let ocrWorker = null;
let ocrWorkerPromise = null;
async function getOcrWorkerInstance() {
  if (ocrWorker) return ocrWorker;
  if (!ocrWorkerPromise) {
    const { createWorker } = require('tesseract.js');
    ocrWorkerPromise = createWorker('eng').then(w => {
      ocrWorker = w;
      return w;
    }).catch(err => {
      ocrWorkerPromise = null;
      throw err;
    });
  }
  return ocrWorkerPromise;
}

let ocrQueue = Promise.resolve();

/**
 * Preprocesses an image buffer using nativeImage to enhance contrast,
 * normalize dimensions, and binarize security backgrounds so faint text on state driver's licenses is crystal clear.
 * Caps maximum dimensions to 1600px to prevent multi-megabyte camera photos from stalling CPU/memory.
 */
function preprocessImageBuffer(buffer) {
  try {
    let nImg = nativeImage.createFromBuffer(buffer);
    if (!nImg || nImg.isEmpty()) return buffer;

    const size = nImg.getSize();
    if (!size.width || !size.height) return buffer;

    // For OCR, ideal image dimensions are around 1200-1600px.
    // If image is huge (e.g. 4032x3024 smartphone camera photo), DOWNSIZE it to prevent CPU/memory choking.
    const maxDimension = 1600;
    let targetW = size.width;
    let targetH = size.height;

    if (targetW > maxDimension || targetH > maxDimension) {
      const scale = maxDimension / Math.max(targetW, targetH);
      targetW = Math.round(targetW * scale);
      targetH = Math.round(targetH * scale);
      nImg = nImg.resize({ width: targetW, height: targetH, quality: 'good' });
    } else if (targetW < 800 && targetH < 800) {
      // Upscale tiny images for clearer font strokes
      const scale = Math.min(2.0, 1200 / Math.max(targetW, targetH));
      targetW = Math.round(targetW * scale);
      targetH = Math.round(targetH * scale);
      nImg = nImg.resize({ width: targetW, height: targetH, quality: 'better' });
    }

    const rawBitmap = nImg.toBitmap();
    const processed = Buffer.from(rawBitmap);
    const totalPixels = targetW * targetH;

    // Fast luminance calculation
    let totalLum = 0;
    for (let i = 0; i < processed.length; i += 4) {
      totalLum += 0.299 * processed[i] + 0.587 * processed[i + 1] + 0.114 * processed[i + 2];
    }
    const avgLum = totalLum / totalPixels;
    const threshold = avgLum * 0.75;

    for (let i = 0; i < processed.length; i += 4) {
      const lum = 0.299 * processed[i] + 0.587 * processed[i + 1] + 0.114 * processed[i + 2];
      const val = lum < threshold ? 0 : 255;
      processed[i] = val;
      processed[i + 1] = val;
      processed[i + 2] = val;
    }

    const enhancedImg = nativeImage.createFromBitmap(processed, { width: targetW, height: targetH });
    return enhancedImg.toJPEG(90);
  } catch (err) {
    console.warn('[Preprocessing Warning]', err);
    return buffer;
  }
}

ipcMain.handle('extract-text-from-photo', async (event, { base64Data }) => {
  try {
    if (!base64Data || typeof base64Data !== 'string') {
      return { success: false, error: 'No image data provided' };
    }

    // If PDF, Tesseract.js can't read raw PDF bytes directly without rendering to image
    if (base64Data.startsWith('data:application/pdf')) {
      return { success: false, isPdf: true, error: 'PDF format requires canvas rendering' };
    }

    const rawB64 = base64Data.includes('base64,') ? base64Data.split('base64,')[1] : base64Data;
    const originalBuffer = Buffer.from(rawB64, 'base64');

    const runRecognition = async () => {
      const worker = await getOcrWorkerInstance();

      // Pass 1: Enhanced / Binarized image (strips background patterns on driver's licenses)
      const enhancedBuffer = preprocessImageBuffer(originalBuffer);
      const retEnhanced = await worker.recognize(enhancedBuffer);
      const textEnhanced = retEnhanced.data ? (retEnhanced.data.text || '') : '';

      // Pass 2: Only recognize original buffer if enhanced pass yielded very little text
      let combinedText = textEnhanced;
      if (!/exp|date|driver|cpr|crane|license|name|first aid/i.test(textEnhanced) && textEnhanced.length < 30) {
        const retOriginal = await worker.recognize(originalBuffer);
        const textOriginal = retOriginal.data ? (retOriginal.data.text || '') : '';
        combinedText = `${textEnhanced}\n${textOriginal}`;
      }

      return {
        success: true,
        text: combinedText
      };
    };

    // Serialize OCR tasks through queue with a 15-second hard safety timeout
    const currentTask = ocrQueue.then(runRecognition, runRecognition);
    ocrQueue = currentTask.catch(() => {});

    return await Promise.race([
      currentTask,
      new Promise(resolve => setTimeout(() => resolve({ success: false, error: 'OCR processing timed out (15s limit)' }), 15000))
    ]);
  } catch (err) {
    console.warn('[OCR Error]', err);
    return { success: false, error: err.message };
  }
});



