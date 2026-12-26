'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel) {
  return (callback) => {
    const listener = (_event, payload) => { try { callback(payload); } catch (_) { /* ignore */ } };
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  };
}

contextBridge.exposeInMainWorld('voicedesk', {
  platform: process.platform,
  getPathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch (_) { return ''; }
  },

  // 设置与目录
  settingsGet: () => ipcRenderer.invoke('settings:get'),
  settingsSet: (payload) => ipcRenderer.invoke('settings:set', payload),
  catalogRefresh: () => ipcRenderer.invoke('catalog:refresh'),
  expertsCatalog: () => ipcRenderer.invoke('experts:catalog'),
  expertsMatch: (payload) => ipcRenderer.invoke('experts:match', payload),

  // 文件
  filesPick: () => ipcRenderer.invoke('files:pick'),
  filesIngest: (paths) => ipcRenderer.invoke('files:ingest', paths),

  // 语音与优化
  transcribe: (buffer, mime) => ipcRenderer.invoke('asr:transcribe', buffer, mime),
  optimize: (payload) => ipcRenderer.invoke('prompt:optimize', payload),

  // 投递
  dispatchPrefill: (payload) => ipcRenderer.invoke('dispatch:prefill', payload),
  redact: (text) => ipcRenderer.invoke('text:redact', text),

  // 草稿
  draftsList: () => ipcRenderer.invoke('drafts:list'),
  draftsSave: (draft) => ipcRenderer.invoke('drafts:save', draft),
  draftsDelete: (id) => ipcRenderer.invoke('drafts:delete', id),

  // 窗口与本地 ASR 探测
  hudExpand: (expanded) => ipcRenderer.invoke('hud:expand', { expanded }),
  hudVisible: () => ipcRenderer.invoke('hud:visible'),
  shortcutDiagnose: () => ipcRenderer.invoke('shortcut:diagnose'),
  asrDetect: () => ipcRenderer.invoke('asr:detect'),
  windowHide: () => ipcRenderer.invoke('window:hide'),
  openUrl: (url) => ipcRenderer.invoke('open:url', url),

  // 主进程 → 渲染进程事件
  onRecordingStart: subscribe('recording:start-request'),
  onRecordingStop: subscribe('recording:stop-request'),
  onRecordingError: subscribe('recording:error'),
  onHudExpanded: subscribe('hud:expanded'),
  onSettingsOpen: subscribe('settings:open-request'),

  // 渲染进程 → 主进程事件
  notifyRecordingStarted: (payload) => ipcRenderer.send('recording:started', payload),
  notifyRecordingFailed: (payload) => ipcRenderer.send('recording:failed', payload),
  notifyRecordingCancelled: () => ipcRenderer.send('recording:cancelled')
});
