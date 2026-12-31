// Cloudflare Pages Functions 版（与本地 server.mjs 同 API）
// 绑定：D1=DB，R2=BUCKET，环境变量 WORKER_KEY。选型理由见 部署说明.md
const TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm' };
const STAGES = ['queued', 'analyzing', 'storyboard', 'generating', 'editing', 'checking', 'done', 'failed'];
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json' } });
async function sha(s) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const rand = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');
const pub = j => ({ id: j.id, name: j.name, status: j.status, stage: j.stage, durationSec: j.duration_sec, aspect: j.aspect || '9:16', language: j.language, template: j.template, createdAt: j.created_at, updatedAt: j.updated_at, error: j.error, hasResult: !!j.result_key });
const b64buf = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

export async function onRequest({ request, env, params }) {
  const p = '/' + (params.path || []).join('/');
  const url = new URL(request.url);
  const db = env.DB, now = new Date().toISOString();

  if (p === '/health') return json({ ok: !!(env.DB && env.BUCKET), db: !!env.DB, bucket: !!env.BUCKET, workerKey: !!env.WORKER_KEY });
  if (!env.DB || !env.BUCKET) return json({ error: '后台存储未绑定，请稍后再试' }, 503);

  if (p === '/jobs' && request.method === 'POST') {
    // 防刷：同IP每小时10单（D1计数；量大后换 Cloudflare Rate Limiting 规则）
    const ip = request.headers.get('cf-connecting-ip') || 'unknown';
    const hour = now.slice(0, 13);
    const c = await db.prepare('SELECT n FROM rate WHERE ip=? AND hour=?').bind(ip, hour).first();
    if (c && c.n >= 10) return json({ error: '太频繁，稍后再试' }, 429);
    await db.prepare('INSERT INTO rate(ip,hour,n) VALUES(?,?,1) ON CONFLICT(ip,hour) DO UPDATE SET n=n+1').bind(ip, hour).run();

    const b = await request.json().catch(() => null);
    if (!b || !Array.isArray(b.files) || !b.files.length) return json({ error: '先上传素材' }, 400);
    if (b.files.length > 12) return json({ error: '最多12个文件' }, 400);
    if (b.files.some(f => f.role) && !['reference','product','model'].every(r => b.files.filter(f => f.role === r).length === 1)) return json({ error: '需参考视频、商品白底图、模特图各一份' }, 400);
    const id = 'JX-' + rand(6).toUpperCase(), tok = rand(24);
    const saved = [];
    for (const [i, f] of b.files.entries()) {
      const ext = TYPES[f.mime];
      if (!ext) return json({ error: '只支持图片和 MP4/MOV/WebM 视频' }, 400);
      const buf = b64buf(f.dataBase64 || '');
      if (!buf.length || buf.length > 15 * 1024 * 1024) return json({ error: '单个文件需在15MB内' }, 400);
      const key = `uploads/${id}/${i}${ext}`;
      await env.BUCKET.put(key, buf, { httpMetadata: { contentType: f.mime } });
      saved.push({ role: ['reference','product','model'].includes(f.role) ? f.role : '', name: String(f.name || key).slice(0, 120), mime: f.mime, size: buf.length, path: key });
    }
    await db.prepare(`INSERT INTO jobs(id,token_hash,name,brief,template,duration_sec,language,aspect,status,stage,files,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,'queued','queued',?,?,?)`)
      .bind(id, await sha(tok), String(b.name || '未命名项目').slice(0, 60), String(b.brief || '').slice(0, 1000),
        String(b.template || '').slice(0, 60), [5, 10, 15, 20, 25, 30].includes(+b.durationSec) ? +b.durationSec : 15,
        String(b.language || '中文').slice(0, 20), ['9:16','16:9','1:1'].includes(b.aspect) ? b.aspect : '9:16', JSON.stringify(saved), now, now).run();
    const j = await db.prepare('SELECT * FROM jobs WHERE id=?').bind(id).first();
    return json({ ...pub(j), token: tok }, 201);
  }

  const m = p.match(/^\/jobs\/([^/]+)(\/result)?$/);
  if (m && request.method === 'GET') {
    const j = await db.prepare('SELECT * FROM jobs WHERE id=?').bind(m[1]).first();
    if (!j || (await sha(url.searchParams.get('token') || '')) !== j.token_hash) return json({ error: '任务不存在' }, 404);
    if (!m[2]) return json(pub(j));
    if (!j.result_key) return json({ error: '还没做好' }, 409);
    const obj = await env.BUCKET.get(j.result_key);
    if (!obj) return json({ error: '成片丢失' }, 404);
    return new Response(obj.body, { headers: { 'Content-Type': 'video/mp4', 'Content-Disposition': `attachment; filename="${j.id}.mp4"` } });
  }

  // Muse 后台轮询（WORKER_KEY 只放 Cloudflare 环境变量，不进仓库）
  if (p.startsWith('/worker/')) {
    if (request.headers.get('x-worker-key') !== env.WORKER_KEY) return json({ error: 'unauthorized' }, 401);
    if (p === '/worker/next') {
      const j = await db.prepare("SELECT * FROM jobs WHERE status='queued' ORDER BY created_at LIMIT 1").first();
      return json({ job: j ? { ...j, token_hash: undefined, files: JSON.parse(j.files) } : null });
    }
    const wf = p.match(/^\/worker\/([^/]+)\/file\/(\d+)$/);
    if (wf && request.method === 'GET') {
      const j = await db.prepare('SELECT * FROM jobs WHERE id=?').bind(wf[1]).first();
      if (!j) return json({ error: '任务不存在' }, 404);
      const f = JSON.parse(j.files)[+wf[2]];
      if (!f) return json({ error: '文件不存在' }, 404);
      const obj = await env.BUCKET.get(f.path);
      if (!obj) return json({ error: '文件丢失' }, 404);
      return new Response(obj.body, { headers: { 'Content-Type': f.mime } });
    }
    const w = p.match(/^\/worker\/([^/]+)\/(claim|status|complete|fail)$/);
    if (!w || request.method !== 'POST') return json({ error: 'not found' }, 404);
    const j = await db.prepare('SELECT * FROM jobs WHERE id=?').bind(w[1]).first();
    if (!j) return json({ error: '任务不存在' }, 404);
    const b = await request.json().catch(() => ({}));
    if (w[2] === 'claim') {
      if (j.status !== 'queued') return json({ error: '已被领取' }, 409);
      await db.prepare("UPDATE jobs SET status='analyzing',stage='analyzing',updated_at=? WHERE id=?").bind(now, j.id).run();
    } else if (w[2] === 'status') {
      if (!STAGES.includes(b.stage)) return json({ error: 'stage不对' }, 400);
      await db.prepare('UPDATE jobs SET status=?,stage=?,handover=COALESCE(?,handover),updated_at=? WHERE id=?')
        .bind(b.stage, b.stage, b.handover ? JSON.stringify(b.handover) : null, now, j.id).run();
    } else if (w[2] === 'complete') {
      const buf = b64buf(b.dataBase64 || '');
      if (!buf.length) return json({ error: '缺成片文件' }, 400);
      const key = `results/${j.id}.mp4`;
      await env.BUCKET.put(key, buf, { httpMetadata: { contentType: 'video/mp4' } });
      await db.prepare("UPDATE jobs SET status='done',stage='done',result_key=?,error=NULL,updated_at=? WHERE id=?").bind(key, now, j.id).run();
    } else {
      await db.prepare("UPDATE jobs SET status='failed',stage='failed',error=?,updated_at=? WHERE id=?")
        .bind(String(b.error || '失败').slice(0, 300), now, j.id).run();
    }
    return json(pub(await db.prepare('SELECT * FROM jobs WHERE id=?').bind(j.id).first()));
  }
  return json({ error: 'not found' }, 404);
}
