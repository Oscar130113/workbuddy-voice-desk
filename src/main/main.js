'use strict';

const { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, dialog, clipboard, nativeImage, screen, shell, session, Notification } = require('electron');
const path = require('path');

const store = require('./store');
const { ingestFile } = require('./files');
const { scanCatalog, matchExperts } = require('./lib/expert-matcher');
const { buildTemplateOptimize, detectScenes } = require('./lib/template-optimizer');
const { optimizeWithLlm } = require('./lib/ai');
const { detectLocalAsr, transcribeLocal } = require('./lib/local-asr');
const { scanDlp, redactText } = require('./lib/dlp');
const { detectTargets, prefillToWorkBuddy } = require('./targets');

const APP_NAME = 'VoiceDesk';
const COLLAPSED = { width: 260, height: 56 };
const EXPANDED = { width: 372, height: 620 };

let hudWindow = null;
let tray = null;
let quitting = false;
let expanded = false;
let shortcutStatus = { ok: false, accelerator: '', error: '', triggeredAt: 0, triggerCount: 0 };
let recording = { active: false, startedAt: 0 };
let catalog = { experts: [], source: 'local', scannedAt: 0 };

function refreshCatalog() {
  catalog = scanCatalog();
  return catalog;
}

function sanitizeExpert(e) {
  if (!e) return null;
  return {
    id: e.id, displayName: e.displayName, profession: e.profession || '', description: e.description || '',
    expertType: e.expertType, memberCount: e.memberCount || 1, members: e.members || [],
    categoryId: e.categoryId || '', version: e.version || '', source: e.source || 'local'
  };
}

// ---------------- 右上角悬浮窗 ----------------

function fitTopRight() {
  if (!hudWindow || hudWindow.isDestroyed()) return;
  const wa = screen.getPrimaryDisplay().workArea;
  const [w, h] = hudWindow.getSize();
  const x = Math.round(wa.x + wa.width - w - 12);
  const y = Math.round(wa.y + 10);
  hudWindow.setPosition(x, y, true);
}

function setExpanded(next) {
  expanded = Boolean(next);
  if (!hudWindow || hudWindow.isDestroyed()) return;
  const size = expanded ? EXPANDED : COLLAPSED;
  hudWindow.setSize(size.width, size.height, true);
  fitTopRight();
  hudWindow.webContents.send('hud:expanded', { expanded });
}

function isHudVisible() {
  return Boolean(hudWindow && !hudWindow.isDestroyed() && hudWindow.isVisible());
}

// 唤出右上角小窗（默认展开为可直接录音/拖文件的工作态），不抢用户当前焦点
function showHud() {
  if (!hudWindow || hudWindow.isDestroyed()) return;
  if (hudWindow.isMinimized()) hudWindow.restore();
  setExpanded(true);
  fitTopRight();
  hudWindow.showInactive();
}

// 隐藏回托盘，等待下一次快捷键一键唤出
function hideHud() {
  setExpanded(false);
  if (hudWindow && !hudWindow.isDestroyed() && hudWindow.isVisible()) hudWindow.hide();
}

function createHud() {
  hudWindow = new BrowserWindow({
    width: COLLAPSED.width,
    height: COLLAPSED.height,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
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
      sandbox: false,
      backgroundThrottling: false,
      spellcheck: false
    }
  });
  hudWindow.setAlwaysOnTop(true, 'floating');
  hudWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  hudWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  hudWindow.once('ready-to-show', () => {
    fitTopRight();
    // show:false 已保证初始隐藏，不要在此再 hide（避免误把首次唤出的窗口隐藏）
  });
  hudWindow.on('move', () => { /* 用户手动拖动不强制回弹 */ });
  hudWindow.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      hideHud();
    }
  });
  hudWindow.on('closed', () => { hudWindow = null; });
}

function sendToHud(channel, payload) {
  if (hudWindow && !hudWindow.isDestroyed()) {
    hudWindow.webContents.send(channel, payload);
  }
}

// ---------------- 快捷键与录音 ----------------

function registerShortcut(accelerator) {
  try { globalShortcut.unregisterAll(); } catch (_) { /* ignore */ }
  const prev = { triggeredAt: shortcutStatus.triggeredAt, triggerCount: shortcutStatus.triggerCount };
  if (!accelerator) {
    shortcutStatus = Object.assign({ ok: false, accelerator: '', error: '未设置快捷键' }, prev);
    refreshTray();
    return shortcutStatus;
  }
  try {
    const ok = globalShortcut.register(accelerator, () => {
      shortcutStatus.triggeredAt = Date.now();
      shortcutStatus.triggerCount += 1;
      toggleRecording();
    });
    shortcutStatus = Object.assign(ok
      ? { ok: true, accelerator, error: '' }
      : { ok: false, accelerator, error: `快捷键 ${accelerator} 注册失败，可能已被其他应用占用，请更换` }, prev);
    if (!ok) {
      notify('快捷键被占用', `${accelerator} 注册失败，点菜单栏图标 →「设置快捷键」更换`);
    }
  } catch (err) {
    shortcutStatus = Object.assign({ ok: false, accelerator, error: '快捷键格式无效：' + (err && err.message ? err.message : String(err)) }, prev);
    notify('快捷键格式无效', `${accelerator} 无法注册，请点菜单栏图标更换`);
  }
  refreshTray();
  return shortcutStatus;
}

function notify(title, body) {
  try {
    if (Notification.isSupported()) new Notification({ title, body }).show();
  } catch (_) { /* ignore */ }
}

function startRecordingFlow() {
  if (recording.active) return;
  recording = { active: true, startedAt: Date.now() };
  showHud(); // 一键弹出右上角小窗（不抢焦点），随即开始录音；小窗内可直接拖入文件
  sendToHud('recording:start-request', { startedAt: recording.startedAt });
}

function stopRecordingFlow() {
  if (!recording.active) return;
  sendToHud('recording:stop-request', {});
}

function toggleRecording() {
  if (recording.active) stopRecordingFlow();
  else startRecordingFlow();
}

// ---------------- 托盘 ----------------

function refreshTray() {
  if (!tray) return;
  const accel = shortcutStatus.accelerator || store.loadSettings().shortcut;
  const statusLine = shortcutStatus.ok
    ? `快捷键 ${accel} · 已生效`
    : `⚠ 快捷键 ${accel || '未设置'} 未生效，点下方更换`;
  tray.setToolTip(`VoiceDesk · 按 ${accel} 弹出小窗并开始录音`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: statusLine, enabled: false },
    { label: '开始 / 停止录音', click: () => toggleRecording() },
    { label: '显示 / 隐藏小窗', click: () => { isHudVisible() ? hideHud() : showHud(); } },
    { label: '设置快捷键…', click: () => { showHud(); sendToHud('settings:open-request', {}); } },
    { type: 'separator' },
    { label: '退出 VoiceDesk', click: () => { quitting = true; app.quit(); } }
  ]));
}

function createTray() {
  const iconPath = path.join(__dirname, '..', '..', 'assets', 'trayTemplate.png');
  let img = nativeImage.createFromPath(iconPath);
  if (img.isEmpty()) {
    img = nativeImage.createFromPath(path.join(__dirname, '..', '..', 'assets', 'icon.png')).resize({ width: 18, height: 18 });
  }
  if (process.platform === 'darwin') img.setTemplateImage(true);
  tray = new Tray(img);
  tray.on('click', () => { isHudVisible() ? hideHud() : showHud(); });
  refreshTray();
}

// ---------------- IPC ----------------

function settingsPayload() {
  return {
    settings: store.loadSettings(),
    hasApiKey: store.hasApiKey(),
    encryptionAvailable: store.encryptionAvailable(),
    targets: detectTargets(),
    localAsr: detectLocalAsr(app.getPath('userData')),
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

  ipcMain.handle('hud:expand', (_event, payload) => {
    if (payload && payload.expanded) showHud(); else hideHud();
    return { expanded, visible: isHudVisible() };
  });

  // 诊断快捷键是否真正注册成功（用于设置页反馈与排障）
  ipcMain.handle('shortcut:diagnose', () => {
    const accel = shortcutStatus.accelerator;
    let registered = false;
    try { registered = Boolean(accel && globalShortcut.isRegistered(accel)); } catch (_) { /* ignore */ }
    return Object.assign({}, shortcutStatus, { registered });
  });

  ipcMain.handle('asr:detect', () => detectLocalAsr(app.getPath('userData')));
  ipcMain.handle('hud:visible', () => isHudVisible());

  ipcMain.handle('catalog:refresh', () => {
    refreshCatalog();
    return { count: catalog.experts.length, source: catalog.source, scannedAt: catalog.scannedAt };
  });
  ipcMain.handle('experts:catalog', () => ({
    experts: catalog.experts.map(sanitizeExpert), source: catalog.source, scannedAt: catalog.scannedAt
  }));
  ipcMain.handle('experts:match', (_event, payload) => {
    const text = String((payload && payload.text) || '');
    const scenes = detectScenes(text);
    if (!text.trim() || catalog.experts.length === 0) {
      return { decision: 'none', selected: null, candidates: [], scenes };
    }
    const res = matchExperts(text, catalog.experts, scenes);
    return {
      decision: res.decision, selected: sanitizeExpert(res.selected),
      candidates: res.candidates.map((c) => ({ expert: sanitizeExpert(c.expert), score: c.score, reason: c.reason })),
      topScore: res.top ? res.top.score : 0, topReason: res.top ? res.top.reason : '', scenes
    };
  });

  ipcMain.handle('files:pick', async () => {
    const res = await dialog.showOpenDialog(hudWindow, { title: '选择文件', properties: ['openFile', 'multiSelections'] });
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

  // 本地 whisper.cpp 转写（默认），完全离线
  ipcMain.handle('asr:transcribe', async (_event, buffer, mime) => {
    recording.active = false;
    const settings = store.loadSettings();
    const info = detectLocalAsr(app.getPath('userData'));
    return transcribeLocal(Buffer.from(buffer), mime, {
      whisperCli: info.whisperCli,
      ffmpeg: info.ffmpeg,
      modelPath: (settings.localAsr && settings.localAsr.modelPath) || info.defaultModel,
      lang: (settings.localAsr && settings.localAsr.lang) || 'zh',
      userDataDir: app.getPath('userData')
    });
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
      rawText: payload.rawText, files, expert: payload.expert || null,
      targetLabel: target.label, sceneLabels: scenes.map((s) => s.label)
    };
    const dlp = scanDlp([input.rawText].concat(files.map((f) => f.text)).join('\n'));
    let result = await optimizeWithLlm(input, Object.assign({}, settings.ai, { apiKey }));
    let fallbackReason = '';
    if (!result.ok) {
      fallbackReason = result.error || '未配置云端优化模型，使用本地模板';
      const tpl = buildTemplateOptimize(input);
      if (!tpl.ok) return { ok: false, error: tpl.error, dlp };
      result = { ok: true, mode: 'template', instruction_text: tpl.instruction_text, change_tags: tpl.change_tags, assumptions_for_review: tpl.assumptions_for_review };
    }
    return {
      ok: true, mode: result.mode, instruction_text: result.instruction_text,
      change_tags: result.change_tags, assumptions_for_review: result.assumptions_for_review,
      fallbackReason, dlp, optimizedAt: Date.now()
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
      // 预填成功后自动隐藏小窗，回到「按键唤出」的零打扰状态
      setTimeout(() => hideHud(), 600);
    }
    return res;
  });

  ipcMain.handle('drafts:list', () => store.listDrafts());
  ipcMain.handle('drafts:save', (_event, draft) => store.saveDraft(draft));
  ipcMain.handle('drafts:delete', (_event, id) => store.deleteDraft(id));
  ipcMain.handle('window:hide', () => hideHud());
  ipcMain.handle('open:url', (_event, url) => {
    if (typeof url === 'string' && /^https:\/\//.test(url)) shell.openExternal(url);
  });

  ipcMain.on('recording:started', (_event, payload) => {
    if (!recording.active) recording.active = true;
    recording.startedAt = (payload && payload.startedAt) || recording.startedAt || Date.now();
  });
  ipcMain.on('recording:failed', (_event, payload) => {
    recording.active = false;
    sendToHud('recording:error', payload || {});
  });
  ipcMain.on('recording:cancelled', () => { recording.active = false; });
}

// ---------------- 生命周期 ----------------

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showHud());
  app.whenReady().then(() => {
    refreshCatalog();
    if (process.platform === 'darwin' && app.dock) {
      try { app.dock.setIcon(nativeImage.createFromPath(path.join(__dirname, '..', '..', 'assets', 'icon.png'))); } catch (_) { /* ignore */ }
    }
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(permission === 'media' || permission === 'clipboard-read' || permission === 'clipboard-sanitized-write');
    });
    registerIpc();
    createHud();
    createTray();
    registerShortcut(store.loadSettings().shortcut);
    // 首次提示快捷键用法（无感通知，仅一次）
    try {
      if (Notification.isSupported() && !store.loadSettings().tipShown) {
        const s = store.loadSettings();
        new Notification({ title: 'VoiceDesk 已就绪', body: `按 ${s.shortcut} 弹出右上角小窗并开始录音，可直接拖入文件` }).show();
        store.saveSettings({ tipShown: true });
      }
    } catch (_) { /* ignore */ }
  });

  app.on('activate', () => showHud());
  app.on('window-all-closed', () => { /* 托盘常驻 */ });
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch (_) { /* ignore */ } });
}
