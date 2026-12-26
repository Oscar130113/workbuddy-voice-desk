'use strict';

/**
 * 基于 magic bytes 的文件类型识别。
 * 绝不信任扩展名：扩展名只用于区分同为 ZIP 容器的 docx / xlsx / pptx 与普通压缩包。
 */

const EXECUTABLE_KINDS = new Set(['macho', 'elf', 'pe', 'machofat']);
const IMAGE_KINDS = new Set(['png', 'jpeg', 'gif', 'webp']);
const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'yaml', 'yml', 'xml', 'html', 'htm',
  'log', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'rb', 'go', 'rs', 'java', 'kt',
  'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'swift', 'sh', 'zsh', 'bash', 'sql', 'toml', 'ini',
  'cfg', 'conf', 'env', 'srt', 'tex'
]);

function extOf(filePath) {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(filePath || ''));
  return m ? m[1].toLowerCase() : '';
}

function startsWith(buf, bytes, offset = 0) {
  if (!buf || buf.length < offset + bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) {
    if (buf[offset + i] !== bytes[i]) return false;
  }
  return true;
}

function ascii(buf, start, len) {
  return buf.slice(start, start + len).toString('latin1');
}

/** 仅依据字节内容判断真实类型 */
function sniffKind(buf) {
  if (!buf || buf.length === 0) return 'empty';

  if (startsWith(buf, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf'; // %PDF-
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (ascii(buf, 0, 6) === 'GIF87a' || ascii(buf, 0, 6) === 'GIF89a') return 'gif';
  if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 4) === 'WEBP') return 'webp';

  // ZIP 容器（docx / xlsx / pptx / jar / 普通 zip）
  if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04]) || startsWith(buf, [0x50, 0x4b, 0x05, 0x06]) || startsWith(buf, [0x50, 0x4b, 0x07, 0x08])) {
    return 'zip';
  }

  // OLE 复合文档（doc / xls / ppt / wps 旧格式）
  if (startsWith(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return 'ole';

  // 可执行文件
  if (startsWith(buf, [0xfe, 0xed, 0xfa, 0xce]) || startsWith(buf, [0xfe, 0xed, 0xfa, 0xcf]) || startsWith(buf, [0xce, 0xfa, 0xed, 0xfe]) || startsWith(buf, [0xcf, 0xfa, 0xed, 0xfe])) return 'macho';
  if (startsWith(buf, [0xca, 0xfe, 0xba, 0xbe])) return 'machofat';
  if (startsWith(buf, [0x7f, 0x45, 0x4c, 0x46])) return 'elf';
  if (startsWith(buf, [0x4d, 0x5a])) return 'pe';

  if (ascii(buf, 0, 5) === '{\\rtf') return 'rtf';

  // 无 NUL 字节且可解码为 UTF-8，视为文本
  const sampleLen = Math.min(buf.length, 8192);
  let hasNul = false;
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) { hasNul = true; break; }
  }
  if (!hasNul) {
    try {
      const decoder = new TextDecoder('utf-8', { fatal: true });
      decoder.decode(buf.slice(0, sampleLen));
      return 'text';
    } catch (_) {
      return 'binary';
    }
  }
  return 'binary';
}

/**
 * 结合扩展名与字节内容，给出解析决策。
 * @returns {{kind:string, ext:string, decision:'parse'|'reject'|'metadata_only', reason?:string, note?:string}}
 */
function classify(filePath, headBuffer) {
  const ext = extOf(filePath);
  const kind = sniffKind(headBuffer);

  if (kind === 'empty') {
    return { kind, ext, decision: 'reject', reason: '文件为空' };
  }
  if (EXECUTABLE_KINDS.has(kind)) {
    return { kind, ext, decision: 'reject', reason: '文件真实类型为可执行程序，出于安全已拒绝读取' };
  }
  if (kind === 'ole') {
    return { kind, ext, decision: 'reject', reason: '旧版 Office/WPS 复合文档暂不支持解析（原型范围限制），可另存为 docx/xlsx 后重试' };
  }
  if (kind === 'zip') {
    if (ext === 'docx') return { kind: 'docx', ext, decision: 'parse' };
    if (ext === 'xlsx') return { kind: 'xlsx', ext, decision: 'parse' };
    if (ext === 'pptx') return { kind: 'pptx', ext, decision: 'reject', reason: 'PPTX 暂不支持解析（原型范围限制）' };
    return { kind, ext, decision: 'reject', reason: '压缩包暂不支持解析（原型范围限制），请解压后拖入单个文件' };
  }
  if (kind === 'pdf') {
    return { kind: 'pdf', ext, decision: 'parse' };
  }
  if (IMAGE_KINDS.has(kind)) {
    return { kind: 'image', ext, decision: 'metadata_only', note: '图片文件：原型暂不做 OCR，仅作为附件引用' };
  }
  if (kind === 'text') {
    if (ext === 'rtf') {
      return { kind: 'rtf', ext, decision: 'reject', reason: 'RTF 暂不支持解析（原型范围限制）' };
    }
    return { kind: 'text', ext, decision: 'parse' };
  }
  if (kind === 'rtf') {
    return { kind: 'rtf', ext, decision: 'reject', reason: 'RTF 暂不支持解析（原型范围限制）' };
  }
  // 未识别为文本的二进制：若扩展名是文本类则拒绝并说明
  if (TEXT_EXTENSIONS.has(ext)) {
    return { kind: 'binary', ext, decision: 'reject', reason: '文件内容不是有效的 UTF-8 文本，无法解析' };
  }
  return { kind: 'binary', ext, decision: 'reject', reason: '不支持的文件类型（未识别的二进制格式）' };
}

module.exports = { sniffKind, classify, extOf, TEXT_EXTENSIONS };
