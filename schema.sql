CREATE TABLE IF NOT EXISTS jobs(
  id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, name TEXT, brief TEXT, template TEXT,
  duration_sec INTEGER, language TEXT, aspect TEXT, status TEXT, stage TEXT, files TEXT,
  handover TEXT, result_key TEXT, result_size INTEGER, error TEXT,
  claimed_by TEXT, lease_until TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS rate(ip TEXT, hour TEXT, n INTEGER, PRIMARY KEY(ip,hour));
CREATE TABLE IF NOT EXISTS worker_heartbeat(id INTEGER PRIMARY KEY, worker_id TEXT, seen_at TEXT);
-- 已有库升级（部署时逐条跑，已存在报错忽略）：
-- ALTER TABLE jobs ADD COLUMN aspect TEXT;
-- ALTER TABLE jobs ADD COLUMN result_size INTEGER;
-- ALTER TABLE jobs ADD COLUMN claimed_by TEXT;
-- ALTER TABLE jobs ADD COLUMN lease_until TEXT;
