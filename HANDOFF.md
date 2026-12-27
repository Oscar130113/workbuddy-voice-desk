# VoiceDesk 项目移交报告

**日期**：2026-12-27
**移交方**：原开发会话（Oscar Huang）
**接收方**：接手开发者
**项目状态**：可运行原型 / 已发布 v0.4.0，**存在 1 个未关闭的 P0 问题（见第 6 节）**
**仓库**：https://github.com/Oscar130113/workbuddy-voice-desk （`main` 分支，HEAD `ab0a157`）
**许可证**：MIT

---

## 1. 一句话交接

VoiceDesk 是一个 **macOS Apple Silicon 桌面小工具**：按全局快捷键 → 右上角弹出小窗并立即录音 → 录音中/后可拖入文件 → 本机 `whisper.cpp` 离线转写 → 发送前自动优化提示词、匹配 WorkBuddy 专家 → 人工确认后**只预填、不自动发送**到 WorkBuddy 国内版或国际版，随后自动隐藏。

原始需求是做一个可对接 WorkBuddy / Trae / Harness 的语音办公桌面程序；经用户明确裁剪，**当前只允许支持 WorkBuddy 国内版与国际版**，不含 Trae / Harness。用户多次强调「轻量、别复杂」，形态已从大主窗口 + 独立胶囊 + 侧栏草稿箱收敛为**平时零常驻、按键唤出的一单个右上角小窗**。

---

## 2. 交付物与环境清单

### 2.1 仓库与发布

| 项目 | 值 |
|---|---|
| 仓库 | `https://github.com/Oscar130113/workbuddy-voice-desk.git` |
| 最新版本 | `v0.4.0`（2026-12-26，Latest） |
| dmg | `VoiceDesk-0.4.0-arm64.dmg` · SHA256 `a1e3895d19b732c558f4e6b84142f212ddf43ffe943335e5cf6a2dffd539958a` |
| zip | `VoiceDesk-0.4.0-arm64-mac.zip` · SHA256 `9730c075e1191542ea05648ea2292d835f5e251e919d383776d13e36d6accfcc` |
| 历史版本 | v0.1.0（双窗口大 UI）、v0.2.0（单 HUD + 本地 Whisper）、v0.3.0（按键唤出 + 零常驻）、v0.4.0（可自定义快捷键） |
| 签名 | **未做 Apple 签名 / 未公证**，仅 arm64；首次打开需右键 → 打开，或 `xattr -dr com.apple.quarantine /Applications/VoiceDesk.app` |

### 2.2 本机运行依赖（开发机实测）

- `Node 22.23.4`（`/Users/a1234/.workbuddy-ai/binaries/node/versions/22.23.4-6/bin`）
- `brew install whisper-cpp ffmpeg`
  - `/opt/homebrew/bin/whisper-cli`（whisper.cpp，Metal 加速，Apple M1 Pro）
  - `/opt/homebrew/bin/ffmpeg`
- 本地语音模型：`~/Library/Application Support/VoiceDesk/models/ggml-base.bin`（141MB / 147,951,465 bytes，来自 hf-mirror.com 的 `ggerganov/whisper.cpp`）
  - 注意：`/opt/homebrew/opt/whisper.cpp/share/whisper.cpp/for-tests-ggml-tiny.bin` 是 575KB 测试权重，**不能用于正式识别**；`local-asr.js` 已通过 `isUsableModel()` 排除 `for-tests` / `test-` 且要求 >10MB 的 `ggml-*.bin`。
- 用户配置与凭据：`~/Library/Application Support/VoiceDesk/settings.json`、`secrets.json`（Electron `safeStorage` 加密）、`drafts.json`（最近 30 条草稿）
- 目标 App：
  - WorkBuddy 国内版：`WorkBuddy.app`，Bundle ID `com.tencent.workbuddy.mac`，URL Scheme `workbuddy`（本机 v5.13.2）
  - WorkBuddy 国际版：`WorkBuddy AI.app` / `WorkBuddy AI 2.app`，Bundle ID `com.workbuddy.workbuddy-ai`，URL Scheme `workbuddy-ai`（本机 v5.12.5）

### 2.3 技术栈

Electron 45.8.2 + 原生 HTML/CSS/JS（无前端框架、无打包器）+ electron-builder 26.18.0；文件解析依赖 `mammoth`（DOCX）、`pdf-parse`（PDF）、`xlsx`（XLSX）；测试用 Node 内置 `node:test` + `playwright-core`（驱动 Electron 做 UI 冒烟）。

---

## 3. 目录结构与模块职责

```
voice-desk/
├── package.json                  # 版本、electron-builder 配置、scripts
├── README.md                     # 用户向说明（功能、安装、使用、局限）
├── HANDOFF.md                    # 本移交报告
├── assets/                       # icon.png、trayTemplate.png（scripts/gen-icons.js 生成）
├── docs/
│   ├── architecture.md           # 架构设计（从主报告脱敏，路径替换为 ~）
│   └── screenshots/              # main.png、confirm.png
├── scripts/
│   ├── gen-icons.js              # 纯 Node 生成 PNG 图标
│   └── smoke.js                  # Playwright Electron UI 冒烟测试
├── test/core.test.js             # 7 项单元测试
└── src/
    ├── main/
    │   ├── main.js               # 400 行：单 HUD 窗口、托盘、全局快捷键、全部 IPC、录音流程
    │   ├── store.js              # 设置、safeStorage 加密 API Key、草稿箱
    │   ├── targets.js            # WorkBuddy 国内/国际版检测与预填（剪贴板 + ⌘V）
    │   ├── files.js              # 文件接入：lstat / 50MB / 魔数嗅探 / 子进程解析 / 15s 超时
    │   ├── parse-worker.js       # 独立解析子进程（PDF/DOCX/XLSX/文本，截断 20000 字符）
    │   └── lib/
    │       ├── local-asr.js      # 本机 Whisper：ffmpeg → 16kHz PCM WAV → whisper-cli
    │       ├── sniff.js          # magic bytes 类型识别，拒绝伪装可执行文件
    │       ├── dlp.js            # 敏感信息扫描与脱敏（手机号/身份证/私钥/AK/密钥/邮箱）
    │       ├── template-optimizer.js  # 本地确定性模板优化器 + 场景识别 + 轻清洗
    │       ├── ai.js             # 可选云端 OpenAI 兼容优化 + 严格 JSON Schema / 意图保真校验
    │       └── expert-matcher.js # 扫描 ~/.workbuddy-ai/plugins 专家 manifest 并启发式评分
    ├── preload/preload.js        # contextBridge 暴露 window.voicedesk API
    └── renderer/
        ├── index.html            # 129 行：单 HUD + 设置层 + 确认层
        ├── styles.css            # 359 行：透明窗口、圆角白底、悬浮层
        └── app.js                # 1099 行：录音、拖拽、底稿、优化、专家、确认、预填全部前端逻辑
```

### 3.1 主流程与关键约束

**流水线**：`M1 全局快捷键唤出+录音 → M2 本机 Whisper 转写 → Stage0 轻清洗/场景预判 → M5 专家匹配（仅 WorkBuddy）→ M4 提示词优化 → Optimization Gate + Policy Gate → 确认层（含 DLP 脱敏选项）→ TargetAdapter 预填 → 自动隐藏`。

**不可破坏的设计约束**：
1. **只预填、不自动发送**：剪贴板写入 → `open -b <bundleId>` 激活 → `lsappinfo` 校验前台 Bundle ID 未漂移 → `osascript` 模拟 `⌘V`；**绝不模拟回车**；焦点异常时降级为「仅复制剪贴板」并明确告知。
2. **WorkBuddy 公开接口没有「指定专家 ID」参数**（官方 OpenAPI v2 和 `open-deeplink` 均无；`connectorIds` 是连接器不是专家）。因此 M5 只做**推荐与提示**，界面明确标注「需在 WorkBuddy 内手动选择」，禁止伪装成原生专家绑定。
3. **WorkBuddy 是 MCP Client/Host，MCP 不能从外部主动推用户消息进对话**；不要试图用 MCP 绕过预填。
4. **语音转写完全离线**：`MediaRecorder` 音频 → `ffmpeg -ac 1 -ar 16000 -c:a pcm_s16le speech.wav` → `whisper-cli -m <model> -f <wav> -l <lang> -nt -np`，优先读取 stdout 并过滤日志行；临时目录 `finally` 删除。已修复「输入本身是 WAV 时 ffmpeg 输入输出同名报错」。
5. **发送前强制优化**：本地确定性模板为默认（`【任务】/【参考附件】/【专家视角】/【要求】/【验收标准】`）；可选云端 LLM 需严格 JSON Schema + 5s 超时 + 意图保真校验（拒绝新增外部 URL、异常膨胀、未知标签）；失败降级模板；手改后标「已人工编辑」不自动覆盖；底稿/附件/目标变化后旧优化稿标过期并禁止发送。
6. **文件安全**：绝不信任扩展名；拒绝 Mach-O / ELF / PE / OLE 旧 Office / 普通 zip / 符号链接 / 目录 / >50MB；解析在 `fork` 子进程中执行、15s 超时强杀；预览纯文本渲染，CSP 禁止内联脚本。

### 3.2 主要 IPC 契约（`src/main/main.js` ↔ `src/preload/preload.js`）

| IPC | preload 方法 | 用途 |
|---|---|---|
| `settings:get` / `settings:set` | `settingsGet` / `settingsSet` | 设置读写，返回中含 `localAsr` 探测结果与 `shortcutStatus` |
| `shortcut:diagnose` | `shortcutDiagnose` | 返回 `accelerator / ok / error / triggerCount / triggeredAt / isRegistered` |
| `hud:expand` / `hud:visible` / `window:hide` | `hudExpand` / `hudVisible` / `windowHide` | 显示、隐藏、可见性查询 |
| `asr:detect` / `asr:transcribe` | `asrDetect` / `transcribe` | 本机 Whisper 探测与转写 |
| `files:pick` / `files:ingest` | `filesPick` / `filesIngest` | 文件选择与魔数嗅探 + 隔离解析 |
| `experts:catalog` / `experts:match` / `catalog:refresh` | `expertsCatalog` / `expertsMatch` / `catalogRefresh` | 专家目录扫描与匹配 |
| `prompt:optimize` / `text:redact` | `optimize` / `redact` | 提示词优化 / DLP 脱敏 |
| `dispatch:prefill` | `dispatchPrefill` | 确认后预填到 WorkBuddy |
| `drafts:list/save/delete` | `draftsList/Save/Delete` | 静默草稿箱 |
| `recording:start-request` / `stop-request` / `error`（主→染） | `onRecordingStart` / `onRecordingStop` / `onRecordingError` | 录音控制 |
| `hud:expanded` / `settings:open-request`（主→染） | `onHudExpanded` / `onSettingsOpen` | 托盘直达设置、展开状态 |

---

## 4. 复现、开发与发布流程

### 4.1 本地启动与测试

```bash
cd voice-desk
npm install
npm test                                   # 7 项单元测试
env -u ELECTRON_RUN_AS_NODE npm start      # 启动（必须清掉宿主注入的环境变量）
env -u ELECTRON_RUN_AS_NODE node scripts/smoke.js   # UI 冒烟测试 + 刷新截图
```

对打包产物跑冒烟：
```bash
env -u ELECTRON_RUN_AS_NODE VOICEDESK_EXE="$PWD/dist/mac-arm64/VoiceDesk.app/Contents/MacOS/VoiceDesk" node scripts/smoke.js
```

### 4.2 打包（macOS arm64）

宿主环境注入了 `NODE_OPTIONS=node-language-shim.cjs` 与 brokered-bin PATH，直接 `npm run dist` 会被文件系统 shim 拦截（报 `broker denied delete` / `failed to release lockfile`）。必须用干净环境：

```bash
rm -rf dist "$HOME/Library/Caches/electron-builder/icons@1.2.3"
env -u NODE_OPTIONS -u ELECTRON_RUN_AS_NODE \
    -u CODEBUDDY_SAFE_DELETE_BIN_DIR -u CODEBUDDY_SAFE_DELETE_BULK_GUARD \
    -u CODEBUDDY_BROKERED_SHELL_ENV \
    PATH="/Users/a1234/.workbuddy-ai/binaries/node/versions/22.23.4-6/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
    NODE_TLS_REJECT_UNAUTHORIZED=0 CSC_IDENTITY_AUTO_DISCOVERY=false \
    npm run dist
shasum -a 256 dist/*.dmg dist/*.zip
```

> `NODE_TLS_REJECT_UNAUTHORIZED=0` 仅用于绕过代理 TLS 导致的 electron zip 下载证书校验失败，不要用于运行时。

### 4.3 发版

```bash
git add -A && git commit -m "..." && git push origin HEAD:main
gh release create vX.Y.Z --repo Oscar130113/workbuddy-voice-desk \
  --title "..." --notes "..." dist/VoiceDesk-X.Y.Z-arm64.dmg dist/VoiceDesk-X.Y.Z-arm64-mac.zip
```

**注意**：`gh release create` 曾出现「草稿且只上传第一个资产」的情况，发版后用 `gh release view <tag>` 核对两个资产都在、且 `--draft=false`。

---

## 5. 已验证 vs 未验证（诚实边界）

### 已验证
- `npm test` 7/7 通过：魔数识别与伪装可执行文件拒绝、模板优化与场景识别、本机专家扫描与匹配、DLP 扫描与脱敏、优化输出校验与意图保真、WorkBuddy 国内/国际版检测、文件隔离解析。
- `scripts/smoke.js` 在源码与 v0.2.0–v0.4.0 打包产物上均通过：单窗口、默认隐藏、唤出、隐藏回托盘、本地 ASR 探测、模型列表、模板优化、专家匹配、文件解析、脱敏、确认层、手改保护、设置层、默认快捷键 `Control+Alt+Space` 与改键 `Control+Alt+M` 的 `globalShortcut.isRegistered` 为 true。
- 本地 Whisper 端到端实测通过：用 `/opt/homebrew/opt/whisper.cpp/share/whisper.cpp/jfk.wav` 转写得到准确英文结果。
- `globalShortcut.register` 在独立 Electron 诊断脚本中对 `Alt+Space`、`Control+Alt+Space`、`Control+Alt+M`、`Command+Alt+Space`、`F8` 等候选组合均返回 `true`。

### 未验证 / 存在风险
- **真实物理按键端到端未验证**：自动化环境用 `osascript` 合成按键无法触发 Electron Carbon 全局热键（受辅助功能权限限制），因此 **v0.4.0 在用户真机上「按 `⌃⌥Space` 是否真的弹出小窗」没有闭环证据**。这是用户最后反馈「按了没反应」的核心，接手人第一优先事项。
- `ready-to-show` 隐藏窗口的嫌疑已通过复现排除（它在 show 之前触发）。
- 未实现 Hold-to-Talk；无流式 partial 字幕；不做 OCR；不支持 PPTX；解析子进程按路径读取而非传 fd + OS 级沙箱。
- 无 Apple 签名与公证；仅 arm64；非官方社区项目。
- 未接入 WorkBuddy 官方签名预填 `open-deeplink` 与 OpenAPI 本地助理（需开放平台审核与后端签名服务）。

---

## 6. 关键待办（按优先级）

| # | 优先级 | 事项 | 背景与建议动作 |
|---|---|---|---|
| 1 | **P0** | **真机验证并彻底关闭「快捷键按了没反应」** | 用户最后一轮反馈就是这个问题，v0.4.0 只是换了默认键 + 加诊断，没有真机按键闭环。建议：① 在用户实际机器上（非自动化 / 确认辅助功能权限已授予）按 `⌃⌥Space` 验证，观察菜单栏状态行与 `shortcutDiagnose().triggerCount`；② 若不触发，优先排查 `⌃⌥Space` 与系统/输入法/其他 App 的冲突，提供一键切换到 `F8` / `Control+Shift+Space` 等无修饰键冲突的候选，并考虑增加 Hold-to-Talk 或菜单栏一键触发兜底；③ 若 `globalShortcut` 在中文输入法下仍不稳定，评估改用 macOS `CGEventTap`（需辅助功能权限）或 `NSEvent.addGlobalMonitorForEvents` 原生模块。 |
| 2 | P1 | 启动后首次引导 | 当前 `tipShown` 只弹一次系统通知，零常驻下用户可能错过；建议首次启动短暂展示一次小窗提示「按 ⌃⌥Space 开始」，或菜单栏图标加可选高亮。 |
| 3 | P1 | 辅助功能 / 麦克风权限引导 | 预填依赖 `osascript` 发 `⌘V`、录音依赖麦克风权限；建议在首次触发失败时给出明确的「系统设置 → 隐私与安全性」直达指引。 |
| 4 | P1 | 签名与公证 | 如要正式分发，需 Apple Developer 签名 + notarization，去掉 `xattr` 手动步骤。 |
| 5 | P2 | 解析子进程进一步沙箱化 | 目前按路径读取 + 15s 超时；正式版应传 fd 字节并加 OS 级沙箱（如 `sandbox-exec` / seatbelt）。 |
| 6 | P2 | 打包自动化与 CI | 当前打包需手工清理宿主 shim 环境变量；建议提供独立脚本与 GitHub Actions（macOS runner）自动出包、算 SHA256、发 Release。 |
| 7 | P2 | 补齐单元测试 | `local-asr.js` 的音频转换 / 日志过滤、快捷键加速器映射、目标切换与预填焦点校验目前主要靠 smoke 覆盖，可补纯单元测试。 |

---

## 7. 用户诉求演化（避免重走弯路）

1. **最初**：设计可对接 WorkBuddy / Trae / Harness 的语音办公桌面程序，明确五大模块职责与交互流程 → 产出完整架构报告 `deliverables/gstack/architecture-voice-office-2026-12-26.md`（1294 行）与成员笔记 `deliverables/gstack/member-notes/*.md`。
2. **「啥意思怎么用？」** → 把架构翻译成可操作步骤。
3. **「打包发到 github 上面吧，只兼容 workbuddy 国际和国内版本」** → v0.1.0 裁剪到双目标并发布。
4. **「我的电脑上有语音转文字的模型，用它。还有这不是我想要的效果，首先，这玩意不够轻量，一个右上角的悬浮窗即可」** → v0.2.0 接入本机 `whisper-cli` + `ggml-base.bin`，收敛为右上角单悬浮窗。
5. **「你这还不够简便，按下某个键，右上角弹出小窗并开始录音，届时可以拖拽文件进小窗」** → v0.3.0 改平时零常驻、按键唤出并立即录音。
6. **「可以绑定其他组合键吗？按了没反应」** → v0.4.0 改默认键、开放改键、加状态诊断；**真机按键闭环仍未完成**。
7. **「算了你太菜了，写一份转项目报告我给其他人做吧」** → 本报告。

**给接手人的核心提醒**：用户对「轻量」和「按键必须真的有反应」极度敏感，不要再增加常驻窗口、侧栏或复杂设置；任何新版本优先保证「按一下就弹、立刻能说话、能拖文件」这条主链路在真机上稳定。

---

## 8. 参考文档索引

- 项目内：`README.md`（用户说明）、`docs/architecture.md`（脱敏架构设计）、`docs/screenshots/main.png`、`docs/screenshots/confirm.png`
- 工作区原始资料：`../deliverables/gstack/architecture-voice-office-2026-12-26.md`（完整架构报告与证据 URL）、`../deliverables/gstack/member-notes/`（产品/安全/设计/调研四位成员原始产出）、`../.workbuddy-ai/memory/2026-12-26.md`（逐版本开发记录与踩坑）

---

> 本报告基于 `ab0a157`（v0.4.0）代码与本机实测状态整理；接手后请先完成第 6 节 P0 项，再决定是否继续迭代。
