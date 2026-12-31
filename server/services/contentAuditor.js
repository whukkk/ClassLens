import { listAllStudentsPii } from '../db/store.js';

const ANXIETY_OR_BLAME_WORDS = [
  '太差', '非常差', '彻底落后', '没救', '家长不负责', '不管孩子', '丢人',
  '肯定考不上', '拖后腿', '差生', '学渣', '无可救药', '极度糟糕'
];

const FORBIDDEN_INFERENCE_WORDS = [
  '态度不端正', '不努力', '懒惰', '偷懒', '智商', '脑子笨', '笨',
  '心理问题', '抑郁', '焦虑症', '家庭不和', '父母离异', '品行'
];

const RANK_DISCLOSURE_PATTERNS = [
  /第\s*\d+\s*名/,
  /班级排名/,
  /年级排名/,
  /全班第/,
  /倒数第/
];

export function buildPiiMapping(targetStudentUids = null) {
  const allPii = listAllStudentsPii();
  const subset = targetStudentUids
    ? allPii.filter((s) => targetStudentUids.includes(s.student_uid))
    : allPii;

  const forwardMap = [];
  subset.forEach((s) => {
    if (s.real_name) forwardMap.push({ real: s.real_name, alias: s.alias_code });
    if (s.student_no) {
      forwardMap.push({
        real: s.student_no,
        alias: `学号_${s.alias_code.replace(/\D/g, '') || '00'}`
      });
    }
  });
  forwardMap.sort((a, b) => b.real.length - a.real.length);
  return forwardMap;
}

export function desensitizeTextWithMapping(text, forwardMap = []) {
  let serialized = typeof text === 'string' ? text : JSON.stringify(text);
  let replacedCount = 0;
  for (const item of forwardMap) {
    if (item.real && serialized.includes(item.real)) {
      const parts = serialized.split(item.real);
      replacedCount += parts.length - 1;
      serialized = parts.join(item.alias);
    }
  }
  return { sanitizedText: serialized, replacedCount };
}

export function desensitizeForLlm(payload, targetStudentUids = null) {
  const forwardMap = buildPiiMapping(targetStudentUids);
  const { sanitizedText, replacedCount } = desensitizeTextWithMapping(payload, forwardMap);
  return { sanitizedText, mapping: forwardMap, replacedCount };
}

export function restoreFromLlm(text, mapping = []) {
  let out = String(text || '');
  const sorted = [...mapping].sort((a, b) => b.alias.length - a.alias.length);
  for (const item of sorted) {
    if (item.alias && out.includes(item.alias)) {
      out = out.split(item.alias).join(item.real);
    }
  }
  return out;
}

/**
 * Streaming-safe alias restorer: buffers only the small trailing suffix that
 * could be the prefix of an alias token (e.g. "学生_00" waiting for "1"),
 * so normal tokens stream immediately with zero visible lag.
 */
export function createStreamRestorer(mapping = []) {
  if (!mapping.length) {
    return {
      push: (chunk) => String(chunk || ''),
      flush: () => ''
    };
  }
  const sorted = [...mapping].sort((a, b) => b.alias.length - a.alias.length);
  const aliases = sorted.map((m) => m.alias);
  const maxLen = Math.max(...aliases.map((a) => a.length));
  let buffer = '';

  function replaceComplete(str) {
    let out = str;
    for (const item of sorted) {
      if (out.includes(item.alias)) out = out.split(item.alias).join(item.real);
    }
    return out;
  }

  function safeSplitIndex(str) {
    const start = Math.max(0, str.length - maxLen + 1);
    for (let i = start; i < str.length; i++) {
      const suffix = str.slice(i);
      if (aliases.some((a) => a.startsWith(suffix))) {
        return i;
      }
    }
    return str.length;
  }

  return {
    push(chunk) {
      buffer += String(chunk || '');
      const replaced = replaceComplete(buffer);
      const cut = safeSplitIndex(replaced);
      buffer = replaced.slice(cut);
      return replaced.slice(0, cut);
    },
    flush() {
      const out = replaceComplete(buffer);
      buffer = '';
      return out;
    }
  };
}

export function auditCommunicationText(text, { targetStudentUid = null, isParentFacing = true } = {}) {
  const warnings = [];
  const body = String(text || '');

  if (isParentFacing) {
    const others = listAllStudentsPii().filter((s) => s.student_uid !== targetStudentUid);
    const leakedNames = others.filter((o) => o.real_name && body.includes(o.real_name)).map((o) => o.real_name);
    if (leakedNames.length) {
      warnings.push({
        level: 'error',
        rule: 'privacy_leak',
        message: `检测到其他学生姓名（${leakedNames.join('、')}），请勿向家长透露其他学生信息`
      });
    }
    if (RANK_DISCLOSURE_PATTERNS.some((re) => re.test(body))) {
      warnings.push({
        level: 'warn',
        rule: 'rank_disclosure',
        message: '内容中包含班级或年级排名表述，建议仅对比学生个人历史表现'
      });
    }
  }

  const foundAnxiety = ANXIETY_OR_BLAME_WORDS.filter((w) => body.includes(w));
  if (foundAnxiety.length) {
    warnings.push({
      level: 'warn',
      rule: 'tone_anxiety',
      message: `检测到偏负面或易引发焦虑的措辞（${foundAnxiety.join('、')}），建议改为温和客观表达`
    });
  }

  const foundInference = FORBIDDEN_INFERENCE_WORDS.filter((w) => body.includes(w));
  if (foundInference.length) {
    warnings.push({
      level: 'error',
      rule: 'ethics_inference',
      message: `检测到超出成绩依据的推断词（${foundInference.join('、')}），请勿仅凭分数推断态度、智力、心理或家庭情况`
    });
  }

  return {
    passed: warnings.filter((w) => w.level === 'error').length === 0,
    warningCount: warnings.length,
    warnings,
    checkedAt: new Date().toISOString()
  };
}
