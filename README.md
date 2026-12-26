# VoiceDesk · WorkBuddy 语音办公悬浮窗

> 一个**按键唤出、零常驻**的右上角语音办公小窗：按一下全局快捷键（默认 `⌥ Space`）→ **右上角弹出小窗并立即开始录音** → 录音中或录音后可直接把文件拖进小窗 → **本机 Whisper 离线转写** → 自动优化提示词 → 自动匹配 WorkBuddy 专家 → 一键预填到 WorkBuddy 国内版 / 国际版，随后自动隐藏。
> 平时不显示窗口，只在菜单栏留一个图标；所有发送前都强制经过提示词优化与人工确认，**只预填、不自动发送**。

**范围**：仅支持 **WorkBuddy 国内版**（`com.tencent.workbuddy.mac`）与 **WorkBuddy 国际版**（`com.workbuddy.workbuddy-ai`）；不包含 Trae、Harness。
**性质**：非官方社区项目，与 WorkBuddy / 腾讯官方无关。

![弹出小窗](docs/screenshots/main.png)

---

## 目录

- [核心特性](#核心特性)
- [界面截图](#界面截图)
- [下载与安装](#下载与安装)
- [快速上手（5 步）](#快速上手5-步)
- [本地语音模型与可选云端增强](#本地语音模型与可选云端增强)
- [工作流程与模块职责](#工作流程与模块职责)
- [与设计文档的差异 / 已知局限](#与设计文档的差异--已知局限)
- [开发与测试](#开发与测试)
- [设计文档](#设计文档)

---

## 核心特性

对应架构设计中的五大模块（详见 [docs/architecture.md](docs/architecture.md)）：

| 模块 | 已实现能力 | 诚实边界 |
|---|---|---|
| **M1 快捷键触发** | 全局快捷键 Toggle（默认 `⌥ Space`，可在设置中录制修改）：**按下即弹出右上角小窗（`372×620`）并立即开始录音**，不抢当前焦点，窗口内随时可拖入文件；再按一次停止录音；预填成功后自动隐藏回托盘，平时零常驻；`Esc` 取消本次录音；单次录音上限（默认 300 秒，可配 30–600 秒）；菜单栏图标常驻 | 未实现 Hold-to-Talk 模式（P1） |
| **M2 语音转写（本机模型）** | 麦克风录音（带系统回声消除/降噪/增益）→ `ffmpeg` 转 16kHz 单声道 PCM WAV → **本机 `whisper-cli`（whisper.cpp，Metal 加速）离线转写**；默认使用随程序准备的 `ggml-base.bin`（141MB），也可在设置里切换/指定任意 `ggml-*.bin` 模型；转写结果进入可编辑「语音底稿」；引擎异常时可手动输入文字走完整流程 | **完全离线，无需云端 ASR Key**；无流式 partial 字幕；音频临时文件转写后即删 |
| **M3 文件拖拽处理** | 拖入悬浮窗或点击选择文件；**magic bytes 嗅探**（不信任扩展名）；拒绝可执行文件、符号链接、旧版 Office、压缩包、超过 50MB 的文件；解析在**独立子进程**中执行并 15 秒超时强杀；支持 TXT / MD / CSV / JSON / 代码 / PDF / DOCX / XLSX；图片仅作附件引用；解析结果摘要注入优化稿；本地 DLP 标记疑似敏感信息 | 解析子进程按路径读取（正式版应传 fd 字节 + OS 级沙箱）；不做 OCR、不做 PPTX |
| **M4 提示词优化** | **每次发送前强制优化**：默认使用**本地确定性安全模板**（`【任务】/【参考附件】/【专家视角】/【要求】/【验收标准】`）；可选配置 OpenAI 兼容 `/chat/completions` 获得大模型改写（严格 JSON Schema + 5 秒超时 + 意图保真校验：拒绝新增外部链接、异常膨胀、未知标签）；失败自动降级为模板并标注；变化标签、AI 假设提示；**手改后标记「已人工编辑」不再自动覆盖**；底稿/附件/目标变化后旧优化稿标为过期并禁止发送 | 模板优化是结构化整理，不等同于大模型改写质量 |
| **M5 专家匹配（仅 WorkBuddy）** | 扫描本机 `~/.workbuddy-ai/plugins` 中已安装/已下载的 WorkBuddy 专家插件 manifest（`expertType: agent \| team`），读取名称、领域、描述、成员；按场景关键词 + 词面覆盖度启发式评分：≥ 0.80 自动选中，0.50–0.80 给 Top 3 候选，< 0.50 回退通用助手；支持手动选择 / 移除；专家团展示成员数 | **WorkBuddy 公开接口没有「指定专家 ID」参数**，因此只做推荐与提示，界面明确标注「需在 WorkBuddy 内手动选择」，绝不伪装成原生绑定 |
| **目标适配与投递** | 仅两个目标：WorkBuddy 国内版 / 国际版，自动检测安装路径与版本；发送前弹确认层（展示目标、优化稿字数、专家、文件、优化方式、最终文本预览）；命中敏感信息时提供「本地脱敏后预填 / 原样预填 / 取消」；投递动作 = 写入剪贴板 → 激活目标 App → 校验前台 Bundle ID 未漂移 → 模拟 `⌘V` 粘贴；**不模拟回车、不自动发送**；权限不足或焦点异常时回退为「仅复制剪贴板」并明确告知 | 未接入 WorkBuddy 官方签名预填 `open-deeplink` 与 OpenAPI 本地助理（需要开放平台审核与后端签名服务） |
| **草稿与凭据** | 自动静默保存最近 30 条草稿（转写、优化稿、专家、文件上下文、目标、上次预填结果），不占界面；可选 API Key 通过 Electron `safeStorage`（系统钥匙串）加密存储，不写明文配置、不回显 | — |

### 安全与隐私基线（原型已落地部分）

- 默认只预填，不自动发送；确认层与按钮文案明确区分「预填」与「发送」。
- **语音转写完全在本机完成**，音频不上传；临时音频文件转写后立即删除。
- 文件类型以字节内容为准，改后缀的可执行文件会被拒绝；符号链接、目录、超大文件拒绝。
- 解析在独立子进程执行，15 秒墙钟超时强杀；预览内容仅以纯文本渲染（无 `innerHTML` 注入用户内容，CSP 禁止内联脚本）。
- 云端优化输出经过 Schema 与意图保真校验，不会产出工具调用、shell 命令或新增外部链接。
- 敏感信息（手机号、身份证号、私钥、云 AK、密钥赋值、邮箱）在预填前可一键本地脱敏。

---

## 界面截图

| 按键弹出的小窗 | 发送前确认 |
|---|---|
| ![弹出小窗](docs/screenshots/main.png) | ![发送前确认](docs/screenshots/confirm.png) |

---

## 下载与安装

### 方式一：下载打包好的安装包（推荐）

前往 [Releases v0.3.0](https://github.com/Oscar130113/workbuddy-voice-desk/releases/tag/v0.3.0) 下载：

- `VoiceDesk-0.3.0-arm64.dmg`（macOS Apple Silicon 安装镜像）
- `VoiceDesk-0.3.0-arm64-mac.zip`（压缩包）

> 当前构建**未做 Apple 开发者签名与公证**。首次打开如提示「已损坏」或「无法验证开发者」：
> - 在「访达 → 应用程序」中 **右键 VoiceDesk → 打开**；或
> - 终端执行：`xattr -dr com.apple.quarantine /Applications/VoiceDesk.app`
>
> 仅提供 macOS arm64 构建；Windows 版本尚未打包。

### 本地语音转写依赖

语音转写调用本机已安装的 `whisper-cli`（whisper.cpp）与 `ffmpeg`，首次运行前请确认：

```bash
brew install whisper-cpp ffmpeg
```

程序会在 `~/Library/Application Support/VoiceDesk/models/` 查找 `ggml-*.bin` 模型（默认 `ggml-base.bin`，141MB，中文识别效果与速度均衡），也支持在设置中切换到 `ggml-small.bin` / `ggml-medium.bin` 或指定自定义模型绝对路径。程序不强制联网下载模型，可按需要自行放置权重文件。

### 方式二：从源码运行

要求：macOS 12+、Node.js 20+，以及上述 `whisper-cpp` / `ffmpeg`。

```bash
git clone https://github.com/Oscar130113/workbuddy-voice-desk.git
cd workbuddy-voice-desk
npm install
npm start
```

> 如果终端里设置了 `ELECTRON_RUN_AS_NODE=1`（某些 IDE 内置终端会这样），请改用：
> `env -u ELECTRON_RUN_AS_NODE npm start`

首次启动后右上角不显示窗口，菜单栏出现麦克风图标，并弹出一次快捷键提示；按 `⌥ Space` 即弹出小窗并开始录音。

---

## 快速上手（5 步）

1. **按 `⌥ Space`**：右上角立即弹出小窗并开始录音（「● REC 计时」），不打断当前工作；再按一次停止，转写结果直接显示在小窗内；按 `Esc` 取消本次录音。
2. （可选）**录音中或录音后把文件拖进小窗**：默认只作为上下文，不会自动发送；解析结果与敏感信息标记显示在文件卡片上，并一并纳入提示词优化。
3. 检查「**语音底稿 / 优化后提示词**」对照，变化标签与假设一目了然；可直接修改优化稿（修改后不再被自动覆盖）。
4. 确认「**专家匹配**」结果（仅 WorkBuddy 支持）：高置信自动选中、中置信给候选、也可手动选择或移除。
5. 点击「**预填到 WorkBuddy（需手动发送）**」→ 核对确认层 → 点「确认预填」→ 切到 WorkBuddy 检查内容并**手动点击发送**；小窗随后自动隐藏，等待下一次按键唤出。也可随时点右上角 `✕` 隐藏小窗。

> 首次录音时 macOS 会请求麦克风权限；首次预填时可能请求「辅助功能 / 自动化」权限用于模拟 `⌘V`。不授权也能用：优化稿会留在剪贴板，手动 `⌘V` 即可。

---

## 本地语音模型与可选云端增强

右上角展开后点 ⚙ 设置：

| 配置项 | 说明 |
|---|---|
| 全局快捷键 | 点击输入框后按下组合键录制（需含 ⌘ / ⌃ / ⌥ 修饰键），保存后立即生效 |
| 本地语音模型 | 自动探测 `ggml-*.bin` 权重并列出，可选「自动选择」或指定某个模型 |
| 自定义模型路径 | 填写任意本地 `ggml-*.bin` 绝对路径以覆盖下拉选择 |
| 录音时长上限 | 默认 300 秒，可配 30–600 秒 |

**进阶（可选）**：展开「云端提示词优化」可填写任意 OpenAI 兼容服务的 Base URL / API Key / 优化模型，获得大模型级改写质量。**不配置也完全可用**：语音转写走本机 Whisper，提示词优化走本地安全模板，全程零 API Key、零云端上传。

---

## 工作流程与模块职责

```mermaid
flowchart LR
  A["M1 全局快捷键<br/>⌥Space 弹出小窗+开始录音 / Esc 取消"] --> B["M2 本机语音转写<br/>录音 → ffmpeg → whisper.cpp → 底稿"]
  C["M3 文件拖拽<br/>魔数嗅探 → 隔离子进程解析"] --> E
  B --> D["Stage 0 轻清洗与场景预判"]
  D --> F["M5 专家匹配（仅 WorkBuddy）<br/>本地专家目录 → 评分 → 自动/候选/通用"]
  F --> G["M4 提示词优化<br/>本地安全模板 / 可选云端 LLM"]
  E --> G
  G --> H["Optimization Gate<br/>过期检测 / 手改保护 / 意图校验 / DLP"]
  H --> I["发送前确认<br/>范围 + 预览 + 可选本地脱敏"]
  I --> J["目标适配<br/>WorkBuddy 国内版 / 国际版"]
  J --> K["剪贴板 + 校验前台 + ⌘V 预填<br/>不自动发送"]
```

**为什么专家匹配在正式优化之前？** 先匹配再优化，可以避免大模型改写把领域关键词泛化掉、污染专家路由信号；同时优化器能直接拿到专家画像，把提示词整理成更贴合该专家输出结构的形式。

### 代码结构

```
voice-desk/
├─ src/
│  ├─ main/
│  │  ├─ main.js               # 主进程：单 HUD 悬浮窗/托盘/全局快捷键/IPC 编排
│  │  ├─ store.js              # 设置、safeStorage 凭据、草稿箱
│  │  ├─ files.js              # 文件接入：魔数嗅探、大小/符号链接校验、子进程解析
│  │  ├─ parse-worker.js       # 隔离解析子进程（PDF/DOCX/XLSX/文本）
│  │  ├─ targets.js            # WorkBuddy 国内版 / 国际版 检测与预填
│  │  └─ lib/
│  │     ├─ local-asr.js       # 本机 whisper.cpp + ffmpeg 离线转写与模型探测
│  │     ├─ sniff.js           # magic bytes 识别与解析决策
│  │     ├─ dlp.js             # 敏感信息扫描与本地脱敏
│  │     ├─ template-optimizer.js  # 轻清洗、场景规则、本地安全模板
│  │     ├─ expert-matcher.js  # 本机专家目录扫描与启发式匹配
│  │     └─ ai.js              # 可选云端优化客户端 + 意图保真校验
│  ├─ preload/preload.js       # contextBridge 暴露最小 API
│  └─ renderer/                # 单 HUD：index.html / app.js / styles.css
├─ test/core.test.js           # 7 项单元测试
├─ scripts/
│  ├─ smoke.js                 # Playwright 驱动 Electron 的界面冒烟测试
│  └─ gen-icons.js             # 生成应用图标与托盘图标
├─ docs/
│  ├─ architecture.md          # 完整架构设计报告（含 WorkBuddy 接口查证、安全门禁、状态机）
│  └─ screenshots/
└─ assets/                     # icon.png / trayTemplate*.png
```

---

## 与设计文档的差异 / 已知局限

完整设计见 [docs/architecture.md](docs/architecture.md)。本仓库是可运行的 **P0 原型**，与设计文档的差异如下，均属有意取舍：

1. **技术栈**：原型使用 Electron（Node 主进程 + Web 前端）以便快速交付可运行版本；设计文档推荐 Tauri 2 + Rust 核心（包体更小、音频/沙箱更贴近系统）。热键、解析隔离、策略校验等仍在主进程，但未使用 OS 级沙箱。
2. **UI 形态**：按实际反馈收敛为**按键唤出、零常驻的右上角小窗**（`372×620`）——按全局快捷键即弹出小窗并开始录音，窗口内可直接拖入文件，预填后自动隐藏；取代早期的大主窗口 + 独立录音胶囊 + 侧栏草稿箱，尽量不打断用户当前工作。
3. **WorkBuddy 官方通道**：未接入 `open-deeplink` 签名预填（需开放平台 `appId/kid` 审核 + 后端 RS256 签名）与 OpenAPI 本地助理（需 OAuth 2.1 后端换票）。当前通过「剪贴板 + 辅助功能粘贴」预填，属于设计文档中的保底通道。
4. **专家绑定**：WorkBuddy 公开接口没有指定专家 ID 的参数，因此只做「推荐 + 提示 + 手动选择指引」，不伪装原生绑定，也不会自动代用户在 WorkBuddy 内切换专家。
5. **文件解析隔离**：解析子进程按路径读取文件并以 15 秒超时强杀，但尚未实现 fd 字节传递、无网络限制、内存/CPU 硬限额；`.zip` 与旧版 Office 一律拒绝而不是深度解析。
6. **语音链路**：使用本机 `whisper.cpp` 离线转写（默认 `ggml-base.bin`），无流式 partial 字幕；需本机自行安装 `whisper-cli` 与 `ffmpeg` 并放置模型权重；录音临时文件转写后即删。
7. **投递回执**：只做到「预填动作已执行 / 仅复制剪贴板」两级，不声称消息已发送或任务已完成。
8. **平台与签名**：仅打包 macOS arm64，未签名未公证；Windows 未打包。
9. **范围裁剪**：按需求仅支持 WorkBuddy 国内版与国际版；Trae 与 Harness 相关设计保留在文档中但未实现。

---

## 开发与测试

```bash
npm test                # 7 项单元测试：魔数识别、模板优化、专家匹配、DLP、意图校验、目标检测、隔离解析
node scripts/smoke.js   # Electron 单 HUD 冒烟测试（本地 ASR 探测 / 展开收起 / 优化 / 专家 / 确认层，并生成截图）
npm run dist            # 打包 macOS dmg + zip 到 dist/
```

> `smoke.js` 在受限自动化环境中会带 `--no-sandbox` 启动 Electron；用户正常安装运行不需要该参数。
> 若启动时报单实例锁导致立即退出，请先确认没有残留的 VoiceDesk 进程占用 `~/Library/Application Support/VoiceDesk/SingletonLock`。

---

## 设计文档

- [docs/architecture.md](docs/architecture.md)：由软件工坊（产品评审、安全审计、交互设计、技术调查）协作完成的完整架构设计报告，包含五大模块职责与契约、全局状态机与失效传播、WorkBuddy 接口查证与证据分级、安全威胁建模与 7 项 P0 门禁、演进路线与验收清单。文中 Trae / Harness 章节保留作为调研参考，不在本仓库实现范围。

---

## License

[MIT](LICENSE) © 2026 Oscar Huang

> 本项目为个人开源原型，与腾讯 WorkBuddy 官方无关联；使用 WorkBuddy 相关名称仅用于说明兼容对象。
