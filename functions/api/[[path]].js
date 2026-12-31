// Cloudflare Pages Functions 版（与本地 server.mjs 同 API）
// 绑定：D1=DB，KV 或 R2=BUCKET（自动识别，公网现用免绑卡 KV），Secret WORKER_KEY。
const TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm' };
const STAGES = ['queued', 'analyzing', 'storyboard', 'generating', 'editing', 'checking', 'done', 'failed'];
const ACTIVE = ['analyzing', 'storyboard', 'generating', 'editing', 'checking'];
const LEASE_MS = 10 * 60 * 1000;          // 领取租约：执行端靠 status/heartbeat 续租
const HEARTBEAT_ONLINE_MS = 90 * 1000;    // 心跳 90 秒内算执行端在线
const PROBE_INTERVAL_MS = 10 * 60 * 1000; // 存储真读写探针低频间隔：只在 worker 心跳时跑，ready 只读缓存
const PROBE_STALE_MS = 15 * 60 * 1000;    // 探针结果超过此年龄视为未知（storage=false）
const MAX_RESULT = 25 * 1024 * 1024;      // KV 单值上限 25MB
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json' } });
async function sha(s) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const rand = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');
// 恒定时间比较：长度不同也走完整循环，不泄露前缀匹配程度。
function timingSafeEqual(a, b) {
  const ea = new TextEncoder().encode(String(a ?? '')), eb = new TextEncoder().encode(String(b ?? ''));
  let diff = ea.length ^ eb.length;
  const n = Math.max(ea.length, eb.length);
  for (let i = 0; i < n; i++) diff |= (ea[i % Math.max(ea.length, 1)] || 0) ^ (eb[i % Math.max(eb.length, 1)] || 0);
  return diff === 0 && ea.length > 0;
}
// 配对 HMAC：pepper=WORKER_KEY Secret（高熵、不可读回），msg=连接器钥匙。
// D1 只存 HMAC，明文钥匙只出现在 TLS 请求头里，不落库不记日志。
async function keyHmac(pepper, presented) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pepper),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(presented));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const pub = j => ({ id: j.id, name: j.name, status: j.status, stage: j.stage, durationSec: j.duration_sec, aspect: j.aspect || '9:16', language: j.language, template: j.template, createdAt: j.created_at, updatedAt: j.updated_at, error: j.error, hasResult: !!j.result_key, resultSize: j.result_size || null,
  claimGeneration: j.claim_generation || 0, providerJobId: j.provider_job_id || null, inputHash: j.input_hash || null, outputHash: j.output_hash || null,
  qc: j.qc ? JSON.parse(j.qc) : null, existingResult: !!j.existing_result, externalSubmittedAt: j.external_submitted_at || null,
  reconciliation: j.status === 'reconciliation', reconciliationReason: j.reconciliation_reason || null });
const b64buf = s => { try { return Uint8Array.from(atob(s), c => c.charCodeAt(0)); } catch { return new Uint8Array(0); } };

// ---- 存储适配：KV（getWithMetadata）与 R2（head）自动识别 ----
const isKV = b => typeof b.getWithMetadata === 'function';
async function storePut(env, key, buf, mime) {
  if (isKV(env.BUCKET)) await env.BUCKET.put(key, buf);
  else await env.BUCKET.put(key, buf, { httpMetadata: { contentType: mime } });
}
async function storeGet(env, key) { // -> Uint8Array | null
  if (isKV(env.BUCKET)) {
    const v = await env.BUCKET.get(key, { type: 'arrayBuffer' });
    return v ? new Uint8Array(v) : null;
  }
  const obj = await env.BUCKET.get(key);
  return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
}
const storeDel = (env, key) => env.BUCKET.delete(key).catch(() => {});

// ---- 成片校验：MP4 ftyp + mvhd 时长与用户所选秒数比对 ----
function mp4Duration(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const box = (start, end, type) => {
    for (let p = start; p + 8 <= end;) {
      let size = dv.getUint32(p); const t = String.fromCharCode(...buf.slice(p + 4, p + 8));
      if (size === 1) size = Number(dv.getBigUint64(p + 8));
      if (size === 0) size = end - p;
      if (size < 8 || p + size > end + 8) return null;
      if (t === type) return [p, Math.min(p + size, end)];
      p += size;
    }
    return null;
  };
  const moov = box(0, buf.length, 'moov'); if (!moov) return null;
  const mvhd = box(moov[0] + 8, moov[1], 'mvhd'); if (!mvhd) return null;
  const p = mvhd[0] + 8, ver = buf[p];
  const timescale = ver === 1 ? dv.getUint32(p + 20) : dv.getUint32(p + 12);
  const duration = ver === 1 ? Number(dv.getBigUint64(p + 24)) : dv.getUint32(p + 16);
  return timescale ? duration / timescale : null;
}
function validateResult(buf, wantSec) {
  if (!buf.length) return '缺成片文件';
  if (buf.length > MAX_RESULT) return '成片超过25MB';
  if (buf.length < 1024 || String.fromCharCode(...buf.slice(4, 8)) !== 'ftyp') return '成片不是有效MP4';
  const dur = mp4Duration(buf);
  if (!dur) return '成片时长无法校验（缺mvhd）';
  // 时长容差 max(0.5s, 2%)：正式目标是一帧误差，但生成端帧率/封装有抖动，暂用 0.5s，不假装已达一帧。
  if (Math.abs(dur - wantSec) > Math.max(0.5, wantSec * 0.02)) return `成片时长${dur.toFixed(1)}秒与所选${wantSec}秒不符`;
  return null;
}

function mp4Tracks(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tracks = new Set();
  const walk = (start, end, depth) => {
    if (depth > 6) return;
    for (let p = start; p + 8 <= end;) {
      let size = dv.getUint32(p); const t = String.fromCharCode(...buf.slice(p + 4, p + 8));
      let head = 8;
      if (size === 1) { size = Number(dv.getBigUint64(p + 8)); head = 16; }
      if (size === 0) size = end - p;
      if (size < head || p + size > end + 8) return;
      const boxEnd = Math.min(p + size, end);
      if (t === 'hdlr' && p + head + 12 <= boxEnd) tracks.add(String.fromCharCode(...buf.slice(p + head + 8, p + head + 12)));
      if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(t)) walk(p + head, boxEnd, depth + 1);
      p += size;
    }
  };
  walk(0, buf.length, 0);
  return tracks;
}
async function shaBuf(buf) {
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const HEX64 = /^[a-f0-9]{64}$/;
// 回传核对：provider 回执 + 输入/输出摘要 + 实际时长/动态画面/音轨，缺一不可（422）。
async function validateComplete(b, buf, wantSec) {
  const bad = validateResult(buf, wantSec);
  if (bad) return bad;
  const providerJobId = String(b.providerJobId || b.provider_job_id || '').trim();
  if (!providerJobId || providerJobId.length > 200) return '缺 provider_job_id';
  const receipt = b.providerReceipt ?? b.receipt;
  const receiptOk = (typeof receipt === 'string' && receipt.trim().length > 0)
    || (receipt && typeof receipt === 'object' && Object.keys(receipt).length > 0);
  if (!receiptOk) return '缺 provider receipt';
  if (!HEX64.test(String(b.inputHash || ''))) return '缺输入摘要 inputHash(sha256)';
  if (!HEX64.test(String(b.outputHash || ''))) return '缺输出摘要 outputHash(sha256)';
  if (String(b.outputHash) !== await shaBuf(buf)) return 'outputHash 与成片实际摘要不符';
  const qc = b.qc;
  if (!qc || typeof qc !== 'object') return '缺质检结果 qc';
  const actualDur = mp4Duration(buf);
  if (!(+qc.durationSec > 0) || Math.abs(+qc.durationSec - actualDur) > 0.5) return 'qc.durationSec 与成片实际时长不符';
  if (qc.dynamicPicture !== true) return 'qc.dynamicPicture 未通过（动态画面）';
  if (qc.audioTrack !== true) return 'qc.audioTrack 未通过（音轨）';
  const tracks = mp4Tracks(buf);
  if (!tracks.has('vide')) return '成片无视频轨';
  if (!tracks.has('soun')) return '成片无音轨';
  if (b.existing !== undefined && typeof b.existing !== 'boolean') return 'existing 必须是布尔值';
  return null;
}

// ---- Range 播放/下载分离 ----
function serveVideo(buf, req, id, download) {
  const total = buf.length;
  const headers = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes',
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${id}.mp4"` };
  const range = req.headers.get('range');
  const m = range && range.match(/^bytes=(\d*)-(\d*)$/);
  if (m && (m[1] || m[2])) {
    let start, end;
    if (!m[1]) { const n = +m[2]; start = Math.max(0, total - n); end = total - 1; }
    else { start = +m[1]; end = m[2] ? Math.min(+m[2], total - 1) : total - 1; }
    if (start > end || start >= total) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
    const part = buf.slice(start, end + 1);
    return new Response(part, { status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${total}`, 'Content-Length': String(part.length) } });
  }
  return new Response(buf, { headers: { ...headers, 'Content-Length': String(total) } });
}

// 生成通道状态：capacity/busy 由 worker 心跳上报存心跳表；busy 以库中在途任务数为准
// （complete/fail 后立即释放名额，不等下一次心跳），上报值保留在 reportedBusy 供核对。
function channelOf(hb, activeCount) {
  const ageSec = hb ? Math.round((Date.now() - Date.parse(hb.seen_at)) / 1000) : null;
  const online = ageSec !== null && ageSec * 1000 <= HEARTBEAT_ONLINE_MS;
  const probeAge = hb?.storage_checked_at ? Date.now() - Date.parse(hb.storage_checked_at) : Infinity;
  const storage = !!hb?.storage_ok && probeAge <= PROBE_STALE_MS;
  const capacity = Number.isInteger(hb?.capacity) && hb.capacity > 0 ? hb.capacity : 1;
  const reportedBusy = Number.isInteger(hb?.busy) && hb.busy >= 0 ? hb.busy : null;
  const busy = online ? Math.min(capacity, Math.max(0, activeCount || 0)) : 0;
  const idleSlots = online ? Math.max(0, capacity - busy) : 0;
  return { online, ageSec, storage, storageCheckedAt: hb?.storage_checked_at || null,
    capacity, busy, reportedBusy, idleSlots, available: online && storage && idleSlots > 0 };
}
// live-orders 门闩（生产授权开关）：默认关闭，管理员经 D1 site_config 开启。
// fail-closed：表/行未迁移、查询失败、值非 1 一律视为关闭，真实新单拒收；
// 心跳恢复只代表执行端在线，不代表已授权接真实单。开启条件：安全+合法通道实证、用户正式验收后。
async function liveOrdersEnabled(db) {
  try {
    const r = await db.prepare('SELECT live_orders_enabled FROM site_config WHERE id=1').first();
    return r?.live_orders_enabled === 1;
  } catch { return false; }
}
// 执行端认证（配对 HMAC 为主，legacy 直比仅 legacy_enabled=1）：/worker/* 与
// existing 测试单放行共用同一把尺，公网伪造 existing 标记无 worker 凭据不放行。
async function workerAuthed(db, env, presented) {
  if (!env.WORKER_KEY || !presented || presented.length > 512) return false;
  let row = null;
  try { row = await db.prepare('SELECT key_hmac, legacy_enabled FROM worker_auth WHERE id=1').first(); }
  catch { try { row = await db.prepare('SELECT key_hmac FROM worker_auth WHERE id=1').first(); } catch { row = null; } } // 新列未迁移时退回旧查询
  if (row?.legacy_enabled !== 0 && timingSafeEqual(presented, env.WORKER_KEY)) return true;
  const hmac = await keyHmac(env.WORKER_KEY, presented);
  // 无配对记录也与全零摘要比对，保持路径一致；全零永不命中真实 HMAC。
  return timingSafeEqual(hmac, row?.key_hmac || '0'.repeat(64));
}
async function readChannel(db) {
  let hb = null, activeCount = 0;
  try { hb = await db.prepare('SELECT * FROM worker_heartbeat WHERE id=1').first(); } catch { hb = null; }
  try {
    const r = await db.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE status IN (${ACTIVE.map(() => '?').join(',')})`).bind(...ACTIVE).first();
    activeCount = r?.n || 0;
  } catch { activeCount = 0; }
  return { hb, ...channelOf(hb, activeCount) };
}

export async function onRequest({ request, env, params }) {
  const p = '/' + (params.path || []).join('/');
  const url = new URL(request.url);
  const db = env.DB, now = new Date().toISOString();

  if (p === '/health') return json({ ok: !!(env.DB && env.BUCKET && env.WORKER_KEY), db: !!env.DB, bucket: !!env.BUCKET, workerKey: !!env.WORKER_KEY,
    liveOrders: env.DB ? await liveOrdersEnabled(db) : false });
  if (!env.DB || !env.BUCKET) return json({ error: '后台存储未绑定，请稍后再试' }, 503);

  // 就绪检查只读：查心跳表 + 缓存的存储探针结果，绝不在此写/删 KV
  // （前端每 15 秒轮询，旧版每次真读写探针会耗尽免费 KV 每日写/删额度）。
  // 存储真读写探针只在 worker 心跳时低频执行（10 分钟一次），结果存心跳表。
  if (p === '/ready') {
    const ch = await readChannel(db);
    const liveOrders = await liveOrdersEnabled(db);
    // ready=可接真实新单：通道可用且门闩开启。门闩关时 ready=false（503），
    // channel.available 仍如实反映执行端在线/空闲，不混为一谈。
    const ready = ch.available && liveOrders;
    return json({ ready, liveOrders, db: true, storage: ch.storage, storageCheckedAt: ch.storageCheckedAt,
      worker: { online: ch.online, lastSeen: ch.hb?.seen_at || null, ageSec: ch.ageSec },
      channel: { available: ch.available, capacity: ch.capacity, busy: ch.busy, reportedBusy: ch.reportedBusy, idleSlots: ch.idleSlots } },
      ready ? 200 : 503);
  }

  if (p === '/jobs' && request.method === 'POST') {
    const b = await request.json().catch(() => null);
    if (!b || !Array.isArray(b.files) || !b.files.length) return json({ error: '先上传素材' }, 400);
    // client_request_id 幂等：同一请求刷新/重试返回原订单（轮换 token，旧 token 作废），不重复建单、不重复存素材。
    const clientRequestId = b.clientRequestId || b.client_request_id || null;
    if (clientRequestId !== null && !/^[A-Za-z0-9_-]{16,128}$/.test(String(clientRequestId))) return json({ error: 'client_request_id 格式不对' }, 400);
    const dedupeReply = async existing => {
      const tok = rand(24);
      await db.prepare('UPDATE jobs SET token_hash=?,updated_at=? WHERE id=?').bind(await sha(tok), now, existing.id).run();
      const fresh = await db.prepare('SELECT * FROM jobs WHERE id=?').bind(existing.id).first();
      return json({ ...pub(fresh), token: tok, deduplicated: true }, 200);
    };
    if (clientRequestId) {
      const existing = await db.prepare('SELECT * FROM jobs WHERE client_request_id=?').bind(String(clientRequestId)).first().catch(() => null);
      if (existing) return dedupeReply(existing);
    }
    // live-orders 门闩（默认关闭）：真实新单直接拒收 403，不进队列、不存素材。
    // 唯一例外：existing=true 既有成片回传测试单，且必须带执行端凭据（x-worker-key
    // 过 workerAuthed）——公网只标 existing 无凭据不放行，防伪造标记绕门闩。
    // 幂等重试上面已放行返回原单（不是新单）。
    const isExistingTest = b.existing === true
      && await workerAuthed(db, env, request.headers.get('x-worker-key') || '');
    if (!isExistingTest && !(await liveOrdersEnabled(db)))
      return json({ error: '暂停接单：真实生成尚未开放', code: 'LIVE_ORDERS_DISABLED', ready: false, liveOrders: false }, 403);
    // 执行器离线/存储探针未过/生成通道无空闲名额：一律拒新单 503（不排队收单让人干等）。
    // existing 测试单是自家验证路径，不受通道名额/限流拦截（回传仍走领取/complete 全校验）。
    const ch = await readChannel(db);
    if (!isExistingTest && !ch.available) return json({ error: !ch.online ? '生成服务离线，暂时不能提交新单'
      : !ch.storage ? '生成服务存储异常，暂时不能提交新单' : '生成通道忙碌，暂时不能提交新单，请稍后再试',
      ready: false, channel: { available: false, capacity: ch.capacity, busy: ch.busy, idleSlots: ch.idleSlots } }, 503);
    if (!isExistingTest) {
      const ip = request.headers.get('cf-connecting-ip') || 'unknown';
      const hour = now.slice(0, 13);
      const c = await db.prepare('SELECT n FROM rate WHERE ip=? AND hour=?').bind(ip, hour).first();
      if (c && c.n >= 10) return json({ error: '太频繁，稍后再试' }, 429);
      await db.prepare('INSERT INTO rate(ip,hour,n) VALUES(?,?,1) ON CONFLICT(ip,hour) DO UPDATE SET n=n+1').bind(ip, hour).run();
    }
    if (b.files.length > 12) return json({ error: '最多12个文件' }, 400);
    if (b.files.some(f => f.role) && !['reference', 'product', 'model'].every(r => b.files.filter(f => f.role === r).length === 1)) return json({ error: '需参考视频、商品白底图、模特图各一份' }, 400);
    const id = 'JX-' + rand(6).toUpperCase(), tok = rand(24);
    const saved = [];
    for (const [i, f] of b.files.entries()) {
      const ext = TYPES[f.mime];
      if (!ext) return json({ error: '只支持图片和 MP4/MOV/WebM 视频' }, 400);
      const buf = b64buf(f.dataBase64 || '');
      if (!buf.length || buf.length > 15 * 1024 * 1024) return json({ error: '单个文件需在15MB内' }, 400);
      const key = `uploads/${id}/${i}${ext}`;
      await storePut(env, key, buf, f.mime);
      saved.push({ role: ['reference', 'product', 'model'].includes(f.role) ? f.role : '', name: String(f.name || key).slice(0, 120), mime: f.mime, size: buf.length, path: key });
    }
    try {
      await db.prepare(`INSERT INTO jobs(id,token_hash,name,brief,template,duration_sec,language,aspect,status,stage,files,created_at,updated_at,client_request_id,claim_generation,existing_result)
        VALUES(?,?,?,?,?,?,?,?,'queued','queued',?,?,?,?,0,?)`)
        .bind(id, await sha(tok), String(b.name || '未命名项目').slice(0, 60), String(b.brief || '').slice(0, 1000),
          String(b.template || '').slice(0, 60), [5, 10, 15, 20, 25, 30].includes(+b.durationSec) ? +b.durationSec : 15,
          String(b.language || '中文').slice(0, 20), ['9:16', '16:9', '1:1'].includes(b.aspect) ? b.aspect : '9:16', JSON.stringify(saved), now, now,
          clientRequestId ? String(clientRequestId) : null, isExistingTest ? 1 : 0).run();
    } catch (e) {
      // 并发同 client_request_id 撞唯一约束：清掉刚存的素材，返回原订单。
      if (clientRequestId) {
        const existing = await db.prepare('SELECT * FROM jobs WHERE client_request_id=?').bind(String(clientRequestId)).first().catch(() => null);
        if (existing) { for (const f of saved) await storeDel(env, f.path); return dedupeReply(existing); }
      }
      throw e;
    }
    const j = await db.prepare('SELECT * FROM jobs WHERE id=?').bind(id).first();
    return json({ ...pub(j), token: tok }, 201);
  }

  const m = p.match(/^\/jobs\/([^/]+)(\/result)?$/);
  if (m && request.method === 'GET') {
    const j = await db.prepare('SELECT * FROM jobs WHERE id=?').bind(m[1]).first();
    if (!j || (await sha(url.searchParams.get('token') || '')) !== j.token_hash) return json({ error: '任务不存在' }, 404);
    if (!m[2]) return json(pub(j));
    if (!j.result_key) return json({ error: '还没做好' }, 409);
    const buf = await storeGet(env, j.result_key);
    if (!buf) return json({ error: '成片丢失' }, 404);
    return serveVideo(buf, request, j.id, url.searchParams.get('download') === '1');
  }

  // ---- 执行端（WORKER_KEY 只放 Cloudflare Secret，不进仓库；兼任配对 HMAC 的 pepper，勿再改）----
  if (p.startsWith('/worker/')) {
    const presented = request.headers.get('x-worker-key') || '';

    // 一次性配对（加固）：必须带高熵一次性授权令牌（x-pairing-token 头），
    // 服务端只存令牌 SHA-256 摘要（worker_auth.pairing_token_hash，管理员经 D1 写入），
    // 恒定时间比对；窗口未过期+摘要命中才原子消费（清窗口+清摘要+关闭 legacy 直比）。
    // 无令牌/错令牌/窗口外/过期/已消费一律 403，禁止无凭据公网配对窗。明文不落库。
    if (p === '/worker/pair' && request.method === 'POST') {
      if (!env.WORKER_KEY) return json({ error: 'pairing not ready' }, 503);
      if (!presented || presented.length > 512) return json({ error: 'unauthorized' }, 401);
      const ip = request.headers.get('cf-connecting-ip') || 'unknown';
      const hour = now.slice(0, 13);
      const c = await db.prepare('SELECT n FROM rate WHERE ip=? AND hour=?').bind('pair:' + ip, hour).first().catch(() => null);
      if (c && c.n >= 10) return json({ error: '太频繁，稍后再试' }, 429);
      await db.prepare('INSERT INTO rate(ip,hour,n) VALUES(?,?,1) ON CONFLICT(ip,hour) DO UPDATE SET n=n+1')
        .bind('pair:' + ip, hour).run().catch(() => {});
      const token = request.headers.get('x-pairing-token') || '';
      let row = null;
      try { row = await db.prepare('SELECT pairing_until, pairing_token_hash FROM worker_auth WHERE id=1').first(); }
      catch { return json({ error: 'pairing not ready' }, 503); } // 新列未迁移
      const tokenHash = token && token.length <= 512 ? await sha(token) : '0'.repeat(64);
      const storedHash = row?.pairing_token_hash || null;
      if (!row?.pairing_until || !(row.pairing_until > now) || !storedHash || !timingSafeEqual(tokenHash, storedHash))
        return json({ error: 'pairing window closed' }, 403);
      const hmac = await keyHmac(env.WORKER_KEY, presented);
      let r;
      try {
        r = await db.prepare(`UPDATE worker_auth SET key_hmac=?, paired_at=?, pairing_until=NULL, pairing_token_hash=NULL, legacy_enabled=0
          WHERE id=1 AND pairing_until IS NOT NULL AND pairing_until > ? AND pairing_token_hash=?`).bind(hmac, now, now, storedHash).run();
      } catch { return json({ error: 'pairing not ready' }, 503); }
      if ((r?.meta?.changes || 0) !== 1) return json({ error: 'pairing window closed' }, 403);
      return json({ ok: true, paired: true });
    }

    // 认证：已配对 HMAC 为主；旧 WORKER_KEY 直比仅 legacy_enabled=1 时允许，
    // 配对成功自动关闭（legacy_enabled=0），管理员可经 D1 重开。均恒定时间比较。
    if (!(await workerAuthed(db, env, presented))) return json({ error: 'unauthorized' }, 401);

    // 心跳上报 capacity（总名额）/busy（在途数）；未上报时保留旧值（子命令心跳不覆盖常驻上报）。
    const touchHeartbeat = async (workerId, report = {}) => {
      const cap = Number.isInteger(report.capacity) && report.capacity > 0 ? Math.min(report.capacity, 100) : null;
      const busy = Number.isInteger(report.busy) && report.busy >= 0 ? Math.min(report.busy, 100) : null;
      try {
        await db.prepare(`INSERT INTO worker_heartbeat(id,worker_id,seen_at,capacity,busy) VALUES(1,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET worker_id=excluded.worker_id, seen_at=excluded.seen_at,
          capacity=COALESCE(excluded.capacity, worker_heartbeat.capacity), busy=COALESCE(excluded.busy, worker_heartbeat.busy)`)
          .bind(String(workerId || 'worker').slice(0, 60), now, cap, busy).run();
      } catch { // 迁移未跑（无新列）时退回旧心跳，保证执行端不因部署顺序断线
        await db.prepare('INSERT INTO worker_heartbeat(id,worker_id,seen_at) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET worker_id=excluded.worker_id, seen_at=excluded.seen_at')
          .bind(String(workerId || 'worker').slice(0, 60), now).run().catch(() => {});
      }
    };
    // 存储真读写探针：只在心跳时、距上次探针超过 10 分钟才跑；先条件更新抢占探针权防并发重复写 KV。
    const probeStorageIfStale = async () => {
      const cutoff = new Date(Date.now() - PROBE_INTERVAL_MS).toISOString();
      let claimed = false;
      try {
        const r = await db.prepare('UPDATE worker_heartbeat SET storage_checked_at=? WHERE id=1 AND (storage_checked_at IS NULL OR storage_checked_at < ?)')
          .bind(now, cutoff).run();
        claimed = (r?.meta?.changes || 0) === 1;
      } catch { return; } // 无探针列（迁移未跑）：不探针，ready storage=false 诚实拒单
      if (!claimed) return;
      let ok = false;
      try {
        const probe = '__ready__/probe';
        await storePut(env, probe, new TextEncoder().encode('ok'), 'text/plain');
        const v = await storeGet(env, probe);
        ok = !!v && new TextDecoder().decode(v) === 'ok';
        await storeDel(env, probe);
      } catch { ok = false; }
      await db.prepare('UPDATE worker_heartbeat SET storage_ok=?, storage_checked_at=? WHERE id=1')
        .bind(ok ? 1 : 0, new Date().toISOString()).run().catch(() => {});
    };

    if (p === '/worker/heartbeat' && request.method === 'POST') {
      const b = await request.json().catch(() => ({}));
      await touchHeartbeat(b.workerId, b);
      await probeStorageIfStale();
      // 租约过期回收：已标记外部已提交（回执未知）→ reconciliation，不自动重派防重复生成；
      // 未提交外部的才重排队。防执行端崩了任务永久卡死。
      const rec = await db.prepare(`UPDATE jobs SET status='reconciliation',stage='reconciliation',lease_until=NULL,
          reconciliation_reason=COALESCE(reconciliation_reason,'外部已提交但回执未知，租约过期'),updated_at=?
        WHERE status IN (${ACTIVE.map(() => '?').join(',')}) AND lease_until IS NOT NULL AND lease_until < ? AND external_submitted_at IS NOT NULL`)
        .bind(now, ...ACTIVE, now).run().catch(() => null);
      const r = await db.prepare(`UPDATE jobs SET status='queued',stage='queued',claimed_by=NULL,lease_until=NULL,updated_at=?
        WHERE status IN (${ACTIVE.map(() => '?').join(',')}) AND lease_until IS NOT NULL AND lease_until < ? AND external_submitted_at IS NULL`)
        .bind(now, ...ACTIVE, now).run().catch(() => null);
      return json({ ok: true, requeued: r?.meta?.changes || 0, reconciliation: rec?.meta?.changes || 0 });
    }

    // 原子领取：条件 UPDATE 抢占，changes=1 才算领到，杜绝双执行端重复生成烧额度。
    async function tryClaim(jobId, workerId) {
      const lease = new Date(Date.now() + LEASE_MS).toISOString();
      const r = await db.prepare(`UPDATE jobs SET status='analyzing',stage='analyzing',claimed_by=?,lease_until=?,updated_at=?,
          claim_generation=COALESCE(claim_generation,0)+1
        WHERE id=? AND status='queued'`).bind(workerId, lease, now, jobId).run();
      return (r?.meta?.changes || 0) === 1;
    }

    if (p === '/worker/next') {
      const workerId = String(url.searchParams.get('workerId') || 'worker').slice(0, 60);
      await touchHeartbeat(workerId);
      if (url.searchParams.get('claim') !== '1') {
        const j = await db.prepare("SELECT * FROM jobs WHERE status='queued' ORDER BY created_at LIMIT 1").first();
        return json({ job: j ? { ...j, token_hash: undefined, claimGeneration: j.claim_generation || 0, files: JSON.parse(j.files) } : null });
      }
      for (let i = 0; i < 5; i++) {
        const cand = await db.prepare("SELECT id FROM jobs WHERE status='queued' ORDER BY created_at LIMIT 1").first();
        if (!cand) return json({ job: null });
        if (await tryClaim(cand.id, workerId)) {
          const j = await db.prepare('SELECT * FROM jobs WHERE id=?').bind(cand.id).first();
          return json({ job: { ...j, token_hash: undefined, claimGeneration: j.claim_generation || 0, files: JSON.parse(j.files) } });
        } // 被别人抢了，换下一单
      }
      return json({ job: null });
    }

    const wf = p.match(/^\/worker\/([^/]+)\/file\/(\d+)$/);
    if (wf && request.method === 'GET') {
      const j = await db.prepare('SELECT * FROM jobs WHERE id=?').bind(wf[1]).first();
      if (!j) return json({ error: '任务不存在' }, 404);
      const f = JSON.parse(j.files)[+wf[2]];
      if (!f) return json({ error: '文件不存在' }, 404);
      const buf = await storeGet(env, f.path);
      if (!buf) return json({ error: '文件丢失' }, 404);
      return new Response(buf, { headers: { 'Content-Type': f.mime, 'Content-Length': String(buf.length) } });
    }

    const w = p.match(/^\/worker\/([^/]+)\/(claim|status|complete|fail|external-submitted|reconciliation)$/);
    if (!w || request.method !== 'POST') return json({ error: 'not found' }, 404);
    const j = await db.prepare('SELECT * FROM jobs WHERE id=?').bind(w[1]).first();
    if (!j) return json({ error: '任务不存在' }, 404);
    const b = await request.json().catch(() => ({}));
    const workerId = String(b.workerId || 'worker').slice(0, 60);
    await touchHeartbeat(workerId);
    const lease = new Date(Date.now() + LEASE_MS).toISOString();

    if (w[2] === 'claim') {
      if (!(await tryClaim(j.id, workerId))) return json({ error: '已被领取' }, 409);
    } else {
      // complete/fail 可从 reconciliation 收尾（回执核对清楚后）；其余操作须在 ACTIVE。
      const allowed = ['complete', 'fail'].includes(w[2]) ? [...ACTIVE, 'reconciliation'] : ACTIVE;
      if (!allowed.includes(j.status)) return json({ error: `任务状态${j.status}不可操作（需先领取且未完成）` }, 409);
      if (j.claimed_by && j.claimed_by !== workerId) return json({ error: '任务已被其他执行端领取' }, 409);
      // claim generation 租约绑定：必须带当前 generation，旧代/缺失一律 409，防旧执行端误操作新领取。
      const gen = b.generation ?? b.claimGeneration;
      if (!Number.isInteger(gen) || gen !== (j.claim_generation || 0)) return json({ error: 'claim generation 不匹配（旧租约或缺失）' }, 409);
      if (w[2] === 'external-submitted' || w[2] === 'reconciliation') {
        const toRec = w[2] === 'reconciliation';
        const r = await db.prepare(`UPDATE jobs SET external_submitted_at=COALESCE(external_submitted_at,?),
            provider_job_id=COALESCE(?,provider_job_id), provider_receipt=COALESCE(?,provider_receipt),
            status=?,stage=?,reconciliation_reason=?,lease_until=?,updated_at=?
          WHERE id=? AND claim_generation=? AND status IN (${ACTIVE.map(() => '?').join(',')})`)
          .bind(now, b.providerJobId ? String(b.providerJobId).slice(0, 200) : null,
            b.providerReceipt ? JSON.stringify(b.providerReceipt).slice(0, 4000) : null,
            toRec ? 'reconciliation' : j.status, toRec ? 'reconciliation' : j.stage,
            toRec ? String(b.reason || '外部已提交但回执未知').slice(0, 300) : j.reconciliation_reason,
            toRec ? null : lease, now, j.id, gen, ...ACTIVE).run();
        if ((r?.meta?.changes || 0) !== 1) return json({ error: '状态已变更' }, 409);
      } else
      if (w[2] === 'status') {
        if (!ACTIVE.includes(b.stage)) return json({ error: 'stage不对（done/failed走complete/fail）' }, 400);
        const r = await db.prepare(`UPDATE jobs SET status=?,stage=?,handover=COALESCE(?,handover),lease_until=?,updated_at=?
          WHERE id=? AND claim_generation=? AND status IN (${ACTIVE.map(() => '?').join(',')})`)
          .bind(b.stage, b.stage, b.handover ? JSON.stringify(b.handover) : null, lease, now, j.id, gen, ...ACTIVE).run();
        if ((r?.meta?.changes || 0) !== 1) return json({ error: '状态已变更' }, 409);
      } else if (w[2] === 'complete') {
        const buf = b64buf(b.dataBase64 || '');
        const bad = await validateComplete(b, buf, j.duration_sec);
        if (bad) return json({ error: bad }, 422);
        const key = `results/${j.id}.mp4`;
        await storePut(env, key, buf, 'video/mp4');
        const r = await db.prepare(`UPDATE jobs SET status='done',stage='done',result_key=?,result_size=?,error=NULL,lease_until=NULL,updated_at=?,
            provider_job_id=?,provider_receipt=?,input_hash=?,output_hash=?,qc=?,existing_result=?
          WHERE id=? AND claim_generation=? AND status IN (${[...ACTIVE, 'reconciliation'].map(() => '?').join(',')})`)
          .bind(key, buf.length, now,
            String(b.providerJobId || b.provider_job_id).trim().slice(0, 200),
            JSON.stringify(b.providerReceipt ?? b.receipt).slice(0, 4000),
            String(b.inputHash), String(b.outputHash), JSON.stringify(b.qc), b.existing === true ? 1 : 0,
            j.id, gen, ...ACTIVE, 'reconciliation').run();
        if ((r?.meta?.changes || 0) !== 1) { await storeDel(env, key); return json({ error: '状态已变更，成片未生效' }, 409); }
      } else { // fail
        const r = await db.prepare(`UPDATE jobs SET status='failed',stage='failed',error=?,lease_until=NULL,updated_at=?
          WHERE id=? AND claim_generation=? AND status IN (${[...ACTIVE, 'reconciliation'].map(() => '?').join(',')})`)
          .bind(String(b.error || '失败').slice(0, 300), now, j.id, gen, ...ACTIVE, 'reconciliation').run();
        if ((r?.meta?.changes || 0) !== 1) return json({ error: '状态已变更' }, 409);
      }
    }
    return json(pub(await db.prepare('SELECT * FROM jobs WHERE id=?').bind(j.id).first()));
  }
  return json({ error: 'not found' }, 404);
}
