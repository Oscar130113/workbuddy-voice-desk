'use strict';

/**
 * 隔离解析子进程：由主进程 fork，仅接收「单个文件路径 + 已判定类型」，
 * 完成解析后通过 IPC 回传纯文本结果，随后立即退出。
 * 主进程设置 15s 墙钟超时并强杀本进程，避免畸形文件拖垮主进程。
 *
 * 原型限制：子进程仍以当前用户权限读取文件；正式版应改为主进程传已打开 fd 的字节流，
 * 并使用 macOS sandbox profile / Windows AppContainer 进一步限制网络与文件系统访问。
 */

const fs = require('fs');
const path = require('path');

const MAX_CHARS = 20000;

function truncate(text, maxChars) {
  const clean = String(text || '').replace(/\r\n/g, '\n').replace(/\u0000/g, '');
  if (clean.length <= maxChars) return { text: clean, truncated: false };
  return { text: clean.slice(0, maxChars), truncated: true };
}

async function parsePdf(buffer) {
  const pdfParse = require('pdf-parse');
  const data = await pdfParse(buffer, { max: 300 });
  return {
    text: data.text || '',
    meta: { pages: data.numpages || null },
    note: data.numpages > 300 ? 'PDF 超过 300 页，仅解析前 300 页' : undefined
  };
}

async function parseDocx(buffer) {
  const mammoth = require('mammoth');
  const result = await mammoth.extractRawText({ buffer });
  return { text: result.value || '', meta: { paragraphs: (result.value || '').split(/\n+/).filter(Boolean).length } };
}

function parseXlsx(buffer) {
  const XLSX = require('xlsx');
  const wb = XLSX.read(buffer, { type: 'buffer', sheetRows: 300, cellDates: true });
  const parts = [];
  const sheets = [];
  for (const name of wb.SheetNames.slice(0, 20)) {
    const sheet = wb.Sheets[name];
    const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false });
    sheets.push({ name, rows: csv ? csv.split('\n').length : 0 });
    parts.push(`### 工作表：${name}\n${csv}`);
  }
  return { text: parts.join('\n\n'), meta: { sheets: sheets.length, sheetList: sheets } };
}

function parseText(buffer) {
  return { text: buffer.toString('utf8'), meta: {} };
}

async function run() {
  const [filePath, kind, maxCharsArg] = process.argv.slice(2);
  const maxChars = Number(maxCharsArg) || MAX_CHARS;
  if (!filePath || !kind) throw new Error('缺少参数');
  const stat = fs.statSync(filePath);
  if (stat.size > 50 * 1024 * 1024) throw new Error('文件超过 50MB 上限');
  const buffer = fs.readFileSync(filePath);

  let parsed;
  switch (kind) {
    case 'pdf': parsed = await parsePdf(buffer); break;
    case 'docx': parsed = await parseDocx(buffer); break;
    case 'xlsx': parsed = parseXlsx(buffer); break;
    case 'text': parsed = parseText(buffer); break;
    default: throw new Error('不支持解析的类型：' + kind);
  }
  const { text, truncated } = truncate(parsed.text, maxChars);
  const result = {
    ok: true,
    kind,
    text,
    meta: Object.assign({ chars: text.length, truncated: truncated || undefined }, parsed.meta || {}),
    note: parsed.note || (truncated ? `内容较长，仅保留前 ${maxChars} 个字符用于上下文` : undefined)
  };
  process.send(result);
}

run().catch((err) => {
  try {
    process.send({ ok: false, error: err && err.message ? err.message : String(err) });
  } catch (_) {
    /* ignore */
  }
  process.exitCode = 0;
}).finally(() => {
  // 给 IPC 一点时间 flush
  setTimeout(() => process.exit(0), 30);
});
