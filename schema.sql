CREATE TABLE IF NOT EXISTS jobs(
  id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, name TEXT, brief TEXT, template TEXT,
  duration_sec INTEGER, language TEXT, aspect TEXT, status TEXT, stage TEXT, files TEXT,
  handover TEXT, result_key TEXT, error TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS rate(ip TEXT, hour TEXT, n INTEGER, PRIMARY KEY(ip,hour));
-- 已有库升级（只跑一次，报错说列已存在就忽略）：ALTER TABLE jobs ADD COLUMN aspect TEXT;
