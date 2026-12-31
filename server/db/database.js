import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { getDataDir, logger } from '../utils/logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

let dbInstance = null;
let dbFilePath = null;

export function getDatabasePath() {
  return path.join(getDataDir(), 'classlens.db');
}

export function initDatabase() {
  const targetPath = getDatabasePath();
  if (dbInstance && dbFilePath === targetPath) return dbInstance;
  if (dbInstance) {
    try { dbInstance.close(); } catch { /* ignore */ }
    dbInstance = null;
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const db = new DatabaseSync(targetPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  const schemaSql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  db.exec(schemaSql);

  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO meta_kv (key, value, updated_at)
    VALUES ('schema_version', '5.0.0', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(now);

  dbInstance = db;
  dbFilePath = targetPath;
  logger.info('SQLite 数据库初始化完成', { dbPath: targetPath });
  return dbInstance;
}

export function getDb() {
  return dbInstance && dbFilePath === getDatabasePath() ? dbInstance : initDatabase();
}

export function runInTransaction(fn) {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
}

export function closeDatabase() {
  if (dbInstance) {
    try {
      dbInstance.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      dbInstance.close();
    } catch { /* ignore */ }
    dbInstance = null;
    dbFilePath = null;
  }
}

export function checkDatabaseHealth() {
  const db = getDb();
  const row = db.prepare("SELECT value FROM meta_kv WHERE key = 'schema_version'").get();
  const userCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get()?.cnt || 0;
  const examCount = db.prepare('SELECT COUNT(*) AS cnt FROM exams').get()?.cnt || 0;
  const studentCount = db.prepare('SELECT COUNT(*) AS cnt FROM student_pii').get()?.cnt || 0;
  return {
    connected: true,
    engine: 'SQLite 3 (WAL)',
    schemaVersion: row?.value || '5.0.0',
    dbPath: dbFilePath,
    counts: { users: userCount, exams: examCount, students: studentCount }
  };
}
