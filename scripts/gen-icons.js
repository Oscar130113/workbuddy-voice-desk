'use strict';

/**
 * 生成应用图标与菜单栏托盘图标（纯 Node，无外部依赖）。
 * 用法：node scripts/gen-icons.js
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function crc32(buf) {
  let c;
  const table = crc32.table || (crc32.table = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })());
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

// ---------- SDF 工具（坐标归一化到 0..1 正方形） ----------
function sdRoundRect(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  const ax = Math.max(qx, 0), ay = Math.max(qy, 0);
  return Math.sqrt(ax * ax + ay * ay) + Math.min(Math.max(qx, qy), 0) - r;
}
function sdCircle(px, py, cx, cy, r) {
  return Math.hypot(px - cx, py - cy) - r;
}
function sdSegment(px, py, ax, ay, bx, by, r) {
  const pax = px - ax, pay = py - ay, bax = bx - ax, bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h) - r;
}

/** 麦克风图形：返回 0..1 的 alpha（1=实心） */
function micMask(x, y) {
  // 话筒头（竖向胶囊）
  const head = sdRoundRect(x, y, 0.5, 0.40, 0.115, 0.215, 0.115);
  // 拾音环（下半圆环）
  const ringOuter = sdCircle(x, y, 0.5, 0.44, 0.255);
  const ringInner = sdCircle(x, y, 0.5, 0.44, 0.205);
  const ring = Math.max(ringOuter, -ringInner) ;
  const inArc = y > 0.44 ? 0 : 1; // 只保留 y >= 0.44 的下半部分
  const ringMask = inArc === 0 ? ring : 1;
  // 支架竖线 + 底座
  const stem = sdSegment(x, y, 0.5, 0.695, 0.5, 0.775, 0.032);
  const base = sdRoundRect(x, y, 0.5, 0.80, 0.16, 0.032, 0.032);
  const d = Math.min(head, Math.max(ringMask, 0), stem, base);
  // 将 SDF 转为抗锯齿 alpha（约 1.2px 过渡，在调用处用像素尺寸换算）
  return d;
}

function renderIcon(size, opts) {
  const { background, fg, scale = 1.0, pad = 0.0, rounded = true, shadow = false } = opts;
  const buf = Buffer.alloc(size * size * 4);
  const ss = 3; // 3x3 超采样
  const aa = 1.5 / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const px = (x + (sx + 0.5) / ss) / size;
          const py = (y + (sy + 0.5) / ss) / size;
          let bgA = 1;
          if (background) {
            if (rounded) {
              const d = sdRoundRect(px, py, 0.5, 0.5, 0.5 - pad, 0.5 - pad, 0.22);
              bgA = Math.max(0, Math.min(1, 0.5 - d / aa));
            }
            // 渐变背景
            const t = Math.max(0, Math.min(1, (px * 0.55 + py * 0.75)));
            const c0 = background[0], c1 = background[1];
            r += (c0[0] + (c1[0] - c0[0]) * t) * bgA;
            g += (c0[1] + (c1[1] - c0[1]) * t) * bgA;
            b += (c0[2] + (c1[2] - c0[2]) * t) * bgA;
            a += bgA;
          }
          // 前景麦克风
          const mx = 0.5 + (px - 0.5) / scale;
          const my = 0.5 + (py - 0.5) / scale;
          const d = micMask(mx, my);
          const mA = Math.max(0, Math.min(1, 0.5 - d / aa));
          if (mA > 0) {
            r += fg[0] * mA; g += fg[1] * mA; b += fg[2] * mA; a += mA;
          }
        }
      }
      const n = ss * ss;
      const i = (y * size + x) * 4;
      const alpha = Math.min(1, a / n);
      if (alpha > 0) {
        buf[i] = Math.round(Math.min(255, r / Math.max(a, 0.0001)));
        buf[i + 1] = Math.round(Math.min(255, g / Math.max(a, 0.0001)));
        buf[i + 2] = Math.round(Math.min(255, b / Math.max(a, 0.0001)));
        buf[i + 3] = Math.round(alpha * 255);
      }
    }
  }
  return encodePng(size, size, buf);
}

const outDir = path.join(__dirname, '..', 'assets');
fs.mkdirSync(outDir, { recursive: true });

// 应用图标：靛蓝渐变圆角方块 + 白色麦克风
const icon = renderIcon(512, {
  background: [[0x4f, 0x46, 0xe5], [0x7c, 0x3a, 0xed]],
  fg: [255, 255, 255],
  scale: 1.05,
  pad: 0.045,
  rounded: true
});
fs.writeFileSync(path.join(outDir, 'icon.png'), icon);

// 托盘模板图标：黑色麦克风 + 透明背景（macOS Template Image）
for (const [name, size] of [['trayTemplate.png', 18], ['trayTemplate@2x.png', 36]]) {
  const tray = renderIcon(size, {
    background: null,
    fg: [0, 0, 0],
    scale: 0.92,
    pad: 0.06,
    rounded: false
  });
  fs.writeFileSync(path.join(outDir, name), tray);
}

console.log('icons generated:', fs.readdirSync(outDir).join(', '));
