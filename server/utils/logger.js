import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');

export function getDataDir() {
  const custom = process.env.CLASSLENS_DATA_DIR;
  const dir = custom ? path.resolve(custom) : path.join(PROJECT_ROOT, 'data');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getLogsDir() {
  const dir = path.join(getDataDir(), 'logs');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getUploadsDir(sub = '') {
  const dir = sub ? path.join(getDataDir(), 'uploads', sub) : path.join(getDataDir(), 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const SENSITIVE_KEY_RE = /api[_-]?key|password|passwd|secret|token|authorization|cookie|private[_-]?key/i;

export function redactValue(val, depth = 0) {
  if (depth > 6 || val === null || val === undefined) return val;
  if (typeof val === 'string') {
    return val
      .replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]{8,}/gi, '$1[REDACTED]')
      .replace(/\b(sk-[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z\-_]{20,})\b/g, '[REDACTED_KEY]');
  }
  if (Array.isArray(val)) return val.map((item) => redactValue(item, depth + 1));
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : redactValue(v, depth + 1);
    }
    return out;
  }
  return val;
}

function writeLogLine(level, message, meta = null) {
  const now = new Date();
  const ts = now.toISOString();
  const day = ts.slice(0, 10);
  const entry = {
    ts,
    level,
    msg: redactValue(String(message || '')),
    ...(meta ? { meta: redactValue(meta) } : {})
  };
  const serialized = JSON.stringify(entry);

  try {
    const filePath = path.join(getLogsDir(), `classlens-${day}.log`);
    fs.appendFileSync(filePath, serialized + '\n', 'utf8');
  } catch {
    // Do not crash application on disk log errors
  }

  if (process.env.CLASSLENS_SILENT_LOGS !== '1') {
    const prefix = `[${ts.slice(11, 19)}] [${level.toUpperCase()}]`;
    if (level === 'error') console.error(prefix, entry.msg, meta ? JSON.stringify(entry.meta) : '');
    else if (level === 'warn') console.warn(prefix, entry.msg, meta ? JSON.stringify(entry.meta) : '');
    else console.log(prefix, entry.msg, meta ? JSON.stringify(entry.meta) : '');
  }
}

export const logger = {
  info: (msg, meta) => writeLogLine('info', msg, meta),
  warn: (msg, meta) => writeLogLine('warn', msg, meta),
  error: (msg, meta) => writeLogLine('error', msg, meta),
  debug: (msg, meta) => {
    if (process.env.CLASSLENS_DEBUG === '1') writeLogLine('debug', msg, meta);
  }
};
