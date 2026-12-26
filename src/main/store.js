'use strict';

/**
 * 本地持久化：设置（settings.json）、凭据（safeStorage 加密的 secrets.json）、草稿历史（drafts.json）。
 * 所有文件写入用户私有 userData 目录，权限 0600。
 */

const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

const DEFAULT_SETTINGS = {
  shortcut: 'Control+Alt+Space',
  targetId: 'workbuddy_cn',
  localAsr: {
    modelPath: '',
    lang: 'zh'
  },
  ai: {
    baseUrl: '',
    chatModel: '',
    asrModel: '',
    asrLanguage: 'zh',
    timeoutMs: 5000
  },
  maxRecordingSec: 300
};

let memorySecret = ''; // safeStorage 不可用时的兜底（仅本次会话有效）

function baseDir() {
  return app.getPath('userData');
}

function filePath(name) {
  return path.join(baseDir(), name);
}

function readJson(name, fallback) {
  try {
    const raw = fs.readFileSync(filePath(name), 'utf8');
    return JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

function writeJson(name, data) {
  const dir = baseDir();
  fs.mkdirSync(dir, { recursive: true });
  const tmp = filePath(name + '.tmp');
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, filePath(name));
}

function loadSettings() {
  const saved = readJson('settings.json', {});
  const ai = Object.assign({}, DEFAULT_SETTINGS.ai, (saved && saved.ai) || {});
  const localAsr = Object.assign({}, DEFAULT_SETTINGS.localAsr, (saved && saved.localAsr) || {});
  // 旧默认 Alt+Space 在 macOS 中文输入法下会被吞掉，仅首次自动迁移一次
  let shortcut = saved.shortcut || DEFAULT_SETTINGS.shortcut;
  if (saved.shortcut === 'Alt+Space' && !saved.shortcutMigrated) {
    shortcut = DEFAULT_SETTINGS.shortcut;
    try { writeJson('settings.json', Object.assign({}, saved, { shortcut, shortcutMigrated: true })); } catch (_) { /* ignore */ }
  }
  return {
    shortcut,
    shortcutMigrated: Boolean(saved.shortcutMigrated || (saved.shortcut === 'Alt+Space')),
    targetId: saved.targetId || DEFAULT_SETTINGS.targetId,
    localAsr,
    ai,
    maxRecordingSec: saved.maxRecordingSec || DEFAULT_SETTINGS.maxRecordingSec
  };
}

function saveSettings(patch) {
  const cur = loadSettings();
  const next = Object.assign({}, cur, patch, {
    shortcutMigrated: true,
    localAsr: Object.assign({}, cur.localAsr, (patch && patch.localAsr) || {}),
    ai: Object.assign({}, cur.ai, (patch && patch.ai) || {})
  });
  // 防误传：apiKey 不写进 settings.json
  if (next.ai && Object.prototype.hasOwnProperty.call(next.ai, 'apiKey')) delete next.ai.apiKey;
  writeJson('settings.json', next);
  return next;
}

function encryptionAvailable() {
  try { return safeStorage.isEncryptionAvailable(); } catch (_) { return false; }
}

function saveApiKey(key) {
  const trimmed = String(key || '').trim();
  if (!trimmed) return { ok: true, hasApiKey: false };
  if (!encryptionAvailable()) {
    memorySecret = trimmed;
    return { ok: true, hasApiKey: true, persisted: false, warning: '系统钥匙串加密不可用，API Key 仅保存在本次运行内存中，重启后需重新填写' };
  }
  const enc = safeStorage.encryptString(trimmed).toString('base64');
  writeJson('secrets.json', { apiKeyEnc: enc });
  memorySecret = '';
  return { ok: true, hasApiKey: true, persisted: true };
}

function getApiKey() {
  const sec = readJson('secrets.json', null);
  if (sec && sec.apiKeyEnc && encryptionAvailable()) {
    try {
      return safeStorage.decryptString(Buffer.from(sec.apiKeyEnc, 'base64'));
    } catch (_) { /* 解密失败回退内存 */ }
  }
  return memorySecret || '';
}

function clearApiKey() {
  memorySecret = '';
  try { fs.unlinkSync(filePath('secrets.json')); } catch (_) { /* ignore */ }
}

function hasApiKey() {
  return Boolean(getApiKey());
}

// ---------- 草稿历史 ----------
const MAX_DRAFTS = 30;

function listDrafts() {
  const list = readJson('drafts.json', []);
  return Array.isArray(list) ? list : [];
}

function saveDraft(draft) {
  const list = listDrafts();
  const idx = list.findIndex((d) => d.id === draft.id);
  if (idx >= 0) list[idx] = draft; else list.unshift(draft);
  const trimmed = list.slice(0, MAX_DRAFTS);
  writeJson('drafts.json', trimmed);
  return trimmed;
}

function deleteDraft(id) {
  const list = listDrafts().filter((d) => d.id !== id);
  writeJson('drafts.json', list);
  return list;
}

module.exports = {
  loadSettings, saveSettings, saveApiKey, getApiKey, clearApiKey, hasApiKey, encryptionAvailable,
  listDrafts, saveDraft, deleteDraft, DEFAULT_SETTINGS
};
