'use strict';

/**
 * 界面冒烟测试（开发用）：用 Playwright 驱动 Electron，验证主流程 UI 不依赖云端 Key 也能工作。
 * 用法：node scripts/smoke.js
 */

const path = require('path');
const fs = require('fs');
const { _electron: electron } = require('playwright-core');

const ROOT = path.join(__dirname, '..');
const SHOT_DIR = path.join(ROOT, 'docs', 'screenshots');

function assert(cond, msg) {
  if (!cond) throw new Error('断言失败：' + msg);
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  // 某些宿主环境（如 IDE 终端）会设置 ELECTRON_RUN_AS_NODE=1，必须去掉才能以 GUI 方式启动 Electron
  const cleanEnv = Object.assign({}, process.env);
  delete cleanEnv.ELECTRON_RUN_AS_NODE;
  // 沙箱受限的自动化环境无法初始化 Chromium 沙箱，测试时加 --no-sandbox；用户正常安装运行不需要该参数
  // 设置 VOICEDESK_EXE 可对打包后的 .app 可执行文件做同样的冒烟测试
  const exe = process.env.VOICEDESK_EXE;
  const app = exe
    ? await electron.launch({ executablePath: exe, args: ['--no-sandbox'], env: cleanEnv })
    : await electron.launch({ args: ['--no-sandbox', ROOT], cwd: ROOT, env: cleanEnv });
  const errors = [];
  const attach = (page) => {
    page.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push('console: ' + msg.text()); });
  };
  app.on('window', attach);

  // 主窗口与悬浮胶囊窗口谁先加载完不确定，按 URL 定位主窗口
  let win = null;
  for (let i = 0; i < 60 && !win; i++) {
    win = app.windows().find((w) => w.url().includes('index.html'));
    if (!win) await new Promise((r) => setTimeout(r, 200));
  }
  assert(win, '应找到主窗口');
  await win.waitForLoadState('domcontentloaded');
  await win.waitForTimeout(1200);

  const title = await win.title();
  console.log('window title:', title);
  assert(/VoiceDesk/.test(title), '标题应为 VoiceDesk');

  const windows = app.windows();
  console.log('windows:', windows.length);
  assert(windows.length >= 2, '应存在主窗口与胶囊窗口');

  // 1) 目标选择器应列出国内版与国际版
  const options = await win.$$eval('#targetSelect option', (els) => els.map((e) => e.textContent));
  console.log('targets:', options);
  assert(options.length === 2, '目标下拉应有 2 项');
  assert(options.some((o) => o.includes('国内版')), '应包含国内版');
  assert(options.some((o) => o.includes('国际版')), '应包含国际版');

  // 2) 输入底稿 → 自动走模板优化（无 API Key）
  const draft = '帮我做一次上线前检查：代码审查、安全审计和 QA 测试，输出一份检查清单';
  await win.fill('#transcriptInput', draft);
  await win.click('#btnReoptimize');
  await win.waitForFunction(() => {
    const badge = document.getElementById('optimizeBadge');
    return badge && /模板优化|AI 优化/.test(badge.textContent);
  }, null, { timeout: 8000 });
  const badge = await win.textContent('#optimizeBadge');
  console.log('optimize badge:', badge);
  assert(/模板优化/.test(badge), '未配置 Key 时应走模板兜底');

  const optimized = await win.inputValue('#optimizedInput');
  assert(optimized.includes('【任务】'), '优化稿应包含结构化任务段');
  assert(optimized.includes('上线前检查'), '优化稿应保留原始意图');

  // 3) 专家匹配（本机应匹配到软件工坊等工程类专家；否则给候选可手动点选）
  const expertHtml = await win.innerHTML('#expertArea');
  console.log('expert area length:', expertHtml.length);
  assert(/expert-card|cand-btn|expert-empty/.test(expertHtml), '专家区域应渲染');
  if (!/expert-card/.test(expertHtml)) {
    const cand = await win.$('.cand-btn');
    if (cand) { await cand.click(); await win.waitForTimeout(1200); }
  }
  const afterExpert = await win.innerHTML('#expertArea');
  console.log('expert bound:', /expert-card/.test(afterExpert));
  assert(/expert-card/.test(afterExpert), '应能绑定或手动选择到专家');

  // 3.5) 隔离解析子进程（打包后 asar 内 fork 也必须可用）与脱敏 IPC
  const os = require('os');
  const tmpFile = path.join(os.tmpdir(), 'voicedesk-smoke-note.txt');
  fs.writeFileSync(tmpFile, '渠道,收入\nA,100\nB,200', 'utf8');
  const ingest = await win.evaluate((p) => window.voicedesk.filesIngest([p]), tmpFile);
  console.log('ingest status:', ingest && ingest[0] && ingest[0].status);
  assert(ingest && ingest[0] && ingest[0].status === 'parsed', '文件应能通过隔离解析子进程解析');
  assert(/渠道,收入/.test(ingest[0].text), '解析文本应包含文件内容');
  const redacted = await win.evaluate(() => window.voicedesk.redact('手机 13812345678'));
  assert(/已脱敏/.test(redacted), '脱敏 IPC 应生效');

  // 4) 发送按钮应可用，且文案明确“需手动发送”
  await win.waitForTimeout(600);
  const dispatchLabel = await win.textContent('#btnDispatch');
  console.log('dispatch label:', dispatchLabel);
  assert(/预填到 WorkBuddy/.test(dispatchLabel) && /手动发送/.test(dispatchLabel), '主按钮必须标明仅预填、需手动发送');
  assert(!(await win.isDisabled('#btnDispatch')), '发送按钮应可用');

  // 5) 点击发送 → 弹出确认框（不真正确认，避免改动用户的 WorkBuddy）
  await win.click('#btnDispatch');
  await win.waitForSelector('#confirmModal:not([hidden])', { timeout: 4000 });
  const confirmTitle = await win.textContent('#confirmTitle');
  const confirmBody = await win.textContent('#confirmBody');
  console.log('confirm title:', confirmTitle);
  assert(/确认预填到/.test(confirmTitle), '应弹出确认框');
  assert(/不会自动发送/.test(confirmBody), '确认框必须说明不会自动发送');
  await win.screenshot({ path: path.join(SHOT_DIR, 'confirm.png') });
  await win.click('#cfCancel');
  await win.waitForFunction(() => document.getElementById('confirmModal').hidden, null, { timeout: 3000 });

  // 6) 手动修改优化稿 → 标记为已人工编辑
  await win.click('#optimizedInput');
  await win.type('#optimizedInput', '\n（人工补充：请附上风险等级）');
  await win.waitForTimeout(300);
  const optState = await win.textContent('#optState');
  console.log('opt state:', optState);
  assert(/已人工编辑/.test(optState), '手改后应标记已人工编辑');

  // 7) 草稿自动保存
  await win.waitForTimeout(1100);
  const draftCount = await win.textContent('#draftCount');
  console.log('draft count:', draftCount);
  assert(/条/.test(draftCount), '草稿应已保存');

  // 8) 设置弹窗
  await win.click('#btnSettings');
  await win.waitForSelector('#settingsModal:not([hidden])');
  const targetInfo = await win.textContent('#targetInfo');
  console.log('settings target info:', targetInfo.trim());
  assert(/WorkBuddy 国内版/.test(targetInfo) && /WorkBuddy 国际版/.test(targetInfo), '设置里应展示两个 WorkBuddy 版本');
  await win.click('#btnCancelSettings');
  await win.waitForFunction(() => document.getElementById('settingsModal').hidden, null, { timeout: 3000 });

  // 截图（README 用）：滚回顶部展示完整首屏
  await win.evaluate(() => { document.querySelector('.workspace').scrollTop = 0; });
  await win.waitForTimeout(400);
  await win.screenshot({ path: path.join(SHOT_DIR, 'main.png') });
  console.log('screenshots saved to:', SHOT_DIR);

  console.log('page errors:', errors.length ? errors : 'none');
  assert(errors.length === 0, '不应有渲染进程错误：' + errors.join(' | '));

  await app.close();
  console.log('SMOKE OK');
})().catch(async (err) => {
  console.error('SMOKE FAILED:', err && err.stack ? err.stack : err);
  process.exit(1);
});
