// Offline contract only. No third-party work, production connection or business acceptance.
// Run with Node >= 22.13, FFmpeg & ffprobe. The only media are generated below.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash,createHmac,randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join,sep} from 'node:path'

globalThis.fetch=()=>{throw Error('Network I/O disabled for this local contract test')}
const root=mkdtempSync(join(tmpdir(),'jx-qa-'))+sep
process.on('exit',()=>rmSync(root,{recursive:true,force:true}))
const read=name=>readFileSync(root+name),sha=data=>createHash('sha256').update(data).digest('hex')
const ff=(...a)=>execFileSync('ffmpeg',['-nostdin','-hide_banner','-loglevel','error','-xerror','-threads','2','-filter_threads','1','-filter_complex_threads','1','-y',...a],{cwd:root})
const encode=['-c:v','libx264','-threads','3','-pix_fmt','yuv420p','-preset','ultrafast','-crf','29','-movflags','+faststart']
const chart='testsrc2=s=720x1280:r=30:d='
ff('-f','lavfi','-i','testsrc=s=360x640:r=30:d=15','-an',...encode,'reference.mp4')
for(const [k,color] of [['product','navy'],['model','lime']]){
 ff('-f','lavfi','-i','color=c='+color+':s=240x320','-frames:v','1','-threads','1',k+'.jpg')
}
ff('-f','lavfi','-i',chart+15,'-an',...encode,'raw.mp4')
ff('-f','lavfi','-i',chart+5,'-vf','hflip,negate','-an',...encode,'shot2.mp4')
ff('-i','raw.mp4','-i','shot2.mp4','-filter_complex',
 '[0:v]split=2[a][c];[a]trim=end_frame=150,setpts=PTS-STARTPTS[first];[c]trim=start_frame=300,setpts=PTS-STARTPTS[last];[first][1:v][last]concat=n=3:v=1:a=0[cut]',
 '-map','[cut]','-r','30','-fps_mode','cfr','-an',...encode,'silent.mp4')
// Synthetic noise supplies a technical audio track only, never narration or music.
ff('-i','silent.mp4','-f','lavfi','-i','anoisesrc=d=15:c=pink:a=0.01:r=48000:s=42','-c:v','copy','-c:a','aac','-movflags','+faststart','final.mp4')
const probe=(name,seconds,withAudio=false)=>{
 const p=JSON.parse(execFileSync('ffprobe',['-v','error','-count_frames','-show_streams','-show_format','-of','json',name],{cwd:root}))
 const v=p.streams.find(s=>s.codec_type==='video')
 assert.deepEqual([v.codec_name,v.width,v.height,v.avg_frame_rate,+v.nb_read_frames,+v.duration],['h264',720,1280,'30/1',seconds*30,seconds])
 assert.equal(+p.format.duration,seconds)
 assert.equal(p.streams.length,withAudio?2:1)
 if(withAudio)assert.equal(p.streams.find(s=>s.codec_type==='audio').codec_name,'aac')
 ff('-i',name,'-map','0','-f','null','-')
}
probe('raw.mp4',15);probe('shot2.mp4',5);probe('silent.mp4',15);probe('final.mp4',15,true)
const raw=read('raw.mp4'),shot=read('shot2.mp4'),silent=read('silent.mp4'),final=read('final.mp4')
console.log('PASS ffprobe + full decode | 720x1280 H264 30fps | 450f silent raw, 150f repair, 450f AAC master | synthetic charts & noise only')
const {onRequest}=await import('../functions/studio/[[path]].js')
const d=new DatabaseSync(':memory:'),mem=new Map()
const prepare=(q,args=[])=>({bind:(...a)=>prepare(q,a),all:()=>({results:d.prepare(q).all(...args)}),first:()=>d.prepare(q).get(...args),run:()=>({meta:d.prepare(q).run(...args)})})
const env={CF_PAGES_BRANCH:'main',DB:{prepare,batch:a=>{d.exec('BEGIN');try{let x=a.map(s=>s.run());d.exec('COMMIT');return x}catch(e){d.exec('ROLLBACK');throw e}}},BUCKET:{getWithMetadata(){},get:k=>mem.get(k),put:(k,v)=>mem.set(k,v),delete:k=>mem.delete(k)},WORKER_KEY:randomUUID(),JX_PUBLIC_DAILY:'4'}
const domain='https://test.invalid',secret=randomUUID(),headers={'x-worker-key':secret}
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
const start=await visitor('start',{})
const spec={market:'JP',language:'ja',platform:'TikTok Shop',voice:'cedar',category:'男装',brief:'Technical chart only',duration:15,rework:1,style:'参考节奏',count:1,authorized:true,generate:true,network:true,networkConsent:true,click:start.click}
for(let k of ['reference','product','model']){
 const v=k==='reference',bytes=read(k+(v?'.mp4':'.jpg'))
 const res=await visitor('media',bytes,200,{},v?'video/mp4':'image/jpeg');assert.equal(res.hash,sha(bytes));spec[k]=res.hash
}
await visitor('orders',spec,403)
await visitor('orders',{...spec,networkConsent:false},403)
assert.equal((await visitor('orders')).orders.length,0)
assert.equal((await net('report')).order,null)
d.exec('CREATE TABLE jobs(provider_job_id TEXT,output_hash TEXT)')
env.JX_NETWORK_LIVE='1';env.JX_PUBLIC_SERVICE='approved'
const open={...poll,publicServiceAuthorized:true}
await net('poll',open)
assert((await visitor('connection')).publicOrders)
assert(!(await visitor('connection')).liveOrders)
let submit=await visitor('orders',spec)
const id=submit.ids[0],code=submit.codes[0],path='orders/'+id+'/'
assert.equal((await visitor('orders',spec)).accepted,0)
assert.equal((await visitor('orders')).orders.length,1)
await visitor(path+'pause',{})
assert.equal((await net('poll',open)).order,null)
await visitor(path+'resume',{})
const picked=await net('poll',open);assert.equal(picked.order.code,code)
assert.equal((await net('poll',open)).order,null)
const task=(p,...a)=>net(code+'/'+p,...a)
assert.equal(sha(new Uint8Array(await (await task('reference')).arrayBuffer())),spec.reference)
const orig=cookie
cookie='';await visitor('device',{});assert.equal((await visitor('orders')).orders.length,0)
await visitor(path+'play',undefined,404);await visitor('media/'+spec.model,undefined,404)
cookie=orig
console.log('PASS external gate, isolated guests, old gate closed, single pickup and dupe guard')
const plan={hook:'gesture',evidence:'position',locks:'reference',negative:'no source transfer',shots:Array.from({length:3},(_,i)=>({role:'role'+i,action:'movement',line:'unit',seconds:5}))}
await task('plan',plan)
const intent=await task('intent',{attempt:0})
assert.equal(intent.dispatchKey,code);assert(intent.dispatch)
await task('intent',{attempt:0},409);await task('unknown',{})
assert.equal((await task('state')).status,'reconcile')
await task('intent',{attempt:0},409)
await task('raw?attempt=0',raw,409,'video/mp4')
await task('receipt',{attempt:0,taskId:'mock-task'},422)
const receipt={attempt:0,taskId:randomUUID()}
await task('receipt',receipt)
await task('receipt',{attempt:0,taskId:randomUUID()},409)
await task('raw?attempt=0',final,422,'video/mp4')
await task('raw?attempt=0',raw,200,'video/mp4')
await task('raw?attempt=1',raw,409,'video/mp4')
const review=await task('review',{attempt:0,shots:[1,2,3].map(n=>({n,ok:n!==2,note:'fixture'}))})
assert.equal(review.nextShot,2)
const repair=await task('intent',{attempt:1});assert.equal(repair.shot,2);assert.equal(repair.seconds,5)
await task('receipt',{attempt:1,taskId:receipt.taskId},409)
await task('receipt',{attempt:1,taskId:randomUUID()})
await task('raw?attempt=1',shot,200,'video/mp4')
await task('review',{attempt:1,shots:[{n:2,ok:true,note:'fixture'}]})
await task('intent',{attempt:2},409)
console.log('PASS uncertain task recovery, immutable receipts, single flagged-shot rerender only')
const qc={sha:sha(silent),frames:450,language:'ja',decodable:true,visual:true,product:true,identity:true,motion:true,speech:true,subtitles:true,sync:true,noSourceReuse:true,noMusic:true,notes:'interface tests only'}
await task('qc',{...qc,identity:false},422)
await task('qc',qc)
await task('finish',silent,422,'video/mp4')
await task('finish',final,422,'video/mp4')
await task('qc',{...qc,sha:sha(final)})
assert.equal((await task('finish',final,200,'video/mp4')).sha,sha(final))
assert.equal((await task('finish',final,200,'video/mp4')).existing,true)
const range=await visitor(path+'play',undefined,206,{Range:'bytes=123-321'})
assert.equal(sha(new Uint8Array(await range.arrayBuffer())),sha(final.subarray(123,322)))
const saved=await visitor(path+'download')
assert.equal(sha(new Uint8Array(await saved.arrayBuffer())),sha(final))
await visitor(path+'observed',{kind:'verified',sha:sha(final)})
assert((await visitor('orders')).orders[0].observed.verified)
cookie='';await visitor(path+'play',undefined,401)
console.log('PASS bad QC, missing audio, mismatched sha rejected, Range 206, full download digest, unauthenticated denial')

