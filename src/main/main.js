'use strict';

const { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, dialog, clipboard, nativeImage, screen, shell, session } = require('electron');
const path = require('path');

const store = require('./store');
const { ingestFile } = require('./files');
const { scanCatalog, matchExperts } = require('./lib/expert-matcher');
const { buildTemplateOptimize, detectScenes } = require('./lib/template-optimizer');
const { optimizeWithLlm, transcribeWithApi } = require('./lib/ai');
const { scanDlp, redactText } = require('./lib/dlp');
const { detectTargets, prefillToWorkBuddy } = require('./targets');

const APP_NAME = 'VoiceDesk';

let mainWindow = null;
let capsuleWindow = null;
let tray = null;
let quitting = false;
let shortcutStatus = { ok: false, accelerator: '', error: '' };
let recording = { active: false, startedAt: 0 };

let catalog = { experts: [], source: 'local', scannedAt: 0 };

function refreshCatalog() {
  catalog = scanCatalog();
  return catalog;
}

function sanitizeExpert(e) {
  if (!e) return null;
  return {
    id: e.id,
    displayName: e.displayName,
    profession: e.profession || '',
    description: e.description || '',
    expertType: e.expertType,
    memberCount: e.memberCount || 1,
    members: e.members || [],
    categoryId: e.categoryId || '',
    version: e.version || '',
    source: e.source || 'local'
  };
}

// ---------------- 窗口 ----------------

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1160,
    height: 800,
    minWidth: 980,
    minHeight: 660,
    title: APP_NAME,
    backgroundColor: '#f5f6fb',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 18, y: 20 },
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      spellcheck: false
    }
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

function createCapsuleWindow() {
  capsuleWindow = new BrowserWindow({
    width: 280,
    height: 60,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });
  capsuleWindow.setAlwaysOnTop(true, 'screen-saver');
  capsuleWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  capsuleWindow.loadFile(path.join(__dirname, '..', 'renderer', 'capsule.html'));
  capsuleWindow.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      capsuleWindow.hide();
    }
  });
}

function positionCapsule() {
  if (!capsuleWindow) return;
  const display = screen.getPrimaryDisplay();
  const wa = display.workArea;
  const [w, h] = capsuleWindow.getSize();
  capsuleWindow.setPosition(Math.round(wa.x + (wa.width - w) / 2), Math.round(wa.y + 14));
}

function showCapsule() {
  if (!capsuleWindow) return;
  positionCapsule();
  capsuleWindow.showInactive();
  capsuleWindow.webContents.send('capsule:state', { active: true, startedAt: recording.startedAt });
}

function hideCapsule() {
  recording.active = false;
  if (capsuleWindow && !capsuleWindow.isDestroyed()) {
    capsuleWindow.webContents.send('capsule:state', { active: false });
    capsuleWindow.hide();
  }
}

function showMainWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function sendToMain(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

// ---------------- 快捷键与录音控制 ----------------

function registerShortcut(accelerator) {
  try { globalShortcut.unregisterAll(); } catch (_) { /* ignore */ }
  if (!accelerator) {
    shortcutStatus = { ok: false, accelerator: '', error: '未设置快捷键' };
    return shortcutStatus;
  }
  try {
    const ok = globalShortcut.register(accelerator, () => { toggleRecording(); });
    shortcutStatus = ok
      ? { ok: true, accelerator, error: '' }
      : { ok: false, accelerator, error: `快捷键 ${accelerator} 注册失败，可能已被其他应用占用，请更换` };
  } catch (err) {
    shortcutStatus = { ok: false, accelerator, error: '快捷键格式无效：' + (err && err.message ? err.message : String(err)) };
  }
  return shortcutStatus;
}

function startRecordingFlow() {
  if (recording.active) return;
  recording = { active: true, startedAt: Date.now() };
  showCapsule();
  sendToMain('recording:start-request', { startedAt: recording.startedAt });
}

function stopRecordingFlow() {
  if (!recording.active) return;
  sendToMain('recording:stop-request', {});
}

function toggleRecording() {
  if (recording.active) stopRecordingFlow();
  else startRecordingFlow();
}

// ---------------- 托盘 ----------------

function createTray() {
  const iconPath = path.join(__dirname, '..', '..', 'assets', 'trayTemplate.png');
  let img = nativeImage.createFromPath(iconPath);
  if (img.isEmpty()) {
    img = nativeImage.createFromPath(path.join(__dirname, '..', '..', 'assets', 'icon.png')).resize({ width: 18, height: 18 });
  }
  if (process.platform === 'darwin') img.setTemplateImage(true);
  tray = new Tray(img);
  tray.setToolTip('VoiceDesk 语音办公助手');
  const menu = Menu.buildFromTemplate([
    { label: '开始 / 停止录音', click: () => toggleRecording() },
    { label: '显示主窗口', click: () => showMainWindow() },
    { type: 'separator' },
    { label: '退出 VoiceDesk', click: () => { quitting = true; app.quit(); } }
  ]);
  tray.setContextMenu(menu);
}

// ---------------- IPC ----------------

function settingsPayload() {
  const targets = detectTargets();
  return {
    settings: store.loadSettings(),
    hasApiKey: store.hasApiKey(),
    encryptionAvailable: store.encryptionAvailable(),
    targets,
    catalog: { count: catalog.experts.length, source: catalog.source },
    shortcutStatus,
    app: { version: app.getVersion(), platform: process.platform, electron: process.versions.electron }
  };
}

function registerIpc() {
  ipcMain.handle('settings:get', () => settingsPayload());

  ipcMain.handle('settings:set', (_event, payload) => {
    const { settings: patch, apiKey, clearApiKey } = payload || {};
    const before = store.loadSettings();
    const next = store.saveSettings(patch || {});
    if (clearApiKey) store.clearApiKey();
    else if (typeof apiKey === 'string' && apiKey.trim()) store.saveApiKey(apiKey.trim());
    if (next.shortcut !== before.shortcut || !shortcutStatus.ok) registerShortcut(next.shortcut);
    return settingsPayload();
  });

  ipcMain.handle('catalog:refresh', () => {
    refreshCatalog();
    return { count: catalog.experts.length, source: catalog.source, scannedAt: catalog.scannedAt };
  });

  ipcMain.handle('experts:catalog', () => ({
    experts: catalog.experts.map(sanitizeExpert),
    source: catalog.source,
    scannedAt: catalog.scannedAt
  }));

  ipcMain.handle('experts:match', (_event, payload) => {
    const text = String((payload && payload.text) || '');
    const scenes = detectScenes(text);
    if (!text.trim() || catalog.experts.length === 0) {
      return { decision: 'none', selected: null, candidates: [], scenes };
    }
    const res = matchExperts(text, catalog.experts, scenes);
    return {
      decision: res.decision,
      selected: sanitizeExpert(res.selected),
      candidates: res.candidates.map((c) => ({ expert: sanitizeExpert(c.expert), score: c.score, reason: c.reason })),
      topScore: res.top ? res.top.score : 0,
      topReason: res.top ? res.top.reason : '',
      scenes
    };
  });

  ipcMain.handle('files:pick', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择要作为上下文的文件',
      properties: ['openFile', 'multiSelections']
    });
    if (res.canceled || !res.filePaths) return [];
    const out = [];
    for (const p of res.filePaths) out.push(await ingestFile(p));
    return out;
  });

  ipcMain.handle('files:ingest', async (_event, paths) => {
    const list = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string' && p) : [];
    const out = [];
    for (const p of list.slice(0, 10)) out.push(await ingestFile(p));
    return out;
  });

  ipcMain.handle('asr:transcribe', async (_event, buffer, mime) => {
    hideCapsule();
    // 录音结束后把审阅窗口带到前台，方便用户核对转写与优化稿
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) showMainWindow();
    const settings = store.loadSettings();
    const apiKey = store.getApiKey();
    const res = await transcribeWithApi(Buffer.from(buffer), mime, Object.assign({}, settings.ai, { apiKey }));
    return res;
  });

  ipcMain.handle('text:redact', (_event, text) => redactText(String(text || '')));

  ipcMain.handle('prompt:optimize', async (_event, payload) => {
    const settings = store.loadSettings();
    const apiKey = store.getApiKey();
    const target = detectTargets().find((t) => t.id === payload.targetId) || { label: 'WorkBuddy' };
    const files = (payload.files || []).map((f) => ({
      name: f.name, kind: f.kind, size: f.size, excerpt: f.excerpt || '', text: f.text || ''
    }));
    const scenes = Array.isArray(payload.scenes) ? payload.scenes : detectScenes(payload.rawText || '');
    const input = {
      rawText: payload.rawText,
      files,
      expert: payload.expert || null,
      targetLabel: target.label,
      sceneLabels: scenes.map((s) => s.label)
    };
    const dlp = scanDlp([input.rawText].concat(files.map((f) => f.text)).join('\n'));
    let result = await optimizeWithLlm(input, Object.assign({}, settings.ai, { apiKey }));
    let fallbackReason = '';
    if (!result.ok) {
      fallbackReason = result.error || '未配置优化模型';
      const tpl = buildTemplateOptimize(input);
      if (!tpl.ok) return { ok: false, error: tpl.error, dlp };
      result = { ok: true, mode: 'template', instruction_text: tpl.instruction_text, change_tags: tpl.change_tags, assumptions_for_review: tpl.assumptions_for_review };
    }
    return {
      ok: true,
      mode: result.mode,
      instruction_text: result.instruction_text,
      change_tags: result.change_tags,
      assumptions_for_review: result.assumptions_for_review,
      fallbackReason,
      dlp,
      optimizedAt: Date.now()
    };
  });

  ipcMain.handle('dispatch:prefill', async (_event, payload) => {
    const target = detectTargets().find((t) => t.id === payload.targetId);
    if (!target || !target.installed) {
      return { ok: false, method: 'failed', message: '未检测到该版本 WorkBuddy，请确认已安装后重试。' };
    }
    const finalText = payload.redacted ? redactText(payload.text) : payload.text;
    clipboard.writeText(finalText);
    const res = await prefillToWorkBuddy(target);
    if (res.ok) {
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) mainWindow.hide();
      }, 500);
    }
    return res;
  });

  ipcMain.handle('drafts:list', () => store.listDrafts());
  ipcMain.handle('drafts:save', (_event, draft) => store.saveDraft(draft));
  ipcMain.handle('drafts:delete', (_event, id) => store.deleteDraft(id));

  ipcMain.handle('window:hide', () => { if (mainWindow) mainWindow.hide(); });
  ipcMain.handle('open:url', (_event, url) => {
    if (typeof url === 'string' && /^https:\/\//.test(url)) shell.openExternal(url);
  });

  // 来自渲染进程的录音生命周期事件
  ipcMain.on('recording:started', (_event, payload) => {
    if (!recording.active) recording.active = true;
    recording.startedAt = (payload && payload.startedAt) || recording.startedAt || Date.now();
    if (capsuleWindow) capsuleWindow.webContents.send('capsule:state', { active: true, startedAt: recording.startedAt });
  });
  ipcMain.on('recording:failed', (_event, payload) => {
    hideCapsule();
    sendToMain('recording:error', payload || {});
  });
  ipcMain.on('recording:cancelled', () => { hideCapsule(); });

  // 来自悬浮胶囊的停止请求
  ipcMain.on('capsule:stop', () => { stopRecordingFlow(); });
}

// ---------------- 生命周期 ----------------

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());

  app.whenReady().then(() => {
    refreshCatalog();
    if (process.platform === 'darwin' && app.dock) {
      try {
        app.dock.setIcon(nativeImage.createFromPath(path.join(__dirname, '..', '..', 'assets', 'icon.png')));
      } catch (_) { /* ignore */ }
    }
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(permission === 'media' || permission === 'clipboard-read' || permission === 'clipboard-sanitized-write');
    });
    registerIpc();
    createMainWindow();
    createCapsuleWindow();
    createTray();
    const settings = store.loadSettings();
    registerShortcut(settings.shortcut);
  });

  app.on('activate', () => showMainWindow());
  app.on('window-all-closed', () => { /* 托盘常驻，不退出 */ });
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => {
    try { globalShortcut.unregisterAll(); } catch (_) { /* ignore */ }
  });
}
