// Cloudflare Pages Functions 版（与本地 server.mjs 同 API）
// 绑定：D1=DB，KV 或 R2=BUCKET（自动识别，公网现用免绑卡 KV），Secret WORKER_KEY。
const TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm' };
const STAGES = ['queued', 'analyzing', 'storyboard', 'generating', 'editing', 'checking', 'done', 'failed'];
const ACTIVE = ['analyzing', 'storyboard', 'generating', 'editing', 'checking'];
const LEASE_MS = 10 * 60 * 1000;          // 领取租约：执行端靠 status/heartbeat 续租
const HEARTBEAT_ONLINE_MS = 90 * 1000;    // 心跳 90 秒内算执行端在线
const MAX_RESULT = 25 * 1024 * 1024;      // KV 单值上限 25MB
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json' } });
async function sha(s) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const rand = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');
const pub = j => ({ id: j.id, name: j.name, status: j.status, stage: j.stage, durationSec: j.duration_sec, aspect: j.aspect || '9:16', language: j.language, template: j.template, createdAt: j.created_at, updatedAt: j.updated_at, error: j.error, hasResult: !!j.result_key, resultSize: j.result_size || null });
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
  if (Math.abs(dur - wantSec) > Math.max(1.5, wantSec * 0.1)) return `成片时长${dur.toFixed(1)}秒与所选${wantSec}秒不符`;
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

export async function onRequest({ request, env, params }) {
  const p = '/' + (params.path || []).join('/');
  const url = new URL(request.url);
  const db = env.DB, now = new Date().toISOString();

  if (p === '/health') return json({ ok: !!(env.DB && env.BUCKET && env.WORKER_KEY), db: !!env.DB, bucket: !!env.BUCKET, workerKey: !!env.WORKER_KEY });
  if (!env.DB || !env.BUCKET) return json({ error: '后台存储未绑定，请稍后再试' }, 503);

  // 就绪检查：存储真读写 + 执行端心跳。ready=false 时前端提示排队/维护，不假装能出片。
  if (p === '/ready') {
    let storage = false;
    try {
      const probe = `__ready__/probe-${rand(4)}`;
      await storePut(env, probe, new TextEncoder().encode('ok'), 'text/plain');
      const v = await storeGet(env, probe);
      storage = !!v && new TextDecoder().decode(v) === 'ok';
      await storeDel(env, probe);
    } catch { storage = false; }
    let hb = null;
    try { hb = await db.prepare('SELECT worker_id, seen_at FROM worker_heartbeat WHERE id=1').first(); } catch { hb = null; }
    const ageSec = hb ? Math.round((Date.now() - Date.parse(hb.seen_at)) / 1000) : null;
    const online = ageSec !== null && ageSec * 1000 <= HEARTBEAT_ONLINE_MS;
    const ready = storage && online;
    return json({ ready, db: true, storage, worker: { online, lastSeen: hb?.seen_at || null, ageSec } }, ready ? 200 : 503);
  }

  if (p === '/jobs' && request.method === 'POST') {
    const ip = request.headers.get('cf-connecting-ip') || 'unknown';
    const hour = now.slice(0, 13);
    const c = await db.prepare('SELECT n FROM rate WHERE ip=? AND hour=?').bind(ip, hour).first();
    if (c && c.n >= 10) return json({ error: '太频繁，稍后再试' }, 429);
    await db.prepare('INSERT INTO rate(ip,hour,n) VALUES(?,?,1) ON CONFLICT(ip,hour) DO UPDATE SET n=n+1').bind(ip, hour).run();

    const b = await request.json().catch(() => null);
    if (!b || !Array.isArray(b.files) || !b.files.length) return json({ error: '先上传素材' }, 400);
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
    await db.prepare(`INSERT INTO jobs(id,token_hash,name,brief,template,duration_sec,language,aspect,status,stage,files,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,'queued','queued',?,?,?)`)
      .bind(id, await sha(tok), String(b.name || '未命名项目').slice(0, 60), String(b.brief || '').slice(0, 1000),
        String(b.template || '').slice(0, 60), [5, 10, 15, 20, 25, 30].includes(+b.durationSec) ? +b.durationSec : 15,
        String(b.language || '中文').slice(0, 20), ['9:16', '16:9', '1:1'].includes(b.aspect) ? b.aspect : '9:16', JSON.stringify(saved), now, now).run();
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

  // ---- 执行端（WORKER_KEY 只放 Cloudflare Secret，不进仓库）----
  if (p.startsWith('/worker/')) {
    if (!env.WORKER_KEY || request.headers.get('x-worker-key') !== env.WORKER_KEY) return json({ error: 'unauthorized' }, 401);

    const touchHeartbeat = workerId => db.prepare(
      'INSERT INTO worker_heartbeat(id,worker_id,seen_at) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET worker_id=excluded.worker_id, seen_at=excluded.seen_at')
      .bind(String(workerId || 'worker').slice(0, 60), now).run().catch(() => {});

    if (p === '/worker/heartbeat' && request.method === 'POST') {
      const b = await request.json().catch(() => ({}));
      await touchHeartbeat(b.workerId);
      // 顺带回收租约过期且未完成的任务，防执行端崩了任务永久卡死
      const r = await db.prepare(`UPDATE jobs SET status='queued',stage='queued',claimed_by=NULL,lease_until=NULL,updated_at=?
        WHERE status IN (${ACTIVE.map(() => '?').join(',')}) AND lease_until IS NOT NULL AND lease_until < ?`)
        .bind(now, ...ACTIVE, now).run().catch(() => null);
      return json({ ok: true, requeued: r?.meta?.changes || 0 });
    }

    // 原子领取：条件 UPDATE 抢占，changes=1 才算领到，杜绝双执行端重复生成烧额度。
    async function tryClaim(jobId, workerId) {
      const lease = new Date(Date.now() + LEASE_MS).toISOString();
      const r = await db.prepare(`UPDATE jobs SET status='analyzing',stage='analyzing',claimed_by=?,lease_until=?,updated_at=?
        WHERE id=? AND status='queued'`).bind(workerId, lease, now, jobId).run();
      return (r?.meta?.changes || 0) === 1;
    }

    if (p === '/worker/next') {
      const workerId = String(url.searchParams.get('workerId') || 'worker').slice(0, 60);
      await touchHeartbeat(workerId);
      if (url.searchParams.get('claim') !== '1') {
        const j = await db.prepare("SELECT * FROM jobs WHERE status='queued' ORDER BY created_at LIMIT 1").first();
        return json({ job: j ? { ...j, token_hash: undefined, files: JSON.parse(j.files) } : null });
      }
      for (let i = 0; i < 5; i++) {
        const cand = await db.prepare("SELECT id FROM jobs WHERE status='queued' ORDER BY created_at LIMIT 1").first();
        if (!cand) return json({ job: null });
        if (await tryClaim(cand.id, workerId)) {
          const j = await db.prepare('SELECT * FROM jobs WHERE id=?').bind(cand.id).first();
          return json({ job: { ...j, token_hash: undefined, files: JSON.parse(j.files) } });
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

    const w = p.match(/^\/worker\/([^/]+)\/(claim|status|complete|fail)$/);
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
      if (!ACTIVE.includes(j.status)) return json({ error: `任务状态${j.status}不可操作（需先领取且未完成）` }, 409);
      if (j.claimed_by && j.claimed_by !== workerId) return json({ error: '任务已被其他执行端领取' }, 409);
      if (w[2] === 'status') {
        if (!ACTIVE.includes(b.stage)) return json({ error: 'stage不对（done/failed走complete/fail）' }, 400);
        const r = await db.prepare(`UPDATE jobs SET status=?,stage=?,handover=COALESCE(?,handover),lease_until=?,updated_at=?
          WHERE id=? AND status IN (${ACTIVE.map(() => '?').join(',')})`)
          .bind(b.stage, b.stage, b.handover ? JSON.stringify(b.handover) : null, lease, now, j.id, ...ACTIVE).run();
        if ((r?.meta?.changes || 0) !== 1) return json({ error: '状态已变更' }, 409);
      } else if (w[2] === 'complete') {
        const buf = b64buf(b.dataBase64 || '');
        const bad = validateResult(buf, j.duration_sec);
        if (bad) return json({ error: bad }, 422);
        const key = `results/${j.id}.mp4`;
        await storePut(env, key, buf, 'video/mp4');
        const r = await db.prepare(`UPDATE jobs SET status='done',stage='done',result_key=?,result_size=?,error=NULL,lease_until=NULL,updated_at=?
          WHERE id=? AND status IN (${ACTIVE.map(() => '?').join(',')})`)
          .bind(key, buf.length, now, j.id, ...ACTIVE).run();
        if ((r?.meta?.changes || 0) !== 1) { await storeDel(env, key); return json({ error: '状态已变更，成片未生效' }, 409); }
      } else { // fail
        const r = await db.prepare(`UPDATE jobs SET status='failed',stage='failed',error=?,lease_until=NULL,updated_at=?
          WHERE id=? AND status IN (${ACTIVE.map(() => '?').join(',')})`)
          .bind(String(b.error || '失败').slice(0, 300), now, j.id, ...ACTIVE).run();
        if ((r?.meta?.changes || 0) !== 1) return json({ error: '状态已变更' }, 409);
      }
    }
    return json(pub(await db.prepare('SELECT * FROM jobs WHERE id=?').bind(j.id).first()));
  }
  return json({ error: 'not found' }, 404);
}
