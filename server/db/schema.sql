-- 班镜 ClassLens 生产级关系数据库结构 (SQLite 3)
-- 严格分离学生个人身份库 (student_pii) 与匿名教学分析业务库

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta_kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- ==================== 一、学校组织、账号与会话认证 ====================
CREATE TABLE IF NOT EXISTS organizations (
  org_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  academic_year TEXT NOT NULL DEFAULT '',
  semester TEXT NOT NULL DEFAULT '',
  retention_days INTEGER NOT NULL DEFAULT 365,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  user_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role_code TEXT NOT NULL,
  role_name TEXT NOT NULL,
  allowed_grades_json TEXT NOT NULL DEFAULT '["*"]',
  allowed_classes_json TEXT NOT NULL DEFAULT '["*"]',
  allowed_subjects_json TEXT NOT NULL DEFAULT '["*"]',
  role_profiles_json TEXT NOT NULL DEFAULT '[]',
  is_active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  active_role_code TEXT DEFAULT '',
  ip_address TEXT DEFAULT '',
  user_agent TEXT DEFAULT '',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS classes_registry (
  class_name TEXT PRIMARY KEY,
  grade_name TEXT NOT NULL DEFAULT '',
  homeroom_user_id TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

-- ==================== 二、学生身份库（PII 独立表） ====================
CREATE TABLE IF NOT EXISTS student_pii (
  student_uid TEXT PRIMARY KEY,
  alias_code TEXT NOT NULL UNIQUE,
  student_no TEXT NOT NULL,
  real_name TEXT NOT NULL,
  class_name TEXT NOT NULL,
  grade_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  previous_class TEXT,
  guardian_contact_masked TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_student_class ON student_pii(class_name);
CREATE INDEX IF NOT EXISTS idx_student_no ON student_pii(student_no);

-- ==================== 三、考试、成绩、小题与试卷附件 ====================
CREATE TABLE IF NOT EXISTS exams (
  exam_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  exam_date TEXT NOT NULL,
  grade_name TEXT NOT NULL DEFAULT '',
  class_name TEXT NOT NULL,
  classes_json TEXT NOT NULL DEFAULT '[]',
  term TEXT NOT NULL DEFAULT '',
  exam_type TEXT NOT NULL DEFAULT '月考',
  subjects_json TEXT NOT NULL DEFAULT '{}',
  include_in_trend INTEGER NOT NULL DEFAULT 1,
  include_in_term_summary INTEGER NOT NULL DEFAULT 1,
  allow_cross_exam_compare INTEGER NOT NULL DEFAULT 1,
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_exams_date ON exams(exam_date);

CREATE TABLE IF NOT EXISTS score_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id TEXT NOT NULL REFERENCES exams(exam_id) ON DELETE CASCADE,
  student_uid TEXT NOT NULL,
  subject TEXT NOT NULL,
  score REAL,
  full_score REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'PRESENT' CHECK(status IN ('PRESENT','ABSENT','EXEMPT','NO_SUBMIT')),
  teacher_note TEXT NOT NULL DEFAULT '',
  UNIQUE(exam_id, student_uid, subject)
);
CREATE INDEX IF NOT EXISTS idx_scores_exam ON score_records(exam_id);
CREATE INDEX IF NOT EXISTS idx_scores_student ON score_records(student_uid);

CREATE TABLE IF NOT EXISTS question_scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id TEXT NOT NULL REFERENCES exams(exam_id) ON DELETE CASCADE,
  student_uid TEXT NOT NULL,
  subject TEXT NOT NULL,
  question_no TEXT NOT NULL,
  question_type TEXT NOT NULL DEFAULT '解答题',
  knowledge_point TEXT NOT NULL,
  score REAL NOT NULL,
  full_score REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_qscores_exam ON question_scores(exam_id);

CREATE TABLE IF NOT EXISTS exam_papers (
  paper_id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL,
  student_uid TEXT,
  file_name TEXT NOT NULL,
  stored_path TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  file_size INTEGER NOT NULL DEFAULT 0,
  subject TEXT NOT NULL DEFAULT 'ALL',
  classes_json TEXT NOT NULL DEFAULT '[]',
  owner_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_papers_exam ON exam_papers(exam_id);

CREATE TABLE IF NOT EXISTS score_corrections (
  correction_id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL,
  student_uid TEXT NOT NULL,
  subject TEXT NOT NULL,
  old_score REAL,
  old_status TEXT NOT NULL,
  new_score REAL,
  new_status TEXT NOT NULL,
  reason TEXT NOT NULL,
  proof_file_name TEXT NOT NULL DEFAULT '',
  proof_stored_path TEXT NOT NULL DEFAULT '',
  proof_mime TEXT NOT NULL DEFAULT '',
  proof_size INTEGER NOT NULL DEFAULT 0,
  requester_user_id TEXT NOT NULL,
  decision TEXT NOT NULL DEFAULT 'PENDING' CHECK(decision IN ('PENDING','APPROVED','REJECTED')),
  reviewer_user_id TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_corrections_exam ON score_corrections(exam_id);

-- ==================== 四、大模型配置（服务端加密存储）与多轮对话 ====================
CREATE TABLE IF NOT EXISTS llm_providers (
  profile_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  provider_type TEXT NOT NULL DEFAULT 'openai_compatible',
  base_url TEXT NOT NULL,
  model_name TEXT NOT NULL,
  api_key_enc TEXT NOT NULL DEFAULT '',
  api_key_masked TEXT NOT NULL DEFAULT '',
  temperature REAL NOT NULL DEFAULT 0.45,
  max_tokens INTEGER NOT NULL DEFAULT 2048,
  desensitize_pii INTEGER NOT NULL DEFAULT 1,
  is_default INTEGER NOT NULL DEFAULT 0,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_conversations (
  conversation_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  role_code TEXT NOT NULL DEFAULT '',
  class_name TEXT NOT NULL DEFAULT 'ALL',
  exam_id TEXT DEFAULT '',
  title TEXT NOT NULL DEFAULT '新对话',
  profile_id TEXT DEFAULT '',
  attach_context INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_conv_user ON ai_conversations(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS ai_messages (
  message_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES ai_conversations(conversation_id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('user','assistant','system')),
  content TEXT NOT NULL DEFAULT '',
  model_used TEXT DEFAULT '',
  provider_name TEXT DEFAULT '',
  context_summary TEXT DEFAULT '',
  tool_trace_json TEXT DEFAULT '[]',
  token_usage_json TEXT DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN ('streaming','completed','stopped','error')),
  error_message TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_msg_conv ON ai_messages(conversation_id, created_at ASC);

-- ==================== 五、业务集合、历史快照与安全审计 ====================
CREATE TABLE IF NOT EXISTS domain_collections (
  collection_name TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS data_versions (
  version_id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  created_by TEXT NOT NULL,
  exam_count INTEGER NOT NULL DEFAULT 0,
  score_count INTEGER NOT NULL DEFAULT 0,
  snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  log_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL DEFAULT '',
  role_code TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  resource TEXT NOT NULL,
  detail TEXT NOT NULL,
  result TEXT NOT NULL DEFAULT 'ALLOW' CHECK(result IN ('ALLOW','DENY')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
