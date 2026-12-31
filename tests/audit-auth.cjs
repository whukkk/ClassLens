'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'classlens-audit-auth-')),ready=path.join(dir,'ready.json');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const pass='Z!'+crypto.randomBytes(20).toString('hex');
let child,base,cookie;
async function req(method,route,body,c=cookie){
 const headers={Origin:base};if(c)headers.Cookie=c;if(body!==undefined)headers['Content-Type']='application/json';
 const r=await fetch(base+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
 const set=r.headers.get('set-cookie');return {status:r.status,body:await r.json(),cookie:set?.split(';')[0]};
}
(async()=>{
try{
 child=spawn(process.execPath,[path.join(__dirname,'../server/server.cjs'),'--data-dir',dir,'--port','0','--ready-file',ready],{stdio:['ignore','ignore','pipe'],windowsHide:true});let logs='';child.stderr.on('data',d=>logs+=d);
 for(let i=0;i<200;i++){if(child.exitCode!==null)throw Error('service exited '+logs);if(fs.existsSync(ready)){base=JSON.parse(fs.readFileSync(ready)).url;break}await wait(100)}
 assert(base,'no ready file');
 let r=await req('GET','/api/auth/status',undefined,'');assert.equal(r.body.needsSetup,true);
 r=await req('POST','/api/auth/setup',{username:'audit_admin',password:pass,confirmPassword:pass,gradeName:'验收年级',displayName:'验收管理员',organization:'验收专用虚构学校',classNames:['验收班']},'');assert.equal(r.status,200);cookie=r.cookie;assert(cookie);
 const old=cookie;
 // Start an authenticated request with an intentionally unfinished body.
 const payload=JSON.stringify({title:'revoked-request'}),url=new URL('/api/ai/chats',base);
 let resolveResponse,rejectResponse;const response=new Promise((res,rej)=>{resolveResponse=res;rejectResponse=rej;});
 const slow=http.request(url,{method:'POST',headers:{Origin:base,Cookie:old,'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)}},res=>{let body='';res.on('data',d=>body+=d);res.on('end',()=>resolveResponse({status:res.statusCode,body}));});
 slow.on('error',rejectResponse);slow.flushHeaders();slow.write(payload.slice(0,6));await wait(250);
 r=await req('POST','/api/auth/logout',{},old);assert.equal(r.status,200);
 slow.end(payload.slice(6));const stale=await response;assert.equal(stale.status,401,'revoked in-flight request may not create AI chat');
 r=await req('GET','/api/ai/chats',undefined,old);assert.equal(r.status,401);
 r=await req('POST','/api/auth/login',{username:'audit_admin',password:pass},'');assert.equal(r.status,200);cookie=r.cookie;
 r=await req('GET','/api/ai/chats');assert.equal(r.status,200);assert.equal(r.body.chats.length,0,'no unauthorized chat row');
 r=await req('POST','/api/ai/chats',{title:'authorized'});assert.equal(r.status,201);
 console.log('PASS: fresh setup/login; revoked in-flight AI request rejected; no unauthorized DB row; new session can create chat');
}catch(e){console.error(e);process.exitCode=1}finally{if(child&&child.exitCode===null){child.kill();await new Promise(r=>child.once('exit',r));}/* Keep isolated data for debugging; no real student information. */}
})();
