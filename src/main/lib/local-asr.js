'use strict';

/**
 * 本地语音转写引擎：调用本机 whisper.cpp（whisper-cli，Metal 加速）+ ffmpeg。
 * 完全离线，不依赖云端 API Key；音频临时文件用完即删。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFile } = require('child_process');

const DEFAULT_TIMEOUT_MS = 90000;
const MODEL_SEARCH_DIRS = [
  // 本程序下载的模型优先
  (userDataDir) => path.join(userDataDir, 'models'),
  () => path.join(os.homedir(), '.cache', 'whisper'),
  () => '/opt/homebrew/opt/whisper.cpp/share/whisper.cpp',
  () => path.join(os.homedir(), 'whisper.cpp', 'models'),
  () => path.join(os.homedir(), 'Models'),
  () => path.join(os.homedir(), 'ai_models')
];

function which(bin) {
  try {
    const r = spawnSync('/usr/bin/which', [bin], { encoding: 'utf8', timeout: 2000 });
    const p = (r.stdout || '').trim().split('\n')[0];
    return p || '';
  } catch (_) {
    return '';
  }
}

function isUsableModel(filePath) {
  const name = path.basename(filePath).toLowerCase();
  if (name.includes('for-tests') || name.includes('test-')) return false;
  if (!name.startsWith('ggml-') || !name.endsWith('.bin')) return false;
  try {
    return fs.statSync(filePath).size > 10 * 1024 * 1024; // 排除测试/占位模型
  } catch (_) {
    return false;
  }
}

function scanModels(userDataDir, extraDirs) {
  const dirs = MODEL_SEARCH_DIRS.map((fn) => fn(userDataDir || '')).concat(extraDirs || []);
  const found = new Map();
  for (const dir of dirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    let entries = [];
    try { entries = fs.readdirSync(dir); } catch (_) { continue; }
    for (const name of entries) {
      const full = path.join(dir, name);
      if (!isUsableModel(full)) continue;
      let size = 0;
      try { size = fs.statSync(full).size; } catch (_) { /* ignore */ }
      if (!found.has(name)) found.set(name, { name, path: full, size, dir });
    }
  }
  return Array.from(found.values()).sort((a, b) => {
    const rank = (n) => {
      if (n.includes('small')) return 1;
      if (n.includes('base')) return 2;
      if (n.includes('medium')) return 3;
      if (n.includes('tiny')) return 4;
      if (n.includes('large')) return 5;
      return 6;
    };
    return rank(a.name) - rank(b.name);
  });
}

function detectLocalAsr(userDataDir) {
  const whisperCli = which('whisper-cli') || '/opt/homebrew/bin/whisper-cli';
  const ffmpeg = which('ffmpeg') || '/opt/homebrew/bin/ffmpeg';
  const models = scanModels(userDataDir);
  return {
    available: Boolean(whisperCli && fs.existsSync(whisperCli) && ffmpeg && fs.existsSync(ffmpeg)),
    whisperCli: fs.existsSync(whisperCli) ? whisperCli : '',
    ffmpeg: fs.existsSync(ffmpeg) ? ffmpeg : '',
    models,
    defaultModel: models[0] ? models[0].path : ''
  };
}

function run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const killed = err.killed || (err.code && String(err.code).includes('ETIMEDOUT'));
        resolve({
          ok: false,
          code: killed ? 'TIMEOUT' : 'EXEC_ERROR',
          error: killed ? '本地转写超时' : `${cmd} 执行失败：${(err.message || '') + ' ' + String(stderr || '').slice(-300)}`.trim()
        });
      } else {
        resolve({ ok: true, stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    });
  });
}

/**
 * 转写录音数据。
 * @param {Buffer|Uint8Array} audioBuffer 录音字节（webm / m4a / mp4 / wav）
 * @param {string} mime 录音 MIME
 * @param {object} cfg { modelPath, lang, whisperCli, ffmpeg, timeoutMs }
 */
async function transcribeLocal(audioBuffer, mime, cfg) {
  const info = detectLocalAsr(cfg && cfg.userDataDir);
  const whisperCli = (cfg && cfg.whisperCli) || info.whisperCli;
  const ffmpeg = (cfg && cfg.ffmpeg) || info.ffmpeg;
  const modelPath = (cfg && cfg.modelPath) || info.defaultModel;
  const lang = (cfg && cfg.lang) || 'zh';

  if (!whisperCli || !fs.existsSync(whisperCli)) {
    return { ok: false, code: 'NO_ENGINE', error: '未找到本机 whisper-cli（whisper.cpp）。请安装 whisper.cpp 或在设置中指定路径。' };
  }
  if (!ffmpeg || !fs.existsSync(ffmpeg)) {
    return { ok: false, code: 'NO_FFMPEG', error: '未找到 ffmpeg，无法转换录音格式。' };
  }
  if (!modelPath || !fs.existsSync(modelPath)) {
    return { ok: false, code: 'NO_MODEL', error: '未找到可用的 whisper 模型（ggml-*.bin）。请在设置中下载或选择模型文件。' };
  }
  const buf = Buffer.from(audioBuffer);
  if (buf.length < 500) {
    return { ok: false, code: 'EMPTY', error: '录音数据过短' };
  }

  const ext = /mp4|m4a/i.test(mime || '') ? 'm4a' : /wav/i.test(mime || '') ? 'wav' : 'webm';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voicedesk-asr-'));
  // 输入文件与输出 WAV 必须不同名（否则输入本身是 wav 时 ffmpeg 拒绝同路径覆盖）
  const inPath = path.join(tmpDir, `speech_src.${ext}`);
  const wavPath = path.join(tmpDir, 'speech.wav');
  const txtBase = path.join(tmpDir, 'result');
  const timeoutMs = (cfg && cfg.timeoutMs) || DEFAULT_TIMEOUT_MS;

  try {
    fs.writeFileSync(inPath, buf, { mode: 0o600 });
    // 统一转为 16kHz 单声道 PCM WAV，whisper.cpp 原生支持
    const conv = await run(ffmpeg, ['-y', '-loglevel', 'error', '-i', inPath, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wavPath], 20000);
    if (!conv.ok) return { ok: false, code: 'FFMPEG', error: '音频转换失败：' + conv.error };

    // -nt 不输出时间戳，-np 不输出进度：纯文本直接落在 stdout，日志在 stderr
    const args = ['-m', modelPath, '-f', wavPath, '-l', lang, '-nt', '-np'];
    if (cfg && cfg.noMetal) args.push('--no-metal');
    const res = await run(whisperCli, args, timeoutMs);
    if (!res.ok) return res;

    let text = res.stdout;
    const txtPath = txtBase + '.txt';
    if (!text.trim() && fs.existsSync(txtPath)) {
      text = fs.readFileSync(txtPath, 'utf8');
    }
    // 兜底：过滤掉可能混入 stdout 的引擎日志行
    text = String(text || '').split('\n')
      .filter((l) => l.trim() && !/^(ggml|whisper_|load_backend|main:|read_audio|system_info)/.test(l))
      .join('\n')
      .replace(/\[BLANK_AUDIO\]/g, '').trim();
    if (!text) return { ok: false, code: 'EMPTY', error: '未识别到语音内容' };
    return { ok: true, text, engine: 'local-whisper.cpp', model: path.basename(modelPath) };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
}

module.exports = { detectLocalAsr, transcribeLocal, scanModels, isUsableModel, MODEL_SEARCH_DIRS };
