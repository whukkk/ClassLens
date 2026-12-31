import fs from 'node:fs';
import {
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType
} from 'docx';
import PDFDocument from 'pdfkit';
import * as XLSX from 'xlsx';
import { appendAuditLog, getAnalyticsStore, listAllStudentsPii, persist } from '../db/store.js';
import { buildDeterministicTeachingPlan as buildTeachingPlan } from './examIntakeService.js';
import {
  computeAlerts,
  getClassAnalysis,
  getLatestExamId,
  getSortedExams,
  getStudentProfile,
  getSubjectStats
} from './analyticsEngine.js';
import { createManualCommunication } from './commGenerator.js';
import { auditCommunicationText } from './contentAuditor.js';
import { listInterventionsWithEffect } from './interventionService.js';
import { assertClassAccess, assertStudentAccess, assertSubjectAccess, canAccessClass } from './rbac.js';
import { buildClassWeeklyReport } from './workbenchService.js';

export const REPORT_TYPES = [
  { id: 'class_quality', title: '班级考试质量分析报告', desc: '5段结构（事实/趋势/现象/建议/限制）+ 各科对比与分布', needsStudent: false, needsSubject: false },
  { id: 'student_report', title: '学生个人成绩分析报告', desc: '个体多科趋势、均衡度、稳定性、知识点与阶段目标', needsStudent: true, needsSubject: false },
  { id: 'subject_quality', title: '学科教学质量分析报告', desc: '单科五数概括、分数段分布、知识点失分与讲评策略', needsStudent: false, needsSubject: true },
  { id: 'parent_meeting', title: '家长会汇报材料', desc: '脱敏全班整体概况、共性短板与家校协同发言稿', needsStudent: false, needsSubject: false },
  { id: 'study_plan', title: '个性化学习建议书', desc: '个体客观亮点、知识突破点、每日轻行动与目标跟踪', needsStudent: true, needsSubject: false },
  { id: 'comm_log', title: '家校沟通记录表', desc: '当前考试家校沟通草稿、6种审核状态与合规校验明细', needsStudent: false, needsSubject: false },
  { id: 'teaching_plan', title: '下一阶段教学改进计划', desc: '按4周拆解薄弱学科突破、临时分组与复测验收', needsStudent: false, needsSubject: false },
  { id: 'alert_report', title: '学情提醒处理报告', desc: '汇总动态学情提醒触发依据、跟进状态与截止安排', needsStudent: false, needsSubject: false },
  { id: 'intervention_report', title: '教学干预效果报告', desc: '自动对比教学干预前后参与学生的真实得分率变化', needsStudent: false, needsSubject: false },
  { id: 'term_summary', title: '学期成长总结报告', desc: '跨多场考试汇总班级整体成长曲线、进步群体与教研复盘', needsStudent: false, needsSubject: false },
  { id: 'class_weekly_public', title: '班级周报（班级群公开版）', desc: '自动剔除个人姓名与敏感信息，适合直接用于家长群同步', needsStudent: false, needsSubject: false },
  { id: 'class_weekly_internal', title: '班级周报（内部工作版）', desc: '含考勤请假汇总、待办推进与下周内部跟进重点', needsStudent: false, needsSubject: false }
];

function findChineseFontPath() {
  const candidates = [
    'C:\\Windows\\Fonts\\Deng.ttf',
    'C:\\Windows\\Fonts\\simhei.ttf',
    'C:\\Windows\\Fonts\\STXIHEI.TTF',
    'C:\\Windows\\Fonts\\simkai.ttf',
    '/System/Library/Fonts/PingFang.ttc',
    '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc'
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

export async function buildReportPayload({
  type = 'class_quality',
  examId = null,
  className = 'ALL',
  studentUid = null,
  subject = null,
  customTitle = '',
  schoolName = '',
  showSignature = true,
  hideExactScore = false,
  user = null
}) {
  const store = getAnalyticsStore();
  const resolvedExamId = examId || getLatestExamId();
  if (!resolvedExamId) throw new Error('暂无考试数据，请先在「成绩管理」导入成绩表');
  if (user && className !== 'ALL') assertClassAccess(user, className, 'REPORT_PREVIEW');

  const analysis = getClassAnalysis(resolvedExamId, 'ALL', { user, className });
  const orgName = schoolName || store.organization?.name || '本校';
  const scopeLabel = analysis.selectedClass === 'ALL' ? '授权班级汇总' : analysis.selectedClass;
  const nowStr = new Date().toLocaleDateString('zh-CN');

  let payload = null;
  let isIndividualReport = false;
  let targetStudentUid = null;

  if (type === 'class_quality') {
    const alerts = computeAlerts(resolvedExamId, { user, className });
    payload = {
      type,
      fileName: `${scopeLabel}_${analysis.exam.title}_班级质量分析报告`,
      title: customTitle || `${orgName} ${scopeLabel}「${analysis.exam.title}」考试质量分析报告`,
      subtitle: `生成日期：${nowStr} · 范围：${scopeLabel} · 统计由确定性程序核算（缺考/免考已剔除）`,
      sections: [
        { heading: '一、五段式质量分析摘要', paragraphs: analysis.narrative },
        {
          heading: '二、各学科核心指标（含四分位与目标达成率）',
          table: {
            headers: ['学科', '满分', '实考/缺考', '均分', '得分率', 'Q1/中位/Q3', '标准差', '及格率', '优秀率', '目标达成率'],
            rows: analysis.subjectStats.map((s) => [
              s.subject, s.rule.fullScore, `${s.presentCount}/${s.absentCount}`, s.avg, `${s.avgRate}%`,
              `${s.q1}/${s.median}/${s.q3}`, s.stdDev, `${s.passRate}%`, `${s.excellentRate}%`, `${s.targetAchievedRate}%`
            ])
          }
        },
        {
          heading: '三、全科综合分数段分布',
          table: {
            headers: ['分数段区间', '人数', '占比'],
            rows: analysis.distribution.map((d) => [d.label, `${d.count}人`, `${d.ratio}%`])
          }
        },
        {
          heading: '四、薄弱知识点与学情提醒概览',
          paragraphs: [
            analysis.knowledgePoints.length
              ? `高频失分知识点：${analysis.knowledgePoints.slice(0, 3).map((k) => `${k.subject}·${k.knowledgePoint}(失分率${k.lossRate}%)`).join('；')}。`
              : '未导入小题知识点明细，暂不做具体知识点归因。',
            `活跃学情提醒共 ${alerts.summary.active} 条（高关注 ${alerts.summary.high} / 中等 ${alerts.summary.medium} / 持续进步 ${alerts.summary.positive}）。`
          ]
        }
      ]
    };
  } else if (type === 'student_report' || type === 'study_plan') {
    isIndividualReport = true;
    const uid = studentUid || listAllStudentsPii().find((s) => !user || canAccessClass(user, s.class_name))?.student_uid;
    if (!uid) throw new Error('暂无授权学生');
    if (user) assertStudentAccess(user, uid, 'STUDENT_REPORT');
    targetStudentUid = uid;
    const prof = getStudentProfile(uid, resolvedExamId, user);
    if (!prof || prof.insufficientData) throw new Error('该学生缺少有效成绩数据');
    const isPlan = type === 'study_plan';
    payload = {
      type,
      fileName: `${prof.student.real_name}_${prof.exam.title}_${isPlan ? '个性化学习建议书' : '个人成绩分析报告'}`,
      title: customTitle || `${orgName} ${prof.student.real_name}「${prof.exam.title}」${isPlan ? '个性化学习建议书' : '个人成绩分析报告'}`,
      subtitle: `班级：${prof.student.class_name} · 生成日期：${nowStr} · 仅含本人纵向数据，不含其他学生信息与排名`,
      sections: [
        {
          heading: '一、个人综合画像',
          paragraphs: [
            hideExactScore
              ? `本次综合表现处于「${prof.tier}」区间，学科均衡度：${prof.balance.label}，跨次稳定性：${prof.stability.label}。`
              : `本次综合得分率 ${prof.current.compositeRate}%（实考总分 ${prof.current.totalScore}/${prof.current.totalFull}），${prof.compositeDelta !== null ? `较上次变化 ${prof.compositeDelta >= 0 ? '+' : ''}${prof.compositeDelta}%` : '当前为首场建档成绩'}；均衡度：${prof.balance.label}，稳定性：${prof.stability.label}。`,
            prof.ethicsNotice
          ]
        },
        {
          heading: '二、各科表现与历史变化',
          table: {
            headers: ['学科', hideExactScore ? '等级' : '本次得分', '得分率', '较上次变化'],
            rows: prof.subjectDetails.map((s) => [
              s.subject,
              s.status !== 'PRESENT' ? '缺考/免考' : hideExactScore ? (s.rate >= 85 ? 'A 优秀' : s.rate >= 75 ? 'B 良好' : s.rate >= 60 ? 'C 及格' : 'D 待夯实') : `${s.score}/${s.fullScore}`,
              s.rate !== null ? `${s.rate}%` : '—',
              s.deltaScore !== null ? `${s.deltaScore >= 0 ? '+' : ''}${s.deltaScore}分` : '—'
            ])
          }
        },
        ...(prof.knowledgeMastery.length
          ? [{
              heading: '三、知识点掌握明细',
              table: {
                headers: ['题号', '知识点', '得分/满分', '掌握率'],
                rows: prof.knowledgeMastery.map((k) => [k.questionNo, k.knowledgePoint, `${k.score}/${k.fullScore}`, `${k.masteryRate}%`])
              }
            }]
          : []),
        {
          heading: '四、进步肯定、关注重点与阶段建议',
          paragraphs: [
            `【值得肯定的进步】${prof.highlights.join(' ')}`,
            `【需要关注的问题】${prof.concerns.join(' ')}`,
            ...prof.suggestions.map((sg, i) => `行动建议 ${i + 1}：${sg}`)
          ]
        }
      ]
    };
  } else if (type === 'subject_quality') {
    const targetSub = subject || Object.keys(analysis.exam.subjects)[0];
    if (user) assertSubjectAccess(user, targetSub, 'SUBJECT_REPORT');
    const st = getSubjectStats(resolvedExamId, targetSub, { user, className });
    if (!st) throw new Error(`未找到「${targetSub}」成绩数据`);
    payload = {
      type,
      fileName: `${scopeLabel}_${analysis.exam.title}_${targetSub}_学科质量分析报告`,
      title: customTitle || `${orgName} ${scopeLabel}「${analysis.exam.title}」${targetSub}教学质量分析报告`,
      subtitle: `满分 ${st.rule.fullScore} · 及格 ${st.rule.passScore} · 优秀 ${st.rule.excellentScore} · 生成日期：${nowStr}`,
      sections: [
        {
          heading: '一、学科核心指标与五数概括',
          table: {
            headers: ['实考/缺考', '均分(得分率)', '最小值', 'Q1', '中位数', 'Q3', '最大值', '标准差', '及格率', '优秀率'],
            rows: [[`${st.presentCount}/${st.absentCount}`, `${st.avg}(${st.avgRate}%)`, st.min, st.q1, st.median, st.q3, st.max, st.stdDev, `${st.passRate}%`, `${st.excellentRate}%`]]
          }
        },
        {
          heading: '二、分数段人数与占比',
          table: {
            headers: ['分数段', '人数', '占比'],
            rows: st.distribution.map((d) => [d.label, `${d.count}人`, `${d.ratio}%`])
          }
        },
        ...(st.knowledgePoints.length
          ? [{
              heading: '三、知识点失分排行',
              table: {
                headers: ['题号', '知识点', '平均掌握率', '失分率', '低于70%人数'],
                rows: st.knowledgePoints.map((k) => [k.questionNo, k.knowledgePoint, `${k.masteryRate}%`, `${k.lossRate}%`, `${k.weakStudents}人`])
              }
            }]
          : [])
      ]
    };
  } else if (type === 'parent_meeting') {
    const speech = {
      content: [
        `各位家长好！本次「${analysis.exam.title}」共有 ${analysis.overview.presentCount} 名学生实考，综合平均得分率 ${analysis.overview.avgRate}%，及格率 ${analysis.overview.passRate}%，优秀率 ${analysis.overview.excellentRate}%。`,
        `优势学科为 ${analysis.strongestSubjects.map((s) => s.subject).join('、') || '各基础学科'}，下一阶段课堂将重点围绕 ${analysis.weakestSubjects.map((s) => s.subject).join('、') || '共性错题'} 开展巩固讲评。`,
        '本材料仅呈现班级整体情况，不含任何学生个人姓名、成绩或排名；个别学生的具体情况将由任课教师一对一沟通。'
      ].join('\n\n')
    };
    payload = {
      type,
      fileName: `${scopeLabel}_${analysis.exam.title}_家长会汇报材料`,
      title: customTitle || `${orgName} ${scopeLabel}「${analysis.exam.title}」家长会汇报材料`,
      subtitle: `严格隐去所有学生个人姓名与排名 · 生成日期：${nowStr}`,
      sections: [
        { heading: '一、家长会发言稿', paragraphs: speech.content.split('\n\n').filter(Boolean) },
        {
          heading: '二、全班各科整体表现汇总',
          table: {
            headers: ['学科', '实考人数', '平均得分率', '及格率', '优秀率'],
            rows: analysis.subjectStats.map((s) => [s.subject, `${s.presentCount}人`, `${s.avgRate}%`, `${s.passRate}%`, `${s.excellentRate}%`])
          }
        }
      ]
    };
  } else if (type === 'comm_log') {
    const comms = store.communications.filter((c) => c.exam_id === resolvedExamId && (!user || canAccessClass(user, c.class_name)));
    payload = {
      type,
      fileName: `${scopeLabel}_${analysis.exam.title}_家校沟通记录表`,
      title: customTitle || `${orgName} ${scopeLabel}「${analysis.exam.title}」家校沟通记录表`,
      subtitle: `共 ${comms.length} 条记录 · 已审核及以上 ${comms.filter((c) => ['已审核', '已复制', '已手动发送', '已跟进'].includes(c.workflow_status)).length} 条 · ${nowStr}`,
      sections: [
        {
          heading: '家校沟通审核与跟进明细表',
          paragraphs: comms.length ? ['所有记录均经隐私合规检测，系统不自动发送。'] : ['当前考试暂未生成家校沟通记录。'],
          table: {
            headers: ['对象', '场景', '风格', '状态', '跟进日期', '生成方式', '沟通正文'],
            rows: comms.map((c) => [c.student_name, c.scenario_label, c.style_label, c.workflow_status, c.follow_up_date || '—', c.generation_mode === 'EXTERNAL_LLM' ? '外部脱敏模型' : '本地内置引擎', c.content])
          }
        }
      ]
    };
  } else if (type === 'alert_report') {
    const alertData = computeAlerts(resolvedExamId, { user, className });
    payload = {
      type,
      fileName: `${scopeLabel}_${analysis.exam.title}_学情提醒处理报告`,
      title: customTitle || `${orgName} ${scopeLabel}「${analysis.exam.title}」学情提醒处理报告`,
      subtitle: `总提醒 ${alertData.summary.total} 条 · 活跃 ${alertData.summary.active} 条 · 全部为阶段性动态提醒 · ${nowStr}`,
      sections: [
        {
          heading: '学情提醒明细与处理记录',
          table: {
            headers: ['对象', '提醒类型', '触发规则', '数据依据', '状态', '有效期至'],
            rows: alertData.alerts.map((a) => [a.real_name, a.typeLabel, a.triggerRule, a.evidence, a.actionStatus, a.expiresAt])
          }
        }
      ]
    };
  } else if (type === 'intervention_report') {
    const list = listInterventionsWithEffect({ user, className });
    payload = {
      type,
      fileName: `${scopeLabel}_教学干预效果报告`,
      title: customTitle || `${orgName} ${scopeLabel} 教学干预效果跟踪报告`,
      subtitle: `共 ${list.length} 项干预记录 · 自动关联前后考试真实得分率对比 · ${nowStr}`,
      sections: [
        {
          heading: '教学干预前后成绩对比汇总',
          table: {
            headers: ['干预日期', '班级', '干预类型', '学科', '参与人数', '前后均分率变化', '评估结论', '教师备注'],
            rows: list.map((it) => [
              it.intervention_date, it.class_name, it.intervention_type, it.subject,
              `${it.student_uids.length}人`,
              it.effectSummary.avgDeltaRate !== null ? `${it.effectSummary.avgDeltaRate >= 0 ? '+' : ''}${it.effectSummary.avgDeltaRate}%` : '待下考验证',
              it.effectSummary.verdict,
              it.teacher_note || '—'
            ])
          }
        }
      ]
    };
  } else if (type === 'term_summary') {
    const exams = getSortedExams().filter((e) => e.include_in_term_summary !== false);
    payload = {
      type,
      fileName: `${scopeLabel}_学期成长总结报告`,
      title: customTitle || `${orgName} ${scopeLabel} 2026秋学期成长总结报告`,
      subtitle: `汇总 ${exams.length} 次学期考试趋势 · 生成日期：${nowStr}`,
      sections: [
        {
          heading: '一、学期历次考试趋势汇总',
          table: {
            headers: ['考试名称', '日期', '考试类型', '全科综合得分率', '分化标准差'],
            rows: analysis.examTrends.map((t) => [t.title, t.exam_date, t.exam_type, `${t.avgRate}%`, `${t.stdDevRate}%`])
          }
        },
        {
          heading: '二、学期教研复盘与建议',
          paragraphs: [
            `本学期共追踪 ${analysis.examTrends.length} 次有效考试，最新一次综合得分率为 ${analysis.overview.avgRate}%，优势学科为 ${analysis.strongestSubjects.map((s) => s.subject).join('、')}，下学期重点巩固学科为 ${analysis.weakestSubjects.map((s) => s.subject).join('、')}。`,
            '建议在寒假或新学期初聚焦高频失分知识点做衔接微练习，同时保留历次成长档案用于家校正向沟通。'
          ]
        }
      ]
    };
  } else if (type === 'class_weekly_public' || type === 'class_weekly_internal') {
    const mode = type === 'class_weekly_public' ? 'public' : 'internal';
    const wk = buildClassWeeklyReport({ user, className, mode, examId: resolvedExamId });
    payload = {
      type,
      fileName: `${wk.className}_班级周报_${mode === 'public' ? '公开版' : '内部版'}`,
      title: customTitle || `${orgName} ${wk.title}`,
      subtitle: `生成日期：${nowStr} · ${mode === 'public' ? '班级群公开脱敏版（不含个体姓名与成绩）' : '班主任内部工作版'}`,
      sections: [
        { heading: '本周班级运行概况与家校协同', paragraphs: wk.paragraphs }
      ]
    };
  } else {
    const plan = buildTeachingPlan(resolvedExamId, { user, className });
    payload = {
      type: 'teaching_plan',
      fileName: `${scopeLabel}_${analysis.exam.title}_下一阶段教学改进计划`,
      title: customTitle || `${orgName} ${scopeLabel} 下一阶段（4周）教学改进计划`,
      subtitle: `依据「${plan.examTitle}」真实统计制定 · 生成日期：${nowStr}`,
      sections: [
        {
          heading: '一、改进基线与优先突破点',
          paragraphs: [
            `优先强化学科：${plan.weakSubjects.map((s) => `${s.subject}(${s.avgRate}%)`).join('、')}。`,
            plan.topKnowledgePoints.length ? `重点知识点：${plan.topKnowledgePoints.map((k) => `${k.knowledgePoint}(失分率${k.lossRate}%)`).join('、')}。` : '结合卷面共性错题开展复盘。'
          ]
        },
        {
          heading: '二、4 周教学实施排期表',
          table: {
            headers: ['阶段', '核心目标', '执行动作', '验收标准'],
            rows: plan.weeks.map((w) => [w.week, w.target, w.actions.join('；'), w.check])
          }
        }
      ]
    };
  }

  if (showSignature) {
    payload.sections.push({
      heading: '教师审核与签字栏',
      paragraphs: [`制表/审核教师：${user?.display_name || '任课教师'}        审核日期：${nowStr}        签字：__________________`]
    });
  }

  // Mandatory Pre-Export Privacy Check!
  const fullTextForAudit = JSON.stringify(payload.sections);
  const privacyCheck = isIndividualReport || type === 'parent_meeting' || type === 'class_weekly_public'
    ? auditCommunicationText(fullTextForAudit, { targetStudentUid, isParentFacing: true })
    : { passed: true, warningCount: 0, warnings: [], checkedAt: new Date().toISOString(), note: '校内教师汇总报告（仅限授权角色查看）' };

  payload.privacyCheck = privacyCheck;
  payload.orgName = orgName;
  return payload;
}

export async function exportReportToWord(payload) {
  const children = [
    new Paragraph({ text: payload.title, heading: HeadingLevel.TITLE, spacing: { after: 120 } }),
    new Paragraph({ children: [new TextRun({ text: payload.subtitle, color: '5A6B7C', size: 20 })], spacing: { after: 240 } })
  ];

  payload.sections.forEach((sec) => {
    children.push(new Paragraph({ text: sec.heading, heading: HeadingLevel.HEADING_2, spacing: { before: 240, after: 110 } }));
    (sec.paragraphs || []).forEach((p) => {
      children.push(new Paragraph({ children: [new TextRun({ text: String(p), size: 22 })], spacing: { after: 100 } }));
    });
    if (sec.table?.headers?.length) {
      const headerRow = new TableRow({
        children: sec.table.headers.map((h) => new TableCell({
          shading: { fill: 'EAF1F8' },
          children: [new Paragraph({ children: [new TextRun({ text: String(h), bold: true, size: 19 })] })]
        }))
      });
      const bodyRows = (sec.table.rows || []).map((r) => new TableRow({
        children: r.map((cell) => new TableCell({
          children: [new Paragraph({ children: [new TextRun({ text: String(cell ?? ''), size: 18 })] })]
        }))
      }));
      children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [headerRow, ...bodyRows] }));
      children.push(new Paragraph({ text: '', spacing: { after: 120 } }));
    }
  });

  return Packer.toBuffer(new Document({ sections: [{ children }] }));
}

export function exportReportToExcel(payload) {
  const wb = XLSX.utils.book_new();
  const summaryRows = [{ 栏目: '报告标题', 内容: payload.title }, { 栏目: '说明', 内容: payload.subtitle }];
  payload.sections.forEach((sec) => {
    (sec.paragraphs || []).forEach((p, idx) => summaryRows.push({ 栏目: idx === 0 ? sec.heading : '', 内容: p }));
  });
  const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
  wsSummary['!cols'] = [{ wch: 24 }, { wch: 88 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, '报告正文');

  payload.sections.forEach((sec, idx) => {
    if (sec.table?.headers?.length && sec.table.rows?.length) {
      const ws = XLSX.utils.aoa_to_sheet([sec.table.headers, ...sec.table.rows]);
      ws['!cols'] = sec.table.headers.map((h) => ({ wch: Math.max(12, Math.min(46, String(h).length * 2 + 6)) }));
      const safeName = sec.heading.replace(/[\\/*?:[\]]/g, '').slice(0, 24) || `附表${idx + 1}`;
      XLSX.utils.book_append_sheet(wb, ws, safeName);
    }
  });
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

export function exportReportToCsv(payload) {
  const lines = [`"${payload.title.replace(/"/g, '""')}"`, `"${payload.subtitle.replace(/"/g, '""')}"`, ''];
  payload.sections.forEach((sec) => {
    lines.push(`"${sec.heading.replace(/"/g, '""')}"`);
    (sec.paragraphs || []).forEach((p) => lines.push(`"${String(p).replace(/"/g, '""')}"`));
    if (sec.table?.headers?.length) {
      lines.push(sec.table.headers.map((h) => `"${String(h).replace(/"/g, '""')}"`).join(','));
      (sec.table.rows || []).forEach((r) => {
        lines.push(r.map((c) => `"${String(c ?? '').replace(/\n/g, ' ').replace(/"/g, '""')}"`).join(','));
      });
    }
    lines.push('');
  });
  // UTF-8 BOM for Microsoft Excel Chinese compatibility
  return Buffer.from('\uFEFF' + lines.join('\r\n'), 'utf8');
}

export function exportReportToPdf(payload) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 46 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const fontPath = findChineseFontPath();
    if (fontPath) {
      doc.registerFont('CN', fontPath);
      doc.font('CN');
    }

    doc.fontSize(17).fillColor('#13253A').text(payload.title);
    doc.moveDown(0.3);
    doc.fontSize(9.5).fillColor('#5A6D80').text(payload.subtitle);
    doc.moveDown(0.5);
    doc.moveTo(46, doc.y).lineTo(549, doc.y).strokeColor('#D2DEE9').stroke();
    doc.moveDown(0.8);

    payload.sections.forEach((sec) => {
      if (doc.y > 720) doc.addPage();
      doc.fontSize(12.5).fillColor('#2558B0').text(sec.heading);
      doc.moveDown(0.3);
      (sec.paragraphs || []).forEach((p) => {
        doc.fontSize(10).fillColor('#1E2A38').text(String(p), { lineGap: 4 });
        doc.moveDown(0.3);
      });
      if (sec.table?.headers?.length && sec.table.rows?.length) {
        doc.fontSize(9).fillColor('#2B3F54').text(sec.table.headers.join(' | '));
        doc.moveTo(46, doc.y + 2).lineTo(549, doc.y + 2).strokeColor('#E0E8F0').stroke();
        doc.moveDown(0.25);
        sec.table.rows.forEach((r) => {
          if (doc.y > 750) doc.addPage();
          doc.fontSize(8.8).fillColor('#334155').text(r.map((c) => String(c ?? '').replace(/\n/g, ' ').slice(0, 38)).join(' | '), { lineGap: 2.5 });
          doc.moveDown(0.18);
        });
        doc.moveDown(0.4);
      }
    });
    doc.end();
  });
}

export function saveReportVersion(payload, user = null) {
  const store = getAnalyticsStore();
  const rec = {
    report_id: `rep_${Date.now().toString(36)}`,
    report_type: payload.type,
    title: payload.title,
    privacy_passed: payload.privacyCheck?.passed !== false,
    created_by: user?.display_name || '教师',
    created_at: new Date().toISOString()
  };
  store.reports.unshift(rec);
  if (store.reports.length > 30) store.reports = store.reports.slice(0, 30);
  appendAuditLog({ user, action: 'REPORT_EXPORT', resource: payload.type, detail: `导出报告「${payload.title}」（隐私检查=${rec.privacy_passed ? '通过' : '拦截'}）` });
  persist();
  return rec;
}
