import { appendAuditLog, getStudentPii } from '../db/store.js';

export const ROLE_DEFINITIONS = {
  school_admin: {
    code: 'school_admin',
    name: '学校管理员',
    desc: '管理学校账号、角色权限、班级学科、系统设置与全校数据',
    canManageUsers: true,
    canEditSettings: true,
    canCompareClasses: true,
    canImport: true
  },
  grade_lead: {
    code: 'grade_lead',
    name: '年级组长',
    desc: '查看授权年级的跨班汇总、学科对比与年级质量报告',
    canManageUsers: false,
    canEditSettings: true,
    canCompareClasses: true,
    canImport: true
  },
  homeroom_teacher: {
    code: 'homeroom_teacher',
    name: '班主任',
    desc: '管理授权班级的日常事务、全科成绩分析、学生档案、教学干预与家校沟通',
    canManageUsers: false,
    canEditSettings: true,
    canCompareClasses: false,
    canImport: true
  },
  subject_teacher: {
    code: 'subject_teacher',
    name: '学科教师',
    desc: '查看所任班级及授权学科的成绩分析、知识点与家校沟通内容，隔离非授权范围',
    canManageUsers: false,
    canEditSettings: false,
    canCompareClasses: false,
    canImport: true
  },
  teacher: {
    code: 'teacher',
    name: '普通教师',
    desc: '查看个人负责班级与学科的教学和成绩数据',
    canManageUsers: false,
    canEditSettings: false,
    canCompareClasses: false,
    canImport: true
  }
};

export function hydrateUserPermissions(userRow, activeRoleCode = '') {
  if (!userRow) return null;
  const profiles = Array.isArray(userRow.role_profiles) ? userRow.role_profiles : [];
  if (profiles.length > 0) {
    const profile = profiles.find((p) => p.role_code === activeRoleCode) || profiles[0];
    return {
      ...userRow,
      role_code: profile.role_code,
      role_name: profile.role_name || ROLE_DEFINITIONS[profile.role_code]?.name || profile.role_code,
      active_role_label: profile.label || profile.role_name || ROLE_DEFINITIONS[profile.role_code]?.name || '',
      allowed_classes: [...(profile.allowed_classes || [])],
      allowed_subjects: [...(profile.allowed_subjects || [])],
      perms: ROLE_DEFINITIONS[profile.role_code] || ROLE_DEFINITIONS.teacher
    };
  }
  return {
    ...userRow,
    role_name: userRow.role_name || ROLE_DEFINITIONS[userRow.role_code]?.name || userRow.role_code,
    active_role_label: userRow.role_name || ROLE_DEFINITIONS[userRow.role_code]?.name || '',
    perms: ROLE_DEFINITIONS[userRow.role_code] || ROLE_DEFINITIONS.teacher
  };
}

export function canAccessClass(user, className) {
  if (!user) return false;
  if (user.allowed_classes.includes('*')) return true;
  if (!className || className === 'ALL') return user.allowed_classes.length > 0;
  return user.allowed_classes.includes(className);
}

export function canAccessSubject(user, subject) {
  if (!user) return false;
  if (user.allowed_subjects.includes('*')) return true;
  if (!subject || subject === 'ALL') return user.allowed_subjects.length > 0;
  return user.allowed_subjects.includes(subject);
}

export function canAccessStudent(user, studentUid) {
  const pii = getStudentPii(studentUid);
  if (!pii) return false;
  return canAccessClass(user, pii.class_name);
}

export function filterAuthorizedClasses(user, classes = []) {
  if (!user) return [];
  if (user.allowed_classes.includes('*')) return classes;
  return classes.filter((c) => user.allowed_classes.includes(c));
}

export function filterAuthorizedSubjects(user, subjects = []) {
  if (!user) return [];
  if (user.allowed_subjects.includes('*')) return subjects;
  return subjects.filter((s) => user.allowed_subjects.includes(s));
}

export function assertClassAccess(user, className, action = 'READ_CLASS') {
  if (className && className !== 'ALL' && !canAccessClass(user, className)) {
    appendAuditLog({
      user,
      action,
      resource: className,
      detail: `越权访问班级「${className}」已被拦截`,
      result: 'DENY'
    });
    const err = new Error(`权限不足：当前账号无权访问「${className}」的数据`);
    err.statusCode = 403;
    throw err;
  }
}

export function assertSubjectAccess(user, subject, action = 'READ_SUBJECT') {
  if (subject && subject !== 'ALL' && !canAccessSubject(user, subject)) {
    appendAuditLog({
      user,
      action,
      resource: subject,
      detail: `越权访问学科「${subject}」已被拦截`,
      result: 'DENY'
    });
    const err = new Error(`权限不足：当前角色仅授权查看（${user.allowed_subjects.join('、')}），无权访问「${subject}」`);
    err.statusCode = 403;
    throw err;
  }
}

export function assertStudentAccess(user, studentUid, action = 'READ_STUDENT') {
  const pii = getStudentPii(studentUid);
  if (!pii) {
    const err = new Error('未找到该学生档案');
    err.statusCode = 404;
    throw err;
  }
  if (!canAccessClass(user, pii.class_name)) {
    appendAuditLog({
      user,
      action,
      resource: studentUid,
      detail: `越权访问「${pii.class_name}」学生档案已被拦截`,
      result: 'DENY'
    });
    const err = new Error(`权限不足：无权查看「${pii.class_name}」的学生数据`);
    err.statusCode = 403;
    throw err;
  }
  return pii;
}

export function assertAdminAccess(user, action = 'ADMIN_ACTION') {
  if (!user?.perms?.canManageUsers) {
    appendAuditLog({
      user,
      action,
      resource: 'rbac',
      detail: '非学校管理员尝试执行管理操作，已拦截',
      result: 'DENY'
    });
    const err = new Error('权限不足：仅学校管理员可执行用户与权限管理操作');
    err.statusCode = 403;
    throw err;
  }
}
