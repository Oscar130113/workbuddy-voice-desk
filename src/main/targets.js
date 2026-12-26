'use strict';

/**
 * WorkBuddy 目标适配（仅国内版 + 国际版）。
 *
 * 事实边界（见 docs/architecture.md §5.3）：
 *  - WorkBuddy 公开接口没有「指定专家 ID」参数，也没有免签名的外部消息推送接口；
 *  - 因此本原型只实现「预填」：把优化稿写入剪贴板 → 激活 WorkBuddy → 校验前台窗口 → 模拟 ⌘V 粘贴；
 *  - 绝不模拟回车自动发送，绝不声称「已发送 / 已完成」；专家需用户在 WorkBuddy 内手动选择。
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const TARGETS = [
  {
    id: 'workbuddy_cn',
    label: 'WorkBuddy 国内版',
    shortLabel: '国内版',
    bundleId: 'com.tencent.workbuddy.mac',
    urlScheme: 'workbuddy',
    appPaths: ['/Applications/WorkBuddy.app', path.join(process.env.HOME || '', 'Applications/WorkBuddy.app')]
  },
  {
    id: 'workbuddy_intl',
    label: 'WorkBuddy 国际版',
    shortLabel: '国际版',
    bundleId: 'com.workbuddy.workbuddy-ai',
    urlScheme: 'workbuddy-ai',
    appPaths: ['/Applications/WorkBuddy AI.app', path.join(process.env.HOME || '', 'Applications/WorkBuddy AI.app'), '/Applications/WorkBuddy AI 2.app']
  }
];

function readVersion(appPath) {
  try {
    const plist = path.join(appPath, 'Contents', 'Info.plist');
    const r = spawnSync('/usr/bin/defaults', ['read', plist, 'CFBundleShortVersionString'], { encoding: 'utf8', timeout: 3000 });
    return (r.stdout || '').trim() || '';
  } catch (_) {
    return '';
  }
}

function locateApp(target) {
  for (const p of target.appPaths) {
    if (p && fs.existsSync(p)) return p;
  }
  try {
    const r = spawnSync('/usr/bin/mdfind', [`kMDItemCFBundleIdentifier == '${target.bundleId}'`], { encoding: 'utf8', timeout: 3000 });
    const first = (r.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean)[0];
    if (first && fs.existsSync(first)) return first;
  } catch (_) { /* ignore */ }
  return null;
}

function detectTargets() {
  return TARGETS.map((t) => {
    const appPath = locateApp(t);
    return {
      id: t.id,
      label: t.label,
      shortLabel: t.shortLabel,
      bundleId: t.bundleId,
      urlScheme: t.urlScheme,
      installed: Boolean(appPath),
      appPath: appPath || '',
      version: appPath ? readVersion(appPath) : ''
    };
  });
}

function getTarget(id) {
  return TARGETS.find((t) => t.id === id) || null;
}

function frontmostBundleId() {
  try {
    const front = spawnSync('/usr/bin/lsappinfo', ['front'], { encoding: 'utf8', timeout: 2000 });
    const asn = (front.stdout || '').trim();
    if (!asn) return '';
    const info = spawnSync('/usr/bin/lsappinfo', ['info', '-only', 'bundleid', asn], { encoding: 'utf8', timeout: 2000 });
    const m = /bundleID="([^"]+)"/.exec(info.stdout || '');
    return m ? m[1] : '';
  } catch (_) {
    return '';
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pasteKeystroke() {
  const script = [
    'tell application "System Events"',
    '  keystroke "v" using command down',
    '  return "PASTED"',
    'end tell'
  ].join('\n');
  const r = spawnSync('/usr/bin/osascript', ['-e', script], { encoding: 'utf8', timeout: 6000 });
  if (r.status === 0 && /PASTED/.test(r.stdout || '')) return { ok: true };
  const err = ((r.stderr || '') + ' ' + (r.error && r.error.message ? r.error.message : '')).trim();
  return { ok: false, error: err };
}

/**
 * 预填：复制到剪贴板 → 激活目标 App → 确认前台 → 模拟粘贴。
 * 只做预填，不发送。调用方负责先写剪贴板（Electron clipboard）。
 * @param {object} target detectTargets() 中的一项
 */
async function prefillToWorkBuddy(target) {
  if (!target || !target.installed) {
    return { ok: false, method: 'failed', message: '未检测到该版本 WorkBuddy，优化稿已复制到剪贴板，可手动粘贴。' };
  }
  // 1. 激活目标 App（argv 数组调用，不经过 shell）
  const openRes = spawnSync('/usr/bin/open', ['-b', target.bundleId], { encoding: 'utf8', timeout: 5000 });
  if (openRes.status !== 0) {
    return { ok: false, method: 'clipboard_only', message: '无法启动或聚焦 WorkBuddy，优化稿已复制到剪贴板，请手动粘贴（⌘V）。' };
  }
  // 2. 等待其成为前台应用（最多约 2 秒）
  let front = '';
  for (let i = 0; i < 10; i++) {
    await sleep(200);
    front = frontmostBundleId();
    if (front === target.bundleId) break;
  }
  if (front !== target.bundleId) {
    return { ok: false, method: 'clipboard_only', message: `WorkBuddy（${target.label}）未能切换到前台（当前前台为 ${front || '未知应用'}），为避免误粘贴已中止；优化稿已复制到剪贴板，请手动粘贴（⌘V）。` };
  }
  await sleep(350);
  // 3. 再次确认前台未变，防止焦点漂移
  if (frontmostBundleId() !== target.bundleId) {
    return { ok: false, method: 'clipboard_only', message: 'WorkBuddy 窗口焦点发生变化，已中止自动粘贴；优化稿已复制到剪贴板，请手动粘贴（⌘V）。' };
  }
  // 4. 模拟粘贴（仅 ⌘V，不发送）
  const paste = pasteKeystroke();
  if (paste.ok) {
    return { ok: true, method: 'ax_paste', message: `已预填到 ${target.label} 输入框。请检查内容并手动点击发送；专家请在 WorkBuddy 内手动选择。` };
  }
  const needPerm = /assistive|辅助|not allowed|-1719|Not authorized|-1743/i.test(paste.error || '');
  return {
    ok: false,
    method: 'clipboard_only',
    message: needPerm
      ? '未获得「辅助功能 / 自动化」权限，无法自动粘贴；优化稿已复制到剪贴板，请在 WorkBuddy 输入框中按 ⌘V 粘贴（可在系统设置 → 隐私与安全性中授权后重试）。'
      : '自动粘贴失败；优化稿已复制到剪贴板，请在 WorkBuddy 输入框中按 ⌘V 粘贴。',
    detail: paste.error
  };
}

module.exports = { TARGETS, detectTargets, getTarget, prefillToWorkBuddy, frontmostBundleId };
