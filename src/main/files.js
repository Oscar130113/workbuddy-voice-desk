'use strict';

/**
 * 主进程侧的文件接入：魔数嗅探 → 大小/符号链接校验 → fork 隔离子进程解析（15s 超时强杀）。
 */

const fs = require('fs');
const path = require('path');
const { fork } = require('child_process');
const { classify } = require('./lib/sniff');
const { scanDlp } = require('./lib/dlp');

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const PARSE_TIMEOUT_MS = 15000;
const WORKER = path.join(__dirname, 'parse-worker.js');

function parseInWorker(filePath, kind) {
  return new Promise((resolve) => {
    let settled = false;
    const child = fork(WORKER, [filePath, kind, '20000'], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: { PATH: process.env.PATH || '/usr/bin:/bin', ELECTRON_RUN_AS_NODE: '1' },
      execArgv: []
    });
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill('SIGKILL'); } catch (_) { /* ignore */ }
      resolve(result);
    };
    const timer = setTimeout(() => {
      finish({ ok: false, error: '解析超时（15 秒），已终止解析子进程' });
    }, PARSE_TIMEOUT_MS);
    child.on('message', (msg) => finish(msg));
    child.on('error', (err) => finish({ ok: false, error: '解析子进程启动失败：' + err.message }));
    child.on('exit', (code) => {
      if (!settled) finish({ ok: false, error: `解析子进程异常退出（code=${code}）` });
    });
  });
}

function baseRecord(filePath) {
  const name = path.basename(filePath);
  const ext = path.extname(name).replace('.', '').toLowerCase();
  return {
    id: 'f_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8),
    name,
    path: filePath,
    ext,
    size: 0,
    status: 'pending',
    kind: 'unknown',
    text: '',
    excerpt: '',
    dlp: [],
    note: '',
    reason: '',
    addedAt: Date.now()
  };
}

/**
 * 接入单个文件。
 * @param {string} filePath 绝对路径
 * @returns {Promise<object>} 文件卡片记录（status: parsed | metadata_only | rejected）
 */
async function ingestFile(filePath) {
  const rec = baseRecord(filePath);
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch (err) {
    return Object.assign(rec, { status: 'rejected', reason: '无法读取文件：' + err.message });
  }
  if (stat.isSymbolicLink()) {
    return Object.assign(rec, { status: 'rejected', reason: '出于安全考虑，默认拒绝符号链接，请拖入目标文件本身' });
  }
  if (!stat.isFile()) {
    return Object.assign(rec, { status: 'rejected', reason: '仅支持拖入单个文件，不支持目录' });
  }
  rec.size = stat.size;
  if (stat.size === 0) {
    return Object.assign(rec, { status: 'rejected', reason: '文件为空' });
  }
  if (stat.size > MAX_FILE_BYTES) {
    return Object.assign(rec, { status: 'rejected', reason: '文件超过 50MB 上限，请拆分后重试' });
  }

  let head;
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    head = Buffer.alloc(Math.min(8192, stat.size));
    fs.readSync(fd, head, 0, head.length, 0);
  } catch (err) {
    return Object.assign(rec, { status: 'rejected', reason: '无法读取文件：' + err.message });
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) { /* ignore */ } }
  }

  const verdict = classify(filePath, head);
  rec.kind = verdict.kind;
  if (verdict.decision === 'reject') {
    return Object.assign(rec, { status: 'rejected', reason: verdict.reason || '不支持的文件类型' });
  }
  if (verdict.decision === 'metadata_only') {
    return Object.assign(rec, { status: 'metadata_only', note: verdict.note || '仅作为附件引用，未解析正文' });
  }

  const parsed = await parseInWorker(filePath, verdict.kind);
  if (!parsed || !parsed.ok) {
    return Object.assign(rec, { status: 'rejected', reason: '解析失败：' + ((parsed && parsed.error) || '未知错误') });
  }
  const text = String(parsed.text || '').trim();
  rec.status = 'parsed';
  rec.text = text;
  rec.excerpt = text.slice(0, 600);
  rec.meta = parsed.meta || {};
  rec.note = parsed.note || '';
  rec.dlp = scanDlp(text);
  return rec;
}

module.exports = { ingestFile, MAX_FILE_BYTES, PARSE_TIMEOUT_MS };
