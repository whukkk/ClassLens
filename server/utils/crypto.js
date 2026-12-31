import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from './logger.js';

let cachedMasterKey = null;
let cachedKeyDir = null;

function resolveMasterKey() {
  const dataDir = getDataDir();
  if (cachedMasterKey && cachedKeyDir === dataDir) return cachedMasterKey;

  const envSecret = process.env.CLASSLENS_ENCRYPTION_KEY?.trim();
  if (envSecret) {
    if (/^[0-9a-f]{64}$/i.test(envSecret)) {
      cachedMasterKey = Buffer.from(envSecret, 'hex');
    } else {
      cachedMasterKey = crypto.scryptSync(envSecret, 'classlens-master-key-v1', 32);
    }
    cachedKeyDir = dataDir;
    return cachedMasterKey;
  }

  const keyFile = path.join(dataDir, '.master.key');
  if (fs.existsSync(keyFile)) {
    const raw = fs.readFileSync(keyFile, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(raw)) {
      cachedMasterKey = Buffer.from(raw, 'hex');
      cachedKeyDir = dataDir;
      return cachedMasterKey;
    }
  }

  const generated = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, generated.toString('hex') + '\n', { encoding: 'utf8', mode: 0o600 });
  cachedMasterKey = generated;
  cachedKeyDir = dataDir;
  return cachedMasterKey;
}

export function resetKeyCache() {
  cachedMasterKey = null;
  cachedKeyDir = null;
}

export function encryptSecret(plaintext) {
  const text = String(plaintext || '');
  if (!text) return '';
  const key = resolveMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(payload) {
  const raw = String(payload || '').trim();
  if (!raw) return '';
  const parts = raw.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('密钥密文格式损坏，请重新保存模型密钥');
  }
  const key = resolveMasterKey();
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const ciphertext = Buffer.from(parts[3], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function maskSecret(plaintext) {
  const s = String(plaintext || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '••••••••';
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

export function hashPassword(password) {
  const raw = String(password || '');
  if (raw.length < 6) {
    throw new Error('密码长度不能少于 6 位');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(raw, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  const expected = Buffer.from(hex, 'hex');
  const actual = crypto.scryptSync(String(password || ''), salt, expected.length, { N: 16384, r: 8, p: 1 });
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function generateSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

export function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}
