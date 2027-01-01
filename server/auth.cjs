'use strict';
const crypto=require('node:crypto');
const roles={school_admin:'学校管理员',grade_lead:'年级组长',homeroom_teacher:'班级管理员',subject_teacher:'学科教师',teacher:'普通教师'};
const requestedRoles=['grade_lead','homeroom_teacher','subject_teacher'];
const rank={school_admin:4,grade_lead:3,homeroom_teacher:2,subject_teacher:1,teacher:1};
const TTL=12*60*60*1000, WINDOW=10*60*1000, MAX_FAILURES=6, REGISTER_REQUEST_LIMIT=72, REGISTER_HASH_LIMIT=24,cookieName='classlens_session';
const digest=x=>crypto.createHash('sha256').update(x).digest('hex');
function err(status,message,code){const e=new Error(message);e.status=status;e.code=code;throw e;}
function text(x,max=120){return typeof x==='string'?x.trim().slice(0,max):'';}
function username(raw){const v=text(raw,100).normalize('NFKC').toLowerCase();if(!/^[\p{L}\p{N}_.-]{2,48}$/u.test(v))err(400,'登录昵称须为 2–48 位字母、数字、下划线或短横线。','INVALID_USERNAME');return v;}
function password(raw,confirmation,userName=''){
 if(typeof raw!=='string'||Array.from(raw).length<3||raw.length>256||!raw.trim())err(400,'请设置至少 3 个字符、且不超过 256 位的密码。学校生产使用建议至少 12 字符。','INVALID_PASSWORD');
 if(raw!==confirmation)err(400,'两次输入的新密码不一致。','PASSWORD_MISMATCH');
 if(!raw.isWellFormed()||/[\p{Cc}\p{Zl}\p{Zp}]/u.test(raw))err(400,'密码不能包含无效字符或控制字符。','INVALID_PASSWORD');
 const normalized=raw.normalize('NFKC').toLowerCase().trim(), compact=normalized.replace(/[\s\p{P}\p{S}]/gu,'');
 const common=/^(?:password|passw0rd|p@ssw0rd|qwerty|qwertyuiop|admin|administrator|classlens|letmein|welcome|iloveyou|abc123|123456|111111|changeme|default|passwordpassword)(?:[\d\p{P}\p{S}])*$/u;
 const userCompact=String(userName||'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,''),userBase=userCompact.replace(/\d+$/,'');
 const weakId=!!userCompact&&(compact===userCompact||!!userBase&&compact.replace(/\d+$/,'')===userBase);
 if(!compact||common.test(normalized)||common.test(compact)||weakId||
    /^(.{1,12})\1+$/u.test(compact)||/^(?:[0-9]{3,}|[a-z]+)$/u.test(compact)&&
     ['012345678901234567890123456789','987654321098765432109876543210','abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz','zyxwvutsrqponmlkjihgfedcbazyxwvutsrqponmlkjihgfedcba','qwertyuiopasdfghjklzxcvbnm'].some(x=>x.includes(compact))||
    /^(?:1234567890|0987654321|123456789|987654321|qwertyuiop|asdfghjkl|9876543210)(?:[0-9a-z]{0,12})$/u.test(compact))
   err(400,'该密码过于常见、重复或容易猜测。请更换密码，建议使用至少 12 字符的长口令。','WEAK_PASSWORD');
 return raw;
}
function verifyInput(raw){const valid=typeof raw==='string'&&raw.length<=256&&raw.isWellFormed();return {valid,value:valid?raw:''}}
function derive(p,salt){return crypto.scryptSync(p,salt,64,{N:32768,r:8,p:1,maxmem:128*1024*1024});}
function deriveAsync(p,salt){return new Promise((resolve,reject)=>crypto.scrypt(p,salt,64,{N:32768,r:8,p:1,maxmem:128*1024*1024},(e,k)=>e?reject(e):resolve(k)));}
async function material(p){const salt=crypto.randomBytes(16);return {salt,hash:await deriveAsync(p,salt)}}
function list(v,max=100){if(!Array.isArray(v))return [];return [...new Set(v.map(x=>text(x,100)).filter(Boolean))].slice(0,max);}
function token(req){const match=String(req.headers.cookie||'').split(/;\s*/).find(v=>v.startsWith(cookieName+'='));return match?match.slice(cookieName.length+1):'';}
function cookie(value,maxAge=TTL/1000){return cookieName+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+maxAge;}
const subset=(xs,ys)=>Array.isArray(xs)&&Array.isArray(ys)&&xs.every(x=>ys.includes(x));
const distinct=(xs)=>[...new Set(xs)];
function createAuth({db,business,log,preferences,personal=false}){
 const q=sql=>db.prepare(sql),dummySalt=crypto.randomBytes(16),fakeHash=derive('not-an-account-password',dummySalt);
 let mutationQueue=Promise.resolve();
 function transaction(fn){db.exec('SAVEPOINT auth_mutation');try{const v=fn();db.exec('RELEASE auth_mutation');return v}catch(e){db.exec('ROLLBACK TO auth_mutation; RELEASE auth_mutation');business.reload?.();throw e}}
 const count=()=>q('SELECT COUNT(*) AS n FROM account_credentials').get().n;
 function normalizeContact(value){
  const v=typeof value==='string'?value.trim().normalize('NFKC').toLowerCase():'';
  if(/^(?:\+86)?1[3-9]\d{9}$/.test(v))return v.slice(-11);
  if(v.length<=254&&v.split('@')[0].length<=64&&!v.includes('..')&&/^[a-z0-9_+-](?:[a-z0-9._+-]*[a-z0-9_+-])?@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(v))return v;
  err(400,'请输入有效的中国大陆手机号或邮箱地址。','INVALID_CONTACT');
 }
 function contactOf(id){return q('SELECT address,verified FROM account_contacts WHERE user_id=?').get(id)}
 function checkAlias(value,id){
  if(q('SELECT 1 FROM account_contacts WHERE address=? AND user_id<>?').get(value,id))err(409,'此登录标识已被使用，请换一个。','IDENTIFIER_EXISTS');
 }
 function saveContact(id,raw,verified=0){
  if(raw===undefined||raw==='')return;
  const address=normalizeContact(raw);checkAlias(address,id);
  if(q('SELECT 1 FROM account_credentials WHERE username=? AND user_id<>?').get(address,id))err(409,'此登录标识已被使用，请换一个。','IDENTIFIER_EXISTS');
  q('INSERT INTO account_contacts(user_id,address,verified) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET address=excluded.address,verified=excluded.verified').run(id,address,verified);
 }
// Codes live only in memory and are bound to one address, account, purpose and password revision.
 const codes=new Map();
 const codeKey=crypto.randomBytes(32);
 function verifier(key,code){return crypto.createHmac('sha256',codeKey).update(key+'|'+code).digest()}
 function delivery(){
  try{
   const url=new URL(process.env.CLASSLENS_CODE_URL||'');
   if(url.protocol==='https:'&&!url.username&&!url.password&&process.env.CLASSLENS_CODE_TOKEN)
    return {url,token:process.env.CLASSLENS_CODE_TOKEN};
  }catch{}
  return null;
 }
 function recoveryAccount(address){
  return q("SELECT c.* FROM account_credentials c JOIN account_contacts m ON c.user_id=m.user_id JOIN account_access a ON a.user_id=c.user_id WHERE m.address=? AND m.verified=1 AND c.disabled=0 AND a.status='enabled'").get(address);
 }
 function codeId(purpose,address,row){
  return digest(JSON.stringify([purpose,address,row.user_id,Buffer.from(row.salt).toString('hex'),access(row.user_id).updated_at]));
 }
 function invalidCode(){err(400,'验证码无效或已过期，请重新申请。','INVALID_CODE')}
 function consumeCode(id,code){
  const item=codes.get(id);
  if(!item||item.until<Date.now()){codes.delete(id);invalidCode()}
  if(!crypto.timingSafeEqual(verifier(id,typeof code==='string'?code.trim():''),item.proof)){
    if(++item.failures>=5)codes.delete(id);
    invalidCode();
  }
  codes.delete(id);
 }
 async function confirmOwner(user,b){
  if(!user)err(401,'请先登录。','AUTH_REQUIRED');
  const key=digest('password:'+user.user_id);
  if(attempts(key)>=MAX_FAILURES)err(429,'请稍后重试。','RATE_LIMIT');
  const row=q('SELECT * FROM account_credentials WHERE user_id=?').get(user.user_id);
  const input=verifyInput(b.currentPassword);
  if(!input.valid||!crypto.timingSafeEqual(await deriveAsync(input.value,Buffer.from(row.salt)),Buffer.from(row.password_hash))){
    fail(key);err(400,'当前密码不正确。','BAD_CREDENTIALS');
  }
  return row;
 }
 async function contactFlow(req,res,user,op,b){
  if(op==='contact'&&req.method==='GET'){
   if(!user)err(401,'请先登录。','AUTH_REQUIRED');
   const info=contactOf(user.user_id);
   return {address:info?.address||'',verified:!!info?.verified,configured:!!delivery()};
  }
  if(req.method!=='POST')err(405,'请求方式不支持。','METHOD_NOT_ALLOWED');
  const address=normalizeContact(b.contact),bind=op==='contact'||(op==='code'&&b.purpose==='bind');
  const purpose=bind?'bind':'reset',provider=delivery();
  if(!provider)err(409,'尚未配置短信或邮件发送服务，请联系上级管理员重设密码。','DELIVERY_UNAVAILABLE');
  const source=digest(req.socket.remoteAddress||'local');
  consumeRegisterQuota(res,'verification:'+source,45);
  const row=bind?await confirmOwner(user,b):recoveryAccount(address);
  const id=row&&codeId(purpose,address,row);
  if(op==='code'){
   consumeRegisterQuota(res,'deliver:'+source,18);
   const result={ok:true,message:bind?'请查收验证码，5 分钟内有效。':'若该联系方式已验证且账号可用，验证码将发送至该地址，5 分钟内有效。'};
   if(!row)return result;
   if(bind){
    checkAlias(address,row.user_id);
    if(q('SELECT 1 FROM account_credentials WHERE username=? AND user_id<>?').get(address,row.user_id))err(409,'该登录标识已被使用。','IDENTIFIER_EXISTS');
   }
   consumeRegisterQuota(res,'channel:'+digest(address),5);
   for(const [k,v] of codes)if(v.until<=Date.now())codes.delete(k);
   if(codes.get(id)?.sent>Date.now()-60000)return result;
   const code=String(crypto.randomInt(1000000)).padStart(6,'0');
   try{
    const response=await fetch(provider.url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
     headers:{'Content-Type':'application/json','Authorization':'Bearer '+provider.token},
     body:JSON.stringify({channel:address.includes('@')?'email':'sms',purpose,to:address,code,expiresIn:300})});
    await response.body?.cancel();
    if(!response.ok)throw Error('delivery');
   }catch{err(400,'验证码发送服务暂时不可用，请稍后重试。','DELIVERY_FAILED')}
   codes.set(id,{proof:verifier(id,code),sent:Date.now(),until:Date.now()+300000,failures:0});
   return result;
  }
  if(!id)invalidCode();
  if(bind){
   if(session(req)?.user_id!==row.user_id)err(401,'请重新登录。','AUTH_REQUIRED');
   consumeCode(id,b.code);
   transaction(()=>{
    saveContact(row.user_id,address,1);
    q('UPDATE account_access SET updated_at=MAX(updated_at+1,?) WHERE user_id=?').run(Date.now(),row.user_id);
    revoke(row.user_id);audit(user,user,'CONTACT_VERIFY');
    createSession(row.user_id,res,req);
   });
   return {ok:true};
  }
  const next=password(b.newPassword,b.confirmPassword,row.username);
  consumeCode(id,b.code);
  const hashed=await material(next);
  transaction(()=>{
   const current=recoveryAccount(address);
   if(!current||codeId('reset',address,current)!==id)invalidCode();
   q('UPDATE account_credentials SET salt=?,password_hash=? WHERE user_id=?').run(hashed.salt,hashed.hash,row.user_id);
   revoke(row.user_id);
   q('DELETE FROM login_attempts WHERE identity=?').run(digest('user:'+row.username));
   audit(rawUser(row.user_id),rawUser(row.user_id),'PASSWORD_RECOVERY');
  });
  return {ok:true};
 }
 function actualClassNames(){return list(business.getAuthMetadata?.().classes||business.getState().analytics.classes,10000)}
 function actualSubjects(){return (business.getAuthMetadata?.().subjects||Object.keys(business.getState().analytics.settings.subjectRules||{})).filter(s=>s!=='ALL'&&s!=='*')}
 function groupRows(){const actual=new Set(actualClassNames());return q('SELECT class_name,grade_name FROM auth_grade_classes ORDER BY grade_name,class_name').all().filter(x=>actual.has(x.class_name))}
 function groupMap(){return new Map(groupRows().map(x=>[x.class_name,x.grade_name]))}
 function groups(classes){const map=new Map();for(const x of groupRows())if(!classes||classes.includes(x.class_name)){const a=map.get(x.grade_name)||[];a.push(x.class_name);map.set(x.grade_name,a)}return [...map.entries()].map(([grade_name,classes])=>({grade_name,classes}))}
 function rawUser(id){const user=business.getUser(id);if(!user||!roles[user.role_code])return null;return user}
 function access(id){return q('SELECT * FROM account_access WHERE user_id=?').get(id)}
 function publicUser(id){
  const user=rawUser(id),a=access(id);if(!user||!a)return null;
  const role=user.role_code;
  if(role==='school_admin')return {...user,role_name:roles[role],active_role_label:roles[role],allowed_classes:['*'],allowed_subjects:['*'],allowed_grades:[],status:a.status,scope_revision:a.updated_at};
  const actual=new Set(actualClassNames()),realSubjects=new Set(actualSubjects());let classes=list(user.allowed_classes,10000).filter(c=>c!=='*'&&c!=='ALL'&&actual.has(c));
  const gm=groupMap();
  if(a.strict_scope)classes=classes.filter(c=>gm.has(c)&&Array.isArray(user.allowed_grades)&&user.allowed_grades.includes(gm.get(c)));
  const storedSubs=list(user.allowed_subjects,1000),wideRole=role==='grade_lead'||role==='homeroom_teacher';const subs=wideRole&&storedSubs.includes('*')?['*']:storedSubs.filter(s=>realSubjects.has(s));
  const gs=role==='grade_lead'&&a.strict_scope?list(user.allowed_grades):distinct(classes.map(c=>gm.get(c)).filter(Boolean));
  return {...user,role_name:roles[role],active_role_label:roles[role],allowed_classes:classes,allowed_subjects:subs,allowed_grades:gs,status:a.status,scope_revision:a.updated_at};
 }
 function session(req){
  const t=token(req);if(!/^[a-f0-9]{64}$/.test(t))return null;
  const row=q('SELECT s.user_id,s.expires_at,c.disabled,a.status FROM auth_sessions s JOIN account_credentials c ON s.user_id=c.user_id JOIN account_access a ON a.user_id=c.user_id WHERE s.token_hash=?').get(digest(t));
  if(!row||row.disabled||row.status!=='enabled'||row.expires_at<=Date.now())return null;
  return publicUser(row.user_id);
 }
 function createSession(id,res,req){
  const old=token(req);if(old)q('DELETE FROM auth_sessions WHERE token_hash=?').run(digest(old));
  q('DELETE FROM auth_sessions WHERE expires_at<=?').run(Date.now());const raw=crypto.randomBytes(32).toString('hex');
  q('INSERT INTO auth_sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)').run(digest(raw),id,Date.now(),Date.now()+TTL);
  res.setHeader('Set-Cookie',cookie(raw));
 }
 function revoke(id){q('DELETE FROM auth_sessions WHERE user_id=?').run(id)}
 function requireRoot(user){if(user?.role_code!=='school_admin')err(403,'此操作仅限校方管理员。','FORBIDDEN')}
 function manageable(actor,target){
  if(!actor||!target||actor.user_id===target.user_id||!rank[actor.role_code]||!rank[target.role_code]||rank[actor.role_code]<=rank[target.role_code])return false;
  if(actor.role_code==='school_admin')return true;
  if(actor.role_code!=='grade_lead'&&actor.role_code!=='homeroom_teacher')return false;
  if(actor.role_code==='homeroom_teacher'&&!['subject_teacher','teacher'].includes(target.role_code))return false;
  const rawClasses=list(target.allowed_classes,10000);
  const targetSubjects=list(target.allowed_subjects,1000);return rawClasses.length>0&&!rawClasses.includes('*')&&!rawClasses.includes('ALL')&&subset(rawClasses,actor.allowed_classes)&&(actor.allowed_subjects.includes('*')||targetSubjects.length>0&&subset(targetSubjects,actor.allowed_subjects));
 }
 function requireManage(actor,target){if(!manageable(actor,target))err(403,'只能管理授权范围内的下级账号。','FORBIDDEN')}
 function makeUser(b,id,isRoot=false){
  const role=isRoot?'school_admin':text(b.role_code,60),name=text(b.displayName||b.display_name,80);
  if(!roles[role]||!isRoot&&!requestedRoles.includes(role))err(400,'请选择有效的申请身份。','INVALID_ROLE');
  if(!name)err(400,'请填写姓名。','INVALID_NAME');
  if(isRoot)return {user_id:id,org_id:'org_local',display_name:name,role_code:role,role_name:roles[role],allowed_classes:['*'],allowed_subjects:['*'],allowed_grades:[]};
  const actual=actualClassNames(),gm=groupMap(),realSubjects=actualSubjects();
  if(!gm.size)err(409,'学校尚未配置年级和班级归属。请联系校方管理员，在账号与权限中的年级设置完成配置后再申请教学账号。','GRADE_CONFIGURATION_REQUIRED');
  let classes=list(b.allowed_classes,10000),gs=list(b.allowed_grades),subs;
  if(role==='grade_lead'){
   const group=groups().find(x=>gs.length===1&&x.grade_name===gs[0]);if(!group)err(400,'年级组长必须选择一个已有明确班级归属的年级。','INVALID_GRADE');
   classes=group.classes;subs=['*'];
  }else{
   if(!classes.length||!classes.every(c=>actual.includes(c)&&gm.has(c)))err(400,'请选择已登记且明确归属年级的班级。','INVALID_CLASS');
   if(role==='homeroom_teacher'&&classes.length!==1)err(400,'班级管理员必须绑定一个班级。','INVALID_SCOPE');
   gs=distinct(classes.map(c=>gm.get(c)));
   if(role==='homeroom_teacher')subs=['*'];else{
     subs=list(b.allowed_subjects,1000);
     if(!subs.length||!subset(subs,realSubjects))err(400,'请选择已登记的教学学科。','INVALID_SCOPE');
   }
  }
  return {user_id:id,org_id:'org_local',display_name:name,role_code:role,role_name:roles[role],allowed_classes:classes,allowed_subjects:subs,allowed_grades:gs};
 }
 function insertCredential(id,u,{salt,hash},status,actor,strict=1){
  checkAlias(u,id);
  try{q('INSERT INTO account_credentials(user_id,username,salt,password_hash,disabled,created_at) VALUES(?,?,?,?,?,?)').run(id,u,salt,hash,status==='enabled'?0:1,Date.now())}
  catch(e){if(String(e.message).includes('UNIQUE'))err(409,'用户名已存在。','USERNAME_EXISTS');throw e}
  q('INSERT INTO account_access(user_id,status,strict_scope,approval_reason,approved_by,approved_at,updated_at) VALUES(?,?,?,?,?,?,?)')
   .run(id,status,strict,'',status==='enabled'?actor?.user_id||id:null,status==='enabled'?Date.now():null,Date.now());
 }
 function safeAccount(row,actor){
  const raw=rawUser(row.user_id),u=publicUser(row.user_id),a=access(row.user_id);
  return u&&raw&&a?{...raw,...u,username:row.username.startsWith('rejected:')?'已归档申请':row.username,disabled:!!row.disabled,status:a.status,approval_reason:a.approval_reason,approved_by:a.approved_by,approved_at:a.approved_at,manageable:manageable(actor,raw),requested_classes:raw.allowed_classes,requested_grades:raw.allowed_grades,requested_subjects:raw.allowed_subjects}:null;
 }
 function audit(actor,target,action,result='success',reason=''){
  const targetRole=target?.role_code||null;
  q('INSERT INTO auth_audit(created_at,actor_id,actor_name,target_id,target_name,target_role,action,result,reason,classes,grades,subjects) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
  .run(Date.now(),actor?.user_id||null,actor?.display_name||'未登录',target?.user_id||null,target?.display_name||'',targetRole,action,result,text(reason,500),JSON.stringify(list(target?.allowed_classes,10000)),JSON.stringify(list(target?.allowed_grades)),JSON.stringify(list(target?.allowed_subjects,1000)));
 }
 function attempts(id){const now=Date.now(),row=q('SELECT failures,expires_at FROM login_attempts WHERE identity=?').get(id);return row&&row.expires_at>now?row.failures:0;}
 function fail(id){const n=attempts(id)+1;q('INSERT INTO login_attempts(identity,failures,expires_at) VALUES(?,?,?) ON CONFLICT(identity) DO UPDATE SET failures=excluded.failures,expires_at=excluded.expires_at').run(id,n,Date.now()+WINDOW);}
 // Fixed-window, independent budgets: contain malformed-form/duplicate bursts
 // without exhausting the stricter budget reserved for creating applications
 // and their relatively expensive password hashes. Never reset quotas on success.
 function consumeRegisterQuota(res,id,limit){
  const now=Date.now(),row=q('SELECT failures,expires_at FROM login_attempts WHERE identity=?').get(id),active=row&&row.expires_at>now;
  if(active&&row.failures>=limit){res.setHeader('Retry-After',String(Math.max(1,Math.ceil((row.expires_at-now)/1000))));err(429,'申请过于频繁，请稍后再试。','RATE_LIMIT');}
  q('INSERT INTO login_attempts(identity,failures,expires_at) VALUES(?,?,?) ON CONFLICT(identity) DO UPDATE SET failures=excluded.failures,expires_at=excluded.expires_at').run(id,active?row.failures+1:1,active?row.expires_at:now+WINDOW);
 }
 function validateLegacyEnable(account){
  const classes=account.allowed_classes,subjects=account.allowed_subjects,wide=['grade_lead','homeroom_teacher'].includes(account.role_code);
  if(!Array.isArray(classes)||!classes.length||classes.some(c=>c==='*'||c==='ALL')||!subset(classes,actualClassNames())||
     !Array.isArray(subjects)||!subjects.length||!(wide&&subjects.length===1&&subjects[0]==='*')&&!subset(subjects,actualSubjects()))
   err(400,'旧账号的班级或学科授权已失效，请重新核对授权后再启用。','INVALID_SCOPE');
 }
 function options(actor=null){const classes=!actor||actor.role_code==='school_admin'?actualClassNames():actor.allowed_classes;const subjects=!actor||actor.allowed_subjects.includes('*')?actualSubjects():actor.allowed_subjects;const grouped=groupMap();return {grades:groups(classes),classes,subjects,unassignedClasses:classes.filter(c=>!grouped.has(c))}}
 function gradeName(v){const n=text(v,80);if(!n||n==='ALL'||n==='*'||n.includes('|'))err(400,'请填写有效年级名称。','INVALID_GRADE');return n}
 function classNames(v){const cs=list(v,10000);if(!cs.length||cs.some(c=>c==='*'||c==='ALL'||c.includes('|')||c.length>=100))err(400,'请填写有效班级名称。','INVALID_CLASS');return cs}
 async function handleInner(req,res,user,url,b){
  b=b&&typeof b==='object'?b:{};const m=req.method,p=url.pathname;
  if(!p.startsWith('/api/auth/'))return null;
  if(personal){
   if(p==='/api/auth/offline'&&m==='POST'){
    let id=q("SELECT user_id FROM account_credentials WHERE username='local-workspace'").get()?.user_id;
    if(!id){
     if(count())err(409,'离线数据目录不匹配。','OFFLINE_MISMATCH');
     id=crypto.randomUUID();
     const account=makeUser({displayName:'离线工作区'},id,true);
     const secret=await material(crypto.randomBytes(40).toString('hex'));
     transaction(()=>{
      insertCredential(id,'local-workspace',secret,'enabled',account);
      business.initOrganization({name:'个人离线工作区',classNames:['我的班级']});
      business.upsertUser(account);
      q('INSERT INTO auth_grade_classes(class_name,grade_name) VALUES(?,?)').run('我的班级','本地年级');
     });
    }
    createSession(id,res,req);
    return {ok:true,offline:true};
   }
   if(p==='/api/auth/status'&&m==='GET')return {needsSetup:false,offline:true,authenticated:!!user,user:user?{...user,offline:true}:null};
   if(!['/api/auth/preferences','/api/auth/logout','/api/auth/grades','/api/auth/registration-options'].includes(p))err(403,'离线工作区不管理学校账号。','OFFLINE_ONLY');
  }
  if(['/api/auth/contact','/api/auth/code','/api/auth/reset'].includes(p))return contactFlow(req,res,user,p.split('/').pop(),b);
  if(m==='GET'&&p==='/api/auth/status')return {needsSetup:count()===0,authenticated:!!user,user:user||null};
  if(m==='GET'&&p==='/api/auth/registration-options')return count()===0?{grades:[],classes:[],subjects:[],unassignedClasses:[]}:options(user);
  if(m==='POST'&&p==='/api/auth/setup'){
   if(count()!==0)err(409,'系统已完成初始化，请直接登录。','ALREADY_SETUP');
   if(b.role_code&&b.role_code!=='school_admin')err(400,'初始校方账号仅用于本机授权维护。','INVALID_ROLE');
   const u=username(b.username),pw=password(b.password,b.confirmPassword,u),name=text(b.organization,100),classes=classNames(b.classNames||b.class_names);
   if(!name)err(400,'请填写学校名称。','INVALID_ORGANIZATION');
   const grade=b.gradeName||b.grade_name?gradeName(b.gradeName||b.grade_name):null,id=crypto.randomUUID(),account=makeUser(b,id,true);
   const hashed=await material(pw);
   transaction(()=>{if(count()!==0)err(409,'系统已完成初始化，请直接登录。','ALREADY_SETUP');insertCredential(id,u,hashed,'enabled',account);saveContact(id,b.contact);business.initOrganization({name,classNames:classes});business.upsertUser(account);if(grade)for(const c of classes)q('INSERT INTO auth_grade_classes(class_name,grade_name) VALUES(?,?)').run(c,grade);audit(account,account,'SCHOOL_SETUP')});
   createSession(id,res,req);log('AUTH_SETUP',{user_id:id,status:201});return {ok:true,user:publicUser(id)};
  }
  if(m==='POST'&&p==='/api/auth/register'){
   if(count()===0)err(409,'请由校方先完成本机初始化。','SETUP_REQUIRED');
   if(b.role_code!=='grade_lead')err(400,'仅开放年级组长申请，其他账号请由管理员开通。','INVALID_ROLE');
   normalizeContact(b.contact);
   const source=digest(req.socket.remoteAddress||'local');consumeRegisterQuota(res,'register:requests:'+source,REGISTER_REQUEST_LIMIT);
   const u=username(b.username),pw=password(b.password,b.confirmPassword,u),id=crypto.randomUUID();
   makeUser(b,id); // Validate before hashing and re-check inside the transaction.
   const prior=q('SELECT user_id,salt,password_hash FROM account_credentials WHERE username=?').get(u);
   const taken=()=>err(409,'用户名已存在。若申请被驳回，请用原密码重新提交。','USERNAME_EXISTS');
   if(prior&&access(prior.user_id)?.status!=='rejected')taken();
   consumeRegisterQuota(res,'register:hashes:'+source,REGISTER_HASH_LIMIT);
   if(prior&&!crypto.timingSafeEqual(await deriveAsync(pw,Buffer.from(prior.salt)),Buffer.from(prior.password_hash)))taken();
   const hashed=await material(pw);
   transaction(()=>{
    // Keep the rejected identity and its audit history separate from the new request.
    if(prior){
     if(access(prior.user_id)?.status!=='rejected')taken();
     const archived=q('UPDATE account_credentials SET username=?,disabled=1 WHERE user_id=? AND username=? AND password_hash=?')
       .run('rejected:'+prior.user_id,prior.user_id,u,prior.password_hash);
     if(!archived.changes)taken();
     revoke(prior.user_id);q('DELETE FROM account_contacts WHERE user_id=?').run(prior.user_id);
    }
    const submitted=makeUser(b,id);
    insertCredential(id,u,hashed,'pending',null);saveContact(id,b.contact);business.upsertUser(submitted);audit(submitted,submitted,'ACCOUNT_REQUEST')
   });
   log('AUTH_REGISTER',{user_id:id,status:201});return {ok:true,status:'pending',user_id:id};
  }
  if(m==='POST'&&p==='/api/auth/login'){
   const alias=text(b.username,255).normalize('NFKC').toLowerCase().replace(/^\+86(?=1[3-9]\d{9}$)/,'');
   const raw=q('SELECT c.username FROM account_credentials c JOIN account_contacts a ON c.user_id=a.user_id WHERE a.address=?').get(alias)?.username||alias,input=verifyInput(b.password);
   const identity=digest('user:'+raw),source='ip:'+digest(req.socket.remoteAddress||'local');
   if(attempts(identity)>=MAX_FAILURES)err(429,'尝试次数过多，请 10 分钟后重试。','RATE_LIMIT');
   const sourceLimited=attempts(source)>=MAX_FAILURES*4;
   const row=q('SELECT * FROM account_credentials WHERE username=?').get(raw);
   q('DELETE FROM login_attempts WHERE expires_at<=?').run(Date.now());
   const candidate=await deriveAsync(input.value,row?Buffer.from(row.salt):dummySalt),expected=row?Buffer.from(row.password_hash):fakeHash;
   if(!row||!input.valid||!crypto.timingSafeEqual(candidate,expected)||!publicUser(row.user_id)){if(sourceLimited){if(row)fail(identity);err(429,'尝试次数过多，请 10 分钟后重试。','RATE_LIMIT')}fail(identity);fail(source);log('AUTH_FAILED',{status:401});err(401,'用户名或密码不正确。','BAD_CREDENTIALS')}
   const a=access(row.user_id);
   if(!a||row.disabled||a.status!=='enabled'){
    const code=a?.status==='pending'?'ACCOUNT_PENDING':a?.status==='rejected'?'ACCOUNT_REJECTED':'ACCOUNT_DISABLED';
    const msg=!a?'账号授权记录不完整，请联系维护人员恢复一致备份。':a?.status==='pending'?'账号正在等待上级审核，审核通过前无法登录。':a?.status==='rejected'?'账号申请未通过，请核对信息后用原用户名和密码重新提交申请。':'账号已停用，请联系上级管理员。';
    log('AUTH_BLOCKED',{user_id:row.user_id,status:403,code});err(403,msg,code);
   }
   // A valid login to one account must not reset failures against other accounts from this source.
   q('DELETE FROM login_attempts WHERE identity=?').run(identity);
   createSession(row.user_id,res,req);log('AUTH_LOGIN',{user_id:row.user_id,status:200});return {ok:true,user:publicUser(row.user_id)};
  }
  if(!user)err(401,'请登录后继续。','AUTH_REQUIRED');
  if(p==='/api/auth/preferences'&&m==='GET')return preferences.get(user);
  if(p==='/api/auth/preferences'&&m==='PUT')return preferences.put(user,b);
  if(m==='POST'&&p==='/api/auth/logout'){const t=token(req);if(t)q('DELETE FROM auth_sessions WHERE token_hash=?').run(digest(t));res.setHeader('Set-Cookie',cookie('',0));log('AUTH_LOGOUT',{user_id:user.user_id,status:200});return {ok:true}}
  if(m==='POST'&&p==='/api/auth/password'){
   const key=digest('password:'+user.user_id);if(attempts(key)>=MAX_FAILURES)err(429,'尝试次数过多，请 10 分钟后重试。','RATE_LIMIT');
   const row=q('SELECT * FROM account_credentials WHERE user_id=?').get(user.user_id);
   const input=verifyInput(b.currentPassword),candidate=await deriveAsync(input.value,row?Buffer.from(row.salt):dummySalt),expected=row?Buffer.from(row.password_hash):fakeHash;
   if(!row||!input.valid||!crypto.timingSafeEqual(candidate,expected)){fail(key);err(400,'当前密码不正确。','BAD_CREDENTIALS')}
   q('DELETE FROM login_attempts WHERE identity=?').run(key);const hashed=await material(password(b.newPassword,b.confirmPassword,row.username));
   transaction(()=>{if(!session(req))err(401,'请重新登录。','AUTH_REQUIRED');q('UPDATE account_credentials SET salt=?,password_hash=? WHERE user_id=?').run(hashed.salt,hashed.hash,user.user_id);revoke(user.user_id);audit(user,user,'PASSWORD_CHANGE')});
   createSession(user.user_id,res,req);log('AUTH_PASSWORD_CHANGED',{user_id:user.user_id,status:200});return {ok:true};
  }
  if(p==='/api/auth/grades'&&m==='GET')return options(user);
  if(p==='/api/auth/grades'&&m==='PUT'){
   requireRoot(user);const grade=gradeName(b.grade_name||b.gradeName),classes=Array.isArray(b.classes)?list(b.classes,10000):null;
   if(!classes||!subset(classes,actualClassNames()))err(400,'年级只能包含已登记的班级。','INVALID_CLASS');
   const current=groupMap();if(classes.some(c=>current.has(c)&&current.get(c)!==grade))err(409,'班级已归属其他年级，请先由校方解除原归属。','CLASS_ALREADY_GROUPED');
   const selected=new Set(classes),changed=new Set([...current].filter(([c,g])=>g===grade&&!selected.has(c)).map(([c])=>c));
   for(const c of selected)if(current.get(c)!==grade)changed.add(c);
   transaction(()=>{requireRoot(session(req));q('DELETE FROM auth_grade_classes WHERE grade_name=?').run(grade);for(const c of classes)q('INSERT INTO auth_grade_classes(class_name,grade_name) VALUES(?,?)').run(c,grade);for(const u of business.getUsers())if(u.role_code!=='school_admin'&&changed.size&&((u.allowed_classes||[]).some(c=>changed.has(c))||(u.role_code==='grade_lead'&&u.allowed_grades?.includes(grade)))){revoke(u.user_id);q('UPDATE account_access SET updated_at=MAX(updated_at+1,?) WHERE user_id=?').run(Date.now(),u.user_id)}audit(user,{user_id:null,display_name:grade,role_code:null,allowed_classes:classes,allowed_grades:[grade],allowed_subjects:[]},'GRADE_SCOPE_UPDATE')});
   return {ok:true,...options(user)};
  }
  if(p==='/api/auth/users'&&m==='GET'){
    const users=q('SELECT user_id,username,disabled FROM account_credentials ORDER BY created_at').all()
     .filter(row=>user.role_code==='school_admin'||row.user_id===user.user_id||manageable(user,rawUser(row.user_id)))
     .map(row=>safeAccount(row,user)).filter(Boolean);
    return {users};
  }
  if(p==='/api/auth/users'&&m==='POST'){
   const u=username(b.username),pw=password(b.password,b.confirmPassword,u),id=crypto.randomUUID(),account=makeUser(b,id);
   requireManage(user,account);if(q('SELECT 1 FROM account_credentials WHERE username=?').get(u))err(409,'用户名已存在。','USERNAME_EXISTS');const hashed=await material(pw);
   transaction(()=>{requireManage(session(req),account);insertCredential(id,u,hashed,'enabled',user);saveContact(id,b.contact);business.upsertUser(account);audit(user,account,'ACCOUNT_CREATE')});
   log('AUTH_ACCOUNT_CREATE',{user_id:user.user_id,status:201});
   return {ok:true,user:safeAccount(q('SELECT user_id,username,disabled FROM account_credentials WHERE user_id=?').get(id),user)};
  }
  const match=p.match(/^\/api\/auth\/users\/([0-9a-f-]{36})$/);
  if(match&&(m==='PUT'||m==='DELETE')){
   const id=match[1],row=q('SELECT * FROM account_credentials WHERE user_id=?').get(id),old=rawUser(id),a=access(id);
   if(!row||!old||!a){if(user.role_code==='school_admin')err(404,'找不到此账号。','NOT_FOUND');err(403,'只能管理授权范围内的下级账号。','FORBIDDEN')}requireManage(user,old);

   if(b.role_code&&b.role_code!==old.role_code)err(403,'不得通过修改账号提升或变更身份。','ROLE_IMMUTABLE');
   if(a.status==='rejected')err(400,'已驳回的申请不可修改，请申请人用原用户名和密码重新提交。','INVALID_STATUS_TRANSITION');
   const requestedStatus=m==='DELETE'?'disabled':b.status||(typeof b.disabled==='boolean'?(b.disabled?'disabled':'enabled'):a.status);
   if(!['enabled','pending','rejected','disabled'].includes(requestedStatus)||requestedStatus==='pending'&&a.status!=='pending')err(400,'账号状态变更无效。','INVALID_STATUS');
   const stateChange=requestedStatus!==a.status;
   if(stateChange&&requestedStatus==='rejected'&&(a.status!=='pending'||!text(b.approval_reason,500)))err(400,'驳回待审申请时必须填写理由。','REASON_REQUIRED');
   const scopeChange=['allowed_classes','allowed_subjects','allowed_grades'].some(k=>Object.hasOwn(b,k));
   let account=old,strict=a.strict_scope,hashed=null,newUsername=null;
   if(scopeChange||a.strict_scope&&requestedStatus==='enabled'&&stateChange){
    // An approver explicitly validates the requested scope again; account roles are immutable.
    account=makeUser({...old,...b,role_code:old.role_code==='teacher'?'subject_teacher':old.role_code,displayName:b.displayName||old.display_name},id);if(old.role_code==='teacher')account={...account,role_code:'teacher',role_name:roles.teacher};strict=1;
    requireManage(user,account);
   }else if(requestedStatus==='enabled'&&stateChange){
    // Revalidate inactive pre-5.1 accounts too, including after recovery of an
    // old backup that no longer contains their previously granted classes.
    validateLegacyEnable(old);
    if(b.displayName!==undefined){const n=text(b.displayName,80);if(!n)err(400,'请填写姓名。','INVALID_NAME');account={...old,display_name:n}}
   }else if(b.displayName!==undefined){const n=text(b.displayName,80);if(!n)err(400,'请填写姓名。','INVALID_NAME');account={...old,display_name:n}}
   if(Object.hasOwn(b,'password'))hashed=await material(password(b.password,b.confirmPassword,b.username?username(b.username):row.username));
   if(Object.hasOwn(b,'username')){newUsername=username(b.username);checkAlias(newUsername,id);if(q('SELECT 1 FROM account_credentials WHERE username=? AND user_id<>?').get(newUsername,id))err(409,'用户名已存在。','USERNAME_EXISTS')}
   transaction(()=>{
    const actor=session(req);requireManage(actor,old);requireManage(actor,account);
    if(account!==old)business.upsertUser(account);
    if(hashed)q('UPDATE account_credentials SET salt=?,password_hash=? WHERE user_id=?').run(hashed.salt,hashed.hash,id);
    if(newUsername)q('UPDATE account_credentials SET username=? WHERE user_id=?').run(newUsername,id);
    const reason=stateChange?text(b.approval_reason,500):a.approval_reason;
    q('UPDATE account_credentials SET disabled=? WHERE user_id=?').run(requestedStatus==='enabled'?0:1,id);
    q('UPDATE account_access SET status=?,strict_scope=?,approval_reason=?,approved_by=?,approved_at=?,updated_at=MAX(updated_at+1,?) WHERE user_id=?')
     .run(requestedStatus,strict,reason,stateChange||scopeChange?actor.user_id:a.approved_by,stateChange||scopeChange?Date.now():a.approved_at,Date.now(),id);
    revoke(id);
    const action=stateChange?(a.status==='pending'&&requestedStatus==='enabled'?'ACCOUNT_APPROVE':requestedStatus==='rejected'?'ACCOUNT_REJECT':requestedStatus==='disabled'?'ACCOUNT_DISABLE':'ACCOUNT_ENABLE'):scopeChange?'ACCOUNT_SCOPE_UPDATE':hashed?'ACCOUNT_PASSWORD_RESET':'ACCOUNT_UPDATE';
    audit(actor,account,action,'success',reason);
   });
   log('AUTH_ACCOUNT_UPDATE',{user_id:user.user_id,status:200});return {ok:true,user:safeAccount(q('SELECT user_id,username,disabled FROM account_credentials WHERE user_id=?').get(id),user)};
  }
  if(p==='/api/auth/audit'&&m==='GET'){
   let rows;
   if(user.role_code==='school_admin')rows=q('SELECT * FROM auth_audit ORDER BY id DESC LIMIT 1000').all();
   else{
    // Scope before LIMIT: unrelated school-wide activity must not crowd out a user's own or authorized audit history.
    rows=q('SELECT * FROM auth_audit WHERE actor_id=? OR target_id=? ORDER BY id DESC LIMIT 1000').all(user.user_id,user.user_id);
    const lower=user.role_code==='grade_lead'?['homeroom_teacher','subject_teacher','teacher']:user.role_code==='homeroom_teacher'?['subject_teacher','teacher']:[];
    if(lower.length&&user.allowed_classes.length){
     const scoped=q("SELECT * FROM auth_audit WHERE target_id IS NOT NULL AND target_role IN (SELECT value FROM json_each(?)) AND json_array_length(classes)>0 AND NOT EXISTS(SELECT 1 FROM json_each(classes) AS item WHERE item.value IN ('*','ALL') OR item.value NOT IN (SELECT value FROM json_each(?))) AND (?=1 OR (json_array_length(subjects)>0 AND NOT EXISTS(SELECT 1 FROM json_each(subjects) AS item WHERE item.value NOT IN (SELECT value FROM json_each(?))))) ORDER BY id DESC LIMIT 1000").all(JSON.stringify(lower),JSON.stringify(user.allowed_classes),user.allowed_subjects.includes('*')?1:0,JSON.stringify(user.allowed_subjects));
     rows=[...new Map([...rows,...scoped].map(r=>[r.id,r])).values()].sort((a,b)=>b.id-a.id).slice(0,1000);
    }
   }
   const records=rows.map(r=>({...r,classes:JSON.parse(r.classes),grades:JSON.parse(r.grades),subjects:JSON.parse(r.subjects)})).filter(r=>user.role_code==='school_admin'||r.actor_id===user.user_id||r.target_id===user.user_id||manageable(user,{user_id:r.target_id,role_code:r.target_role,allowed_classes:r.classes,allowed_subjects:r.subjects}));
   return {records};
  }
  err(404,'找不到此账号接口。','NOT_FOUND');
 }
 function handle(req,res,user,url,b){
   if(req.method==='GET'||req.method==='HEAD')return handleInner(req,res,user,url,b);
   const work=mutationQueue.then(async()=>{
    const actor=session(req);try{return await handleInner(req,res,actor,url,b)}
    catch(e){if(actor&&(/^\/api\/auth\/(?:users|grades)(?:\/|$)/.test(url.pathname))){try{audit(actor,actor,'ACCOUNT_OPERATION_DENIED','denied',e.code||'ERROR')}catch{}}throw e}
   });
   mutationQueue=work.catch(()=>{});return work;
 }
 return {handle,session};
}
module.exports={createAuth};
