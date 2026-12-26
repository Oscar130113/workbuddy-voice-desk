'use strict';

/**
 * 本地确定性模板优化器：LLM 优化超时 / 未配置 / 输出非法时的安全兜底。
 * 纯函数、零网络、输出固定为纯文本，不产生任何工具调用或可执行内容。
 */

const FILLER_PATTERNS = [
  /^(?:嗯+|啊+|呃+|额+|哦+|那个|就是|然后呢|这个这个)[，,、\s]*/u,
  /(?:嗯+|啊+|呃+|额+)[，,、\s]*/gu
];

const CHANGE_TAGS = [
  { code: 'clarified_goal', label: '明确目标' },
  { code: 'specified_deliverable', label: '明确交付物' },
  { code: 'structured_constraints', label: '补充约束' },
  { code: 'acceptance_criteria', label: '验收标准' },
  { code: 'attached_context', label: '引用附件' },
  { code: 'expert_style', label: '专家风格' },
  { code: 'assumptions_marked', label: '标注假设' }
];

const ALLOWED_TAGS = new Set(CHANGE_TAGS.map((t) => t.code));

/** 轻清洗：去掉口语填充词、合并重复标点、规范空白，不改写语义 */
function lightClean(rawText) {
  let t = String(rawText || '').replace(/\r\n/g, '\n').trim();
  for (const re of FILLER_PATTERNS) t = t.replace(re, '');
  t = t.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n');
  t = t.replace(/([，。！？；：])\1+/g, '$1');
  t = t.replace(/\s+([，。！？；：、])/g, '$1');
  if (t && !/[。！？.!?]$/.test(t)) t += '。';
  return t.trim();
}

function buildTemplateOptimize(input) {
  const rawText = String((input && input.rawText) || '').trim();
  const files = Array.isArray(input && input.files) ? input.files : [];
  const expert = input && input.expert ? input.expert : null;
  const targetLabel = (input && input.targetLabel) || 'WorkBuddy';
  const cleaned = lightClean(rawText);
  if (!cleaned) {
    return { ok: false, error: '底稿为空，无法优化' };
  }

  const tags = ['clarified_goal', 'specified_deliverable', 'structured_constraints'];
  const lines = [];
  lines.push('【任务】');
  lines.push(cleaned);
  lines.push('');

  if (files.length > 0) {
    lines.push('【参考附件】');
    files.forEach((f, i) => {
      const label = f.kind === 'text' ? '文本' : String(f.kind || '文件').toUpperCase();
      lines.push(`${i + 1}. ${f.name}（${label}，${f.size ? Math.max(1, Math.round(f.size / 1024)) + ' KB' : '大小未知'}）`);
      if (f.excerpt) {
        const excerpt = String(f.excerpt).replace(/\s+/g, ' ').slice(0, 160);
        lines.push(`   摘录：${excerpt}${String(f.text || '').length > 160 ? '…' : ''}`);
      }
    });
    lines.push('');
    tags.push('attached_context');
  }

  if (expert) {
    lines.push('【专家视角】');
    const profession = expert.profession ? `（${expert.profession}）` : '';
    lines.push(`请按「${expert.displayName || expert.name}」${profession}的专业方法组织回答。`);
    if (expert.description) lines.push(`该专家擅长：${String(expert.description).slice(0, 200)}`);
    lines.push('');
    tags.push('expert_style');
  }

  lines.push('【要求】');
  lines.push('1. 结论先行，先确认目标与范围，再给出可执行的结果。');
  lines.push('2. 交付物：可直接使用的中文结构化结果，要点清晰、层次分明。');
  lines.push('3. 如存在信息缺口，请明确列出假设并标注，不要编造数据或来源。');
  lines.push('4. 涉及修改文件、调用外部工具或产生不可逆操作前，先说明将做什么并等待确认。');
  lines.push('');
  lines.push('【验收标准】');
  lines.push('- 回答覆盖上述任务的全部要点，且不偏离原始意图。');
  lines.push(`- 输出适配 ${targetLabel} 的使用场景，可直接粘贴发送。`);
  tags.push('assumptions_marked');

  return {
    ok: true,
    mode: 'template',
    instruction_text: lines.join('\n'),
    change_tags: tags.filter((t) => ALLOWED_TAGS.has(t)),
    assumptions_for_review: [
      '未指定篇幅与格式，默认按结构化中文要点输出',
      '未提供额外背景数据，仅基于底稿与附件摘录作答'
    ]
  };
}

/** 轻量场景预判：给专家匹配和模板优化提供场景标签（纯规则） */
const SCENE_RULES = [
  { tag: 'weekly_report', label: '周报/汇报', words: ['周报', '日报', '月报', '汇报', '述职', '总结', '复盘'] },
  { tag: 'writing', label: '文档写作', words: ['写', '撰写', '起草', '文案', '邮件', '纪要', '润色', '改写', '提纲', '方案', 'PPT', '幻灯片'] },
  { tag: 'code', label: '代码工程', words: ['代码', '审查', '评审', 'PR', '重构', 'bug', '报错', '调试', '架构', '接口', '部署', '发布', '脚本', '函数'] },
  { tag: 'security', label: '安全审计', words: ['安全', '审计', '威胁', '漏洞', '渗透', '合规', '权限', '密钥', '风控'] },
  { tag: 'design', label: '设计', words: ['设计', '界面', 'UI', 'UX', '视觉', '交互', '原型', '排版', '配色'] },
  { tag: 'data', label: '数据分析', words: ['数据', '分析', '表格', 'Excel', '统计', '图表', '报表', 'SQL', '指标', '财报'] },
  { tag: 'product', label: '产品评审', words: ['产品', '需求', '评审', '用户', '场景', '优先级', '规划', '路线图', '头脑风暴'] },
  { tag: 'file_ops', label: '文件处理', words: ['文件', 'PDF', '提取', '摘要', '解析', 'OCR', '表格'] },
  { tag: 'office', label: '日程办公', words: ['会议', '日程', '待办', '安排', '通知', '协调'] }
];

function detectScenes(text) {
  const src = String(text || '');
  const scenes = [];
  for (const rule of SCENE_RULES) {
    const hits = rule.words.filter((w) => src.toLowerCase().includes(String(w).toLowerCase()));
    if (hits.length > 0) scenes.push({ tag: rule.tag, label: rule.label, hits });
  }
  return scenes;
}

module.exports = { lightClean, buildTemplateOptimize, detectScenes, CHANGE_TAGS, ALLOWED_TAGS, SCENE_RULES };
