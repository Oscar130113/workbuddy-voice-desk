'use strict';

/**
 * 单悬浮窗 HUD 界面冒烟测试（开发用）：用 Playwright 驱动 Electron，
 * 验证「本地 Whisper + 右上角单悬浮窗 + 无 API Key 模板优化」主流程。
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
  app.on('window', (page) => {
    page.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push('console: ' + msg.text()); });
  });

  let win = null;
  for (let i = 0; i < 60 && !win; i++) {
    win = app.windows().find((w) => w.url().includes('index.html'));
    if (!win) await new Promise((r) => setTimeout(r, 200));
  }
  assert(win, '应找到 HUD 悬浮窗');
  await win.waitForLoadState('domcontentloaded');
  await win.waitForTimeout(1200);

  const title = await win.title();
  console.log('window title:', title);
  assert(/VoiceDesk/.test(title), '标题应为 VoiceDesk');

  // 1) 单窗口 + 默认隐藏（按快捷键才弹出）
  const windows = app.windows();
  console.log('windows:', windows.length);
  assert(windows.length === 1, '应只有 1 个右上角悬浮窗');
  assert(!(await win.evaluate(() => window.voicedesk.hudVisible())), '默认应隐藏，等待快捷键唤出');

  // 1.5) 快捷键默认应为不易被输入法吞掉的 Control+Alt+Space，且真实注册成功
  const diag = await win.evaluate(() => window.voicedesk.shortcutDiagnose());
  console.log('shortcut diagnose:', diag);
  assert(diag.accelerator === 'Control+Alt+Space', '默认快捷键应为 Control+Alt+Space');
  assert(diag.ok && diag.registered, '默认快捷键应真实注册成功');

  // 2) 本地 ASR 探测必须命中 whisper-cli + ffmpeg + ggml 模型
  const asr = await win.evaluate(() => window.voicedesk.asrDetect());
  console.log('local ASR:', { available: asr.available, models: (asr.models || []).map((m) => m.name) });
  assert(asr.available, '应检测到本机 whisper-cli 与 ffmpeg');
  assert(asr.models && asr.models.length > 0, '应检测到可用的 ggml 语音模型');
  const engineBadge = await win.textContent('#engineBadge');
  console.log('engine badge:', engineBadge);
  assert(/本地 Whisper/.test(engineBadge), '应显示本地 Whisper 徽标');

  // 3) 按键唤出小窗（等价于全局快捷键唤起的工作态，自动展开，可直接录音/拖文件）
  await win.evaluate(() => window.voicedesk.hudExpand(true));
  await win.waitForFunction(() => !document.getElementById('hudBody').hidden, null, { timeout: 4000 });
  await win.waitForTimeout(500);
  assert(await win.evaluate(() => window.voicedesk.hudVisible()), '唤出后小窗应可见');
  const expandedSize = await win.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  console.log('popup viewport:', expandedSize);
  assert(expandedSize.width <= 400 && expandedSize.height <= 660, '弹出小窗应紧凑（约 372×620）');

  // 4) 目标选择器应列出国内版与国际版
  const options = await win.$$eval('#targetSelect option', (els) => els.map((e) => e.textContent));
  console.log('targets:', options);
  assert(options.length === 2, '目标下拉应有 2 项');
  assert(options.some((o) => o.includes('国内版')), '应包含国内版');
  assert(options.some((o) => o.includes('国际版')), '应包含国际版');

  // 5) 输入底稿 → 自动走模板优化（无 API Key）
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

  // 6) 专家匹配（本机应匹配到软件工坊等工程类专家；否则给候选可手动点选）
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

  // 7) 隔离解析子进程（打包后 asar 内 fork 也必须可用）与脱敏 IPC
  const os = require('os');
  const tmpFile = path.join(os.tmpdir(), 'voicedesk-smoke-note.txt');
  fs.writeFileSync(tmpFile, '渠道,收入\nA,100\nB,200', 'utf8');
  const ingest = await win.evaluate((p) => window.voicedesk.filesIngest([p]), tmpFile);
  console.log('ingest status:', ingest && ingest[0] && ingest[0].status);
  assert(ingest && ingest[0] && ingest[0].status === 'parsed', '文件应能通过隔离解析子进程解析');
  assert(/渠道,收入/.test(ingest[0].text), '解析文本应包含文件内容');
  const redacted = await win.evaluate(() => window.voicedesk.redact('手机 13812345678'));
  assert(/已脱敏/.test(redacted), '脱敏 IPC 应生效');

  // 8) 发送按钮应可用，且文案明确“需手动发送”
  await win.waitForTimeout(600);
  const dispatchLabel = await win.textContent('#btnDispatch');
  console.log('dispatch label:', dispatchLabel);
  assert(/预填到 WorkBuddy/.test(dispatchLabel) && /手动发送/.test(dispatchLabel), '主按钮必须标明仅预填、需手动发送');
  assert(!(await win.isDisabled('#btnDispatch')), '发送按钮应可用');

  // 9) 点击发送 → 弹出确认层（不真正确认，避免改动用户的 WorkBuddy）
  await win.click('#btnDispatch');
  await win.waitForSelector('#confirmSheet:not([hidden])', { timeout: 4000 });
  const confirmTitle = await win.textContent('#confirmTitle');
  const confirmBody = await win.textContent('#confirmBody');
  console.log('confirm title:', confirmTitle);
  assert(/确认预填到/.test(confirmTitle), '应弹出确认层');
  assert(/不会自动发送/.test(confirmBody), '确认层必须说明不会自动发送');
  await win.screenshot({ path: path.join(SHOT_DIR, 'confirm.png') });
  await win.click('#cfCancel');
  await win.waitForFunction(() => document.getElementById('confirmSheet').hidden, null, { timeout: 3000 });

  // 10) 手动修改优化稿 → 标记为已人工编辑
  await win.click('#optimizedInput');
  await win.type('#optimizedInput', '\n（人工补充：请附上风险等级）');
  await win.waitForTimeout(300);
  const tags = await win.textContent('#changeTags');
  console.log('change tags:', tags);
  assert(/已人工编辑/.test(tags), '手改后应标记已人工编辑');

  // 11) 设置层：本地模型下拉 + 目标信息
  await win.click('#btnSettings');
  await win.waitForSelector('#settingsSheet:not([hidden])');
  const modelOptions = await win.$$eval('#inputModel option', (els) => els.map((e) => e.textContent));
  console.log('model options:', modelOptions);
  assert(modelOptions.some((o) => /ggml-.*\.bin/.test(o)), '设置中应列出本机 ggml 语音模型');
  const targetInfo = await win.textContent('#targetInfo');
  console.log('settings target info:', targetInfo.trim());
  assert(/WorkBuddy 国内版/.test(targetInfo) && /WorkBuddy 国际版/.test(targetInfo), '设置里应展示两个 WorkBuddy 版本');
  await win.click('#btnCancelSettings');
  await win.waitForFunction(() => document.getElementById('settingsSheet').hidden, null, { timeout: 3000 });

  // 11.5) 改键后应真实重新注册（并恢复默认，避免污染用户配置）
  await win.evaluate(() => window.voicedesk.settingsSet({ settings: { shortcut: 'Control+Alt+M' } }));
  const diag2 = await win.evaluate(() => window.voicedesk.shortcutDiagnose());
  console.log('shortcut after change:', diag2);
  assert(diag2.accelerator === 'Control+Alt+M' && diag2.ok && diag2.registered, '自定义组合键应能真实注册生效');
  await win.evaluate(() => window.voicedesk.settingsSet({ settings: { shortcut: 'Control+Alt+Space' } }));

  // 截图（README 用）：展开态主视图
  await win.evaluate(() => { document.querySelector('.hud-body').scrollTop = 0; });
  await win.waitForTimeout(400);
  await win.screenshot({ path: path.join(SHOT_DIR, 'main.png') });
  console.log('screenshots saved to:', SHOT_DIR);

  // 12) 点击 ✕ 隐藏回托盘，等待下一次快捷键唤出
  await win.click('#btnToggle');
  await win.waitForTimeout(400);
  assert(!(await win.evaluate(() => window.voicedesk.hudVisible())), '点击隐藏后小窗应回到隐藏态');

  console.log('page errors:', errors.length ? errors : 'none');
  assert(errors.length === 0, '不应有渲染进程错误：' + errors.join(' | '));

  await app.close();
  console.log('SMOKE OK');
})().catch(async (err) => {
  console.error('SMOKE FAILED:', err && err.stack ? err.stack : err);
  process.exit(1);
});
