'use strict';
// Diagnostic protocol fixture, not a real external AI model. No student data or paid credentials.
const assert=require('node:assert/strict'), http=require('node:http'), crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite'), {createAI}=require('../server/ai.cjs');
function delay(ms){return new Promise(r=>setTimeout(r,ms))}
async function listen(handler){const server=http.createServer(handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));return {server,url:'http://127.0.0.1:'+server.address().port};}
function close(s){s.closeAllConnections();return new Promise(r=>s.close(r));}
async function body(req){let a=[];for await(const b of req)a.push(b);return JSON.parse(Buffer.concat(a).toString()||'{}');}
const observed=[];let scenario='normal';
(async()=>{
 const code='CL-'+crypto.randomBytes(6).toString('hex'), outsider='OTHER-'+crypto.randomBytes(6).toString('hex');
 const fixture=await listen(async(req,res)=>{
   if(req.headers.authorization!=='Bearer local-fixture-secret'){res.writeHead(401);res.end();return;}
   if(req.url==='/v1/models'){res.setHeader('content-type','application/json');res.end('{"data":[{"id":"fixture"}]}');return;}
   if(req.url!=='/v1/chat/completions'){res.writeHead(404);res.end();return;}
   const call=await body(req);observed.push(call);
   if(scenario==='balance'){res.writeHead(402);res.end();return;}
   if(scenario==='timeout'){await delay(1100);if(!res.destroyed)res.end();return;}
   const prior=call.messages.find(x=>typeof x.content==='string'&&x.content.includes(code));
   const text=scenario==='empty'?'   ':prior?code:outsider;
   if(!call.stream||scenario==='ordinary'){
     res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:text},finish_reason:'stop'}]}));return;
   }
   res.setHeader('content-type','text/event-stream');res.flushHeaders();
   const chunk=t=>{if(!res.destroyed)res.write('data: '+JSON.stringify({choices:[{delta:{content:t}}]})+'\n\n')};
   chunk(text.slice(0,4));await delay(scenario==='revoke'?1000:20);
   if(!res.destroyed){chunk(text.slice(4));res.end('data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');}
 });
 process.env.CLASSLENS_ALLOWED_LOCAL_MODEL_PORTS=String(fixture.server.address().port);
 const db=new DatabaseSync(':memory:'), users={
  alice:{user_id:'alice',role_code:'school_admin',allowed_classes:['A','B'],allowed_subjects:['*'],allowed_grades:['G'],scope_revision:1},
  bob:{user_id:'bob',role_code:'subject_teacher',allowed_classes:['C'],allowed_subjects:['数学'],allowed_grades:['H'],scope_revision:1}
 };
 const live=req=>users[req.headers['x-fixture-actor']]||null;
 const ai=createAI({db,secretKey:crypto.randomBytes(32),authorizeRequest:live,streamTimeoutMs:750});
 const gateway=await listen(async(req,res)=>{await ai(req,res,live(req),req.url,await body(req))});
 async function call(route,method='GET',payload,who='alice'){
   const res=await fetch(gateway.url+'/api/ai'+route,{method,headers:{'content-type':'application/json','x-fixture-actor':who},body:payload===undefined?undefined:JSON.stringify(payload)});
   if((res.headers.get('content-type')||'').includes('text/event-stream')){
     const events=(await res.text()).trim().split('\n\n').filter(Boolean).map(b=>{const v=b.split('\n');return {event:v[0].slice(7),data:JSON.parse(v[1].slice(6))}});
     return {status:res.status,events,data:events.at(-1)?.data};
   }return {status:res.status,data:await res.json()};
 }
 const delta=r=>r.events.filter(e=>e.event==='delta').map(e=>e.data.text).join('');
 try{
  const made=await call('/profiles','POST',{name:'仅本地协议测试',baseUrl:fixture.url+'/v1',apiKey:'local-fixture-secret',allowLocal:true,models:['fixture']});
  assert.equal(made.status,201);const profile=made.data.profile.id;
  assert(!JSON.stringify(made).includes('local-fixture-secret'));
  const chat=(await call('/chats','POST',{})).data.chat.id;
  const ask=(text)=>call('/chats/'+chat+'/stream','POST',{profileId:profile,text,model:'fixture'});
  let r=await ask('记住这个测试代号 '+code);assert.equal(delta(r),code);assert.equal(r.data.status,'complete');
  r=await ask('测试代号是什么？');assert.equal(delta(r),code);
  assert.deepEqual(observed.at(-1).messages.map(x=>x.role),['user','assistant','user']);assert(observed.at(-1).messages[0].content.includes(code));
  r=await call('/chats/'+chat+'/stream','POST',{profileId:profile,retry:true,model:'fixture'});assert.equal(delta(r),code);
  assert.deepEqual(observed.at(-1).messages.map(x=>x.role),['user','assistant','user']);
  const history=(await call('/chats/'+chat)).data.messages;assert.equal(history.length,4);assert.equal(history.filter(x=>x.role==='user').length,2);
  assert.equal(db.prepare("select count(*) count from ai_messages where status='superseded'").get().count,1);
  const other=(await call('/chats','POST',{})).data.chat.id;
  r=await call('/chats/'+other+'/stream','POST',{profileId:profile,text:'新的会话有旧代号吗？'});assert.equal(delta(r),outsider);
  assert.equal(observed.at(-1).messages.length,1);assert(!JSON.stringify(observed.at(-1)).includes(code));
  assert.equal((await call('/chats/'+chat,'GET',undefined,'bob')).status,404);
  assert.equal((await call('/profiles/'+profile+'/models','GET',undefined,'bob')).status,404);
  console.log('PASS: changed random code, multi-turn real HTTP payload, retry without duplicate question, new-chat and cross-owner isolation');
  scenario='ordinary';r=await ask('服务返回普通 JSON');assert.equal(r.data.status,'complete');assert.equal(r.events.find(e=>e.event==='mode').data.mode,'json');assert.equal(r.events.filter(e=>e.event==='delta').length,1);
  await call('/profiles/'+profile,'PUT',{responseMode:'json'});
  r=await ask('明确普通模式');assert.equal(r.data.status,'complete');assert.equal(observed.at(-1).stream,false);
  const connection=await call('/profiles/'+profile+'/test','POST',{model:'fixture'});assert.equal(connection.data.mode,'json');
  scenario='empty';r=await ask('空回答');assert.equal(r.data.code,'EMPTY_RESPONSE');
  scenario='balance';r=await ask('余额不足');assert.equal(r.data.code,'UPSTREAM_BALANCE');
  await call('/profiles/'+profile,'PUT',{apiKey:'wrong'});
  r=await ask('错误密钥');assert.equal(r.data.code,'UPSTREAM_AUTH');
  await call('/profiles/'+profile,'PUT',{apiKey:'local-fixture-secret',responseMode:'stream'});
  scenario='timeout';r=await ask('超时');assert.equal(r.data.code,'UPSTREAM_TIMEOUT');
  console.log('PASS: auto ordinary JSON, explicit non-stream request, actual connection check, empty response, 402 balance, 401 key, injected deadline timeout');
  scenario='revoke';const pending=ask('授权即将变化');await delay(100);
  users.alice={...users.alice,allowed_classes:['B'],scope_revision:2};
  r=await pending;assert.equal(r.data.code,'AUTH_SCOPE_CHANGED');assert.equal(r.data.clear,true);
  const redacted=(await call('/chats')).data.chats;assert(redacted.every(c=>c.locked===true&&c.title==='权限已变化的会话'));
  assert.equal((await call('/chats/'+chat)).status,403);
  assert.equal((await ask('越权旧会话')).status,403);
  users.alice={...users.alice,allowed_classes:['A','B'],scope_revision:3};
  assert.equal((await call('/chats/'+chat)).status,403);
  users.alice=null;assert.equal((await call('/chats')).status,401);
  console.log('PASS: live permission revision interrupts generation, prior titles/messages denied even after scope restored, disabled session rejected');
  console.log('LIVE EXTERNAL MODEL: NOT VERIFIED (no authorized real service credentials).');
 }finally{await close(gateway.server);await close(fixture.server);db.close();}
})().catch(e=>{console.error(e);process.exitCode=1});