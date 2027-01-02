'use strict';
const $=id=>document.getElementById(id);
const esc=x=>String(x??'').replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'}[c]));
const paths={
 user:'M20 21v-2a5 5 0 0 0-5-5H9a5 5 0 0 0-5 5v2 M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
 film:'M3 5h18v15H3z M3 10h18 M5 5l3 5m3-5 3 5m3-5 3 5 M10 13l4 2-4 2z',
 box:'M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5M12 12v10 M7.5 4.5l9 5v4',
 cloud:'M7 18H6A5 5 0 0 1 5 8a7 7 0 0 1 13-1 5.5 5.5 0 0 1 0 11h-1M12 21V10m-4 4 4-4 4 4',
 x:'M6 6l12 12 M18 6 6 18',reset:'M3 10a9 9 0 1 1 2 8 M3 4v6h6',plus:'M12 4v16M4 12h16',check:'M4 12l5 5L20 6',
 phone:'M7 2h10q2 0 2 2v16q0 2-2 2H7q-2 0-2-2V4q0-2 2-2M11 18h2',play:'M5 3q0-1 1 0l15 9-15 9q-1 1-1 0Z'
};
const ico=k=>'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[k]+'"/></svg>';
document.querySelectorAll('[data-ico]').forEach(e=>e.innerHTML=ico(e.dataset.ico));
const timers={}, later=(k,f,ms=1000)=>{clearTimeout(timers[k]);timers[k]=setTimeout(f,ms)};
function toast(msg){$('toast').textContent=msg;$('toast').hidden=false;later('toast',()=>$('toast').hidden=true,4400)}
function report(msg,bad=false){$('progress').hidden=!msg;$('progress').classList.toggle('bad',bad);$('progress').textContent=msg}
async function api(path,data,mime){
 const opt={cache:'no-store',credentials:'same-origin',headers:{'X-Studio':'5'}};
 if(data!==undefined)Object.assign(opt,{method:'POST',headers:{...opt.headers,'Content-Type':mime||'application/json'},body:mime?data:JSON.stringify(data)});
 const r=await fetch('/studio/'+path,opt);
 const o=await r.json().catch(()=>null);if(!r.ok||!o)throw new Error(o?.error||'服务连接中断，请查看任务列表');return o
}
function confirmChoice(title,note,action){
 $('askTitle').textContent=title;$('askText').textContent=note;$('confirmBtn').textContent=action;
 const d=$('ask');d.returnValue='';d.showModal();
 return new Promise(resolve=>{d.onclose=()=>resolve(d.returnValue==='ok');$('cancel').onclick=()=>d.close();$('confirmBtn').onclick=()=>d.close('ok')})
}
const hex=a=>Array.from(new Uint8Array(a),v=>v.toString(16).padStart(2,'0')).join('');
const enc=s=>new TextEncoder().encode(s),digest=async v=>hex(await crypto.subtle.digest('SHA-256',v));
const fees=x=>'$'+(x/100).toFixed(2), fields=['market','language','category','platform','voice','count','rework','brief'];
const times=[5,10,15,20,25,30];
const sources=[['reference','参考视频','MP4 / MOV / WebM','film','video/mp4,video/webm,video/quicktime,.mov'],['product','商品白底图','JPG / PNG / WebP','box','image/png,image/jpeg,image/webp'],['model','模特图','成年授权模特','user','image/png,image/jpeg,image/webp']];
const modes=[
 ['参考节奏','沿用开场与切镜节奏','#e6f3ff','<circle cx="80" cy="72" r="56" fill="#c6e5ff"/><g transform="rotate(-13 72 62)"><rect x="37" y="33" width="70" height="87" rx="9" fill="#62b7ff"/><rect x="44" y="20" width="68" height="98" rx="9" fill="#2784e9"/><rect x="50" y="26" width="56" height="82" rx="5" fill="#95d4ff"/><path fill="#fff" d="M54 88l15-22 11 9 12-17 14 20v30H50V92z"/><circle cx="78" cy="56" r="17" fill="#155dbd"/><path d="M74 48l13 8-13 8z" fill="white"/></g><path d="M19 48h15M16 56h16M23 64h11" stroke="#529de9" stroke-width="3" stroke-linecap="round"/>'],
 ['上身展示','突出穿搭与版型','#e5f6f2','<circle cx="82" cy="67" r="52" fill="#c1e9e1"/><path d="M71 24q-1-10 7-10c8 0 8 9 4 11l-5 4v6L40 51h74L77 35" fill="none" stroke="#31716e" stroke-width="3" stroke-linejoin="round"/><path fill="#2a958f" d="M63 33l-23 8-16 50 16 7 13-29-4 39h58l-6-39 13 29 16-7-15-50-24-8z"/><path fill="#57bbb0" d="M63 33l-22 8 13 26-4 39h53l-3-39 15-26-24-8-14 17z"/><path d="M64 31l13 19-14 9-6-23 7-5 13 5 15-5 6 5-6 23-15-9 15-19" fill="#f3fffa"/><path d="M77 50v57M85 66h12v12l-6 4-6-4z" stroke="#21867f" stroke-width="2" fill="none"/><path d="M73 59v33" stroke-dasharray="1 9" stroke-linecap="round" stroke="#fff" stroke-width="2.8"/>'],
 ['细节实拍','近看材质和做工','#f2efff','<circle cx="75" cy="71" r="54" fill="#dfd9fa"/><g transform="rotate(10 71 75)"><rect x="50" y="35" width="38" height="73" rx="9" fill="#8b77da"/><rect x="54" y="17" width="30" height="21" rx="5" fill="#6e54bd"/><rect x="54" y="50" width="30" height="42" rx="4" fill="#f8f7ff"/><path stroke="#997be9" stroke-width="3" d="M60 60h17m-17 7h10"/></g><path d="M94 83l21 22" stroke="#5a43a5" stroke-width="11" stroke-linecap="round"/><circle cx="82" cy="67" r="23" stroke="#6952bb" stroke-width="6" fill="#eeeaff" fill-opacity=".58"/><path d="M67 63a16 16 0 0 1 14-11" stroke="white" stroke-linecap="round" stroke-width="4" fill="none"/>'],
 ['生活场景','展示日常使用过程','#fff2e6','<circle cx="80" cy="68" r="52" fill="#ffdfbd"/><circle cx="63" cy="39" r="15" fill="#ffac4d"/><path d="M97 84Q88 59 109 23M94 67L76 34" fill="none" stroke="#466f68" stroke-width="3"/><path d="M97 53q0-38 19-39-2 29-19 39M89 58Q63 49 68 26q21 12 21 32M95 68q8-21 27-21-12 22-27 21" fill="#498d79"/><path d="M83 68q14 5 28 0l-4 36H88z" fill="#dc8651"/><ellipse cx="65" cy="102" rx="58" ry="9" fill="#e4ae7f"/><path d="M26 60H75l-4 30q-2 10-20 10T30 90z" fill="#fffdf8"/><ellipse cx="50" cy="60" rx="24" ry="6" fill="#f7b677"/><ellipse cx="50" cy="61" rx="20" ry="4" fill="#90563b"/><path d="M72 70q30-5 0 17" stroke="#fffdf8" stroke-width="7" fill="none"/>']
];
let status5={},chosen={},orders=[],duration=15,style=modes[0][0],busy=false,workRevision=0,section='make',register=false,loadingList=false;
function presets(){
 $('presets').innerHTML=modes.map(([name,desc,color,draw],i)=>'<button class="preset '+(style===name?'active':'')+'" style="--tint:'+color+'" aria-pressed="'+(style===name)+'" data-index="'+i+'"><b>'+name+'</b><span>'+desc+'</span><svg aria-hidden="true" viewBox="0 0 140 112">'+draw+'</svg><i>'+ico('check')+'</i></button>').join('');
 $('durations').innerHTML=times.map(d=>'<button class="'+(d===duration?'active':'')+'" aria-pressed="'+(d===duration)+'" data-duration="'+d+'">'+d+' 秒</button>').join('')
}
$('presets').onclick=e=>{const b=e.target.closest('button');if(b){style=modes[+b.dataset.index][0];presets();refresh();$('presets').children[+b.dataset.index].focus()}};
$('durations').onclick=e=>{const b=e.target.closest('button');if(b){duration=+b.dataset.duration;presets();refresh();$('durations').children[times.indexOf(duration)].focus()}};
function previewData(){
 return {...Object.fromEntries(fields.map(id=>[id,$(id).value])),duration,style,count:+$('count').value,rework:+$('rework').value,authorized:$('auth').checked}
}
function quote(){const {count,rework}=previewData();return {count,base:count*(duration*8+50),hold:count*(duration*8+50+rework*50),credits:count*(duration*8+40*rework)}}
let matchCode='',matchStatus=null;
function matchInput(){
 if(!sources.every(([k])=>chosen[k]?.ready))return '';
 return sources.map(([k])=>chosen[k].hash).join('|')
}
async function checkInput(){
 const hashes=matchInput();
 if(!hashes||matchCode===hashes||!$('auth').checked)return;
 matchCode=hashes;matchStatus=null;
 try{
  const answer=await api('eligible',{digest:await digest(enc('JX-private-v1|'+hashes))});
  if(matchCode===hashes){matchStatus=answer.matched;refresh()}
 }catch{matchCode='';report('未能核对首单，请稍后重新勾选授权。',true)}
}
function canSubmit(){
 const n=status5.network||{},s=previewData(),set=matchInput();
 if(!status5.storage)return status5.reason||'正在连接';
 if(n.invitation){
  if(!n.privateOrders)return n.reason||'暂不可提交';
  if(s.duration!==15||s.count!==1||s.rework!==0)return '本次限 15 秒、1 条、关闭自动返工';
  if(!set)return '';
 }
 if(!n.publicOrders&&!n.privateOrders)return n.reason||'暂未开放接单';
 if(!set)return n.publicOrders?'':'私测仅接受指定的三份原文件';
 if(!['video/mp4'].includes(chosen.reference.file.type)||![chosen.model,chosen.product].every(o=>/^image\/(jpeg|png)$/.test(o.file.type)))return '生成支持 MP4 和 JPG、PNG 图片';
 if(n.invitation)return '';
 if(!n.publicOrders){
  if(s.market!=='JP'||s.language!=='ja'||s.category!=='男装'||s.platform!=='TikTok Shop'||s.duration!==15||s.count!==1)return '首单请选择日本、日语、男装、15 秒、TikTok Shop、1 条';
  if(matchCode!==set||matchStatus===null)return $('auth').checked?'核对首单文件中…':'请确认授权后核对首单';
  if(!matchStatus)return '文件不匹配，请检查参考视频、商品图和模卡的顺序，使用未经压缩的原文件'
 }
 return ''
}
function refresh(){
 const {base,hold,credits,count}=quote(),missing=sources.filter(([role])=>!chosen[role]?.ready).length;
 $('letters').textContent=$('brief').value.length+' / 650';
 $('quote').hidden=true;$('format').hidden=false;
 $('account').querySelector('span').textContent=status5.guest?'开启同步':status5.uid?'我的空间':'登录';
 $('server').textContent=status5.storage?(status5.guest?'仅本浏览器可访问 · 可创建账号同步':'原素材保留 7 天 · 成片仅本人可见'):'仅在本机预览';
 const n=status5.network||{},reason=canSubmit(),ready=!missing&&$('auth').checked;
 $('go').disabled=busy||!ready||!!reason;
 $('go').querySelector('span').textContent=count>1?'生成 '+count+' 条视频':'生成视频';
 $('save').disabled=busy||!ready||!status5.storage;
 $('availability').textContent=[reason||(n.invitation?'私人邀请 · 15 秒 · 仅 1 条':!n.publicOrders?'私人首单 · 后台约每 8 分钟领取一次':'自动领取已连接'),missing?'还需 '+missing+' 份有效素材':!$('auth').checked?'请确认素材授权':reason?'可先保存草稿':'可提交'].join(' · ');
 if(ready&&!busy&&!n.invitation&&n.privateOrders&&!n.publicOrders)checkInput();
 $('reset').disabled=busy;
}
async function connect(){
 try{
  const next=await api('status');
  if(next.network?.invitation&&!status5.network?.invitation)$('rework').value='0';
  status5=next
 }catch{status5={reason:'未能连接云端'}}
 refresh()
}
function showLogin(){
 $('signed').hidden=!status5.uid||status5.guest;$('unsigned').hidden=!!status5.uid&&!status5.guest;
 $('signupTip').textContent=status5.guest?'创建账号会保留当前草稿。登录已有账号会切换空间，当前临时草稿无法找回。':'创建一次账号，就能在电脑和手机上查看自己的素材与成片。';
 if(status5.guest)switchForm(true);
 $('who').textContent='空间编号  '+(status5.uid||'');
 $('balance').textContent=status5.network?.invitation?(status5.network.reason||'私人邀请 · 限 1 条'):status5.network?.publicOrders?'可提交制作':status5.network?.privateOrders?'仅开放指定私人首单':status5.network?.reason||'暂未开启接单';
 $('loginError').textContent='';$('access').showModal()
}
$('account').onclick=showLogin;
document.querySelectorAll('.close').forEach(b=>b.onclick=()=>b.closest('dialog').close());
function switchForm(join){
 register=join;$('join').classList.toggle('active',join);$('signin').classList.toggle('active',!join);$('repeat').hidden=!join;$('confirm').required=join;
 $('password').autocomplete=join?'new-password':'current-password';$('submit').textContent=join?'创建私人空间':'登录';
 $('loginHint').textContent=join?'请选择独立口令并妥善保存。本站不收集邮箱，忘记口令无法找回草稿。':'请使用空间专用口令，勿填写第三方密码或密钥。';
 $('loginError').textContent=''
}
$('join').onclick=()=>switchForm(true);$('signin').onclick=()=>switchForm(false);
$('login').onsubmit=async e=>{
 e.preventDefault();if(status5.uid&&!status5.guest)return;
 const name=$('name').value.trim().normalize('NFKC').toLowerCase(),password=$('password').value;
 $('submit').disabled=true;$('loginError').textContent='';
 try{
  if(name.length<3||password.length<12)throw Error('请检查账号和口令长度');
  if(register&&$('confirm').value!==password)throw Error('两次输入的口令不一致');
  const id=await digest(enc('studio-v5/'+name));
  const key=await crypto.subtle.importKey('raw',enc(password),'PBKDF2',false,['deriveBits']);
  const proof=hex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:enc(id),iterations:600000},key,256));
  await api('session',{name:id,proof,action:register?'register':'login'});
  $('login').reset();await connect();if(!status5.uid)throw Error('登录状态未保存，请允许本站使用 Cookie');
  $('access').close();toast('已进入私人空间');if(section!=='make')loadOrders();else if(pending){const cb=pending;pending=null;await cb()}
 }catch(err){$('loginError').textContent=err.message}finally{$('submit').disabled=false}
};
$('exit').onclick=async()=>{try{await api('session',{action:'logout'});location.reload()}catch(e){$('loginError').textContent=e.message}};
let pending=null;
$('access').addEventListener('close',()=>{if(!status5.uid)pending=null;$('password').value='';$('confirm').value=''});
$('market').onchange=()=>{$('language').value=({JP:'ja',VN:'vi',US:'en',CN:'zh',PH:'tl',ID:'id'})[$('market').value];refresh()};
fields.forEach(id=>$(id).addEventListener('input',refresh));
$('auth').onchange=refresh;


function slots(){
 $('slots').innerHTML='';
 for(const [role,label,detail,icon,accept] of sources){
  const box=document.createElement('div');box.className='drop';const f=chosen[role];
  box.innerHTML='<input type="file" hidden aria-label="'+label+'" accept="'+accept+'"><button class="slot '+(f?'has':'')+'" aria-label="'+(f?'更换':'上传')+label+'">'+(f?
   (role==='reference'?'<video muted playsinline preload="metadata" src="'+f.url+'"></video>':'<img alt="'+label+'" src="'+f.url+'">')+'<span class="tag">'+esc(f.desc||'检查中')+'</span>':'<span class="add">+</span><i>'+ico(icon)+'</i><b>'+label+'</b><span>'+detail+'</span>')+'</button>'+(f?'<button class="remove" aria-label="移除'+label+'">'+ico('x')+'</button>':'');
  const btn=box.querySelector('.slot'),input=box.querySelector('input');
  btn.onclick=()=>!busy&&input.click();input.onchange=()=>pick(role,input.files[0]);
  btn.ondragover=e=>{e.preventDefault();btn.classList.add('hover')};btn.ondragleave=()=>btn.classList.remove('hover');
  btn.ondrop=e=>{e.preventDefault();btn.classList.remove('hover');if(!busy)pick(role,e.dataTransfer.files[0])};
  if(f)box.querySelector('.remove').onclick=()=>{if(busy)return;release(role);slots();refresh();report('')};
  $('slots').append(box)
 }
}
function release(role){
 matchCode='';matchStatus=null;
 const f=chosen[role];if(f)URL.revokeObjectURL(f.url);delete chosen[role];
 if(role==='reference'){workRevision++;$('evidence').hidden=true;$('evidence').innerHTML=''}
}
function waitMedia(el,ev){return new Promise((ok,bad)=>{
 const done=err=>{clearTimeout(t);el['on'+ev]=null;el.onerror=null;err?bad(Error('浏览器解码失败，建议使用 H.264 MP4 或 JPG 图片')):ok()};
 const t=setTimeout(()=>done(true),10000);el['on'+ev]=()=>done(false);el.onerror=()=>done(true)
})}
async function pick(role,file,silent=false){
 if(!file||busy&&!silent)return;
 try{
  const video=role==='reference';
  if(!file.size||file.size>15728640)throw Error('文件为空或超过 15 MB');
  if(!(video?/^video\/(mp4|quicktime|webm)$/:/^image\/(jpeg|webp|png)$/).test(file.type))throw Error(video?'请上传 MP4、MOV 或 WebM 视频':'请上传 JPG、PNG 或 WebP 图片');
  if(!silent)$('auth').checked=false;release(role);report('');
  const f={file,url:URL.createObjectURL(file)};chosen[role]=f;slots();refresh();
  const el=video?document.createElement('video'):new Image();el.muted=true;el.playsInline=true;el.preload='auto';
  const loaded=waitMedia(el,video?'loadeddata':'load');el.src=f.url;await loaded;
  if(f!==chosen[role])return;
  const w=video?el.videoWidth:el.width,h=video?el.videoHeight:el.height;
  if(!w||!h||w*h>40000000||Math.min(w,h)<180)throw Error('素材尺寸异常，短边至少 180 像素，最多 4000 万像素');
  if(video&&!(el.duration>=1&&el.duration<=180))throw Error('参考片需在 1 到 180 秒内');
  f.hash=await digest(await file.arrayBuffer());if(f!==chosen[role])return;
  if(Object.values(chosen).some(x=>x!==f&&x.hash===f.hash))throw Error('模特图和商品图不能用同一文件');
  f.desc=(video?el.duration.toFixed(1)+' 秒 · ':'')+w+' × '+h;f.ready=true;
  if(video)inspect(el,workRevision).catch(()=>{if(chosen.reference===f)$('evidence').textContent='本机未完成抽帧。提交后将由云端重新拆镜。'});
  slots();refresh()
 }catch(err){if(chosen[role]?.file===file)release(role);slots();refresh();if(silent)throw err;report(err.message,true)}
}
async function inspect(video,version){
 const block=$('evidence'),c=document.createElement('canvas'),ctx=c.getContext('2d',{willReadFrequently:true});
 c.width=120;c.height=128;const w=video.videoWidth,h=video.videoHeight,scale=Math.min(120/w,128/h);
 const seek=async time=>{const task=waitMedia(video,'seeked');video.currentTime=time;await task};
 block.hidden=false;block.textContent='正在本机读取参考镜头…';
 const n=Math.min(72,Math.ceil(video.duration*3)),shots=[];
 let last;
 for(let i=0;i<n;i++){
  if(version!==workRevision)return;
  const t=(i+.25)*video.duration/n;await seek(t);
  if(version!==workRevision)return;
  ctx.clearRect(0,0,120,128);ctx.drawImage(video,(120-w*scale)/2,(128-h*scale)/2,w*scale,h*scale);
  const a=ctx.getImageData(0,0,120,128).data;let change=0,num=0;
  if(last)for(let k=0;k<a.length;k+=16)if(a[k+3]){change+=Math.abs(last[k+1]-a[k+1]);num++}
  shots.push({t,delta:change/Math.max(num,1),frame:c.toDataURL('image/webp',.79)});last=a
 }
 if(version!==workRevision)return;
 const cuts=shots.filter(x=>x.delta>37),picks=[shots[0],shots.at(-1)];
 for(const s of [...cuts.sort((a,b)=>b.delta-a.delta),...Array.from({length:7},(_,i)=>shots[Math.round(i*(n-1)/6)])]){
  if(picks.length<8&&picks.every(x=>Math.abs(x.t-s.t)>.05*video.duration))picks.push(s)
 }
 picks.sort((a,b)=>a.t-b.t);
 block.innerHTML='<b>参考片速览</b>　'+cuts.length+' 处候选切点 · 点击画面查看原片<div class="frames">'+picks.map((x,i)=>'<button data-i="'+i+'" aria-label="查看 '+x.t.toFixed(1)+' 秒"><img src="'+x.frame+'" alt=""><span>'+x.t.toFixed(1)+'s</span></button>').join('')+'</div>';
 block.querySelectorAll('button').forEach((b,i)=>b.onclick=()=>{
  $('detailName').textContent='参考片 · '+picks[i].t.toFixed(1)+' 秒';
  $('detailContent').innerHTML='<video controls playsinline muted src="'+chosen.reference.url+'"></video><p>这里播放的是上传的参考片。制作只借鉴镜头结构，不使用原声。</p>';
  $('detailContent').querySelector('video').currentTime=picks[i].t;$('detail').showModal()
 })
}
function reset(){
 sources.forEach(([role])=>release(role));
 fields.forEach(id=>{if(id==='brief')$(id).value='';else $(id).selectedIndex=0});
 if(status5.network?.invitation)$('rework').value='0';
 $('auth').checked=false;$('saved').textContent='';duration=15;style=modes[0][0];slots();presets();refresh();report('')
}
$('reset').onclick=async()=>{if(!Object.keys(chosen).length&&!$('brief').value||await confirmChoice('重置创作台','只清空本页未保存的选择，云端任务会保留。','重置'))reset()};
async function save(generate){
 if(busy)return;if(generate&&canSubmit()){report(canSubmit(),true);return}const clicked=Date.now();
 busy=true;refresh();$('make').querySelector('.layout').inert=true;$('presets').inert=true;$('auth').disabled=true;
 try{
  if(!previewData().authorized||sources.some(([k])=>!chosen[k]?.ready))throw Error('请检查素材并确认授权');
  if(!status5.uid){
   report('正在建立私人会话…');
   await api('device',{});await connect();
   if(!status5.uid)throw Error('无法保存会话，请允许本站使用 Cookie');
  }
  const spec=previewData(),start=generate?await api('start',{}):null;
  for(let i=0;i<sources.length;i++){
   const [role,label]=sources[i],f=chosen[role];report('正在核验并保存'+label+' · '+(i+1)+' / 3');
   if(f.savedTo===status5.uid&&f.expires>Date.now()+3600000){spec[role]=f.hash;continue}
   const r=await api('media',f.file,f.file.type);if(r.hash!==f.hash)throw Error('云端校验失败，请重传'+label);spec[role]=r.hash;f.savedTo=status5.uid;f.expires=r.expires
  }
  report('正在核对重复任务…');
  const res=await api('orders',{...spec,generate,network:generate,networkConsent:generate&&spec.authorized,click:start?.click});
  if(generate&&res.accepted)for(const id of res.ids)try{sessionStorage.setItem('jx-click-'+id,String(clicked))}catch{}
  report('');$('saved').textContent='已保存';toast(res.partial?'部分任务因限额未提交，请查看列表':res.existing?'同一任务已经存在，未重复提交':generate?'已进入制作队列':'已保存到我的任务');
  location.hash='tasks';$('scope').value='';$('query').value='';await connect();await loadOrders()
 }catch(e){report(e.message,true)}
 finally{busy=false;$('make').querySelector('.layout').inert=false;$('presets').inert=false;$('auth').disabled=false;refresh()}
}
$('save').onclick=()=>save(false);$('go').onclick=()=>save(true);
const langName=code=>Array.from($('language').options).find(o=>o.value===code)?.text||code;
const title=s=>s.category+' · '+s.style+'  /  '+s.market+' · '+langName(s.language)+' · '+s.duration+' 秒';
const states={draft:'草稿',queued:'等待领取',running:'制作中',reconcile:'核对委派回执中',failed:'待处理',done:'已完成'};
const date=ts=>new Date(ts).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
function library(){
 $('guestTip').hidden=!status5.guest;
 const area=$('items'),value=id=>$(id).value,f=value('scope'),q=value('query').trim().toLowerCase();
 const match=orders.filter(j=>{
  const s=j.spec;
  return (section==='library'?j.status==='done':!f||(f==='paused'?j.paused:f==='busy'?!j.paused&&['running','queued'].includes(j.status):f==='failed'?['failed','reconcile'].includes(j.status):j.status===f))
   &&(!value('langFilter')||value('langFilter')===s.language)&&(!value('secFilter')||+value('secFilter')===s.duration)&&(!value('catFilter')||value('catFilter')===s.category)
   &&[s.brief,title(s),s.platform,j.id].join(' ').toLowerCase().includes(q)
 });
 if(!status5.uid||!match.length){
  area.innerHTML='<div class="empty"><i>'+ico(section==='library'?'film':'cloud')+'</i><h2>'+(!status5.uid?'查看私人空间':orders.length&&section!=='library'?'没有匹配的任务':section==='library'?'还没有通过质检的成片':'还没有制作任务')+'</h2><p>'+(!status5.uid?'登录后同步草稿、进度和已归档的视频。':section==='library'?'通过质检后可在这里播放、下载和做同款。':'保存草稿或开始生成后，可以在这里查看。')+'</p><button class="primary">'+(!status5.uid?'登录':'去创作')+'</button></div>';
  area.querySelector('button').onclick=()=>status5.uid?location.hash='make':showLogin();return
 }
 const playing=Array.from(area.querySelectorAll('video')).filter(v=>!v.paused||v.currentTime>0);
 if(loadingList&&(playing.length||area.querySelector('a[data-busy]')))return;
 area.innerHTML=match.map(j=>{
  const s=j.spec,st=j.status,btn=(act,text,pri=false)=>'<button class="'+(pri?'primary':'plain')+'" data-act="'+act+'">'+text+'</button>';
  return '<article class="entry" data-id="'+j.id+'"><div class="entrytitle"><h3>'+esc(title(s))+'</h3><span class="status '+st+'">'+(j.paused?'已请求暂停':states[st])+'</span></div><p>'+date(j.updated)+' · '+esc(s.platform)+' · 版本 '+s.variant+' · '+esc(j.code||j.id.slice(0,8))+'</p>'+
   (j.result?'<video controls playsinline preload="auto" src="/studio/orders/'+j.id+'/play"></video>':'<div class="steps">'+esc(j.error||j.progress|| (st==='draft'?(s.brief||'已保存三份素材，尚未提交生成'):j.stage))+'</div>')+
   '<div class="buttons">'+(j.result?'<a class="download" href="/studio/orders/'+j.id+'/download" download>下载 MP4</a>':'')+
   (st==='draft'?btn('open','继续制作',true):btn('copy','做同款'))+btn('details','详情')+
   (['running','queued'].includes(st)?btn(j.paused?'resume':'pause',j.paused?'继续':'暂停'):'')+(st==='failed'&&j.retryable?btn('retry','恢复制作'):'')+(st==='draft'?btn('delete','删除草稿'):'')+'</div></article>'
 }).join('')
 for(const card of area.querySelectorAll('article')){
  const j=orders.find(x=>x.id===card.dataset.id),v=card.querySelector('video'),link=card.querySelector('a.download');
  if(!v||!j?.result||!j.code)continue;
  const observed=async kind=>{
   if(j.observed?.[kind])return;
   try{await api('orders/'+j.id+'/observed',{kind,sha:j.result.sha})}catch{}
  };
  const canplay=()=>{
   observed('canplay');
   try{const key='jx-click-'+j.id,t=Number(sessionStorage.getItem(key));
    if(t>0&&!sessionStorage.getItem(key+'-ready')){sessionStorage.setItem(key+'-ready',String(Date.now()-t));toast('首次可播放 · 自点击起 '+((Date.now()-t)/1000).toFixed(1)+' 秒')}
   }catch{}
  };
  if(v.readyState>=3)canplay();else v.addEventListener('canplay',canplay,{once:true});
  v.addEventListener('playing',()=>observed(j.observed?.played?'again':'played'),{once:true});
  link.onclick=async e=>{
   e.preventDefault();if(link.dataset.busy)return;link.dataset.busy='1';link.textContent='核验中…';
   try{
    const r=await fetch(link.href,{cache:'no-store'});if(!r.ok)throw Error('成片还未同步，请稍后重试');
    const data=await r.arrayBuffer();if(data.byteLength!==j.result.size||await digest(data)!==j.result.sha)throw Error('下载内容校验未通过，请重试');
    const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([data],{type:'video/mp4'}));a.download=j.code+'.mp4';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),60000);observed('verified');toast('下载文件与归档摘要一致')
   }catch(err){toast(err.message)}finally{delete link.dataset.busy;link.textContent='下载 MP4'}
  }
 }
}
async function loadOrders(){
 if(section==='make'||$('detail').open)return;
 try{orders=status5.uid?(await api('orders')).orders:[];library()}catch(e){toast(e.message)}
}
async function restore(j,copy){
 if(busy)return;
 if(Object.keys(chosen).length&&!(await confirmChoice('载入任务','本页未保存的选择会被替换。','继续')))return;
 reset();const s=j.spec;duration=s.duration;style=s.style;fields.forEach(k=>$(k).value=s[k]??1);
 $('count').value=copy?'1':String(s.variant);location.hash='make';presets();busy=true;refresh();
 let missed=[];
 try{
  for(const [key,label] of sources){
   if(copy&&key!=='reference')continue;
   report('读取'+label+'…');
   try{
    const r=await fetch('/studio/media/'+s[key],{cache:'no-store'});if(!r.ok)throw Error();
    const b=await r.blob();await pick(key,new File([b],key,{type:b.type}),true);
    if(chosen[key]?.hash!==s[key]){release(key);throw Error()}chosen[key].savedTo=status5.uid;chosen[key].expires=j.created+604800000
   }catch{missed.push(label)}
  }
  report(missed.length?missed.join('、')+'暂时无法读取。新草稿可稍等片刻重开，超过 7 天请重传。':copy?'已套用参考和参数，请选择新商品和模特。':'已恢复草稿，请核对授权。',!!missed.length)
 }finally{slots();busy=false;refresh()}
}
function details(j){
 const s=j.spec;
 $('detailName').textContent=title(s);
 $('detailContent').innerHTML='<p>任务 '+esc(j.code||j.id)+'<br>'+date(j.created)+' · '+esc(j.stage)+(j.held?' · 预留 '+fees(j.held):'')+'</p><h3>制作要求</h3><p>'+esc(s.brief||'根据参考片与真实素材制作')+'</p>'+
  (j.error?'<p>'+esc(j.error)+'</p>':'')+(j.plan?'<h3>内容分析</h3><p>'+esc(j.plan.hook)+'<br>'+esc(j.plan.evidence)+'</p>'+j.plan.shots.map((v,i)=>'<h3>第 '+(i+1)+' 镜 · '+(v.seconds||5)+' 秒 · '+esc(v.role)+'</h3><p>'+esc(v.action)+'<br>'+esc(v.line||[v.line1,v.line2].join(' '))+'</p>').join(''):'')+
  (j.receipts.length?'<h3>生成回执</h3><p>'+j.receipts.map(x=>esc(x.id)+' · '+x.seconds+' 秒'+(x.videoId?'<br>视频编号 '+esc(x.videoId):'')+(x.raw?'<br>原片 SHA-256 '+esc(x.raw):'')).join('<br>')+'</p>':'')+
  (j.result?'<h3>成片核验</h3><p>720 × 1280 · '+j.result.frames+' 帧 · H.264 / AAC<br>SHA-256 '+esc(j.result.sha)+'</p>':'');
 if(j.code){
  const events=(j.events||[]).map(e=>date(e.at)+' '+esc(e.name)).join('<br>');
  const checks=Object.values(j.reviews||{}).map(z=>'第 '+z.n+' 镜 · '+(z.ok?'通过':'需修正')+' · '+esc(z.note)).join('<br>');
  const seen=j.observed||{};
  const timing=j.started?'<br>入队耗时 '+((j.submitted-j.started)/1000).toFixed(1)+' 秒'+(j.result?' · 归档耗时 '+(j.result.renderMs/1000).toFixed(1)+' 秒':'')+(seen.canplay?'<br>从服务端开始到浏览器可播 '+((seen.canplay-j.started)/1000).toFixed(1)+' 秒':''):'';
  $('detailContent').insertAdjacentHTML('beforeend','<h3>制作记录</h3><p>'+events+timing+'</p>'+(checks?'<h3>逐镜质检</h3><p>'+checks+'</p>':'')+(j.result?'<p>'+esc(j.result.quality.notes)+'<br>'+(seen.played?'已播放':'待播放')+' · '+(seen.verified?'下载摘要一致':'待验证下载')+'</p>':''))
 }
 $('detail').showModal()
}
$('detail').onclose=()=>$('detailContent').innerHTML='';
$('items').onclick=async e=>{
 const b=e.target.closest('[data-act]');if(!b)return;const j=orders.find(x=>x.id===b.closest('article').dataset.id),a=b.dataset.act;
 if(a==='details')return details(j);
 if(a==='copy'||a==='open')return restore(j,a==='copy');
 if(a==='delete'&&!await confirmChoice('删除草稿','删除此条记录，已上传的临时素材按原期限清理。','删除'))return;
 if(a==='pause'&&!await confirmChoice('暂停后续制作','已委派的镜头仍可能完成。下个制作步骤将暂停。','暂停'))return;
 b.disabled=true;try{await api('orders/'+j.id+'/'+a,{});await loadOrders()}catch(e){toast(e.message)}finally{b.disabled=false}
};
$('syncNow').onclick=showLogin;
$('new').onclick=()=>{if(!busy){reset();location.hash='make'}};
$('reload').onclick=async()=>{await connect();await loadOrders()};
$('langFilter').innerHTML='<option value="">全部语言</option>'+$('language').innerHTML;
$('catFilter').innerHTML='<option value="">全部品类</option>'+$('category').innerHTML;
$('secFilter').innerHTML='<option value="">全部时长</option>'+times.map(t=>'<option value="'+t+'">'+t+' 秒</option>').join('');
document.querySelectorAll('.filters input,.filters select').forEach(f=>f.oninput=library);
async function nav(){
 const link=location.hash.match(/^#(invite|revoke)=([a-f0-9]{64})$/);
 if(link){
  history.replaceState(null,'',location.pathname+'#make');
  const revoke=link[1]==='revoke';
  try{
   const ok=await confirmChoice(revoke?'撤销私人邀请':'在此浏览器领取私人邀请',
    revoke?'撤销后不能再用此邀请提交。已提交的任务不受影响。':'仅能领取一次，请使用自己的常用浏览器。领取不会提交订单。',revoke?'确认撤销':'仅领取');
   if(ok){
    if(!revoke&&!(await api('status')).uid)await api('device',{});
    await api(link[1],{token:link[2]});
    report(revoke?'已撤销邀请':'已领取，请在此浏览器操作。提交前不要退出或清除 Cookie。')
   }
  }catch(e){report(e.message,true)}
 }

 section=['tasks','library'].includes(location.hash.slice(1))?location.hash.slice(1):'make';
 document.querySelectorAll('nav a').forEach(a=>a.classList.toggle('active',a.hash==='#'+section));
 $('make').hidden=section!=='make';$('list').hidden=section==='make';$('scope').hidden=section==='library';$('listTitle').textContent=section==='tasks'?'我的任务':'成片库';
 $('items').innerHTML='';['scope','secFilter','langFilter','catFilter','query'].forEach(id=>$(id).value='');
 window.scrollTo(0,0);await connect();await loadOrders()
}
window.addEventListener('hashchange',nav);presets();slots();refresh();nav();
setInterval(async()=>{if(document.hidden||busy)return;await connect();if(!document.querySelector('dialog[open]')&&section!=='make'){loadingList=true;try{await loadOrders()}finally{loadingList=false}}},20000);


// Extract only the three numbered media under inputs/. No local paths or extra files are sent.
async function readInputBundle(file){
 const invalid=()=>{throw Error('请用未修改的三素材压缩包，或分别选择 MP4 与两张图片。')};
 if(!file||file.size<22||file.size>48*1024*1024)invalid();
 const ab=await file.arrayBuffer(),view=new DataView(ab),u=i=>view.getUint32(i,true),w=i=>view.getUint16(i,true);
 let e=ab.byteLength-22;
 for(;e>=Math.max(0,ab.byteLength-65557)&&u(e)!==0x06054b50;e--){}
 if(e<0||u(e)!==0x06054b50||w(e+10)>60||u(e+4)!==0||w(e+8)!==w(e+10)||e+22+w(e+20)!==file.size)invalid();
 const files={};let at=u(e+16);
 for(let i=0;i<w(e+10);i++){
  if(at+46>e||u(at)!==0x02014b50)invalid();
  const size=u(at+24),length=u(at+20),pos=u(at+42),zip=w(at+10),flags=w(at+8);
  const name=new TextDecoder().decode(ab.slice(at+46,at+46+w(at+28)));
  at+=46+w(at+28)+w(at+30)+w(at+32);
  const key=/^inputs\/01-[\w-]+\.(jpg|jpeg|png)$/i.test(name)?'product':/^inputs\/02-[\w-]+\.(jpg|jpeg|png)$/i.test(name)?'model':/^inputs\/03-[\w-]+\.mp4$/i.test(name)?'reference':null;
  if(!key)continue;
  if(files[key]||flags&1||![0,8].includes(zip)||pos+30>e||u(pos)!==0x04034b50||size>15728640||!size)invalid();
  const offset=pos+30+w(pos+26)+w(pos+28);
  if(offset+length>e)invalid();
  const data=file.slice(offset,offset+length);
  const reader=(zip===8?data.stream().pipeThrough(new DecompressionStream('deflate-raw')):data.stream()).getReader();
  let total=0;const chunks=[];
  for(;;){
   const {done,value}=await reader.read();if(done)break;
   total+=value.length;if(total>size){await reader.cancel();invalid()}chunks.push(value)
  }
  if(total!==size)invalid();
  files[key]=new File(chunks,name.slice(7),{type:key==='reference'?'video/mp4':name.toLowerCase().endsWith('.png')?'image/png':'image/jpeg'})
 }
 if(Object.keys(files).length!==3)invalid();
 return files
}
$('chooseZip').onclick=()=>{if(!busy)$('zipFile').click()};
$('zipFile').onchange=async()=>{
 const file=$('zipFile').files[0];$('zipFile').value='';if(!file||busy)return;
 if(Object.keys(chosen).length&&!await confirmChoice('载入三份素材','替换本页已选择的素材，保留制作参数。','载入'))return;
 busy=true;$('auth').checked=false;$('auth').disabled=true;refresh();
 try{
  report('正在本机读取压缩包，尚未上传…');
  const files=await readInputBundle(file);
  for(const k of ['reference','product','model'])await pick(k,files[k],true);
  report('已在本机载入三份素材。确认授权后即可提交。')
 }catch{report('无法读取此压缩包，请解压后分别选择三份原文件。',true)}
 finally{busy=false;$('auth').disabled=false;refresh()}
};
