CREATE TABLE IF NOT EXISTS jobs(
  id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, name TEXT, brief TEXT, template TEXT,
  duration_sec INTEGER, language TEXT, aspect TEXT, status TEXT, stage TEXT, files TEXT,
  handover TEXT, result_key TEXT, result_size INTEGER, error TEXT,
  claimed_by TEXT, lease_until TEXT, created_at TEXT, updated_at TEXT,
  client_request_id TEXT UNIQUE, claim_generation INTEGER NOT NULL DEFAULT 0,
  provider_job_id TEXT, provider_receipt TEXT, input_hash TEXT, output_hash TEXT,
  qc TEXT, existing_result INTEGER NOT NULL DEFAULT 0,
  external_submitted_at TEXT, reconciliation_reason TEXT);
CREATE TABLE IF NOT EXISTS rate(ip TEXT, hour TEXT, n INTEGER, PRIMARY KEY(ip,hour));
CREATE TABLE IF NOT EXISTS worker_heartbeat(id INTEGER PRIMARY KEY, worker_id TEXT, seen_at TEXT,
  capacity INTEGER, busy INTEGER, storage_ok INTEGER, storage_checked_at TEXT);
-- 一次性配对（加固）：key_hmac=HMAC-SHA256(pepper=WORKER_KEY Secret, 连接器钥匙)，明文不落库。
-- 开窗=管理员生成高熵一次性令牌，只把其 SHA-256 摘要写 pairing_token_hash 并设 pairing_until（未来几分钟）；
-- helper 带 x-pairing-token 配对，成功原子清窗+清摘要+legacy_enabled=0（撤销旧 WORKER_KEY 直比），单次消费。
CREATE TABLE IF NOT EXISTS worker_auth(id INTEGER PRIMARY KEY, key_hmac TEXT, paired_at TEXT, pairing_until TEXT,
  pairing_token_hash TEXT, legacy_enabled INTEGER NOT NULL DEFAULT 1);
INSERT OR IGNORE INTO worker_auth(id) VALUES(1);
-- live-orders 门闩（生产授权开关）：默认 0 关闭，真实新单 POST /jobs 拒收 403 LIVE_ORDERS_DISABLED；
-- 心跳在线只代表执行端活着，不代表授权接单。existing=true 回传测试单须带执行端凭据才放行。
-- 开启条件：安全+合法生成通道实证、用户正式验收后，管理员手动开启（不自动开）。
CREATE TABLE IF NOT EXISTS site_config(id INTEGER PRIMARY KEY, live_orders_enabled INTEGER NOT NULL DEFAULT 0);
INSERT OR IGNORE INTO site_config(id, live_orders_enabled) VALUES(1, 0);
-- 管理员开启真实接单：UPDATE site_config SET live_orders_enabled=1 WHERE id=1;
-- 管理员关闭（暂停接单）：UPDATE site_config SET live_orders_enabled=0 WHERE id=1;
-- 已有库升级（部署时逐条跑，已存在报错忽略）：
-- ALTER TABLE jobs ADD COLUMN aspect TEXT;
-- ALTER TABLE jobs ADD COLUMN result_size INTEGER;
-- ALTER TABLE jobs ADD COLUMN claimed_by TEXT;
-- ALTER TABLE jobs ADD COLUMN lease_until TEXT;
-- ALTER TABLE jobs ADD COLUMN client_request_id TEXT;
-- CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_client_request_id ON jobs(client_request_id);
-- ALTER TABLE jobs ADD COLUMN claim_generation INTEGER NOT NULL DEFAULT 0;
-- ALTER TABLE jobs ADD COLUMN provider_job_id TEXT;
-- ALTER TABLE jobs ADD COLUMN provider_receipt TEXT;
-- ALTER TABLE jobs ADD COLUMN input_hash TEXT;
-- ALTER TABLE jobs ADD COLUMN output_hash TEXT;
-- ALTER TABLE jobs ADD COLUMN qc TEXT;
-- ALTER TABLE jobs ADD COLUMN existing_result INTEGER NOT NULL DEFAULT 0;
-- ALTER TABLE jobs ADD COLUMN external_submitted_at TEXT;
-- ALTER TABLE jobs ADD COLUMN reconciliation_reason TEXT;
-- ALTER TABLE worker_heartbeat ADD COLUMN capacity INTEGER;
-- ALTER TABLE worker_heartbeat ADD COLUMN busy INTEGER;
-- ALTER TABLE worker_heartbeat ADD COLUMN storage_ok INTEGER;
-- ALTER TABLE worker_heartbeat ADD COLUMN storage_checked_at TEXT;
-- ALTER TABLE worker_auth ADD COLUMN pairing_token_hash TEXT;
-- ALTER TABLE worker_auth ADD COLUMN legacy_enabled INTEGER NOT NULL DEFAULT 1;
-- 已配对后立即撤销旧直比：UPDATE worker_auth SET legacy_enabled=0, pairing_until=NULL, pairing_token_hash=NULL WHERE id=1;
-- 管理员重开 legacy（应急）：UPDATE worker_auth SET legacy_enabled=1 WHERE id=1;
