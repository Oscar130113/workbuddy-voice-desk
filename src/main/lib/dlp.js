'use strict';

/**
 * 轻量 DLP：在「送入云端优化」与「预填到 WorkBuddy」前扫描常见敏感信息。
 * 原型阶段只做提示与一键脱敏，不阻断；正式版按设计文档执行 R2 强确认。
 */

const RULES = [
  { type: 'private_key', label: '私钥', severity: 'high', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g, mask: () => '[已脱敏:私钥]', redact: () => '[已脱敏:私钥]' },
  { type: 'cloud_key', label: '云访问密钥(AK)', severity: 'high', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, mask: () => '[已脱敏:AK]', redact: () => '[已脱敏:AK]' },
  { type: 'secret_assign', label: '疑似密钥/口令赋值', severity: 'high', regex: /\b(?:api[_-]?key|secret|token|password|passwd)\b\s*[:=]\s*["']?[A-Za-z0-9_\-./+=]{12,}["']?/gi, mask: () => '[已脱敏:密钥赋值]', redact: () => '[已脱敏:密钥赋值]' },
  { type: 'id_card', label: '身份证号', severity: 'medium', regex: /(?<![0-9A-Za-z])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![0-9A-Za-z])/g, mask: (m) => m.slice(0, 3) + '***********' + m.slice(-2), redact: () => '[已脱敏:身份证号]' },
  { type: 'phone', label: '手机号', severity: 'medium', regex: /(?<!\d)1[3-9]\d{9}(?!\d)/g, mask: (m) => m.slice(0, 3) + '****' + m.slice(-4), redact: () => '[已脱敏:手机号]' },
  { type: 'email', label: '邮箱', severity: 'low', regex: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, mask: (m) => { const [u, d] = m.split('@'); return u.slice(0, 2) + '***@' + d; }, redact: () => '[已脱敏:邮箱]' }
];

function scanDlp(text) {
  const src = String(text || '');
  const found = [];
  for (const rule of RULES) {
    const re = new RegExp(rule.regex.source, rule.regex.flags.includes('g') ? rule.regex.flags : rule.regex.flags + 'g');
    const matches = src.match(re);
    if (matches && matches.length > 0) {
      found.push({
        type: rule.type,
        label: rule.label,
        severity: rule.severity,
        count: matches.length,
        sample: rule.mask(matches[0])
      });
    }
  }
  return found;
}

function redactText(text) {
  let out = String(text || '');
  for (const rule of RULES) {
    const re = new RegExp(rule.regex.source, rule.regex.flags.includes('g') ? rule.regex.flags : rule.regex.flags + 'g');
    out = out.replace(re, (m) => (rule.redact ? rule.redact(m) : rule.mask(m)));
  }
  return out;
}

function highestSeverity(findings) {
  const order = { high: 3, medium: 2, low: 1 };
  return (findings || []).reduce((acc, f) => Math.max(acc, order[f.severity] || 0), 0);
}

module.exports = { scanDlp, redactText, highestSeverity };
