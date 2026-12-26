'use strict';

/**
 * 专家目录扫描 + 场景匹配（仅 WorkBuddy）。
 *
 * 事实边界：WorkBuddy 公开接口没有「指定专家 ID」参数，因此本模块只做两件事：
 *  1) 从本机已安装/已下载的 WorkBuddy 专家插件 manifest 读取目录元数据（只读）；
 *  2) 按场景关键词 + 词面覆盖度做启发式评分，给出推荐专家并明确标注「需在 WorkBuddy 内手动选择」。
 * 绝不把「推荐专家」伪装成原生绑定。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { SCENE_RULES, detectScenes } = require('./template-optimizer');

const AUTO_THRESHOLD = 0.8;
const SUGGEST_THRESHOLD = 0.5;

const STOP_BIGRAMS = new Set([
  '帮我', '一个', '这个', '那个', '一下', '可以', '需要', '进行', '我们', '你们', '以及', '然后', '就是',
  '什么', '怎么', '如何', '请帮', '里的', '中的', '一份', '给我', '把它', '我要', '想要', '能否', '是不',
  '不是', '没有', '如果', '但是', '因为', '所以', '并且', '或者', '还是', '已经', '正在', '这些', '那些',
  '我做', '做一', '一次', '帮我', '请你', '我想', '想要', '需要', '帮忙'
]);

function pickLang(obj, fallback) {
  if (!obj) return fallback || '';
  if (typeof obj === 'string') return obj;
  return obj.zh || obj.en || fallback || '';
}

function readAgentDescriptions(pluginDir, manifest) {
  const descs = [];
  const agents = Array.isArray(manifest.agents) ? manifest.agents : [];
  for (const rel of agents.slice(0, 12)) {
    try {
      const abs = path.resolve(pluginDir, rel);
      if (!abs.startsWith(path.resolve(pluginDir))) continue;
      if (!fs.existsSync(abs)) continue;
      const md = fs.readFileSync(abs, 'utf8').slice(0, 4000);
      const fm = /^---\s*\n([\s\S]*?)\n---/.exec(md);
      const nameMatch = fm && /^name:\s*(.+)$/m.exec(fm[1]);
      const descMatch = fm && /^description:\s*(.+)$/m.exec(fm[1]);
      if (nameMatch) descs.push(String(nameMatch[1]).trim());
      if (descMatch) descs.push(String(descMatch[1]).trim());
    } catch (_) { /* 忽略单个成员读取失败 */ }
  }
  return descs.join(' ');
}

function expertFromManifest(pluginDir, manifest) {
  const displayName = pickLang(manifest.displayName, manifest.name);
  const profession = pickLang(manifest.profession, '');
  const description = pickLang(manifest.displayDescription, manifest.description || '');
  const teamInfo = manifest.teamInfo || null;
  const memberAgents = teamInfo && Array.isArray(teamInfo.memberAgents) ? teamInfo.memberAgents : [];
  const agentDocs = readAgentDescriptions(pluginDir, manifest);
  const initPrompt = pickLang(manifest.defaultInitPrompt, '');
  const docText = [manifest.name, displayName, profession, description, manifest.categoryId || '', initPrompt, agentDocs].join(' ');
  return {
    id: manifest.name,
    name: manifest.name,
    displayName,
    profession,
    description,
    expertType: manifest.expertType === 'team' ? 'team' : 'agent',
    memberCount: manifest.expertType === 'team' ? memberAgents.length + 1 : 1,
    members: manifest.expertType === 'team' ? [teamInfo && teamInfo.leadAgent].concat(memberAgents).filter(Boolean) : [],
    categoryId: manifest.categoryId || '',
    version: manifest.version || '',
    source: 'local',
    docText
  };
}

function scanDir(root, found, depth) {
  if (depth > 8) return;
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { return; }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(root, entry.name);
    if (entry.name === '.codebuddy-plugin') {
      const mf = path.join(full, 'plugin.json');
      try {
        const manifest = JSON.parse(fs.readFileSync(mf, 'utf8'));
        if (manifest.expertType === 'agent' || manifest.expertType === 'team') {
          const pluginDir = path.dirname(full);
          const expert = expertFromManifest(pluginDir, manifest);
          const prev = found.get(expert.id);
          if (!prev || (expert.version && expert.version > prev.version)) found.set(expert.id, expert);
        }
      } catch (_) { /* 非法 manifest 跳过 */ }
      continue;
    }
    scanDir(full, found, depth + 1);
  }
}

const BUILTIN_EXPERTS = [
  { id: 'builtin-writer', displayName: '文档写作专家', profession: '中文商务写作与汇报', description: '擅长周报、月报、汇报材料、总结复盘、方案与邮件撰写，结构化输出、结论先行。', expertType: 'agent', memberCount: 1, members: [], categoryId: 'builtin', version: '1.0.0', source: 'builtin' },
  { id: 'builtin-analyst', displayName: '数据分析专家', profession: '数据分析与表格洞察', description: '擅长表格数据统计、指标拆解、图表建议、Excel 分析与经营复盘。', expertType: 'agent', memberCount: 1, members: [], categoryId: 'builtin', version: '1.0.0', source: 'builtin' },
  { id: 'builtin-engineer', displayName: '代码工程专家', profession: '软件工程与代码审查', description: '擅长代码审查、重构、Bug 调试、接口设计、架构评审与发布检查。', expertType: 'agent', memberCount: 1, members: [], categoryId: 'builtin', version: '1.0.0', source: 'builtin' },
  { id: 'builtin-reviewer', displayName: '产品评审专家', profession: '产品评审与方案审查', description: '擅长需求评审、方案评估、用户场景分析、优先级判断与路线图规划。', expertType: 'agent', memberCount: 1, members: [], categoryId: 'builtin', version: '1.0.0', source: 'builtin' }
].map((e) => Object.assign({}, e, { docText: [e.displayName, e.profession, e.description].join(' ') }));

/**
 * 扫描本机 WorkBuddy 专家目录。无本地专家时回退到内置通用专家表（source=builtin）。
 */
function scanCatalog(homeDir) {
  const home = homeDir || os.homedir();
  const pluginsRoot = path.join(home, '.workbuddy-ai', 'plugins');
  const found = new Map();
  scanDir(pluginsRoot, found, 0);
  let experts = Array.from(found.values());
  let source = 'local';
  if (experts.length === 0) {
    experts = BUILTIN_EXPERTS.map((e) => Object.assign({}, e));
    source = 'builtin';
  }
  return { experts, source, scannedAt: Date.now() };
}

function tokenize(text) {
  const tokens = new Set();
  const src = String(text || '').toLowerCase();
  const latin = src.match(/[a-z][a-z0-9_+#.-]{1,}/g) || [];
  for (const w of latin) {
    if (w.length >= 2) tokens.add(w);
  }
  const cjkRuns = src.match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of cjkRuns) {
    if (run.length === 1) { tokens.add(run); continue; }
    for (let i = 0; i < run.length - 1; i++) {
      const bg = run.slice(i, i + 2);
      if (!STOP_BIGRAMS.has(bg)) tokens.add(bg);
    }
  }
  return tokens;
}

function clamp(n, min, max) { return Math.max(min, Math.min(max, n)); }

function scoreExpert(taskText, scenes, expert) {
  const taskTokens = tokenize(taskText);
  const docTokens = tokenize(expert.docText || [expert.displayName, expert.profession, expert.description].join(' '));
  const matched = [];
  for (const t of taskTokens) {
    if (docTokens.has(t)) matched.push(t);
  }
  const coverage = taskTokens.size > 0 ? matched.length / taskTokens.size : 0;

  let boost = 0;
  const boostReasons = [];
  for (const scene of scenes) {
    const rule = SCENE_RULES.find((r) => r.tag === scene.tag);
    if (!rule) continue;
    const hit = rule.words.find((w) => String(expert.docText || '').toLowerCase().includes(String(w).toLowerCase()));
    if (hit) {
      boost += 0.12;
      boostReasons.push(scene.label);
    }
  }
  boost = Math.min(boost, 0.36);

  let nameBoost = 0;
  const dn = String(expert.displayName || '');
  if (dn && taskText.includes(dn)) nameBoost = 0.25;
  const profParts = String(expert.profession || '').split(/[\/、与和，,\s]+/).filter((s) => s.length >= 2);
  if (profParts.some((p) => taskText.includes(p))) nameBoost = Math.max(nameBoost, 0.2);

  const score = Math.round(clamp(coverage * 2.2 + boost + nameBoost, 0, 1) * 100) / 100;

  const reasonParts = [];
  if (matched.length > 0) reasonParts.push('命中词：' + matched.slice(0, 6).join('、'));
  if (boostReasons.length > 0) reasonParts.push('场景：' + Array.from(new Set(boostReasons)).join('、'));
  if (nameBoost > 0) reasonParts.push('名称/领域直接命中');
  if (reasonParts.length === 0) reasonParts.push('与任务词面重合度低');

  return { score, matched: matched.slice(0, 8), reason: reasonParts.join('；') };
}

/**
 * 匹配专家：返回决策、推荐项与候选列表。
 */
function matchExperts(taskText, experts, scenesInput) {
  const scenes = scenesInput || detectScenes(taskText);
  const scored = (experts || []).map((expert) => {
    const s = scoreExpert(taskText, scenes, expert);
    return { expert, score: s.score, reason: s.reason, matched: s.matched };
  }).sort((a, b) => b.score - a.score);

  const top = scored[0] || null;
  let decision = 'none';
  if (top && top.score >= AUTO_THRESHOLD) decision = 'auto';
  else if (top && top.score >= SUGGEST_THRESHOLD) decision = 'suggest';

  const candidates = scored.filter((s) => s.score >= 0.15).slice(0, 3);
  return {
    decision,
    selected: decision === 'auto' ? top.expert : null,
    top,
    candidates,
    scenes
  };
}

module.exports = { scanCatalog, matchExperts, tokenize, scoreExpert, AUTO_THRESHOLD, SUGGEST_THRESHOLD, BUILTIN_EXPERTS };
