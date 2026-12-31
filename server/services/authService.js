import { getDb, runInTransaction } from '../db/database.js';
import { appendAuditLog, getAnalyticsStore, persist, reloadStoreFromDb } from '../db/store.js';
import { generateSessionToken, hashPassword, hashToken, newId, verifyPassword } from '../utils/crypto.js';
import { hydrateUserPermissions, ROLE_DEFINITIONS } from './rbac.js';

const SESSION_TTL_DAYS = Math.max(1, Number(process.env.CLASSLENS_SESSION_DAYS) || 7);

// Simple in-memory login failure throttle per IP/username
const loginAttempts = new Map();

function checkRateLimit(key) {
  const now = Date.now();
  const rec = loginAttempts.get(key);
  if (!rec) return;
  if (now > rec.resetAt) {
    loginAttempts.delete(key);
    return;
  }
  if (rec.count >= 10) {
    const waitSec = Math.ceil((rec.resetAt - now) / 1000);
    const err = new Error(`登录尝试过于频繁，请在 ${waitSec} 秒后重试`);
    err.statusCode = 429;
    throw err;
  }
}

function recordFailedAttempt(key) {
  const now = Date.now();
  const rec = loginAttempts.get(key);
  if (!rec || now > rec.resetAt) {
    loginAttempts.set(key, { count: 1, resetAt: now + 5 * 60 * 1000 });
  } else {
    rec.count += 1;
  }
}

function clearAttempts(key) {
  loginAttempts.delete(key);
}

function mapUserRow(u) {
  if (!u) return null;
  const parse = (s, fb) => {
    try { return JSON.parse(s); } catch { return fb; }
  };
  return {
    user_id: u.user_id,
    org_id: u.org_id,
    username: u.username,
    display_name: u.display_name,
    role_code: u.role_code,
    role_name: u.role_name,
    allowed_grades: parse(u.allowed_grades_json, ['*']),
    allowed_classes: parse(u.allowed_classes_json, ['*']),
    allowed_subjects: parse(u.allowed_subjects_json, ['*']),
    role_profiles: parse(u.role_profiles_json, []),
    is_active: !!u.is_active,
    must_change_password: !!u.must_change_password,
    created_at: u.created_at,
    updated_at: u.updated_at
  };
}

export function isInitialized() {
  const db = getDb();
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM users').get();
  return (row?.cnt || 0) > 0;
}

export function setupInitialAdmin({ schoolName, academicYear, semester, displayName, username, password, initialClasses = [] }, meta = {}) {
  if (isInitialized()) {
    const err = new Error('系统已完成初始化，请直接登录');
    err.statusCode = 409;
    throw err;
  }

  const cleanSchool = String(schoolName || '').trim();
  const cleanDisplay = String(displayName || '').trim();
  const cleanUsername = String(username || '').trim().toLowerCase();
  const cleanPassword = String(password || '');

  if (!cleanSchool || cleanSchool.length > 80) throw new Error('请填写有效的学校或机构名称');
  if (!cleanDisplay || cleanDisplay.length > 50) throw new Error('请填写管理员姓名');
  if (!/^[a-z0-9_.-]{3,32}$/i.test(cleanUsername)) {
    throw new Error('登录账号需为 3–32 位字母、数字、下划线或点号');
  }
  if (cleanPassword.length < 6 || cleanPassword.length > 128) {
    throw new Error('管理员密码长度需在 6–128 位之间');
  }

  const now = new Date().toISOString();
  const userId = newId('u');
  const passwordHash = hashPassword(cleanPassword);
  const year = new Date().getFullYear();

  runInTransaction((db) => {
    db.prepare(`
      INSERT INTO organizations (org_id, name, academic_year, semester, retention_days, updated_at)
      VALUES ('org_default', ?, ?, ?, 365, ?)
      ON CONFLICT(org_id) DO UPDATE SET
        name = excluded.name,
        academic_year = excluded.academic_year,
        semester = excluded.semester,
        updated_at = excluded.updated_at
    `).run(
      cleanSchool,
      String(academicYear || `${year}-${year + 1}学年`).trim(),
      String(semester || `${year}学年第一学期`).trim(),
      now
    );

    db.prepare(`
      INSERT INTO users (
        user_id, org_id, username, password_hash, display_name,
        role_code, role_name, allowed_grades_json, allowed_classes_json,
        allowed_subjects_json, role_profiles_json, is_active, must_change_password,
        created_at, updated_at
      ) VALUES (?, 'org_default', ?, ?, ?, 'school_admin', '学校管理员', '["*"]', '["*"]', '["*"]', '[]', 1, 0, ?, ?)
    `).run(userId, cleanUsername, passwordHash, cleanDisplay, now, now);

    const insCls = db.prepare(`
      INSERT OR IGNORE INTO classes_registry (class_name, grade_name, homeroom_user_id, created_at)
      VALUES (?, '', '', ?)
    `);
    for (const raw of Array.isArray(initialClasses) ? initialClasses : []) {
      const cn = String(raw || '').trim();
      if (cn) insCls.run(cn, now);
    }
  });

  reloadStoreFromDb();
  const session = createSessionForUser(userId, meta);
  appendAuditLog({
    user: session.user,
    action: 'SYSTEM_SETUP',
    resource: 'org_default',
    detail: `完成系统初始化，创建学校「${cleanSchool}」及管理员账号「${cleanUsername}」`
  });
  return session;
}

export function createSessionForUser(userId, { ip = '', userAgent = '' } = {}) {
  const db = getDb();
  const uRow = db.prepare('SELECT * FROM users WHERE user_id = ?').get(userId);
  if (!uRow || !uRow.is_active) {
    const err = new Error('账号不存在或已被停用');
    err.statusCode = 401;
    throw err;
  }

  const token = generateSessionToken();
  const tokenHash = hashToken(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_DAYS * 86400 * 1000).toISOString();
  const sessionId = newId('sess');

  // Prune expired sessions opportunistically
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now.toISOString());

  const userObj = mapUserRow(uRow);
  const defaultActiveRole = userObj.role_profiles[0]?.role_code || userObj.role_code;

  db.prepare(`
    INSERT INTO sessions (session_id, token_hash, user_id, active_role_code, ip_address, user_agent, expires_at, created_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(sessionId, tokenHash, userId, defaultActiveRole, String(ip || '').slice(0, 64), String(userAgent || '').slice(0, 200), expiresAt, now.toISOString(), now.toISOString());

  return {
    token,
    sessionId,
    expiresAt,
    user: hydrateUserPermissions(userObj, defaultActiveRole)
  };
}

export function loginWithCredentials({ username, password }, meta = {}) {
  const cleanUsername = String(username || '').trim().toLowerCase();
  const rateKey = `${meta.ip || 'local'}:${cleanUsername}`;
  checkRateLimit(rateKey);

  if (!cleanUsername || !password) {
    const err = new Error('请输入账号和密码');
    err.statusCode = 400;
    throw err;
  }

  const db = getDb();
  const uRow = db.prepare('SELECT * FROM users WHERE LOWER(username) = ?').get(cleanUsername);
  if (!uRow || !verifyPassword(password, uRow.password_hash)) {
    recordFailedAttempt(rateKey);
    appendAuditLog({
      user: { user_id: uRow?.user_id || 'anonymous', display_name: cleanUsername, role_code: uRow?.role_code || 'anonymous' },
      action: 'AUTH_LOGIN_FAILED',
      resource: cleanUsername,
      detail: '账号或密码校验失败',
      result: 'DENY'
    });
    const err = new Error('账号或密码不正确');
    err.statusCode = 401;
    throw err;
  }

  if (!uRow.is_active) {
    const err = new Error('该账号已被管理员停用，请联系学校管理员');
    err.statusCode = 403;
    throw err;
  }

  clearAttempts(rateKey);
  const session = createSessionForUser(uRow.user_id, meta);
  appendAuditLog({
    user: session.user,
    action: 'AUTH_LOGIN',
    resource: uRow.username,
    detail: `用户「${session.user.display_name}」登录成功`
  });
  return session;
}

export function authenticateToken(token) {
  if (!token) return null;
  const db = getDb();
  const tHash = hashToken(token);
  const row = db.prepare(`
    SELECT s.session_id, s.active_role_code, s.expires_at, u.*
    FROM sessions s
    JOIN users u ON u.user_id = s.user_id
    WHERE s.token_hash = ?
  `).get(tHash);

  if (!row) return null;
  if (row.expires_at < new Date().toISOString() || !row.is_active) {
    db.prepare('DELETE FROM sessions WHERE session_id = ?').run(row.session_id);
    return null;
  }

  db.prepare('UPDATE sessions SET last_seen_at = ? WHERE session_id = ?').run(new Date().toISOString(), row.session_id);
  const userObj = mapUserRow(row);
  return {
    sessionId: row.session_id,
    activeRoleCode: row.active_role_code || '',
    user: hydrateUserPermissions(userObj, row.active_role_code || '')
  };
}

export function revokeSession(token, user = null) {
  if (!token) return;
  const db = getDb();
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  if (user) {
    appendAuditLog({ user, action: 'AUTH_LOGOUT', resource: user.username || user.user_id, detail: '退出登录' });
  }
}

export function switchSessionActiveRole(sessionId, user, roleCode) {
  const profiles = Array.isArray(user.role_profiles) ? user.role_profiles : [];
  if (!profiles.length) {
    const err = new Error('当前账号仅配置了单一角色，无需切换角色视图');
    err.statusCode = 400;
    throw err;
  }
  const matched = profiles.find((p) => p.role_code === roleCode);
  if (!matched) {
    const err = new Error('所选角色不在当前账号的授权范围内');
    err.statusCode = 403;
    throw err;
  }
  const db = getDb();
  db.prepare('UPDATE sessions SET active_role_code = ? WHERE session_id = ?').run(matched.role_code, sessionId);
  return hydrateUserPermissions(user, matched.role_code);
}

export function changeOwnPassword(user, { oldPassword, newPassword }) {
  const db = getDb();
  const row = db.prepare('SELECT password_hash FROM users WHERE user_id = ?').get(user.user_id);
  if (!row || !verifyPassword(oldPassword, row.password_hash)) {
    const err = new Error('原密码不正确');
    err.statusCode = 400;
    throw err;
  }
  const newHash = hashPassword(newPassword);
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE user_id = ?')
    .run(newHash, new Date().toISOString(), user.user_id);
  reloadStoreFromDb();
  appendAuditLog({ user, action: 'PASSWORD_CHANGE', resource: user.user_id, detail: '修改个人登录密码' });
  return { ok: true };
}

export function createUserAccount(adminUser, payload) {
  const username = String(payload.username || '').trim().toLowerCase();
  const displayName = String(payload.display_name || '').trim();
  const password = String(payload.password || '');
  const roleCode = String(payload.role_code || 'teacher');
  if (!/^[a-z0-9_.-]{3,32}$/i.test(username)) throw new Error('登录账号需为 3–32 位字母、数字、下划线或点号');
  if (!displayName) throw new Error('请填写教师姓名');
  if (!ROLE_DEFINITIONS[roleCode]) throw new Error('未知的角色类型');

  const db = getDb();
  const exists = db.prepare('SELECT 1 FROM users WHERE LOWER(username) = ?').get(username);
  if (exists) throw new Error(`登录账号「${username}」已存在`);

  const allowedClasses = Array.isArray(payload.allowed_classes) && payload.allowed_classes.length
    ? payload.allowed_classes.map((s) => String(s).trim()).filter(Boolean)
    : (roleCode === 'school_admin' ? ['*'] : []);
  const allowedSubjects = Array.isArray(payload.allowed_subjects) && payload.allowed_subjects.length
    ? payload.allowed_subjects.map((s) => String(s).trim()).filter(Boolean)
    : (['school_admin', 'grade_lead', 'homeroom_teacher'].includes(roleCode) ? ['*'] : []);
  const roleProfiles = Array.isArray(payload.role_profiles) ? payload.role_profiles : [];

  const now = new Date().toISOString();
  const userId = newId('u');
  const passwordHash = hashPassword(password);

  db.prepare(`
    INSERT INTO users (
      user_id, org_id, username, password_hash, display_name,
      role_code, role_name, allowed_grades_json, allowed_classes_json,
      allowed_subjects_json, role_profiles_json, is_active, must_change_password,
      created_at, updated_at
    ) VALUES (?, 'org_default', ?, ?, ?, ?, ?, '["*"]', ?, ?, ?, 1, 0, ?, ?)
  `).run(
    userId,
    username,
    passwordHash,
    displayName,
    roleCode,
    ROLE_DEFINITIONS[roleCode].name,
    JSON.stringify(allowedClasses),
    JSON.stringify(allowedSubjects),
    JSON.stringify(roleProfiles),
    now,
    now
  );

  reloadStoreFromDb();
  appendAuditLog({
    user: adminUser,
    action: 'USER_CREATE',
    resource: userId,
    detail: `新增账号「${displayName}（${username}）」，角色：${ROLE_DEFINITIONS[roleCode].name}`
  });
  return getAnalyticsStore().users.find((u) => u.user_id === userId);
}

export function updateUserAccount(adminUser, userId, payload) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM users WHERE user_id = ?').get(userId);
  if (!row) {
    const err = new Error('未找到该用户账号');
    err.statusCode = 404;
    throw err;
  }

  const nextRole = payload.role_code && ROLE_DEFINITIONS[payload.role_code] ? payload.role_code : row.role_code;
  const nextDisplay = typeof payload.display_name === 'string' && payload.display_name.trim() ? payload.display_name.trim() : row.display_name;
  const nextClasses = Array.isArray(payload.allowed_classes) ? payload.allowed_classes.map((s) => String(s).trim()).filter(Boolean) : JSON.parse(row.allowed_classes_json);
  const nextSubjects = Array.isArray(payload.allowed_subjects) ? payload.allowed_subjects.map((s) => String(s).trim()).filter(Boolean) : JSON.parse(row.allowed_subjects_json);
  const nextProfiles = Array.isArray(payload.role_profiles) ? payload.role_profiles : JSON.parse(row.role_profiles_json || '[]');
  const nextActive = typeof payload.is_active === 'boolean' ? (payload.is_active ? 1 : 0) : row.is_active;

  // Prevent locking out the last active school_admin
  if ((nextRole !== 'school_admin' || !nextActive) && row.role_code === 'school_admin') {
    const otherAdmins = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role_code = 'school_admin' AND is_active = 1 AND user_id != ?").get(userId)?.cnt || 0;
    if (otherAdmins < 1) {
      throw new Error('系统至少需要保留一名启用状态的学校管理员');
    }
  }

  db.prepare(`
    UPDATE users SET
      display_name = ?,
      role_code = ?,
      role_name = ?,
      allowed_classes_json = ?,
      allowed_subjects_json = ?,
      role_profiles_json = ?,
      is_active = ?,
      updated_at = ?
    WHERE user_id = ?
  `).run(
    nextDisplay,
    nextRole,
    ROLE_DEFINITIONS[nextRole].name,
    JSON.stringify(nextClasses),
    JSON.stringify(nextSubjects),
    JSON.stringify(nextProfiles),
    nextActive,
    new Date().toISOString(),
    userId
  );

  if (!nextActive) {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  reloadStoreFromDb();
  appendAuditLog({
    user: adminUser,
    action: 'RBAC_UPDATE',
    resource: userId,
    detail: `更新「${nextDisplay}」权限（角色：${ROLE_DEFINITIONS[nextRole].name}，状态：${nextActive ? '启用' : '停用'}）`
  });
  persist();
  return getAnalyticsStore().users.find((u) => u.user_id === userId);
}

export function resetUserPassword(adminUser, userId, newPassword) {
  const db = getDb();
  const row = db.prepare('SELECT user_id, display_name FROM users WHERE user_id = ?').get(userId);
  if (!row) {
    const err = new Error('未找到该用户账号');
    err.statusCode = 404;
    throw err;
  }
  const hash = hashPassword(newPassword);
  db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE user_id = ?')
    .run(hash, new Date().toISOString(), userId);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  reloadStoreFromDb();
  appendAuditLog({
    user: adminUser,
    action: 'USER_PASSWORD_RESET',
    resource: userId,
    detail: `管理员重置了「${row.display_name}」的登录密码`
  });
  return { ok: true };
}
