CREATE TABLE IF NOT EXISTS account_credentials (
  user_id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  salt BLOB NOT NULL,
  password_hash BLOB NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0,1)),
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES account_credentials(user_id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS session_user ON auth_sessions(user_id);
CREATE TABLE IF NOT EXISTS login_attempts (
  identity TEXT PRIMARY KEY,
  failures INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS service_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  time TEXT NOT NULL,
  event TEXT NOT NULL,
  user_id TEXT,
  status INTEGER,
  code TEXT
);

CREATE TABLE IF NOT EXISTS account_access (
  user_id TEXT PRIMARY KEY REFERENCES account_credentials(user_id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('pending','enabled','rejected','disabled')),
  strict_scope INTEGER NOT NULL DEFAULT 0 CHECK(strict_scope IN (0,1)),
  approval_reason TEXT NOT NULL DEFAULT '',
  approved_by TEXT,
  approved_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_grade_classes (
  class_name TEXT PRIMARY KEY,
  grade_name TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_grade_names ON auth_grade_classes(grade_name);
CREATE TABLE IF NOT EXISTS auth_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  actor_id TEXT,
  actor_name TEXT NOT NULL,
  target_id TEXT,
  target_name TEXT NOT NULL,
  target_role TEXT,
  action TEXT NOT NULL,
  result TEXT NOT NULL,
  reason TEXT NOT NULL,
  classes TEXT NOT NULL,
  grades TEXT NOT NULL,
  subjects TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_audit_target ON auth_audit(target_id,id);
CREATE INDEX IF NOT EXISTS auth_audit_actor ON auth_audit(actor_id,id);

CREATE TABLE IF NOT EXISTS account_preferences (
 user_id TEXT NOT NULL REFERENCES account_credentials(user_id) ON DELETE CASCADE,
 key TEXT NOT NULL,
 value TEXT NOT NULL,
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(user_id,key)
);
CREATE TABLE IF NOT EXISTS account_contacts (
  user_id TEXT PRIMARY KEY REFERENCES account_credentials(user_id) ON DELETE CASCADE,
  address TEXT NOT NULL UNIQUE,
  verified INTEGER NOT NULL DEFAULT 0 CHECK(verified IN (0,1))
);
