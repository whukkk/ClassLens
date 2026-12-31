'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');const {spawn}=require('node:child_process');const {DatabaseSync}=require('node:sqlite');
const baseline=process.env.AUDIT_BASELINE==='1',wait=ms=>new Promise(r=>setTimeout(r,ms));
let proc,base,passed=0,failed=0;
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'audit004-authstorage-')),ready=path.join(dir,'ready.json');
async function start(){if(fs.existsSync(ready))fs.unlinkSync(ready);let stderr='';proc=spawn(process.execPath,[path.join(__dirname,'../server/server.cjs'),'--data-dir',dir,'--port','0','--ready-file',ready],{windowsHide:true,stdio:['pipe','ignore','pipe']});proc.stderr.on('data',d=>stderr+=d);for(let i=0;i<250;i++){if(proc.exitCode!==null)return {started:false,stderr};if(fs.existsSync(ready)){base=JSON.parse(fs.readFileSync(ready)).url;return {started:true}}await wait(100)}throw Error('server ready timeout')}
async function stop(){if(!proc||proc.exitCode!==null)return;const done=new Promise(r=>proc.once('exit',r));try{proc.stdin.write('shutdown\n')}catch{};await Promise.race([done,wait(4000)]);if(proc.exitCode===null){proc.kill();await done}}
async function http(method,url,body,cookie){const h={Origin:base};if(cookie)h.Cookie=cookie;if(body!==undefined)h['Content-Type']='application/json';const r=await fetch(base+url,{method,headers:h,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]}}
const post=(url,body,cookie)=>http('POST',url,body,cookie),put=(url,body,cookie)=>http('PUT',url,body,cookie),get=(url,cookie)=>http('GET',url,undefined,cookie);
const pw=(password,confirmPassword=password)=>({password,confirmPassword}),login=(username,password)=>post('/api/auth/login',{username,password});
function check(name,actual,expected){if(actual===expected){passed++;console.log('PASS '+name)}else if(baseline){failed++;console.log('BASELINE FAIL '+name+' actual='+actual+' expected='+expected)}else assert.equal(actual,expected,name)}
function ok(r,name){assert.equal(r.status,200,JSON.stringify({name,status:r.status,data:r.data}));return r}
const rootInfo={username:'school_storage',displayName:'验收校方',organization:'隔离虚构学校',classNames:['甲班','乙班'],gradeName:'甲年级',...pw('A7!')};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jM0sAAAAASUVORK5CYII=','base64');
const fakeGif=Buffer.concat([Buffer.from('GIF89a'),Buffer.from([1,0,1,0,0,0,0])]);
const fakeJpeg=Buffer.from([255,216,255,192,0,8,8,0,1,0,1,0,255,217]);
const fakeWebp=Buffer.alloc(30);fakeWebp.write('RIFF',0);fakeWebp.writeUInt32LE(22,4);fakeWebp.write('WEBPVP8X',8);fakeWebp.writeUInt32LE(10,16);
const appearance=(kind,bytes)=>({theme:'custom',background:'#112233',accent:'#334455',customBackground:'#112233',customAccent:'#334455',glass:60,wallKind:'custom',wall:'data:image/'+kind+';base64,'+bytes.toString('base64'),wallStrength:50});
(async()=>{try{
 assert((await start()).started);const root=ok(await post('/api/auth/setup',rootInfo),'setup');const rootId=root.data.user.user_id;
 const pref=async(kind,bytes)=>put('/api/auth/preferences',{key:'appearance',value:appearance(kind,bytes),expectedUserId:rootId},root.cookie);
 // These are recognizable signatures/dimensions, but contain no actual pixel payload.
 for(const [kind,bytes] of [['png',png.subarray(0,33)],['gif',fakeGif],['jpeg',fakeJpeg],['webp',fakeWebp]])check('仅有伪造头、不含图像内容的 '+kind+' 不能保存为个人壁纸',(await pref(kind,bytes)).status,400);
 check('真实完整PNG仍可保存',(await pref('png',png)).status,200);
 const acc=ok(await post('/api/auth/users',{username:'lead_storage',displayName:'正常组长',role_code:'grade_lead',allowed_grades:['甲年级'],allowed_classes:[],allowed_subjects:[],...pw('Q!7')},root.cookie),'create lead');
 const leadId=acc.data.user.user_id;
 ok(await put('/api/auth/grades',{grade_name:'甲年级',classes:['甲班']},root.cookie),'narrow grade');
 const narrowed=ok(await login('lead_storage','Q!7'),'narrowed login');assert.deepEqual(narrowed.data.user.allowed_classes,['甲班']);
 await stop();
 // Synthetic isolated database corruption; do not touch real client data or keys.
 const db=new DatabaseSync(path.join(dir,'classlens.sqlite3'));db.prepare('DELETE FROM account_access WHERE user_id=?').run(leadId);db.close();
 const re=await start();
 if(!re.started){check('已升级数据库缺失授权行，拒绝静默重建权限',re.stderr.includes('授权')||re.stderr.includes('account_access'),true)}
 else{
  const old=await login('lead_storage','Q!7');
  check('已升级数据库缺失授权行，拒绝静默重建权限',old.status!==200||!old.data.user.allowed_classes.includes('乙班'),true);
 }
 console.log('SUMMARY pass='+passed+' baselineFailures='+failed);
}catch(e){console.error(e);process.exitCode=1}finally{await stop()}})();
