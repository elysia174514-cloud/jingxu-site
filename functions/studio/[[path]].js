// Studio V5 • isolated from /api/jobs. Reuse the production KV/R2 and MP4 readers.
const MAX_RESULT=25*1024*1024;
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


async function liveOrdersEnabled(db) {
  try {
    const r = await db.prepare('SELECT live_orders_enabled FROM site_config WHERE id=1').first();
    return r?.live_orders_enabled === 1;
  } catch { return false; }
}



const H={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer'};
const out=(data,status=200,headers={})=>Response.json(data,{status,headers:{...H,...headers}});
function check(pass,message='请求无效',status=400){if(!pass)throw Object.assign(new Error(message),{expected:status})}
const sha=s=>shaBuf(new TextEncoder().encode(s));
const token=()=>crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','');
const binding='__Host-s5';
const day=86400000,limit=15*1024*1024;
const schema=[
"CREATE TABLE IF NOT EXISTS v5_alias (login TEXT PRIMARY KEY, workspace TEXT UNIQUE)",
"CREATE TABLE IF NOT EXISTS v5_user (uid TEXT PRIMARY KEY, proof TEXT NOT NULL, created INTEGER NOT NULL)",
"CREATE TABLE IF NOT EXISTS v5_sessions (k TEXT PRIMARY KEY, uid TEXT NOT NULL, expires INTEGER NOT NULL)",
"CREATE TABLE IF NOT EXISTS v5_rate (k TEXT PRIMARY KEY,n INTEGER NOT NULL, expires INTEGER NOT NULL)",
"CREATE TABLE IF NOT EXISTS v5_media (uid TEXT, hash TEXT, mime TEXT, bytes INTEGER, expires INTEGER, PRIMARY KEY(uid,hash))",
"CREATE TABLE IF NOT EXISTS v5_node (id INTEGER PRIMARY KEY, at INTEGER, config TEXT)",
"CREATE TABLE IF NOT EXISTS v5_orders (id TEXT PRIMARY KEY, uid TEXT NOT NULL, fingerprint TEXT NOT NULL, spec TEXT NOT NULL, created INTEGER, updated INTEGER, status TEXT, stage TEXT, held INTEGER DEFAULT 0, credit INTEGER DEFAULT 0, state TEXT DEFAULT '{}', lease TEXT, until_ms INTEGER, pause INTEGER DEFAULT 0, attempt INTEGER DEFAULT 0, version INTEGER DEFAULT 0, error TEXT, result TEXT, UNIQUE(uid,fingerprint))",
"CREATE INDEX IF NOT EXISTS v5_history ON v5_orders(uid,updated)",
"CREATE INDEX IF NOT EXISTS v5_lease ON v5_orders(status,until_ms)"
];
let schemaDB;
async function init(db){
 if(schemaDB===db)return;
 await db.batch(schema.map(sql=>db.prepare(sql)));
 schemaDB=db;
}
const raw=async(r,max)=>{
 check(Number(r.headers.get('Content-Length')||0)<=max,'文件过大',413);
 const reader=r.body?.getReader();check(reader,'没有收到数据');
 let total=0,parts=[];
 while(true){const {value,done}=await reader.read();if(done)break;total+=value.byteLength;
 if(total>max){await reader.cancel();check(false,'文件过大',413)}parts.push(value)}
 const buf=new Uint8Array(total);let at=0;for(const v of parts){buf.set(v,at);at+=v.length}return buf
};
async function body(r,max=16000){
 const buf=await raw(r,max);let value;
 try{value=JSON.parse(new TextDecoder().decode(buf))}catch{}
 check(value&&typeof value==='object'&&!Array.isArray(value),'请检查提交的参数');return value
}
const typeOf=b=>{
 const s=(i,l)=>String.fromCharCode(...b.subarray(i,i+l));
 if(b.length<32)return '';
 if(s(0,3)==='\xff\xd8\xff')return 'image/jpeg';
 if(s(0,8)==='\x89PNG\r\n\x1a\n')return 'image/png';
 if(s(0,4)==='RIFF'&&s(8,4)==='WEBP')return 'image/webp';
 if(s(4,4)==='ftyp'&&/^(iso.|avc1|mp4.|M4V |qt  |MSNV|dash)/i.test(s(8,4)))return s(8,4)==='qt  '?'video/quicktime':'video/mp4';
 if(s(0,4)==='\x1aE\xdf\xa3'&&s(0,256).includes('webm'))return 'video/webm';
 return ''
};
const key=(uid,h)=>'studio5/'+uid+'/'+h;
const roles=['reference','product','model'];
const price=(d,rework)=>({video:d*8,hold:d*8+50+rework*50,credit:d*8+rework*40});
const one=(o,allowed)=>{check(allowed.includes(o),'参数超出范围');return o};
function clean(b){
 check(b.authorized===true,'请先确认素材授权与模特已成年');
 const media=roles.map(r=>b[r]);check(media.every(h=>HEX64.test(h))&&new Set(media).size===3,'请分别上传参考视频、商品图和模特图');
 const take=(v,max)=>{check(typeof v==='string'&&v.length<=max);return v.trim()};
 const count=one(b.count,[1,2,3]),duration=one(b.duration,[5,10,15,20,25,30]);
 return {reference:b.reference,product:b.product,model:b.model,market:one(b.market,['JP','VN','US','PH','CN','ID']),
 language:one(b.language,['ja','vi','en','zh','id','tl']),category:one(b.category,['男装','女装','美妆','个护','家居','数码','配饰','其他']),
 platform:one(b.platform,['TikTok Shop','抖音','Facebook']),style:one(b.style,['参考节奏','上身展示','细节实拍','生活场景']),
 voice:one(b.voice,['marin','cedar']),brief:take(b.brief,650),duration,aspect:'9:16',count,rework:one(b.rework,[0,1,2]),authorized:true}
}
function visible(row){
 const state=JSON.parse(row.state||'{}'),spec=JSON.parse(row.spec);
 const receipt=Object.values(state.calls||{}).filter(c=>c.provider==='runway'&&c.id).map(c=>({id:c.id,seconds:c.seconds,credits:c.credits}));
 return {id:row.id,spec,updated:row.updated,created:row.created,stage:row.stage,status:row.status,error:row.error,
 paused:!!row.pause,held:row.held,receipts:receipt,plan:state.plan,review:state.review,progress:state.progress,retryable:!!state.retryable,
 result:row.status==='done'&&row.result?JSON.parse(row.result):null}
}
export async function onRequest(ctx){
 try{return await handle(ctx)}catch(e){
  if(e?.expected)return out({error:e.message},e.expected);
  return out({error:'服务端暂时无法处理。请刷新任务记录确认状态，切勿重复付款。'},503)
 }
}
async function handle({request:r,env,waitUntil}){
 const url=new URL(r.url),p=url.pathname.replace(/^\/studio\/?/,'').replace(/\/$/,''),db=env.DB,now=Date.now();
 const post=r.method==='POST',get=r.method==='GET';
 check(post||get,'不支持该操作',405);
 const preview=env.CF_PAGES_BRANCH&&env.CF_PAGES_BRANCH!=='main';
 if(p==='status'&&(!db||!env.BUCKET||preview))return out({version:5,storage:false,enabled:false,reason:'预览环境未接入生产数据'});
 check(db&&env.BUCKET&&!preview,'当前站点未接入存储',503);
 await init(db);
 const sql=(query,...a)=>a.length?db.prepare(query).bind(...a):db.prepare(query),first=(...a)=>sql(...a).first(),run=(...a)=>sql(...a).run();
 const rate=async(k,max,period=3600000)=>{
  const end=(Math.floor(now/period)+1)*period;
  const row=await first('INSERT INTO v5_rate(k,n,expires) VALUES(?,1,?) ON CONFLICT(k) DO UPDATE SET n=n+1 RETURNING n',k+end,end);
  check(row.n<=max,'请求太频繁，请稍后再试',429);
 };
 const c={r,env,db,url,now,sql,first,run,post,get,rate};
 if(url.pathname.startsWith(netRoot))return nWorker(c);
 if(get&&p==='connection')return out(await nInfo(c));
 const node=p.startsWith('node/');
 if(node){
  const secret=env.STUDIO_NODE_SECRET,provided=r.headers.get('Authorization')||'';
  check(secret?.length>=32&&provided.length<400&&await sha(provided)===await sha('Bearer '+secret),'执行服务未配对',403)
 }else if(post){
  check(r.headers.get('Origin')===url.origin&&r.headers.get('X-Studio')==='5','来源验证失败',403)
 }
 const ip=await sha(r.headers.get('CF-Connecting-IP')||'dev');
 const sid=r.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-s5=([a-f0-9]{64})(?:;|$)/)?.[1];
 const session=sid&&await sha('session:'+sid);
 const uid=!node&&session&&(await first('SELECT uid FROM v5_sessions WHERE k=? AND expires>?',session,now))?.uid;
 const cookie=(v,age)=>({'Set-Cookie':binding+'='+v+'; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age='+age});
 const guest=!!uid&&!(await first('SELECT uid FROM v5_user WHERE uid=?',uid))&&!(await first('SELECT login FROM v5_alias WHERE workspace=?',uid));
 if(p==='device'&&post){
   check(!uid,'已有私人会话，请刷新后再试',409);
   await rate('device'+ip,6,day);await rate('slots',160,day);
   const value=token(),deviceID=token();
   await db.batch([sql('DELETE FROM v5_sessions WHERE expires<?',now),sql('DELETE FROM v5_rate WHERE expires<?',now),sql('INSERT INTO v5_sessions VALUES(?,?,?)',await sha('session:'+value),deviceID,now+7*day)]);
   return out({ok:true},200,cookie(value,604800))
 }
 if(p==='session'&&post){
  await rate('signin'+ip,24,900000);
  const b=await body(r);
  if(b.action==='logout'){if(session)await run('DELETE FROM v5_sessions WHERE k=?',session);return out({ok:true},200,cookie('',0))}
  check(HEX64.test(b.name)&&HEX64.test(b.proof),'请填写本站账号和口令');
  const id=await sha('v5:'+b.name),proof=await sha(id+':'+b.proof);
  check(['register','login'].includes(b.action));
  if(b.action==='register'){
   await rate('join'+ip,4,day);await rate('registrations',80,day);
   const batch=[sql('INSERT OR IGNORE INTO v5_user VALUES(?,?,?)',id,proof,now)];
   if(guest)batch.push(sql('INSERT OR IGNORE INTO v5_alias SELECT ?,? WHERE EXISTS (SELECT 1 FROM v5_user WHERE uid=? AND proof=? AND created=?)',id,uid,id,proof,now));
   const [change,linked]=await db.batch(batch);
   check(change.meta.changes,'账号已注册，请直接登录',409);check(!guest||linked.meta.changes,'空间已变更，请重新登录',409);
  }
  const u=await first('SELECT uid FROM v5_user WHERE uid=? AND proof=?',id,proof);
  check(u,'账号或口令有误',401);
  const space=(await first('SELECT workspace FROM v5_alias WHERE login=?',id))?.workspace||id;
  const value=token();await db.batch([sql('DELETE FROM v5_sessions WHERE expires<?',now),sql('DELETE FROM v5_rate WHERE expires<?',now),sql('INSERT INTO v5_sessions VALUES(?,?,?)',await sha('session:'+value),space,now+30*day)]);
  if(guest&&session)await run('DELETE FROM v5_sessions WHERE k=?',session);return out({uid:space.slice(0,24)},200,cookie(value,2592000))
 }
 async function gate(user){
  const n=await first('SELECT * FROM v5_node WHERE id=1'),cfg=JSON.parse(n?.config||'{}');
  const live=await liveOrdersEnabled(db),owner=!!user&&!guest&&cfg.owner===user.slice(0,24);
  const access=owner&&cfg.limit>0&&(live||cfg.pilot===true);
  let reason='';
  if(!env.STUDIO_NODE_SECRET||!n)reason='生成服务尚未连接';
  else if(now-n.at>120000)reason='云端执行器离线';
  else if(!cfg.ready)reason=cfg.reason||'生成接口未就绪';
  else if(!user||guest)reason='登录后可提交';
  else if(!access)reason='此空间尚未开通生成预算';
  else if(!cfg.credits)reason='视频额度不足';
  const spent=owner?await first("SELECT COALESCE(SUM(held),0) used,COALESCE(SUM(CASE WHEN status NOT IN ('done','failed') THEN credit ELSE 0 END),0) pending,COUNT(*) orders FROM v5_orders WHERE uid=? AND held>0",user):null;
  if(!reason&&!live&&spent?.orders)reason='私测订单已提交，等待验收';
  return {version:5,storage:true,guest,uid:user?user.slice(0,24):null,reason,enabled:!reason,pilot:!live,liveOrders:live,
    budget:owner?Math.max(0,cfg.limit-spent.used):0,credits:owner?Math.max(0,cfg.credits-spent.pending):0,
    nodeReady:!!n&&now-n.at<=120000&&cfg.ready,pending:spent?.pending||0,cap:owner?cfg.limit:0};
 }
 if(get&&p==='status')return out(await gate(uid));
 if(!node){
  check(uid,'请先进入我的空间',401);
  if(post)await rate('post'+uid,125);
  if(p==='media'&&post){
   const bytes=await raw(r,limit),h=await shaBuf(bytes),mime=typeOf(bytes);
   check(mime&&mime===r.headers.get('Content-Type'),'素材内容与文件类型不符',415);
   const old=await first('SELECT * FROM v5_media WHERE uid=? AND hash=?',uid,h);
   if(!old||old.expires<now+day){
    const g=await gate(uid);
    if(!g.cap){await rate('files'+uid,9,day);await rate('media'+ip,18,day);await rate('free',30,day);const storage=await first('SELECT COALESCE(SUM(bytes),0) total FROM v5_media WHERE expires>?',now);check(storage.total+bytes.length<=700*1024*1024,'试用存储空间暂满',429)}
    const k=key(uid,h);
    if(isKV(env.BUCKET))await env.BUCKET.put(k,bytes,{expirationTtl:604800});
    else await storePut(env,k,bytes,mime);
    await run('INSERT OR REPLACE INTO v5_media VALUES(?,?,?,?,?)',uid,h,mime,bytes.length,now+7*day);
   }
   return out({hash:h,mime,size:bytes.length})
  }
  const asset=p.match(/^media\/([a-f0-9]{64})$/);
  if(asset&&get){
   const o=await first('SELECT * FROM v5_media WHERE uid=? AND hash=? AND expires>?',uid,asset[1],now);
   check(o,'素材已过期，请重新选择',404);
   const buf=await storeGet(env,key(uid,asset[1]));
   check(buf&&await shaBuf(buf)===asset[1],'素材尚在同步，请稍后重试',503);
   if(o.mime.startsWith('video/mp4')){const res=serveVideo(buf,r,'reference',false);for(const [k,v] of Object.entries(H))res.headers.set(k,v);return res}
   return new Response(buf,{headers:{...H,'Content-Type':o.mime,'Content-Security-Policy':"default-src 'none'; sandbox"}})
  }
  if(p==='orders'&&get){
   const rows=await sql('SELECT * FROM v5_orders WHERE uid=? ORDER BY updated DESC LIMIT 100',uid).all();
   return out({orders:rows.results.map(visible)})
  }
  if(p==='orders'&&post){
   await rate('draft'+uid,40,day);
   const b=await body(r),spec=clean(b),priceInfo=price(spec.duration,spec.rework);
   const records=[];
   for(let i=1;i<=spec.count;i++){
    const s={...spec,variant:i};delete s.count;
    const fingerprint=await sha(uid+JSON.stringify({...s,rework:undefined}));
    const row=await first('SELECT * FROM v5_orders WHERE uid=? AND fingerprint=?',uid,fingerprint);
    if(!row||row.status==='draft')records.push({id:row?.id||crypto.randomUUID(),s,fingerprint})
   }
   if(!records.length)return out({existing:true});
   for(const role of roles){
    const obj=await first('SELECT mime FROM v5_media WHERE uid=? AND hash=? AND expires>?',uid,spec[role],now);
    check(obj?.mime.startsWith(role==='reference'?'video/':'image/'),'原素材缺失或已过期，请重传',422)
   }
   const gen=b.generate===true,g=await gate(uid);
   if(gen){
    check(g.enabled,g.reason||'暂不可生成',409);
    check(b.maxHold===priceInfo.hold*spec.count,'费用发生变化，请刷新核对',409);
    check(!g.pilot||records.length===1,'首次验收只接一条',409);
    check(records.length*priceInfo.hold<=g.budget&&records.length*priceInfo.credit<=g.credits,'预留预算或视频额度不足',402);
    await rate('gen'+uid,15)
   }
   const n=records.length;
   const statements=records.map(({id,s,fingerprint})=>{
    if(!gen)return sql("INSERT INTO v5_orders(id,uid,fingerprint,spec,created,updated,status,stage) VALUES(?,?,?,?,?,?,'draft','草稿') ON CONFLICT(uid,fingerprint) DO UPDATE SET updated=excluded.updated,spec=excluded.spec WHERE status='draft'",id,uid,fingerprint,JSON.stringify(s),now,now);
    // One D1 transaction. The sum guard is checked inside each write, never from the browser.
    return sql("INSERT INTO v5_orders(id,uid,fingerprint,spec,created,updated,status,stage,held,credit) SELECT ?,?,?,?,?,?,'queued','等待领取',?,? WHERE (SELECT COALESCE(SUM(held),0) FROM v5_orders WHERE uid=?) + ? <= ? AND (SELECT COALESCE(SUM(credit),0) FROM v5_orders WHERE uid=? AND status NOT IN ('done','failed')) + ? <= ? AND (?=0 OR NOT EXISTS (SELECT 1 FROM v5_orders WHERE uid=? AND held>0)) ON CONFLICT(uid,fingerprint) DO UPDATE SET status='queued',stage='等待领取',spec=excluded.spec,updated=excluded.updated,held=excluded.held,credit=excluded.credit WHERE status='draft'",id,uid,fingerprint,JSON.stringify(s),now,now,priceInfo.hold,priceInfo.credit,uid,priceInfo.hold,g.cap,uid,priceInfo.credit,g.credits+(g.pending||0),+g.pilot,uid)
   });
   const changes=await db.batch(statements);
   const accepted=changes.filter(x=>x.meta.changes).length;
   if(gen&&accepted!==n){
    const duplicates=await Promise.all(records.map(x=>first("SELECT id FROM v5_orders WHERE uid=? AND fingerprint=? AND held>0",uid,x.fingerprint)));
    check(duplicates.every(Boolean),'预算或并发状态已变化，请核对任务列表，已接收的任务会保留',409);
   }
   return out({accepted,existing:!accepted,ids:records.map(x=>x.id),status:gen?'queued':'draft'})
  }


  const action=p.match(/^orders\/([a-f0-9-]{36})\/(play|download|pause|resume|retry|delete)$/);
  if(action){
   const [,id,op]=action,row=await first('SELECT * FROM v5_orders WHERE uid=? AND id=?',uid,id);
   check(row,'未找到这条任务',404);
   if(get&&['play','download'].includes(op)){
    check(row.status==='done'&&row.result,'成片尚未通过质检',409);
    const result=JSON.parse(row.result);
    const buf=await storeGet(env,key(uid,'final/'+id+'/'+result.sha));
    check(buf&&await shaBuf(buf)===result.sha,'成片尚未同步或校验失败',503);
    const res=serveVideo(buf,r,id,op==='download');
    for(const [k,v] of Object.entries(H))res.headers.set(k,v);
    return res
   }
   check(post,'请求方式错误',405);
   const query={
    pause:"UPDATE v5_orders SET updated=?,pause=1 WHERE uid=? AND id=? AND status IN ('queued','running')",
    resume:"UPDATE v5_orders SET updated=?,pause=0 WHERE uid=? AND id=? AND pause=1",
    retry:"UPDATE v5_orders SET updated=?,pause=0,error=NULL,status='queued',stage='等待恢复' WHERE uid=? AND id=? AND status='failed' AND attempt<12",
    delete:"DELETE FROM v5_orders WHERE ? > 0 AND uid=? AND id=? AND status='draft'"
   }[op];
   if(op==='retry'){
    const g=await gate(uid);
    check(g.nodeReady&&g.cap>0&&JSON.parse(row.state)?.retryable===true,'无法安全重试，请核账或修改制作要求',409)
   }
   check(query&&(await run(query,now,uid,id)).meta.changes,'任务状态已更新，请重新查看',409);
   return out({ok:true})
  }
  check(false,'找不到页面',404)
 }
 // Dedicated engine principal. No legacy WORKER_KEY, browser, or public endpoint can claim these jobs.
 if(p==='node/beat'&&post){
  const b=await body(r);
  check(/^[a-f0-9]{24}$/.test(b.owner)&&Number.isSafeInteger(b.limit)&&b.limit>=0&&Number.isSafeInteger(b.credits)&&b.credits>=0);
  const config={owner:b.owner,ready:b.ready===true,limit:b.limit,pilot:b.pilot===true,credits:b.credits,
    reason:({balance:'视频余额不足',credentials:'未配置开发者接口',access:'开发者账户暂未通过检查',storage:'素材存储不可用'})[b.reason]||''};
  await run("INSERT OR REPLACE INTO v5_node VALUES(1,?,?)",now,JSON.stringify(config));
  const stale=await sql('SELECT uid,hash FROM v5_media WHERE expires<? LIMIT 5',now).all();
  for(const item of stale.results){
   if(!isKV(env.BUCKET))await storeDel(env,key(item.uid,item.hash));
   await run('DELETE FROM v5_media WHERE uid=? AND hash=? AND expires<?',item.uid,item.hash,now)
  }
  return out({ok:true})
 }
 if(p==='node/claim'&&post){
  const n=await first("SELECT * FROM v5_node WHERE id=1");
  if(!n||n.at<now-120000)return out({order:null});
  const cfg=JSON.parse(n.config);
  if(!cfg.ready||(!cfg.pilot&&!await liveOrdersEnabled(db)))return out({order:null});
  const row=await first("UPDATE v5_orders SET status='running',stage='恢复任务',lease=?,until_ms=?,attempt=attempt+1,updated=?,version=version+1 WHERE id=(SELECT id FROM v5_orders WHERE substr(uid,1,24)=? AND held>0 AND pause=0 AND (status='queued' OR (status='running' AND until_ms<?)) ORDER BY created LIMIT 1) RETURNING *",token(),now+240000,now,cfg.owner,now);
  if(!row)return out({order:null});
  return out({order:{id:row.id,spec:JSON.parse(row.spec),state:JSON.parse(row.state),lease:row.lease,version:row.version,held:row.held,credit:row.credit,attempt:row.attempt}})
 }
 const m=p.match(/^node\/([a-f0-9-]{36})\/(reference|product|model|save|pulse|finish)$/);
 check(m,'接口不存在',404);
 const [,id,op]=m,lease=r.headers.get('X-Lease')||'';
 const row=await first("SELECT * FROM v5_orders WHERE id=? AND lease=? AND until_ms>=? AND status='running'",id,lease,now);
 check(row,'执行租约已失效',409);
 const spec=JSON.parse(row.spec),state=JSON.parse(row.state);
 if(get&&roles.includes(op)){
  const buf=await storeGet(env,key(row.uid,spec[op]));
  check(buf&&await shaBuf(buf)===spec[op],'素材暂未同步或已过期',503);
  return new Response(buf,{headers:{...H,'Content-Type':'application/octet-stream'}})
 }
 check(post,'请求方式错误',405);
 if(op==='pulse'){
  const res=await first("UPDATE v5_orders SET until_ms=? WHERE id=? AND lease=? AND status='running' RETURNING pause",now+240000,id,lease);
  check(res,'租约失效',409);await run('UPDATE v5_node SET at=? WHERE id=1',now);return out({pause:!!res.pause})
 }
 const version=Number(r.headers.get('X-Version'));
 check(version===row.version,'进度已更新',409);
 if(op==='save'){
  const b=await body(r,84000);
  check(b.state&&typeof b.state==='object'&&typeof b.stage==='string'&&b.stage.length<=80);
  const prev=state.calls||{},next=b.state.calls||{};
  for(const k of Object.keys(prev)){
   check(next[k]&&(!prev[k].id||prev[k].id===next[k].id)&&prev[k].hash===next[k].hash&&prev[k].credits===next[k].credits,'禁止修改回执或重复提交',409)
  }
  const charges=Object.values(next).filter(c=>c.provider==='runway');
  check(charges.length<=spec.duration/5+spec.rework&&charges.every(c=>c.credits===40&&c.seconds===5),'超过约定的返工上限',409);
  const status=one(b.status||'running',['running','queued','reconcile','failed']);
  const active=status==='running';
  const rr=await first('UPDATE v5_orders SET state=?,status=?,stage=?,error=?,updated=?,version=version+1,lease=?,until_ms=? WHERE id=? AND lease=? AND version=? RETURNING version,pause',
   JSON.stringify(b.state),status,b.stage,String(b.error||'').slice(0,280),now,active?lease:null,active?now+240000:0,id,lease,version);
  check(rr,'租约过期',409);return out({version:rr.version,pause:!!rr.pause})
 }
 if(op==='finish'){
  const buf=await raw(r,MAX_RESULT),sha=await shaBuf(buf),qc=state.qc;
  const calls=Object.values(state.calls||{}).filter(c=>c.provider==='runway'&&c.id&&c.ok);
  check(qc?.sha===sha&&qc.durationSec===spec.duration&&qc.width===720&&qc.height===1280&&qc.frames===30*spec.duration&&qc.fps===30&&qc.transcript&&qc.subtitles&&qc.visual&&qc.decodable,'成片缺少完整的质检证据',422);
  check(state.plan?.shots?.length===spec.duration/5&&state.review?.length===spec.duration/5&&state.review.every((v,i)=>v.passed===true&&calls.some(c=>c.id===v.id&&c.clip===i)),'分段审核或视频回执缺失',422);
  const bad=await validateComplete({inputHash:row.fingerprint,outputHash:sha,providerReceipt:calls,providerJobId:calls[0]?.id,qc},buf,spec.duration);
  check(!bad&&Math.abs(mp4Duration(buf)-spec.duration)<=1/30+.001,bad||'帧数与成片不符',422);
  const dest=key(row.uid,'final/'+id+'/'+sha);
  await storePut(env,dest,buf,'video/mp4');
  const result={sha,size:buf.length,frames:qc.frames,videoCredits:calls.length*40,quality:qc};
  const res=await run("UPDATE v5_orders SET result=?,status='done',stage='已完成',updated=?,version=version+1,lease=NULL,until_ms=0,pause=0,error=NULL WHERE id=? AND lease=? AND version=?",JSON.stringify(result),now,id,lease,version);
  check(res.meta.changes,'归档租约已过期',409);
  return out({ok:true,sha})
 }
 check(false,'接口不存在',404)
}



// Network production is never activated by a browser or by a generic heartbeat.
const netRoot='/api/worker/network/', NET='jx-muse-1', netTime=12*60000;
const liveProtocol=false;
const orderCode=id=>'JX-'+id.replaceAll('-','').toUpperCase();
const packKey=async s=>sha('JX-private-v1|'+roles.map(k=>s[k]).join('|'));
const singlePack='07da0aceada2d28d0f7f410fbda78b70aa8847d03af3f52717773990b31d54b6';
const allowPack=async s=>await sha(await packKey(s))===singlePack;
const mediaRoot=(row,h)=>key(row.uid,'network/'+row.id+'/'+h);
const nAuth=async(db,env,r)=>{
 const presented=r.headers.get('x-worker-key');
 if(!env.WORKER_KEY||!presented||presented.length>512)return false;
 const pair=await db.prepare("SELECT key_hmac,legacy_enabled FROM worker_auth WHERE id=1").first();
 if(!pair||pair.legacy_enabled!==0||!HEX64.test(pair.key_hmac))return false;
 const enc=s=>new TextEncoder().encode(s);
 const verify=await crypto.subtle.importKey('raw',enc(env.WORKER_KEY),{name:'HMAC',hash:'SHA-256'},false,['verify']);
 return crypto.subtle.verify('HMAC',verify,Uint8Array.from(pair.key_hmac.match(/../g),h=>parseInt(h,16)),enc(presented))
};
async function nInfo({first,env,now,db}){
 const n=await first("SELECT * FROM v5_node WHERE id=2"),cfg=JSON.parse(n?.config||'{}');
 const live=await liveOrdersEnabled(db);
 const recent=!!n&&now-n.at>=0&&now-n.at<=netTime;
 const eligible=!!cfg.paired&&!!cfg.storage&&!!cfg.jobs&&recent&&now-cfg.poll<=netTime&&liveProtocol&&env.JX_STOP!=='1';
 // A separate public service approval is required. A private pair is not a public API.
 const publicScope=live&&env.JX_PUBLIC_SERVICE==='approved'&&cfg.public===true&&!!env.JX_PUBLIC_DAILY&&Number.isSafeInteger(+env.JX_PUBLIC_DAILY)&&+env.JX_PUBLIC_DAILY>0;
 const used=await first("SELECT 1 AS taken FROM v5_orders WHERE json_extract(spec,'$.reservation')='first-private-v1' LIMIT 1");
 let reason=env.JX_STOP==='1'?'协作已暂停':!n?'等待安全连接器验证':!cfg.paired?'协作连接待验证':!cfg.storage?'云端存储尚未通过读写检查':!recent?'协作端未按时检查队列':!liveProtocol||!cfg.jobs?'自动领取暂未开启':!publicScope&&used?'私人首单已提交，请在原设备查看':'';
 return {protocol:NET,transport:!!cfg.paired,storage:!!cfg.storage,storageType:isKV(env.BUCKET)?'KV':'R2',checkedAt:n?.at||null,
  polledAt:cfg.poll||null,intervalSec:cfg.intervalSec||null,publicOrders:!!publicScope&&eligible,privateOrders:eligible&&!used,
  liveOrders:live,reason,serverTime:now}
}
async function nWorker(c){
 const {r,env,db,url,now,sql,first,run,post,get}=c;
 check(await nAuth(db,env,r),'需要原站已配对的执行端',401);
 const path=url.pathname.slice(netRoot.length);
 if(path==='help'&&get)return out(contract());
 if(['check','poll','stop'].includes(path)&&post){
  const b=await body(r);
  const poll=path==='poll';
  if(poll)check(b.protocol===NET&&b.official===true&&b.noPurchase===true&&b.automatic===true,'请确认正式协作、自动领取和禁止付款',422);
  const previous=await first('SELECT * FROM v5_node WHERE id=2');
  const old=JSON.parse(previous?.config||'{}');
  let tested=old.tested||0,storage=old.storage===true;
  if(path!=='stop'&&(!storage||now-tested>20*60000)){
   const random=crypto.getRandomValues(new Uint8Array(256)),k='studio5/check/'+crypto.randomUUID();
   try{
    if(isKV(env.BUCKET))await env.BUCKET.put(k,random,{expirationTtl:120});
    else await storePut(env,k,random,'application/octet-stream');
    const read=await storeGet(env,k);storage=!!read&&await shaBuf(read)===await shaBuf(random);tested=now
   }catch{storage=false}
   finally{if(!isKV(env.BUCKET))await storeDel(env,k)}
  }
  const cfg={paired:true,storage,tested,intervalSec:poll?one(b.intervalSec,[480,600,900]):old.intervalSec||null,
   jobs:poll?!!liveProtocol:path==='stop'?false:!!old.jobs,public:poll?b.publicServiceAuthorized===true:!!old.public,poll:poll?now:old.poll||null};
  await run("INSERT OR REPLACE INTO v5_node VALUES(2,?,?)",now,JSON.stringify(cfg));
  const status=await nInfo(c);
  if(!poll||!liveProtocol||!storage||env.JX_STOP==='1')return out({ok:true,order:null,...status});
  return nPoll(c,status)
 }
 return nAction(c,path)
}
function contract(){return {protocol:NET,preflightOnly:true,check:"POST check {}. No orders until the full protocol is deployed."}}
function nAction(){check(false,'暂未启用',404)}
