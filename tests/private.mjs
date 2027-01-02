// Node 22.13+. Isolated D1/KV stand-ins, local bytes only. Never calls a provider.
import assert from 'node:assert/strict'
import {createHash,createHmac,randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {onRequest} from '../functions/studio/[[path]].js'
globalThis.fetch=()=>{throw Error('Network disabled')}
Date.now=()=>Date.parse('2027-01-02T10:00:00Z')
const sha=data=>createHash('sha256').update(data).digest('hex')
const d=new DatabaseSync(':memory:'),mem=new Map()
const prepare=(q,args=[])=>({bind:(...a)=>prepare(q,a),all:()=>({results:d.prepare(q).all(...args)}),first:()=>d.prepare(q).get(...args),run:()=>({meta:d.prepare(q).run(...args)})})
const env={CF_PAGES_BRANCH:'main',DB:{prepare,batch:a=>{d.exec('BEGIN');try{let x=a.map(s=>s.run());d.exec('COMMIT');return x}catch(e){d.exec('ROLLBACK');throw e}}},BUCKET:{getWithMetadata(){},get:k=>mem.get(k),put:(k,v)=>mem.set(k,v),delete:k=>mem.delete(k)},WORKER_KEY:randomUUID(),JX_PUBLIC_DAILY:'4'}
const domain='https://jingxu-site.pages.dev',secret=randomUUID(),headers={'x-worker-key':secret}
d.exec('CREATE TABLE worker_auth(id INTEGER PRIMARY KEY,key_hmac TEXT,legacy_enabled INTEGER);CREATE TABLE site_config(id INTEGER,live_orders_enabled INTEGER); INSERT INTO site_config VALUES(1,0)')
d.prepare('insert into worker_auth values (1,?,0)').run(createHmac('sha256',env.WORKER_KEY).update(secret).digest('hex'))
let cookie=''
async function call(path,data,status=200,more={},mime='application/json'){
 const r=await onRequest({request:new Request(domain+path,{method:data===undefined?'GET':'POST',headers:{'X-Studio':'5',Origin:domain,'Cookie':cookie,...more,'Content-Type':mime},body:data===undefined?undefined:mime==='application/json'?JSON.stringify(data):data}),env})
 if(r.status!==status)throw Error(path+' expected '+status+' got '+r.status+' '+(await r.text()).slice(0,150))
 if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0]
 return r.headers.get('content-type')?.includes('json')?await r.json():r
}
const visitor=(p,...a)=>call('/studio/'+p,...a),net=(p,b,status,mime)=>call('/api/worker/network/'+p,b,status,headers,mime)
const poll={protocol:'jx-muse-1',intervalSec:480,automatic:true,official:true,noPurchase:true}
await call('/api/worker/network/poll',poll,401)
await net('poll',{...poll,automatic:false},422)
await net('check',{})
assert.equal((await visitor('connection')).active,false)
await net('poll',poll)
assert((await visitor('connection')).privateOrders)
assert.equal((await visitor('connection')).publicOrders,false)
await visitor('device',{})


const other=cookie,oldId=randomUUID()
d.prepare("INSERT INTO v5_orders(id,uid,fingerprint,spec,created,updated,status) VALUES(?,?,?,?,1,1,'done')").run(oldId,'old','old',JSON.stringify({reservation:'first-private-v1',channel:poll.protocol}))
const old=()=>d.prepare('SELECT * FROM v5_orders WHERE id=?').get(oldId)
const snapshot=old()
cookie='';await visitor('device',{})
const holder=cookie
// Fixture starts after redemption. Never embed or redeem real invitation values.
const session=sha('session:'+cookie.split('=')[1])
d.prepare("INSERT INTO v5_invite SELECT 'private-second-v1',uid,k,0 FROM v5_sessions WHERE k=?").run(session)
const status=async()=>(await visitor('status')).network
const third=process.argv.includes('--third'),slot=third?'private-third-v1':'private-second-v1'
const previousId=randomUUID(),previous=()=>d.prepare('SELECT * FROM v5_orders WHERE id=?').get(previousId)
let priorClick,previousSnapshot
if(third){
 cookie=other
 d.prepare("INSERT INTO v5_invite SELECT 'access-check-v3',uid,k,0 FROM v5_sessions WHERE k=?").run(sha('session:'+cookie.split('=')[1]))
 const audit=await status()
 assert(!audit.privateOrders&&!audit.publicOrders&&!audit.probe.claimed&&!audit.probe.consumed)
 cookie=holder
 d.prepare("INSERT INTO v5_orders(id,uid,fingerprint,spec,created,updated,status) SELECT ?,uid,'previous',?,2,2,'done' FROM v5_sessions WHERE k=?").run(previousId,JSON.stringify({reservation:'private-second-v1',channel:poll.protocol}),session)
 previousSnapshot=previous()
 assert(!(await status()).privateOrders)
 priorClick=(await visitor('start',{})).click
 d.prepare("INSERT INTO v5_invite SELECT ?,uid,k,0 FROM v5_sessions WHERE k=?").run(slot,session)
 assert.equal((await net('poll',poll)).order,null)
}
assert((await status()).privateOrders)
assert(!(await status()).publicOrders)
const read=name=>Buffer.concat([name.endsWith('.mp4')?Buffer.from('0000ftypisom'):Buffer.from([255,216,255]),Buffer.from(name.repeat(8))])
const start=await visitor('start',{})
const spec={market:'JP',language:'ja',platform:'TikTok Shop',voice:'cedar',category:'男装',brief:'Technical chart only',duration:15,rework:1,style:'参考节奏',count:1,authorized:true,generate:true,network:true,networkConsent:true,click:start.click}
for(let k of ['reference','product','model']){
 const v=k==='reference',bytes=read(k+(v?'.mp4':'.jpg'))
 const res=await visitor('media',bytes,200,{},v?'video/mp4':'image/jpeg');assert.equal(res.hash,sha(bytes));spec[k]=res.hash
}

if(third){
 for(const language of ['ja','vi','zh','id','tl'])await visitor('orders',{...spec,language,rework:0},422)
 spec.language='en'
 await visitor('orders',{...spec,click:priorClick,rework:0},409)
 const clock=Date.now
 Date.now=()=>Date.parse('2027-01-09T12:00:00Z')
 d.prepare('UPDATE v5_sessions SET expires=? WHERE k=?').run(Date.now()+86400000,session)
 assert.equal((await status()).reason,'邀请已到期')
 await visitor('orders',{...spec,rework:0},410)
 Date.now=clock
}
await visitor('orders',spec,422)
await visitor('orders',{...spec,authorized:false},400)
await visitor('orders',{...spec,model:spec.product},400)
await visitor('orders',{...spec,model:[spec.model]},400)
spec.rework=0
await visitor('orders',{...spec,count:2},422)
await visitor('orders',{...spec,duration:20},422)
await visitor('orders',{...spec,networkConsent:false},403)
await visitor('orders',{...spec,click:''},409)
await visitor('orders',{...spec,model:sha('not here')},422)
cookie=other
await visitor('orders',spec,403)
cookie=holder

const oldBatch=env.DB.batch
env.DB.batch=a=>{d.prepare("UPDATE v5_invite SET revoked=1 WHERE slot=?").run(slot);return oldBatch(a)}
await visitor('orders',spec,409)
assert.equal((await visitor('orders')).orders.length,Number(third))
env.DB.batch=oldBatch
d.prepare("UPDATE v5_invite SET revoked=0 WHERE slot=?").run(slot)
console.log('PASS cap, rework, consent, click, missing file, revocation race, non-holder')
const [a,b]=await Promise.all([visitor('orders',spec),visitor('orders',spec)])
assert.equal(a.accepted+b.accepted,1)
assert.equal(a.ids[0],b.ids[0])
assert.equal((await visitor('orders',spec)).accepted,0)
await visitor('orders',{...spec,brief:'other'},409)
assert.equal((await visitor('orders')).orders.length,1+Number(third))
assert(!(await status()).privateOrders)

const id=a.ids[0],code=a.codes[0],action=(op,...args)=>net(code+'/'+op,...args)
const row=()=>d.prepare('SELECT * FROM v5_orders WHERE id=?').get(id)
const changed=(col,val)=>d.prepare('UPDATE v5_orders SET '+col+'=? WHERE id=?').run(val,id)
const queued=row(),state=JSON.parse(queued.state),orderSpec=JSON.parse(queued.spec)
assert.equal(code,'JX-'+id.replaceAll('-','').toUpperCase())
const revoke=flag=>d.prepare('UPDATE v5_invite SET revoked=? WHERE slot=?').run(flag,slot)
const expiry=at=>d.prepare('UPDATE v5_sessions SET expires=? WHERE k=?').run(at,session)
revoke(1);await net('poll',poll,403);revoke(0)
expiry(Date.now());await net('poll',poll,403);expiry(Date.now()+86400000)
for(const approval of [null,{...state.approval,networkConsent:false},{...state.approval,session:sha('other')},{...state.approval,seal:sha('fake')}]){
 changed('state',JSON.stringify({...state,approval}));await net('poll',poll,403)
}
changed('state',queued.state)
for(const update of [{authorized:false},{reservation:'first-private-v1'},{product:sha('other')},{rework:1}]){
 changed('spec',JSON.stringify({...orderSpec,...update}));await net('poll',poll,403)
}
changed('spec',queued.spec)
assert.deepEqual(row(),queued)
console.log('PASS invalid session, revoked slot, missing consent, forged seal, slot, hashes and budget denied before claim')
const pickup=(await net('poll',poll)).order,auth=pickup.authorization
assert.equal(auth.version,(await net('help')).privateAuthorizationVersion)
assert(auth.verified&&auth.sessionBound&&auth.consent.adultModelAndRightsConfirmed&&auth.consent.privateCollaboration)
assert.equal(auth.orderCode,code)
assert.equal(auth.reservation,slot)
if(third){
 assert.equal(auth.ttsPolicy.language,'en')
 assert(auth.ttsPolicy.offline&&!auth.ttsPolicy.fallback)
 assert.equal(auth.ttsPolicy.only,pickup.spec.ttsPolicy)
 assert.match(auth.ttsPolicy.only,/Kitten Nano.*HF_HUB_OFFLINE=1/)
 assert.deepEqual(previous(),previousSnapshot)
}
assert.equal(auth.inputHash,row().fingerprint)
assert.deepEqual(auth.assetsSha256,{model:spec.model,product:spec.product,reference:spec.reference})
assert.deepEqual(auth.budget,{orders:1,durationSec:15,maxAttempts:1,attemptsUsed:0})
assert(!auth.scope.payment&&!auth.scope.extraTransfers&&!auth.scope.telemetry&&auth.scope.platformApprovalRequiredWhenPrompted)
assert(!pickup.dispatch)
assert.deepEqual((await action('state')).authorization,auth)
assert.equal((await net('poll',poll)).order,null)
const visible=JSON.stringify([pickup,await visitor('orders'),await visitor('connection')])
for(const value of [secret,env.WORKER_KEY,session,queued.uid,state.approval.seal,holder.split('=')[1]])assert(!visible.includes(value))
console.log('PASS scoped receipt, state read-only, no credential exposure, one pickup')
await call('/api/worker/network/'+code+'/state',undefined,401)
await net('JX-'+('A'.repeat(32))+'/state',undefined,404)
cookie=other
await visitor('orders/'+id+'/play',undefined,404)
await visitor('media/'+spec.product,undefined,404)
cookie=holder
await visitor('orders/'+id+'/pause',{})
assert.equal((await action('state')).authorization,null)
await action('reference',undefined,409)
await visitor('orders/'+id+'/resume',{})
for(const role of ['reference','product','model'])assert.equal(sha(new Uint8Array(await (await action(role)).arrayBuffer())),spec[role])
await action('plan',{hook:'hook',locks:'locks',negative:'none',evidence:'position',shots:[5,10].map(seconds=>({role:'detail',action:'pan',line:'line',seconds}))})
const intent=(status=200)=>action('intent',{attempt:0},status)
await action('intent',{attempt:1},409)
env.JX_STOP='1';await intent(409);delete env.JX_STOP
revoke(1);await intent(403);await action('model',undefined,403);revoke(0)
const key='studio5/'+queued.uid+'/'+spec.model,bytes=mem.get(key),wrong=bytes.slice()
wrong[10]^=1;mem.set(key,wrong)
await intent(503);await action('model',undefined,503);mem.set(key,bytes)
const readKV=env.BUCKET.get
env.BUCKET.get=k=>{if(k===key)revoke(1);return readKV(k)}
await intent(409);env.BUCKET.get=readKV;revoke(0)
assert.equal(JSON.parse(row().state).attempts.length,0)
console.log('PASS bad worker/order, isolation, pause, stop, SHA mismatch and last-moment revocation')
const send=()=>onRequest({env,request:new Request(domain+'/api/worker/network/'+code+'/intent',{method:'POST',headers,body:'{"attempt":0}'})})
const results=await Promise.all([send(),send()])
assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
const grant=await results.find(r=>r.ok).json()
assert(grant.dispatch&&grant.dispatchKey===code&&grant.authorization.verified)
assert.equal(grant.authorization.budget.attemptsUsed,1)
if(third){
 assert.deepEqual(grant.authorization.ttsPolicy,auth.ttsPolicy)
 assert.deepEqual(previous(),previousSnapshot)
 const savedCookie=cookie
 cookie=other
 const probe=(await status()).probe
 assert(probe.claimed&&probe.consumed&&probe.previousUsed)
 cookie=savedCookie
 console.log('PASS third slot, same-session completed second, old click denied, expiry, English-only offline voice')
}
assert.deepEqual(grant.authorization.delegation,{dispatchKey:code,attempt:0,shot:0,seconds:15})
assert(!(await intent(409)).dispatch)
changed('until_ms',0)
const resumed=await net('poll',poll)
assert(resumed.resume&&!resumed.order.dispatch&&resumed.order.authorization.budget.attemptsUsed===1)
await action('unknown',{})
await intent(409)
const receipt={attempt:0,taskId:randomUUID()}
await action('receipt',receipt)
assert((await action('receipt',receipt)).existing)
await action('receipt',{...receipt,taskId:randomUUID()},409)
assert.equal(JSON.parse(row().state).attempts.length,1)
assert.deepEqual(old(),snapshot)
assert.equal((await net('JX-'+oldId.replaceAll('-','').toUpperCase()+'/state')).authorization,null)
assert(!(await visitor('connection')).publicOrders)
console.log('PASS atomic intent, retry/unknown, receipt idempotency, unchanged completed order, public gate closed')
