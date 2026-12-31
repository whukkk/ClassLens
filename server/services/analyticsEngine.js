import { getAnalyticsStore, getStudentPii, getSubjectRule, listAllStudentsPii } from "../db/store.js";
import { canAccessClass, canAccessSubject, filterAuthorizedClasses, filterAuthorizedSubjects } from "./rbac.js";
function round1(n) {
  return Math.round(n * 10) / 10;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function calcQuartiles(sorted) {
  if (!sorted.length) return { q1: 0, median: 0, q3: 0, iqr: 0 };
  const pct = (p) => {
    const pos = (sorted.length - 1) * p;
    const base = Math.floor(pos);
    const rest = pos - base;
    if (sorted[base + 1] !== undefined) {
      return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
    }
    return sorted[base];
  };
  const q1 = round1(pct(0.25));
  const median = round1(pct(0.5));
  const q3 = round1(pct(0.75));
  return { q1, median, q3, iqr: round1(q3 - q1) };
}

function calcStats(values) {
  if (!values.length) {
    return { count: 0, avg: 0, max: 0, min: 0, q1: 0, median: 0, q3: 0, iqr: 0, stdDev: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const avg = sum / sorted.length;
  const { q1, median, q3, iqr } = calcQuartiles(sorted);
  const variance = sorted.reduce((acc, v) => acc + (v - avg) ** 2, 0) / sorted.length;
  return {
    count: sorted.length,
    avg: round1(avg),
    max: round1(sorted[sorted.length - 1]),
    min: round1(sorted[0]),
    q1,
    median,
    q3,
    iqr,
    stdDev: round1(Math.sqrt(variance)),
    stdDev2: round2(Math.sqrt(variance))
  };
}

function toGradeLevel(rate) {
  if (rate === null || rate === undefined) return '未参考';
  if (rate >= 85) return 'A（优秀 ≥85%）';
  if (rate >= 75) return 'B（良好 75-84%）';
  if (rate >= 60) return 'C（及格 60-74%）';
  return 'D（待夯实 <60%）';
}

function calcZScore(value, mean, stdDev) {
  if (!stdDev || stdDev === 0) return 0;
  return Math.round(((value - mean) / stdDev) * 100) / 100;
}

function getSortedExams({ trendOnly = false } = {}) {
  const store = getAnalyticsStore();
  return [...store.exams]
    .filter((e) => (!trendOnly ? true : e.include_in_trend !== false))
    .sort((a, b) => String(a.exam_date).localeCompare(String(b.exam_date)));
}

function getLatestExamId() {
  const exams = getSortedExams();
  return exams.length ? exams[exams.length - 1].exam_id : null;
}

function listAllClasses(user = null) {
  const store = getAnalyticsStore();
  const fromRegistry = (store.classesRegistry || []).map((c) => c.class_name).filter(Boolean);
  const fromStudents = listAllStudentsPii().map((s) => s.class_name).filter(Boolean);
  const fromExams = (store.exams || []).flatMap((e) => (Array.isArray(e.classes) && e.classes.length ? e.classes : [e.class_name])).filter(Boolean);
  const all = [...new Set([...fromRegistry, ...fromStudents, ...fromExams])].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  return user ? filterAuthorizedClasses(user, all) : all;
}

function getScopedStudents(user = null, classFilter = 'ALL') {
  return listAllStudentsPii().filter((s) => {
    if (user && !canAccessClass(user, s.class_name)) return false;
    if (classFilter && classFilter !== 'ALL' && s.class_name !== classFilter) return false;
    return true;
  });
}

function getScopedSubjects(exam, user = null) {
  const subs = Object.keys(exam?.subjects || {});
  return user ? filterAuthorizedSubjects(user, subs) : subs;
}

function v44ActualRule(subject,exam,recordFull){
 const full=Number(exam?.subjects?.[subject]||recordFull||getSubjectRule(subject).fullScore);
 const cfg=getSubjectRule(subject,full),base=Number(cfg.fullScore)||full;
 return {...cfg,fullScore:full,passScore:Number(cfg.passScore)/base*full,excellentScore:Number(cfg.excellentScore)/base*full,lowScore:Number(cfg.lowScore)/base*full};
}
function getStudentExamSummary(exam, studentUid, user = null) {
  const store = getAnalyticsStore();
  const allowedSubs = new Set(getScopedSubjects(exam, user));
  const rows = store.scores.filter(
    (s) => s.exam_id === exam.exam_id && s.student_uid === studentUid && allowedSubs.has(s.subject)
  );
  const subjects = {};
  let weightedRateSum = 0;
  let weightSum = 0;
  let totalScore = 0;
  let totalFull = 0;
  let presentSubjects = 0;
  const absentSubjects = [];

  rows.forEach((r) => {
    const rule=v44ActualRule(r.subject,exam,r.full_score);
    const fullScore = rule.fullScore;
    const weight = Number(rule.weight) || 1.0;
    if (r.status !== 'PRESENT' || r.score === null) {
      absentSubjects.push({ subject: r.subject, status: r.status || 'ABSENT' });
      subjects[r.subject] = { subject: r.subject, status: r.status || 'ABSENT', score: null, fullScore, rate: null };
    } else {
      const rate = round1((r.score / fullScore) * 100);
      totalScore += r.score;
      totalFull += fullScore;
      weightedRateSum += rate * weight;
      weightSum += weight;
      presentSubjects++;
      subjects[r.subject] = {
        subject: r.subject,
        status: 'PRESENT',
        score: r.score,
        fullScore,
        rate,
        gradeLevel: toGradeLevel(rate),
        passed: r.score >= rule.passScore,
        excellent: r.score >= rule.excellentScore,
        low: r.score < rule.lowScore
      };
    }
  });

  const compositeRate = weightSum > 0 ? round1(weightedRateSum / weightSum) : null;
  return {
    exam_id: exam.exam_id,
    exam_title: exam.title,
    exam_date: exam.exam_date,
    student_uid: studentUid,
    totalScore: round1(totalScore),
    totalFull: round1(totalFull),
    compositeRate,
    presentSubjects,
    absentSubjects: absentSubjects.map((a) => a.subject),
    absentDetails: absentSubjects,
    subjects
  };
}

function getSubjectStats(examId, subject, { user = null, className = 'ALL' } = {}) {
  const store = getAnalyticsStore();
  const exam = store.exams.find((e) => e.exam_id === examId);
  if (!exam) return null;
  if (user && !canAccessSubject(user, subject)) return null;

  const allowedUids = new Set(getScopedStudents(user, className).map((s) => s.student_uid));
  const rows = store.scores.filter(
    (s) => s.exam_id === examId && s.subject === subject && allowedUids.has(s.student_uid)
  );
  const rule=v44ActualRule(subject,exam,rows[0]?.full_score||100);
  const present = rows.filter((r) => r.status === 'PRESENT' && r.score !== null);
  const absent = rows.filter((r) => r.status !== 'PRESENT' || r.score === null);
  const values = present.map((r) => Number(r.score));
  const stats = calcStats(values);
  const n = values.length;

  const passCount = values.filter((v) => v >= rule.passScore).length;
  const excellentCount = values.filter((v) => v >= rule.excellentScore).length;
  const lowCount = values.filter((v) => v < rule.lowScore).length;
  const targetRate = store.settings.analysisRules?.targetScoreRate || 80;
  const targetAchievedCount = values.filter((v) => (v / rule.fullScore) * 100 >= targetRate).length;

  const buckets = [
    { key: 'b0', label: `<${rule.passScore}分 (<60%)`, short: '<60%', minRate: -1, maxRate: 60 },
    { key: 'b1', label: `${rule.passScore}-${Math.round(rule.fullScore * 0.7) - 1}分 (60-69%)`, short: '60-69%', minRate: 60, maxRate: 70 },
    { key: 'b2', label: `${Math.round(rule.fullScore * 0.7)}-${Math.round(rule.fullScore * 0.8) - 1}分 (70-79%)`, short: '70-79%', minRate: 70, maxRate: 80 },
    { key: 'b3', label: `${Math.round(rule.fullScore * 0.8)}-${Math.round(rule.fullScore * 0.9) - 1}分 (80-89%)`, short: '80-89%', minRate: 80, maxRate: 90 },
    { key: 'b4', label: `${Math.round(rule.fullScore * 0.9)}-${rule.fullScore - 1}分 (90-99%)`, short: '90-99%', minRate: 90, maxRate: 100 },
    { key: 'b5', label: `${rule.fullScore}分 (满分)`, short: '满分', minRate: 100, maxRate: 101 }
  ].map((b) => {
    const matched = present.filter((r) => {
      const rate = (r.score / rule.fullScore) * 100;
      return rate >= b.minRate && rate < b.maxRate;
    });
    return {
      key: b.key,
      label: b.label,
      short: b.short,
      count: matched.length,
      ratio: n ? round1((matched.length / n) * 100) : 0,
      students: matched.map((m) => {
        const p = getStudentPii(m.student_uid);
        return { student_uid: m.student_uid, real_name: p?.real_name || m.student_uid, score: m.score, rate: round1((m.score / rule.fullScore) * 100) };
      })
    };
  });

  // Knowledge points & question type breakdown
  const qRows = store.questionScores.filter(
    (q) => q.exam_id === examId && q.subject === subject && allowedUids.has(q.student_uid)
  );
  const kpMap = new Map();
  const qTypeMap = new Map();
  qRows.forEach((q) => {
    if (!kpMap.has(q.knowledge_point)) {
      kpMap.set(q.knowledge_point, { knowledgePoint: q.knowledge_point, questionNo: q.question_no, fullScore: q.full_score, totalEarned: 0, totalPossible: 0, weakStudents: 0, weakStudentNames: [], count: 0 });
    }
    const entry = kpMap.get(q.knowledge_point);
    entry.totalEarned += q.score;
    entry.totalPossible += q.full_score;
    entry.count++;
    if (q.score / q.full_score < 0.7) {
      entry.weakStudents++;
      const p = getStudentPii(q.student_uid);
      if (p) entry.weakStudentNames.push(p.real_name);
    }

    const qt = q.question_type || '综合题';
    if (!qTypeMap.has(qt)) qTypeMap.set(qt, { questionType: qt, earned: 0, possible: 0 });
    const qtEntry = qTypeMap.get(qt);
    qtEntry.earned += q.score;
    qtEntry.possible += q.full_score;
  });

  const knowledgePoints = [...kpMap.values()]
    .map((k) => {
      const masteryRate = k.totalPossible > 0 ? round1((k.totalEarned / k.totalPossible) * 100) : 0;
      return {
        knowledgePoint: k.knowledgePoint,
        questionNo: k.questionNo,
        fullScore: k.fullScore,
        masteryRate,
        lossRate: round1(100 - masteryRate),
        weakStudents: k.weakStudents,
        weakStudentNames: k.weakStudentNames,
        sampleCount: k.count
      };
    })
    .sort((a, b) => b.lossRate - a.lossRate);

  const questionTypes = [...qTypeMap.values()].map((t) => ({
    questionType: t.questionType,
    masteryRate: t.possible > 0 ? round1((t.earned / t.possible) * 100) : 0
  }));

  return {
    examId,
    examTitle: exam.title,
    subject,
    rule,
    presentCount: n,
    absentCount: absent.length,
    absentBreakdown: {
      ABSENT: absent.filter((a) => a.status === 'ABSENT').length,
      EXEMPT: absent.filter((a) => a.status === 'EXEMPT').length,
      NO_SUBMIT: absent.filter((a) => a.status === 'NO_SUBMIT').length
    },
    avg: stats.avg,
    avgRate: n ? round1((stats.avg / rule.fullScore) * 100) : 0,
    max: stats.max,
    min: stats.min,
    q1: stats.q1,
    median: stats.median,
    q3: stats.q3,
    iqr: stats.iqr,
    stdDev: stats.stdDev,
    passCount,
    excellentCount,
    lowCount,
    passRate: n ? round1((passCount / n) * 100) : 0,
    excellentRate: n ? round1((excellentCount / n) * 100) : 0,
    lowRate: n ? round1((lowCount / n) * 100) : 0,
    targetScoreRate: targetRate,
    targetAchievedRate: n ? round1((targetAchievedCount / n) * 100) : 0,
    distribution: buckets,
    knowledgePoints,
    questionTypes
  };
}

function getClassAnalysis(examId = null, focusSubject = 'ALL', { user = null, className = 'ALL', trendFilter = 'ALL' } = {}) {
  const store = getAnalyticsStore();
  const exams = getSortedExams();
  if (!exams.length) {
    return { empty: true, message: '暂无考试数据，请先在「成绩管理」中导入成绩表。' };
  }

  const targetExam = exams.find((e) => e.exam_id === examId) || exams[exams.length - 1];
  const subjects = getScopedSubjects(targetExam, user);
  const authorizedClasses = listAllClasses(user);
  const resolvedClass = className && className !== 'ALL' ? className : (authorizedClasses.length === 1 ? authorizedClasses[0] : 'ALL');

  const subjectStats = subjects
    .map((sub) => getSubjectStats(targetExam.exam_id, sub, { user, className: resolvedClass }))
    .filter(Boolean);

  const distinctFullScores = [...new Set(subjectStats.map((s) => s.rule.fullScore))];
  const hasMixedFullScores = distinctFullScores.length > 1;

  const scopedStudents = getScopedStudents(user,resolvedClass);
  const participating=new Set(targetExam.classes?.length?targetExam.classes:[targetExam.class_name]);
  const eligibleStudentCount=scopedStudents.filter(p=>participating.has(p.class_name)).length;
  const allTrendExams = getSortedExams({ trendOnly: true });
  const targetIdx = exams.findIndex((e) => e.exam_id === targetExam.exam_id);
  const prevExam = targetIdx > 0 ? exams[targetIdx - 1] : null;

  const studentSummaries = scopedStudents
    .map((p) => {
      const cur = getStudentExamSummary(targetExam, p.student_uid, user);
      const prev = prevExam ? getStudentExamSummary(prevExam, p.student_uid, user) : null;
      const histRates = allTrendExams
        .map((ex) => getStudentExamSummary(ex, p.student_uid, user).compositeRate)
        .filter((r) => r !== null);
      const histMean = histRates.length ? round1(histRates.reduce((a, b) => a + b, 0) / histRates.length) : null;
      const deltaPrev = cur.compositeRate !== null && prev?.compositeRate !== null && prev?.compositeRate !== undefined
        ? round1(cur.compositeRate - prev.compositeRate)
        : null;
      const deltaHistMean = cur.compositeRate !== null && histMean !== null
        ? round1(cur.compositeRate - histMean)
        : null;
      return { ...p, summary: cur, deltaPrev, deltaHistMean, histMean };
    })
    .filter((s) => s.summary.presentSubjects > 0)
    .filter((s) => {
      if (trendFilter === 'UP') return s.deltaPrev !== null && s.deltaPrev > 0;
      if (trendFilter === 'DOWN') return s.deltaPrev !== null && s.deltaPrev < 0;
      return true;
    });

  const compositeRates = studentSummaries.map((s) => s.summary.compositeRate);
  const totalScoresAllPresent = studentSummaries
    .filter((s) => s.summary.absentSubjects.length === 0)
    .map((s) => s.summary.totalScore);
  const maxPossibleTotal = subjectStats.reduce((acc, s) => acc + s.rule.fullScore, 0);

  const compositeStats = calcStats(compositeRates);
  const totalStats = calcStats(totalScoresAllPresent);
  const totalAbsentRecords = subjectStats.reduce((acc, s) => acc + s.absentCount, 0);
  const targetRate = store.settings.analysisRules?.targetScoreRate || 80;

  const compN = compositeRates.length;
  const compPassRate = compN ? round1((compositeRates.filter((r) => r >= 60).length / compN) * 100) : 0;
  const compExcellentRate = compN ? round1((compositeRates.filter((r) => r >= 85).length / compN) * 100) : 0;
  const compLowRate = compN ? round1((compositeRates.filter((r) => r < 45).length / compN) * 100) : 0;
  const compTargetRate = compN ? round1((compositeRates.filter((r) => r >= targetRate).length / compN) * 100) : 0;

  const activeSubjectStat =
    focusSubject && focusSubject !== 'ALL'
      ? subjectStats.find((s) => s.subject === focusSubject) || null
      : null;

  const overallDistribution = [
    { key: 'b0', short: '<60%', label: '待夯实 (<60%)', min: -1, max: 60 },
    { key: 'b1', short: '60-69%', label: '及格起步 (60-69%)', min: 60, max: 70 },
    { key: 'b2', short: '70-79%', label: '稳步提升 (70-79%)', min: 70, max: 80 },
    { key: 'b3', short: '80-89%', label: '良好区间 (80-89%)', min: 80, max: 90 },
    { key: 'b4', short: '90-99%', label: '优秀冲刺 (90-99%)', min: 90, max: 100 },
    { key: 'b5', short: '100%', label: '满分表现', min: 100, max: 101 }
  ].map((b) => {
    const matched = studentSummaries.filter((s) => s.summary.compositeRate >= b.min && s.summary.compositeRate < b.max);
    return {
      key: b.key,
      short: b.short,
      label: b.label,
      count: matched.length,
      ratio: compN ? round1((matched.length / compN) * 100) : 0,
      students: matched.map((m) => ({
        student_uid: m.student_uid,
        real_name: m.real_name,
        score: m.summary.totalScore,
        rate: m.summary.compositeRate
      }))
    };
  });

  const sortedByRate = [...subjectStats].sort((a, b) => b.avgRate - a.avgRate);
  const strongestSubjects = sortedByRate.slice(0, 2);
  const weakestSubjects = [...sortedByRate].reverse().slice(0, 2);

  // Multi-exam trend (respecting include_in_trend)
  const examTrends = allTrendExams.map((ex) => {
    const exSubs = getScopedSubjects(ex, user);
    const subMap = {};
    exSubs.forEach((s) => {
      const st = getSubjectStats(ex.exam_id, s, { user, className: resolvedClass });
      if(st&&st.presentCount>0)subMap[s]={avg:st.avg,avgRate:st.avgRate,passRate:st.passRate,excellentRate:st.excellentRate,presentCount:st.presentCount};
    });
    const exStudRates = scopedStudents
      .map((p) => getStudentExamSummary(ex, p.student_uid, user).compositeRate)
      .filter((r) => r !== null);
    const cStats = calcStats(exStudRates);
    return {
      exam_id: ex.exam_id,
      title: ex.title,
      exam_date: ex.exam_date,
      exam_type: ex.exam_type || '月考',
      avgRate: cStats.avg,
      hasData:cStats.count>0,presentCount:cStats.count,passRate:cStats.count?round1(exStudRates.filter(x=>x>=60).length/cStats.count*100):null,excellentRate:cStats.count?round1(exStudRates.filter(x=>x>=85).length/cStats.count*100):null,
      stdDevRate: cStats.stdDev,
      subjects: subMap
    };
  });

  const trendIdx = examTrends.findIndex((t) => t.exam_id === targetExam.exam_id);
  const prevTrend = trendIdx > 0 ? examTrends[trendIdx - 1] : null;
  const currentTrend = trendIdx >= 0 ? examTrends[trendIdx] : null;
  const avgRateDelta = prevTrend && currentTrend ? round1(currentTrend.avgRate - prevTrend.avgRate) : null;

  // Class stability across exams
  const classStabilityStd = examTrends.length >= 2 ? calcStats(examTrends.map((t) => t.avgRate)).stdDev : null;

  // Boxplot summary per subject (normalized %)
  const boxPlots = subjectStats.filter(s=>s.presentCount>0).map((s) => ({
    subject: s.subject,
    min: round1((s.min / s.rule.fullScore) * 100),
    q1: round1((s.q1 / s.rule.fullScore) * 100),
    median: round1((s.median / s.rule.fullScore) * 100),
    q3: round1((s.q3 / s.rule.fullScore) * 100),
    max: round1((s.max / s.rule.fullScore) * 100),
    raw: { min: s.min, q1: s.q1, median: s.median, q3: s.q3, max: s.max, fullScore: s.rule.fullScore }
  }));

  // Heatmap matrix with optional Z-score & Grade conversion
  const heatmap = studentSummaries
    .sort((a, b) => (b.summary.compositeRate || 0) - (a.summary.compositeRate || 0))
    .map((s, idx) => ({
      student_uid: s.student_uid,
      real_name: s.real_name,
      student_no: s.student_no,
      class_name: s.class_name,
      compositeRate: s.summary.compositeRate,
      zScore: calcZScore(s.summary.compositeRate, compositeStats.avg, compositeStats.stdDev),
      percentile: compN > 1 ? round1(((compN - idx) / compN) * 100) : 100,
      gradeLevel: toGradeLevel(s.summary.compositeRate),
      deltaPrev: s.deltaPrev,
      deltaHistMean: s.deltaHistMean,
      cells: subjects.map((sub) => {
        const sc = s.summary.subjects[sub];
        return {
          subject: sub,
          status: sc ? sc.status : 'MISSING',
          score: sc ? sc.score : null,
          rate: sc ? sc.rate : null
        };
      })
    }));

  const allKnowledgePoints = subjectStats.flatMap((st) =>
    st.knowledgePoints.map((kp) => ({ subject: st.subject, ...kp }))
  );

  // Structured 5-part Chinese class report (Facts / Trends / Phenomena / Suggestions / Limitations)
  const structuredReport = buildStructuredClassReport({
    exam: targetExam,
    resolvedClass,
    activeSubjectStat,
    compN,
    compositeStats,
    totalStats,
    maxPossibleTotal,
    compPassRate,
    compExcellentRate,
    compLowRate,
    compTargetRate,
    targetRate,
    totalAbsentRecords,
    strongestSubjects,
    weakestSubjects,
    avgRateDelta,
    prevExamTitle: prevTrend?.title || null,
    classStabilityStd,
    hasMixedFullScores,
    allKnowledgePoints,
    examCount: examTrends.length
  });

  return {
    empty: false,
    exam: targetExam,
    exams,
    authorizedClasses,
    selectedClass: resolvedClass,
    focusSubject,
    hasMixedFullScores,
    mixedFullScoreNote: hasMixedFullScores
      ? `本考包含不同满分学科（${distinctFullScores.join('分 / ')}分），跨科对比已按得分率(%)折算，跨考对比请结合试卷难度研判。`
      : null,
    scaleConversionRule: '标准分 Z = (个人得分率 - 班级均分率) / 班级标准差；百分位 = 本次有效参考中的相对位置；等级：A≥85%、B 75-84%、C 60-74%、D<60%。',
    eligibleStudentCount,
    overview: activeSubjectStat
      ? {
          mode: 'subject',
          label: activeSubjectStat.subject,
          fullScore: activeSubjectStat.rule.fullScore,
          presentCount: activeSubjectStat.presentCount,
          absentCount: activeSubjectStat.absentCount,
          avg: activeSubjectStat.avg,
          avgRate: activeSubjectStat.avgRate,
          max: activeSubjectStat.max,
          min: activeSubjectStat.min,
          q1: activeSubjectStat.q1,
          median: activeSubjectStat.median,
          q3: activeSubjectStat.q3,
          iqr: activeSubjectStat.iqr,
          stdDev: activeSubjectStat.stdDev,
          passRate: activeSubjectStat.passRate,
          excellentRate: activeSubjectStat.excellentRate,
          lowRate: activeSubjectStat.lowRate,
          targetAchievedRate: activeSubjectStat.targetAchievedRate,
          avgRateDelta:
            prevTrend?.subjects?.[activeSubjectStat.subject]
              ? round1(activeSubjectStat.avgRate - prevTrend.subjects[activeSubjectStat.subject].avgRate)
              : null
        }
      : {
          mode: 'all',
          label: '全科综合',
          fullScore: maxPossibleTotal,
          presentCount: compN,
          absentCount: totalAbsentRecords,
          avg: totalStats.avg,
          avgRate: compositeStats.avg,
          max: totalStats.max,
          min: totalStats.min,
          q1: compositeStats.q1,
          median: compositeStats.median,
          medianTotal: totalStats.median,
          q3: compositeStats.q3,
          iqr: compositeStats.iqr,
          stdDev: totalStats.stdDev,
          stdDevRate: compositeStats.stdDev,
          passRate: compPassRate,
          excellentRate: compExcellentRate,
          lowRate: compLowRate,
          targetAchievedRate: compTargetRate,
          avgRateDelta,
          classStabilityStd
        },
    distribution: activeSubjectStat ? activeSubjectStat.distribution : overallDistribution,
    subjectStats,
    boxPlots,
    strongestSubjects,
    weakestSubjects,
    examTrends,
    heatmap,
    knowledgePoints: activeSubjectStat ? activeSubjectStat.knowledgePoints : allKnowledgePoints,
    structuredReport,
    narrative: [
      `【数据事实】${structuredReport.facts}`,
      `【变化趋势】${structuredReport.trends}`,
      `【可能需关注现象】${structuredReport.phenomena}`,
      `【可执行教学建议】${structuredReport.suggestions}`,
      `【当前分析限制】${structuredReport.limitations}`
    ]
  };
}

function buildStructuredClassReport(ctx) {
  const scopeLabel = ctx.resolvedClass === 'ALL' ? '授权年级汇总' : ctx.resolvedClass;
  const stat = ctx.activeSubjectStat;
  const [firstPoint, secondPoint] = ctx.allKnowledgePoints;

  const facts = stat
    ? `${scopeLabel}「${ctx.exam.title}」${stat.subject}满分 ${stat.rule.fullScore} 分，实考 ${stat.presentCount} 人，另有 ${stat.absentCount} 人缺考或免考，不按 0 分计入统计。平均分为 ${stat.avg} 分，平均得分率为 ${stat.avgRate}%，中位数为 ${stat.median} 分。中间一半学生的成绩在 ${stat.q1} 至 ${stat.q3} 分之间，成绩分散程度（标准差）为 ${stat.stdDev} 分。及格率为 ${stat.passRate}%，优秀率为 ${stat.excellentRate}%，低分率为 ${stat.lowRate}%。本阶段的目标得分率为 ${ctx.targetRate}%，有 ${stat.targetAchievedRate}% 的学生达到这一目标。`
    : `${scopeLabel}「${ctx.exam.title}」共有 ${ctx.compN} 人纳入综合成绩统计。另有 ${ctx.totalAbsentRecords} 人次单科缺考或免考，相应记录已剔除。综合平均得分率为 ${ctx.compositeStats.avg}%，中位数为 ${ctx.compositeStats.median}%，中间一半学生的得分率跨度为 ${ctx.compositeStats.iqr} 个百分点，标准差为 ${ctx.compositeStats.stdDev} 个百分点。综合及格率为 ${ctx.compPassRate}%，优秀率为 ${ctx.compExcellentRate}%，低分率为 ${ctx.compLowRate}%。本阶段的目标得分率为 ${ctx.targetRate}%，有 ${ctx.compTargetRate}% 的学生达到这一目标。`;

  let trends;
  if (ctx.exam.allow_cross_exam_compare === false) {
    trends = '本次考试不与其他考试直接比较，暂不判断成绩的升降。';
  } else if (ctx.examCount < 2 || ctx.avgRateDelta == null) {
    trends = ctx.examCount === 1
      ? '目前只有 1 次考试成绩可供分析，还看不出成绩的变化趋势。'
      : '目前没有可用于前后比较的考试成绩，暂时无法判断变化趋势。';
  } else {
    const change = ctx.avgRateDelta > 0
      ? `提高了 ${ctx.avgRateDelta} 个百分点`
      : ctx.avgRateDelta < 0
        ? `下降了 ${Math.abs(ctx.avgRateDelta)} 个百分点`
        : '持平';

    trends = `与「${ctx.prevExamTitle}」相比，本次综合平均得分率${change}。近 ${ctx.examCount} 次考试的综合平均得分率标准差为 ${ctx.classStabilityStd} 个百分点。`;
  }

  const formatSubjects = (subjects) =>
    subjects.map((s) => `${s.subject}（${s.avgRate}%）`).join('、');

  const phenomena = [
    ctx.strongestSubjects.length && ctx.weakestSubjects.length
      ? `从本次各科平均得分率看，${formatSubjects(ctx.strongestSubjects)}相对较高，${formatSubjects(ctx.weakestSubjects)}相对较低。`
      : '',
    firstPoint
      ? `从小题得分情况看，${firstPoint.subject}「${firstPoint.knowledgePoint}」相关试题的失分率为 ${firstPoint.lossRate}%，有 ${firstPoint.weakStudents} 名学生在这部分的得分率低于 70%。`
      : '目前没有各小题对应的知识点和得分明细，只能看出各科的整体得分情况，还无法判断学生在哪些知识点上失分较多。'
  ].filter(Boolean).join('');

  let suggestions;
  if (firstPoint) {
    const formatPoint = (point) => `${point.subject}「${point.knowledgePoint}」`;
    const hasSecondPoint = secondPoint?.knowledgePoint &&
      (secondPoint.subject !== firstPoint.subject ||
        secondPoint.knowledgePoint !== firstPoint.knowledgePoint);

    const lessonPlan = hasSecondPoint
      ? `建议下周安排 2 节讲评课，第一节重点讲${formatPoint(firstPoint)}，第二节重点讲${formatPoint(secondPoint)}。每节课先让学生独立订正原题，再选几种有代表性的错法一起分析，最后换一道同类题当堂练习。`
      : `建议下周用 2 节课讲评${formatPoint(firstPoint)}。第一节课先让学生独立订正原题，再结合几份有代表性的答卷，找出容易出错的地方。第二节课换一组同类题让学生独立完成，针对仍然出错的地方再作讲解。`;

    suggestions = `${lessonPlan}课后可参考「教学干预」模块中的 7 类临时分组安排作业。原题仍有困难的学生先练基础题，能独立订正的学生再做变式题。随后安排一次 15 分钟的小测，看看哪些学生还会在同一处出错。`;
  } else {
    const weakSubject = ctx.weakestSubjects[0]?.subject;
    suggestions = `建议先${weakSubject ? `从${weakSubject}试卷入手，` : ''}翻看几份中低分学生的答卷，找出大家失分较多的基础题，看看错法是否相同。可按实际错题情况临时分组，给各组布置几道有针对性的基础题。下次课再换一道同类题，让学生独立完成，检查订正后是否真正掌握。`;
  }

  const limitations = [
    ctx.hasMixedFullScores ? '各科满分不同，比较各科成绩时已统一换算为得分率。' : '',
    ctx.exam.allow_cross_exam_compare === false
      ? '按本次考试的设置，成绩不能直接与其他考试比较。'
      : '不同次考试的试卷难度可能有差别，判断成绩变化时，还要结合教研组对试卷难度的分析。',
    '报告只反映学生在考试中的作答情况，不能仅凭考试成绩判断学生的学习态度、智力水平或心理状态。'
  ].filter(Boolean).join('');

  return { facts, trends, phenomena, suggestions, limitations };
}

function compareClasses(examId, subject, user = null) {
  const classes = listAllClasses(user);
  const resolvedExamId = examId || getLatestExamId();
  const rows = classes.map((cls) => {
    const st = subject && subject !== 'ALL'
      ? getSubjectStats(resolvedExamId, subject, { user, className: cls })
      : getClassAnalysis(resolvedExamId, 'ALL', { user, className: cls }).overview;
    return {
      className: cls,
      presentCount: st?.presentCount || 0,
      absentCount: st?.absentCount || 0,
      avg: st?.avg || 0,
      avgRate: st?.avgRate || 0,
      median: st?.median || 0,
      stdDev: st?.stdDev || 0,
      passRate: st?.passRate || 0,
      excellentRate: st?.excellentRate || 0
    };
  });
  return { examId: resolvedExamId, subject: subject || 'ALL', classes: rows };
}

function getStudentProfile(studentUid, examId = null, user = null) {
  const store = getAnalyticsStore();
  const pii = getStudentPii(studentUid);
  if (!pii) return null;
  if (user && !canAccessClass(user, pii.class_name)) return null;

  const exams = getSortedExams();
  if (!exams.length) return null;

  const targetExam = exams.find((e) => e.exam_id === examId) || exams[exams.length - 1];
  const history = exams
    .map((ex) => getStudentExamSummary(ex, studentUid, user))
    .filter((h) => h.presentSubjects > 0);

  const current = history.find((h) => h.exam_id === targetExam.exam_id);
  if (!current) {
    return { student: pii, exam:targetExam, insufficientData:true, history:history.map(h=>({exam_id:h.exam_id,title:h.exam_title,compositeRate:h.compositeRate})), message:'该生在所选考试中暂无有效实考成绩。请核实缺考、免考或遗漏录入。' };
  }

  const curIdx = history.findIndex((h) => h.exam_id === current.exam_id);
  const prev = curIdx > 0 ? history[curIdx - 1] : null;
  const histMeanRate = round1(history.reduce((a, h) => a + h.compositeRate, 0) / history.length);
  const deltaVsHistMean = round1(current.compositeRate - histMeanRate);

  const examSubs = getScopedSubjects(targetExam, user);
  const classSubStats = {};
  examSubs.forEach((sub) => {
    const st = getSubjectStats(targetExam.exam_id, sub, { user, className: pii.class_name });
    if (st) classSubStats[sub] = st;
  });

  const subjectDetails = examSubs.map((sub) => {
    const curSub = current.subjects[sub];
    const prevSub = prev?.subjects?.[sub];
    const clsSt = classSubStats[sub];
    const deltaScore = curSub?.status === 'PRESENT' && prevSub?.status === 'PRESENT' ? round1(curSub.score - prevSub.score) : null;
    const deltaRate = curSub?.status === 'PRESENT' && prevSub?.status === 'PRESENT' ? round1(curSub.rate - prevSub.rate) : null;
    return {
      subject: sub,
      status: curSub?.status || 'ABSENT',
      score: curSub?.score ?? null,
      fullScore:curSub?.fullScore??v44ActualRule(sub,targetExam).fullScore,
      rate: curSub?.rate ?? null,
      prevScore: prevSub?.status === 'PRESENT' ? prevSub.score : null,
      deltaScore,
      deltaRate,
      classAvgRate: clsSt?.avgRate ?? null,
      classMedian: clsSt?.median ?? null,
      vsClassRate: curSub?.rate != null && clsSt ? round1(curSub.rate - clsSt.avgRate) : null
    };
  });

  const presentSubDetails = subjectDetails.filter((d) => d.status === 'PRESENT');
  const sortedSubs = [...presentSubDetails].sort((a, b) => b.rate - a.rate);
  const strongSubjects = sortedSubs.slice(0, 2);
  const weakSubjects = [...sortedSubs].reverse().slice(0, 2);

  const subRates = presentSubDetails.map((d) => d.rate);
  const balanceStats = calcStats(subRates);
  const balanceSpread = subRates.length >= 2 ? round1(balanceStats.max - balanceStats.min) : 0;
  const balanceLevel =
    subRates.length < 2 ? '单科授权数据（不评均衡度）' : balanceStats.stdDev <= 6 ? '均衡发展' : balanceStats.stdDev <= 12 ? '轻度分化' : '存在明显学科不均衡';

  const histRates = history.map((h) => h.compositeRate);
  const stability =
    history.length < 2
      ? { sufficient: false, stdDev: null, label: '历史考试次数不足（少于2次），暂不评估稳定性' }
      : (() => {
          const stStats = calcStats(histRates);
          return { sufficient: true, stdDev: stStats.stdDev, label: stStats.stdDev <= 4 ? '表现稳定' : stStats.stdDev <= 8 ? '小幅正常波动' : '跨次波动偏大' };
        })();

  const allowedSubSet = new Set(examSubs);
  const qRows = store.questionScores.filter(
    (q) => q.exam_id === current.exam_id && q.student_uid === studentUid && allowedSubSet.has(q.subject)
  );
  const knowledgeMastery = qRows
    .map((q) => ({
      subject: q.subject,
      questionNo: q.question_no,
      questionType: q.question_type || '解答题',
      knowledgePoint: q.knowledge_point,
      score: q.score,
      fullScore: q.full_score,
      masteryRate: round1((q.score / q.full_score) * 100),
      lostScore: round1(q.full_score - q.score)
    }))
    .sort((a, b) => a.masteryRate - b.masteryRate);

  const masteredKps = knowledgeMastery.filter((k) => k.masteryRate >= 80);
  const pendingKps = knowledgeMastery.filter((k) => k.masteryRate < 80);

  // Stage goals + automatic achievement check
  const goals = (store.stageGoals || [])
    .filter((g) => g.student_uid === studentUid && (g.subject === 'ALL' || allowedSubSet.has(g.subject)))
    .map((g) => {
      const actual = g.subject === 'ALL'
        ? current.compositeRate
        : current.subjects[g.subject]?.score ?? null;
      const achieved = actual !== null && actual >= g.target_value;
      return { ...g, actual_value: actual, achieved };
    });

  // Linked interventions, communications & growth notes
  const interventions = (store.interventions || []).filter((it) => it.student_uids.includes(studentUid));
  const communications = (store.communications || []).filter((c) => c.student_uid === studentUid);
  const growthNotes = (store.studentGrowthNotes || []).filter((g) => g.student_uid === studentUid);

  const compositeDelta = prev ? round1(current.compositeRate - prev.compositeRate) : null;
  const highlights = [];
  if (compositeDelta !== null && compositeDelta > 0) {
    highlights.push(`本次综合得分率 ${current.compositeRate}%，较「${prev.exam_title}」提升 +${compositeDelta}%（较个人历史均分率 ${deltaVsHistMean >= 0 ? '+' : ''}${deltaVsHistMean}%）。`);
  }
  if (strongSubjects.length) {
    highlights.push(`优势学科表现稳健：${strongSubjects.map((s) => `${s.subject}（${s.score}/${s.fullScore}，得分率 ${s.rate}%）`).join('、')}。`);
  }
  if (masteredKps.length) {
    highlights.push(`已扎实掌握知识点：${masteredKps.slice(-2).map((k) => `${k.knowledgePoint}(${k.masteryRate}%)`).join('、')}。`);
  }
  if (!highlights.length) highlights.push('顺利完成本次测评，基础作答规范度保持平稳。');

  const concerns = [];
  if (current.absentDetails.length) {
    concerns.push(`本次存在特殊参考状态：${current.absentDetails.map((a) => `${a.subject}(${a.status === 'EXEMPT' ? '免考' : a.status === 'NO_SUBMIT' ? '未交卷' : '缺考'})`).join('、')}，均未按0分计入统计。`);
  }
  const droppedSubs = presentSubDetails.filter((d) => d.deltaRate !== null && d.deltaRate <= -7);
  if (droppedSubs.length) {
    concerns.push(`单科较上次明显回落：${droppedSubs.map((d) => `${d.subject} ${d.prevScore}→${d.score}（${d.deltaScore}分）`).join('、')}。`);
  }
  if (pendingKps.length) {
    concerns.push(`高频失分/待巩固知识点：${pendingKps.slice(0, 2).map((k) => `${k.knowledgePoint}(${k.questionNo} 扣${k.lostScore}分)`).join('、')}。`);
  }
  if (!concerns.length && weakSubjects.length) {
    concerns.push(`下一阶段可优先在相对偏弱的「${weakSubjects[0].subject}」（得分率 ${weakSubjects[0].rate}%）上争取突破。`);
  }

  const primaryWeak = weakSubjects[0];
  const suggestions = [
    primaryWeak
      ? `针对「${primaryWeak.subject}」每天安排 15 分钟错题重做，重点稳住基础与中档得分。`
      : '保持现有复习节奏，每周做一次限时小测保持手感。',
    pendingKps.length
      ? `优先练习「${pendingKps[0].knowledgePoint}」（${pendingKps[0].questionType}），先复述思路再完成 3 道变式题。`
      : '当前未导入小题知识点明细，建议结合纸质试卷圈出失分题型定向复盘（未导入小题知识点明细）。',
    goals.length
      ? `持续跟进已设阶段目标：${goals[0].subject} → ${goals[0].target_value}（当前 ${goals[0].actual_value ?? '待测'}，${goals[0].achieved ? '已达成' : '推进中'}）。`
      : `建议为「${primaryWeak?.subject || '综合表现'}」设定下一次月考提升 5% 的阶段小目标。`
  ];

  return {
    student: pii,
    exam: targetExam,
    current,
    prev,
    compositeDelta,
    histMeanRate,
    deltaVsHistMean,
    tier: current.compositeRate >= 85 ? '优势拓展（临时）' : current.compositeRate >= 70 ? '重点提升（临时）' : '基础巩固（临时）',
    history: history.map((h) => ({ exam_id: h.exam_id, title: h.exam_title, exam_date: h.exam_date, totalScore: h.totalScore, totalFull: h.totalFull, compositeRate: h.compositeRate })),
    subjectDetails,
    strongSubjects,
    weakSubjects,
    balance: { stdDev: balanceStats.stdDev, spread: balanceSpread, label: balanceLevel },
    stability,
    knowledgeMastery,
    masteredKps,
    pendingKps,
    hasQuestionData: knowledgeMastery.length > 0,
    goals,
    interventions,
    communications,
    growthNotes,
    highlights,
    concerns,
    suggestions,
    ethicsNotice: '本画像严格基于客观成绩与小题数据生成，不凭分数推断学习态度、智力、心理状态、家庭情况或人格特征；分组仅为临时教学安排。'
  };
}

function listStudentsOverview(examId = null, { user = null, className = 'ALL' } = {}) {
  const exams = getSortedExams();
  const targetExam = exams.find((e) => e.exam_id === examId) || exams[exams.length - 1];
  if (!targetExam) return [];

  const alerts = computeAlerts(targetExam.exam_id, { user, className }).alerts;
  const alertMap = new Map();
  alerts.forEach((a) => {
    if (a.actionStatus === 'DISMISSED') return;
    if (!a.student_uid) return;
    if (!alertMap.has(a.student_uid)) alertMap.set(a.student_uid, []);
    alertMap.get(a.student_uid).push(a.typeLabel);
  });

  const targetIdx = exams.findIndex((e) => e.exam_id === targetExam.exam_id);
  const prevExam = targetIdx > 0 ? exams[targetIdx - 1] : null;

  return getScopedStudents(user, className).map((pii) => {
    const cur = getStudentExamSummary(targetExam, pii.student_uid, user);
    const prev = prevExam ? getStudentExamSummary(prevExam, pii.student_uid, user) : null;
    const deltaRate = cur.compositeRate !== null && prev?.compositeRate !== null && prev?.compositeRate !== undefined
      ? round1(cur.compositeRate - prev.compositeRate)
      : null;

    return {
      ...pii,
      totalScore: cur.totalScore,
      totalFull: cur.totalFull,
      compositeRate: cur.compositeRate,
      deltaRate,
      absentSubjects: cur.absentSubjects,
      subjects: cur.subjects,
      tier: cur.compositeRate === null ? '无本次记录' : cur.compositeRate >= 85 ? '优势拓展' : cur.compositeRate >= 70 ? '重点提升' : '基础巩固',
      alertBadges: alertMap.get(pii.student_uid) || []
    };
  });
}

function computeAlerts(examId = null, { user = null, className = 'ALL' } = {}) {
  const store = getAnalyticsStore();
  const exams = getSortedExams();
  if (!exams.length) return { exam: null, thresholds: store.settings.alertThresholds, summary: { total: 0, active: 0, high: 0, medium: 0, positive: 0 }, alerts: [] };

  const targetExam = exams.find((e) => e.exam_id === examId) || exams[exams.length - 1];
  const targetIdx = exams.findIndex((e) => e.exam_id === targetExam.exam_id);
  const th = store.settings.alertThresholds;
  const muted = new Set(th.muteTypes || []);
  const students = getScopedStudents(user, className);
  const expiresAt = new Date(Date.now() + 21 * 86400000).toISOString().slice(0, 10);

  const currentRates = students
    .map((s) => ({ uid: s.student_uid, rate: getStudentExamSummary(targetExam, s.student_uid, user).compositeRate }))
    .filter((x) => x.rate !== null)
    .sort((a, b) => b.rate - a.rate);
  const top20CutoffRate = currentRates[Math.max(0, Math.floor(currentRates.length * 0.2) - 1)]?.rate ?? 90;

  const alerts = [];
  const pushAlert = (student, type, typeLabel, severity, triggerRule, timeWindow, evidence, attention, measures) => {
    if (muted.has(type)) return;
    const key = `${targetExam.exam_id}:${student ? student.student_uid : 'CLASS@'+className}:${type}`;
    const savedAction = store.alertActions[key] || { status:'ACTIVE',note:'',due_date:'',snooze_until:'' };
    const todayLocal=new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);
    const action=savedAction.status==='SNOOZED'&&(!savedAction.snooze_until||savedAction.snooze_until<=todayLocal)?{...savedAction,status:'ACTIVE'}:savedAction;
    alerts.push({
      alertKey: key,
      exam_id: targetExam.exam_id,
      student_uid: student?.student_uid || null,
      real_name: student?.real_name || (className === 'ALL' ? '班级整体' : className),
      class_name: student?.class_name || className,
      student_no: student?.student_no || '',
      type,
      typeLabel,
      severity,
      triggerRule,
      timeWindow,
      expiresAt,
      evidence,
      attention,
      measures,
      actionStatus: action.status,
      actionNote: action.note || '',
      dueDate: action.due_date || '',
      snoozeUntil: action.snooze_until || ''
    });
  };

  students.forEach((student) => {
    const hist = exams
      .slice(0, targetIdx + 1)
      .map((ex) => getStudentExamSummary(ex, student.student_uid, user))
      .filter((h) => h.compositeRate !== null);

    // 长期没有成绩记录
    if (exams.length >= 2 && (!hist.length || hist[hist.length - 1].exam_id !== targetExam.exam_id)) {
      pushAlert(
        student, 'missing_recent_records', '长期无成绩记录', 'medium',
        '最近考试缺失全部有效成绩记录',
        `截至 ${targetExam.exam_date}`,
        `该生在「${targetExam.title}」无有效实考记录（历史有效考次 ${hist.length} 次）。`,
        '核实学生是否因病休学、请假或转班漏登，避免学情档案断档。',
        ['核对考务缺考/请假名单，确认是否需补考或更新学籍状态']
      );
      return;
    }

    if (!hist.length) return;
    const cur = hist[hist.length - 1];
    const prev = hist.length >= 2 ? hist[hist.length - 2] : null;
    const timeWin = hist.length >= 2 ? `${hist[0].exam_date} 至 ${cur.exam_date}` : cur.exam_date;

    // 1. 成绩连续下降
    if (hist.length >= th.continuousDropExams + 1) {
      const slice = hist.slice(-(th.continuousDropExams + 1));
      let allDrop = true;
      for (let i = 1; i < slice.length; i++) if (!(slice[i].compositeRate < slice[i - 1].compositeRate)) allDrop = false;
      const totalDrop = round1(slice[0].compositeRate - slice[slice.length - 1].compositeRate);
      if (allDrop && totalDrop >= th.continuousDropRate) {
        pushAlert(
          student, 'continuous_drop', '成绩连续下降', 'high',
          `连续 ${th.continuousDropExams} 次下降且累计降幅 ≥ ${th.continuousDropRate}%`,
          timeWin,
          `近 ${slice.length} 次综合得分率：${slice.map((x) => `${x.exam_title} ${x.compositeRate}%`).join(' → ')}（累计 -${totalDrop}%）${cur.compositeRate < 60 ? '，且当前已低于及格线' : ''}。`,
          '连续多轮成绩回落，优先排查近期知识章节衔接断层。',
          ['约谈学生对照近两次试卷定位失分板块', '安排基础巩固小组面批', '以客观温和方式与家长同步具体薄弱点']
        );
      }
    }

    // 2. 单科明显波动
    if (prev) {
      Object.values(cur.subjects).forEach((s) => {
        const ps = prev.subjects[s.subject];
        if (s.status === 'PRESENT' && ps?.status === 'PRESENT') {
          const dropRate = round1(ps.rate - s.rate);
          if (dropRate >= th.singleSubjectDropRate) {
            pushAlert(
              student, `subject_drop_${s.subject}`, `单科明显波动（${s.subject}）`, 'high',
              `单科得分率较上次下降 ≥ ${th.singleSubjectDropRate}%`,
              `${prev.exam_date} → ${cur.exam_date}`,
              `${s.subject}由「${prev.exam_title}」${ps.score}/${ps.fullScore}(${ps.rate}%) 降至本次 ${s.score}/${s.fullScore}(${s.rate}%)，降幅 -${dropRate}%。`,
              `聚焦核查「${s.subject}」新学章节理解度或答题时间分配。`,
              [`抽查该生${s.subject}大题失分步骤并安排3道变式巩固`]
            );
          }
        }
      });
    }

    // 3. 学科发展不均衡
    const presSubs = Object.values(cur.subjects).filter((s) => s.status === 'PRESENT');
    if (presSubs.length >= 2) {
      const sorted = [...presSubs].sort((a, b) => b.rate - a.rate);
      const spread = round1(sorted[0].rate - sorted[sorted.length - 1].rate);
      if (spread >= th.imbalanceSpreadRate) {
        pushAlert(
          student, 'subject_imbalance', '学科发展不均衡', 'medium',
          `同次考试最高与最低学科得分率极差 ≥ ${th.imbalanceSpreadRate}%`,
          cur.exam_date,
          `优势科「${sorted[0].subject}」${sorted[0].rate}%，薄弱科「${sorted[sorted.length - 1].subject}」${sorted[sorted.length - 1].rate}%，极差 ${spread}%。`,
          `保护优势学科信心的同时防止「${sorted[sorted.length - 1].subject}」持续拖累。`,
          [`在「${sorted[sorted.length - 1].subject}」先保基础题得分，迁移优势科复盘习惯`]
        );
      }
    }

    // 4. 接近及格线或阶段目标
    const nearSub = presSubs.find((s) => {
      const rule = getSubjectRule(s.subject, s.fullScore);
      const passRate = (rule.passScore / s.fullScore) * 100;
      const excRate = (rule.excellentScore / s.fullScore) * 100;
      return Math.abs(s.rate - passRate) <= th.nearPassMarginRate || (excRate - s.rate > 0 && excRate - s.rate <= th.nearExcellentMarginRate);
    });
    if (nearSub) {
      const rule = getSubjectRule(nearSub.subject, nearSub.fullScore);
      const nearPass = Math.abs(nearSub.score - rule.passScore) <= Math.ceil(nearSub.fullScore * 0.05);
      pushAlert(
        student, 'near_threshold', nearPass ? '接近及格线' : '接近阶段目标线', 'medium',
        `距及格线 ±${th.nearPassMarginRate}% 或距优秀线 ≤${th.nearExcellentMarginRate}%`,
        cur.exam_date,
        `${nearSub.subject}得分 ${nearSub.score}/${nearSub.fullScore}，距${nearPass ? `及格线(${rule.passScore})` : `优秀线(${rule.excellentScore})`}仅差 ${Math.abs(nearSub.score - (nearPass ? rule.passScore : rule.excellentScore))} 分。`,
        '属于近期高性价比提分窗口，及时点拨最易跨线建立信心。',
        [`圈出${nearSub.subject}试卷中最易拿回的 5–8 分基础失误题并复测`]
      );
    }

    // 5. 持续进步但易被忽略
    if (hist.length >= 3) {
      const last3 = hist.slice(-3);
      const gain = round1(last3[2].compositeRate - last3[0].compositeRate);
      if (last3[2].compositeRate > last3[1].compositeRate && last3[1].compositeRate > last3[0].compositeRate && gain >= th.quietImproverMinGainRate && cur.compositeRate < top20CutoffRate) {
        pushAlert(
          student, 'quiet_improver', '持续进步（易被忽略）', 'positive',
          `连续进步累计 ≥ ${th.quietImproverMinGainRate}% 且处于中游`,
          timeWin,
          `近三次综合得分率 ${last3.map((x) => x.compositeRate + '%').join(' → ')}（累计 +${gain}%），处于班级中游。`,
          '值得班主任主动点名表扬，强化学习正向循环。',
          ['发送一条基于真实提分数据的肯定微信给家长']
        );
      }
    }

    // 6. 多次表现不稳定
    if (hist.length >= 3) {
      const st = calcStats(hist.map((h) => h.compositeRate));
      if (st.stdDev >= th.instabilityStdRate) {
        pushAlert(
          student, 'unstable_performance', '多次表现不稳定', 'medium',
          `近3次以上综合得分率标准差 ≥ ${th.instabilityStdRate}%`,
          timeWin,
          `近 ${hist.length} 次综合得分率为 ${hist.map((h) => h.compositeRate + '%').join(' / ')}，标准差 ${st.stdDev}%。`,
          '起伏偏大通常与答题节奏或知识薄弱点随机暴露有关。',
          ['建立“先保基础、最后10分钟专查计算与漏答”的固定考试流程']
        );
      }
    }
  });

  // 7. 某一知识点集中失分（班级级）
  const allowedSubs = getScopedSubjects(targetExam, user);
  allowedSubs.forEach((sub) => {
    const st = getSubjectStats(targetExam.exam_id, sub, { user, className });
    st?.knowledgePoints?.forEach((kp) => {
      if (kp.lossRate >= (th.kpConcentrationLossRate || 38)) {
        pushAlert(
          null, `kp_loss_${sub}_${kp.knowledgePoint}`, `知识点集中失分（${sub}）`, 'high',
          `班级知识点平均失分率 ≥ ${th.kpConcentrationLossRate || 38}%`,
          targetExam.exam_date,
          `${sub}「${kp.knowledgePoint}」（${kp.questionNo}）班级失分率达 ${kp.lossRate}%，共 ${kp.weakStudents} 人掌握率低于 70%。`,
          '属于全班共性教学短板，需优先安排课堂微专题复盘。',
          [`下周安排 1–2 节「${kp.knowledgePoint}」专项讲评与变式小测`]
        );
      }
    });
  });

  // 8. 教学干预长期未跟进
  (store.interventions || [])
    .filter((it) => it.status === 'ONGOING' && (!user || canAccessClass(user,it.class_name)) && (className==='ALL'||it.class_name===className))
    .forEach((it) => {
      const days = Math.floor((Date.now() - new Date(it.intervention_date).getTime()) / 86400000);
      if (days >= 14) {
        pushAlert(
          null, `intervention_overdue_${it.intervention_id}`, '教学干预待跟进评估', 'medium',
          '进行中的教学干预超过 14 天未更新结果',
          `${it.intervention_date} 至今（${days}天）`,
          `「${it.intervention_type}」（${it.subject || '综合'}，涉及 ${it.student_uids.length} 人）已推进 ${days} 天，尚未标记阶段评估结论。`,
          '建议结合最新测验结果评估干预是否有效，及时调整措施。',
          ['前往「教学干预」查看前后成绩对比并更新跟进备注']
        );
      }
    });

  // 9. 家校沟通任务未完成（高关注学生尚未生成/审核沟通）
  const highAlertUids = [...new Set(alerts.filter((a) => a.severity === 'high' && a.student_uid).map((a) => a.student_uid))];
  const completedCommUids = new Set(
    (store.communications || [])
      .filter((c) => c.exam_id === targetExam.exam_id && ['已审核', '已复制', '已手动发送', '已跟进'].includes(c.workflow_status))
      .map((c) => c.student_uid)
  );
  const pendingCommUids = highAlertUids.filter((uid) => !completedCommUids.has(uid));
  if (pendingCommUids.length) {
    const names = pendingCommUids.slice(0, 4).map((uid) => getStudentPii(uid)?.real_name || uid).join('、');
    pushAlert(
      null, 'pending_parent_comms', '家校沟通待完成', 'medium',
      '高关注预警学生尚未完成沟通审核',
      targetExam.exam_date,
      `本次有 ${pendingCommUids.length} 位重点关注学生（如 ${names}）尚未完成家校沟通审核。`,
      '建议优先为波动较大或连续下降学生生成温和客观的一对一反馈。',
      ['前往「家校沟通」按高关注名单批量生成并逐条审核']
    );
  }

  const sevOrder = { high: 0, medium: 1, positive: 2 };
  alerts.sort((a, b) => sevOrder[a.severity] - sevOrder[b.severity]);

  return {
    exam: targetExam,
    thresholds: th,
    summary: {
      total: alerts.length,
      active: alerts.filter((a) => a.actionStatus === 'ACTIVE').length,
      high: alerts.filter((a) => a.severity === 'high').length,
      medium: alerts.filter((a) => a.severity === 'medium').length,
      positive: alerts.filter((a) => a.severity === 'positive').length
    },
    alerts
  };
}


/* V4.4 selected-exam aggregation. Only selected, authorized records enter statistics. */
function getSelectedExamAnalysis(examIds,focusSubject='ALL',{user,className='ALL'}={}){
 const store=getAnalyticsStore(),ids=[...new Set(examIds||[])];
 if(ids.length<2)throw new Error('请至少选择两次考试');
 if(focusSubject!=='ALL'&&!canAccessSubject(user,focusSubject))throw new Error('当前身份无权分析所选学科');
 if(className!=='ALL'&&!canAccessClass(user,className))throw new Error('当前身份无权查看所选班级');
 const auth=new Set(listAllClasses(user)),scopeClasses=className==='ALL'?auth:new Set([className]);
 const exams=getSortedExams().filter(e=>ids.includes(e.exam_id));if(exams.length!==ids.length)throw new Error('选择的考试已删除，请重新选择');
 for(const e of exams){const classes=e.classes?.length?e.classes:[e.class_name];if(!classes.some(c=>scopeClasses.has(c)))throw new Error('所选考试不属于当前班级范围');if(e.allow_cross_exam_compare===false)throw new Error('「'+e.title+'」已关闭跨考对比，请重新选择')}
 const roster=getScopedStudents(user,className),byStudent=new Map(),subjectMap=new Map(),kpMap=new Map(),allObs=[],examRows=[];
 const round=n=>n==null?null:round1(n),mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null,ratio=(n,d)=>d?round1(n/d*100):null;
 const target=Number(store.settings.analysisRules?.targetScoreRate)||80;
 const qByExam=new Map(),scoreByExam=new Map();for(const id of ids){qByExam.set(id,[]);scoreByExam.set(id,new Map())}
 for(const x of store.scores||[]){const m=scoreByExam.get(x.exam_id);if(m)m.set(x.student_uid+'\u0000'+x.subject,x)}
 for(const q of store.questionScores||[]){const m=qByExam.get(q.exam_id);if(m)m.push(q)}
 for(const exam of exams){
  const classes=new Set(exam.classes?.length?exam.classes:[exam.class_name]);
  const authorizedSubs=getScopedSubjects(exam,user);
  const subs=focusSubject==='ALL'?authorizedSubs:authorizedSubs.filter(s=>s===focusSubject);
  const eligible=roster.filter(s=>classes.has(s.class_name));const records=scoreByExam.get(exam.exam_id);
  const obs=[];let missing=0,nonPresent=0,partial=0,invalid=0;
  const validPairs=new Set(),actualFull=[];
  if(!subs.length){examRows.push({examId:exam.exam_id,title:exam.title,date:exam.exam_date,subjects:[],expected:0,valid:0,missing:0,nonPresent:0,partial:0,meanRate:null,passRate:null,excellentRate:null,lowRate:null,targetRate:null,status:'所选学科未开考或不在授权范围',fullScores:[]});continue}
  function subjectRule(sub){const full=Number(exam.subjects[sub]);const cfg=getSubjectRule(sub,full);const configFull=Number(cfg.fullScore)||full;return {full,weight:Number(cfg.weight)>0?Number(cfg.weight):1,pass:Number(cfg.passScore)/configFull*100,excellent:Number(cfg.excellentScore)/configFull*100,low:Number(cfg.lowScore)/configFull*100}}
  const rules=new Map(subs.map(s=>[s,subjectRule(s)]));subs.forEach(s=>actualFull.push(s+' '+rules.get(s).full+'分'));
  for(const st of eligible){
   let rec=byStudent.get(st.student_uid);if(!rec){rec={uid:st.student_uid,name:st.real_name,className:st.class_name,values:{}};byStudent.set(st.student_uid,rec)}
   const valid=[],statuses=[];
   for(const sub of subs){
    const r=records.get(st.student_uid+'\u0000'+sub),rule=rules.get(sub),score=r?.score==null||r?.score===''?null:Number(r.score);
    let agg=subjectMap.get(sub);if(!agg){agg={subject:sub,fulls:new Set(),valid:0,missing:0,nonPresent:0,invalid:0,values:[],passed:0,excellent:0,low:0};subjectMap.set(sub,agg)}agg.fulls.add(rule.full);
    if(!r){agg.missing++;statuses.push('missing');continue}
    if(r.status!=='PRESENT'){agg.nonPresent++;statuses.push(r.status);continue}
    if(score==null||!Number.isFinite(score)||!Number.isFinite(rule.full)||rule.full<=0||score<0||score>rule.full){agg.invalid++;statuses.push('invalid');continue}
    const rate=score/rule.full*100;agg.valid++;agg.values.push(rate);agg.passed+=+(rate+1e-9>=rule.pass);agg.excellent+=+(rate+1e-9>=rule.excellent);agg.low+=+(rate+1e-9<rule.low);validPairs.add(st.student_uid+'\u0000'+sub);
    valid.push({rate,rule,score,sub});statuses.push('valid')
   }
   if(!valid.length){const status=statuses.includes('invalid')?'成绩待核实':statuses.some(x=>x!=='missing')?'缺考 / 免考 / 未交卷':'未录入';if(status==='成绩待核实')invalid++;else if(status==='未录入')missing++;else nonPresent++;rec.values[exam.exam_id]={rate:null,status};continue}
   if(valid.length<subs.length)partial++;
   const rate=focusSubject==='ALL'?valid.reduce((n,x)=>n+x.rate*x.rule.weight,0)/valid.reduce((n,x)=>n+x.rule.weight,0):valid[0].rate;
   const rule=focusSubject==='ALL'?{pass:60,excellent:85,low:45}:valid[0].rule;
   const entry={uid:st.student_uid,name:st.real_name,className:st.class_name,examId:exam.exam_id,examTitle:exam.title,rate,passed:rate+1e-9>=rule.pass,excellent:rate+1e-9>=rule.excellent,low:rate+1e-9<rule.low,target:rate+1e-9>=target};
   obs.push(entry);allObs.push(entry);rec.values[exam.exam_id]={rate:round(rate),status:valid.length<subs.length?'部分科目实考':'实考',raw:focusSubject==='ALL'?null:valid[0].score,full:focusSubject==='ALL'?null:valid[0].rule.full}
  }
  for(const q of qByExam.get(exam.exam_id)){
   if(!validPairs.has(q.student_uid+'\u0000'+q.subject))continue;const full=Number(q.full_score),score=q.score==null||q.score===''?null:Number(q.score);if(!Number.isFinite(full)||full<=0||score==null||!Number.isFinite(score)||score<0||score>full)continue;
   const type=q.question_type||'未标注题型',topic=q.knowledge_point||'未标注知识点',key=[q.subject,type,topic].join('\u0000');
   let k=kpMap.get(key);if(!k){k={subject:q.subject,type,topic,score:0,full:0,items:0,exams:new Set(),weak:new Set()};kpMap.set(key,k)}
   k.score+=score;k.full+=full;k.items++;k.exams.add(exam.exam_id);if(score/full<.7)k.weak.add(q.student_uid)
  }
  const n=obs.length;examRows.push({examId:exam.exam_id,title:exam.title,date:exam.exam_date,subjects:subs,fullScores:actualFull,expected:eligible.length,valid:n,missing,nonPresent,invalid,partial,meanRate:round(mean(obs.map(x=>x.rate))),passRate:ratio(obs.filter(x=>x.passed).length,n),excellentRate:ratio(obs.filter(x=>x.excellent).length,n),lowRate:ratio(obs.filter(x=>x.low).length,n),targetRate:ratio(obs.filter(x=>x.target).length,n),status:n?'有效成绩':'暂无有效成绩'})
 }
 const n=allObs.length;
 const overall={examCount:exams.length,validExamCount:examRows.filter(x=>x.valid>0).length,valid:n,uniqueValid:new Set(allObs.map(x=>x.uid)).size,expected:examRows.reduce((n,x)=>n+x.expected,0),missing:examRows.reduce((n,x)=>n+x.missing,0),nonPresent:examRows.reduce((n,x)=>n+x.nonPresent,0),invalid:examRows.reduce((n,x)=>n+(x.invalid||0),0),partial:examRows.reduce((n,x)=>n+x.partial,0),meanRate:round(mean(allObs.map(x=>x.rate))),passRate:ratio(allObs.filter(x=>x.passed).length,n),excellentRate:ratio(allObs.filter(x=>x.excellent).length,n),lowRate:ratio(allObs.filter(x=>x.low).length,n),targetRate:ratio(allObs.filter(x=>x.target).length,n),target};
 const distribution=[['低于60%',0,60],['60–69%',60,70],['70–79%',70,80],['80–89%',80,90],['90–99%',90,100],['满分',100,101]].map(([label,min,max])=>{const records=allObs.filter(r=>r.rate>=min&&r.rate<max).map(r=>({uid:r.uid,name:r.name,className:r.className,examId:r.examId,examTitle:r.examTitle,rate:round(r.rate)}));const count=records.length;return {label,count,ratio:ratio(count,n),records}});
 const subjects=[...subjectMap.values()].map(x=>({subject:x.subject,fullScores:[...x.fulls].sort((a,b)=>a-b),valid:x.valid,missing:x.missing,nonPresent:x.nonPresent,invalid:x.invalid,meanRate:round(mean(x.values)),passRate:ratio(x.passed,x.valid),excellentRate:ratio(x.excellent,x.valid),lowRate:ratio(x.low,x.valid)}));
 const knowledge=[...kpMap.values()].map(k=>({subject:k.subject,type:k.type,topic:k.topic,items:k.items,examCount:k.exams.size,lossRate:round1((1-k.score/k.full)*100),weakStudents:k.weak.size})).sort((a,b)=>b.lossRate-a.lossRate);
 const students=[...byStudent.values()].map(r=>{const vals=exams.map(e=>{const v=r.values[e.exam_id];return v?{...v,examId:e.exam_id}:{examId:e.exam_id,rate:null,status:'该次未开考 / 不属参考班级'}});const valid=vals.filter(x=>x.rate!=null);return {...r,values:vals,valid:valid.length,meanRate:round(mean(valid.map(x=>x.rate))),delta:valid.length>1?round(valid.at(-1).rate-valid[0].rate):null}}).sort((a,b)=>b.valid-a.valid||((b.meanRate??-1)-(a.meanRate??-1)));
 return {examRows,overall,distribution,subjects,knowledge,students,examIds:exams.map(e=>e.exam_id),subject:focusSubject,className,method:'按各场实际满分折算得分率；同一学生每次有效参考计1人次；全科按已实考授权科目权重汇总。缺考、免考、未录入和异常不计0分。'}
}


export {  round1, round2, calcQuartiles, calcStats, toGradeLevel, calcZScore, getSortedExams, getLatestExamId, listAllClasses, getStudentExamSummary, getSubjectStats, getClassAnalysis, getSelectedExamAnalysis, compareClasses, getStudentProfile, listStudentsOverview, computeAlerts  };
