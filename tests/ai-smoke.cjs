'use strict';
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const { DatabaseSync }=require('node:sqlite');
const { createAI }=require('../server/ai.cjs');

async function listen(handler) {
  const server=http.createServer(handler);
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
  return {server,base:'http://127.0.0.1:'+server.address().port};
}
const close=server=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve)});
async function jsonBody(req){const chunks=[];for await(const c of req)chunks.push(c);return JSON.parse(Buffer.concat(chunks).toString()||'{}')}
async function run(){
  const observed=[];let providerFail=false, providerRedirect=false, providerBadStream=false, providerSlow=false, finishReason='stop';
  const fixture=await listen(async(req,res)=>{
    if(req.headers.authorization!=='Bearer protocol-fixture-key'){res.statusCode=401;res.end('{"error":"fixture auth"}');return;}
    if(providerRedirect){res.statusCode=302;res.setHeader('Location','http://127.0.0.1:9/leak');res.end();return;}
    if(providerFail){res.statusCode=500;res.end('{"error":"fixture failure"}');return;}
    if(req.url==='/v1/models'){res.setHeader('content-type','application/json');res.end(JSON.stringify({data:[{id:'fixture-a'},{id:'fixture-b'}]}));return;}
    if(req.url!=='/v1/chat/completions'){res.statusCode=404;res.end();return;}
    const body=await jsonBody(req);
    observed.push(body);
    if(!body.stream){res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:'协议夹具响应'}}]}));return;}
    res.setHeader('content-type',providerBadStream?'application/json':'text/event-stream');
    if(providerBadStream){res.end('{"choices":[{"message":{"content":"not streaming"}}]}');return;}
    res.flushHeaders();
    // Fragments split within actual UTF-8 bytes, emitted with a deliberate delay. This is a local protocol fixture, not an AI response test.
    const a=Buffer.from('data: {"choices":[{"delta":{"content":"第一段"}}]}\r\n\r\n');
    res.write(a.subarray(0,a.length-9));
    setTimeout(()=>{if(!res.destroyed)res.write(a.subarray(a.length-9));},30);
    setTimeout(()=>{if(res.destroyed)return;res.write('data: {"choices":[{"delta":{"content":"第二段"}}]}\n\n');res.write('data: '+JSON.stringify({choices:[{delta:{},finish_reason:finishReason}]})+'\n\n');res.end('data: [DONE]\n\n');},providerSlow?4000:170);
  });
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'classlens-ai-test-'));
  const filename=path.join(temp,'test.sqlite');
  const secretKey=crypto.randomBytes(32);let db=new DatabaseSync(filename),logEvents=[];
  process.env.CLASSLENS_ALLOWED_LOCAL_MODEL_PORTS=String(fixture.server.address().port);let handler=createAI({db,secretKey,log:(event,details)=>logEvents.push({event,details})});
  const gateway=await listen(async(req,res)=>{try{const body=await jsonBody(req);await handler(req,res,{user_id:req.headers['x-fixture-owner']||'alice',role_code:req.headers['x-fixture-owner']==='bob'?'teacher':'school_admin'},req.url,body);}catch(e){res.statusCode=500;res.end(JSON.stringify({error:'test_gateway'}));}});
  async function json(url,method='GET',body,owner='alice'){
    const res=await fetch(gateway.base+url,{method,headers:{'Content-Type':'application/json','X-Fixture-Owner':owner},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:res.status,data:await res.json()};
  }
  async function sse(chat,profile,question,owner='alice'){
    const r=await fetch(gateway.base+'/api/ai/chats/'+chat+'/stream',{method:'POST',headers:{'content-type':'application/json','X-Fixture-Owner':owner},body:JSON.stringify({text:question,profileId:profile,model:'fixture-a'})});
    assert.equal(r.status,200); assert.match(r.headers.get('content-type'),/text\/event-stream/);
    const out=[];let carry='';const decoder=new TextDecoder();
    for await(const b of r.body){carry+=decoder.decode(b,{stream:true});let i;while((i=carry.indexOf('\n\n'))>=0){const msg=carry.slice(0,i);carry=carry.slice(i+2);const lines=msg.split('\n');out.push({event:lines[0].slice(7),data:JSON.parse(lines[1].slice(6)),when:Date.now()});}}
    return out;
  }
  try{
    assert.equal((await json('/api/ai/profiles','POST',{name:'拒绝私网',baseUrl:'https://192.168.1.1/v1',models:['x'],apiKey:'dummy'})).status,400);
    assert.equal((await json('/api/ai/profiles','POST',{name:'禁止本地',baseUrl:fixture.base+'/v1',models:['x'],apiKey:'dummy'})).status,400);
    const make=await json('/api/ai/profiles','POST',{name:'协议夹具',baseUrl:fixture.base+'/v1',models:['fixture-a','fixture-b'],activeModel:'fixture-a',apiKey:'protocol-fixture-key',allowLocal:true,responseMode:'stream'});
    assert.equal((await json('/api/ai/profiles','POST',{name:'denied',baseUrl:fixture.base+'/v1',models:['x'],allowLocal:true},'bob')).status,403);assert.equal((await json('/api/ai/profiles','POST',{name:'denied',baseUrl:gateway.base+'/v1',models:['x'],allowLocal:true})).status,403);assert.equal(make.status,201);const profile=make.data.profile;assert.equal(profile.hasApiKey,true);assert.equal(profile.activeModel,'fixture-a');assert.ok(!JSON.stringify(make.data).includes('protocol-fixture-key'));
    const encrypted=db.prepare('SELECT secret FROM ai_profiles WHERE id=?').get(profile.id).secret;assert.equal(encrypted.split('.').length,3);assert.ok(!encrypted.includes('protocol-fixture-key'));
    assert.equal((await json('/api/ai/profiles','GET',undefined,'bob')).data.profiles.length,0);
    assert.equal((await json('/api/ai/profiles/'+profile.id,'DELETE',undefined,'bob')).status,404);
    assert.deepEqual((await json('/api/ai/profiles/'+profile.id+'/models')).data.models,['fixture-a','fixture-b']);
    assert.equal((await json('/api/ai/profiles/'+profile.id+'/test','POST',{model:'fixture-b'})).data.ok,true);
    const chat=(await json('/api/ai/chats','POST',{})).data.chat;
    const response=await sse(chat.id,profile.id,'人工协议测试第一问');
    const chunks=response.filter(e=>e.event==='delta');assert.deepEqual(chunks.map(x=>x.data.text),['第一段','第二段']);assert.ok(chunks[1].when-chunks[0].when>=60);assert.equal(response.at(-1).event,'done');
    const next=await sse(chat.id,profile.id,'人工协议测试追问');
    assert.equal(next.at(-1).data.status,'complete');assert.deepEqual(observed.at(-1).messages.map(x=>x.role),['user','assistant','user']);assert.equal(observed.at(-1).messages[0].content,'人工协议测试第一问');assert.equal(observed.at(-1).messages[1].content,'第一段第二段');
    assert.equal((await json('/api/ai/chats/'+chat.id,'GET',undefined,'bob')).status,404);
    let history=await json('/api/ai/chats/'+chat.id);assert.equal(history.data.messages.length,4);assert.equal(history.data.messages[3].content,'第一段第二段');
    const alternate=(await json('/api/ai/profiles','POST',{name:'alternate',baseUrl:fixture.base+'/other',models:['fixture-a'],apiKey:'protocol-fixture-key',allowLocal:true})).data.profile;const cross=await json('/api/ai/chats/'+chat.id+'/stream','POST',{text:'cross-service',profileId:alternate.id,model:'fixture-a'});assert.equal(cross.status,409);assert.equal(cross.data.code,'CHAT_PROVIDER_CHANGED');await json('/api/ai/profiles/'+alternate.id,'DELETE');db.prepare('UPDATE ai_profiles SET base_url=? WHERE id=?').run(fixture.base+'/other',profile.id);assert.equal((await json('/api/ai/profiles/'+profile.id+'/test','POST',{})).data.code,'KEY_UNREADABLE');db.prepare('UPDATE ai_profiles SET base_url=? WHERE id=?').run(fixture.base+'/v1',profile.id);finishReason='length';let partial=await sse(chat.id,profile.id,'truncation');assert.equal(partial.at(-1).data.code,'OUTPUT_TRUNCATED');assert.equal(partial.at(-1).data.status,'truncated');finishReason='content_filter';partial=await sse(chat.id,profile.id,'filter');assert.equal(partial.at(-1).data.status,'filtered');finishReason='stop';providerBadStream=true;
    let bad=await sse(chat.id,profile.id,'协议无效');assert.equal(bad.at(-1).event,'error');assert.equal(bad.at(-1).data.code,'UPSTREAM_PROTOCOL');providerBadStream=false;
    providerFail=true;
    bad=await sse(chat.id,profile.id,'上游异常');assert.equal(bad.at(-1).data.code,'UPSTREAM_ERROR');providerFail=false;
    providerRedirect=true;
    bad=await sse(chat.id,profile.id,'上游重定向');assert.equal(bad.at(-1).data.code,'UPSTREAM_REDIRECT');providerRedirect=false;
    providerSlow=true;
    const pending=sse(chat.id,profile.id,'停止生成测试');
    await new Promise(r=>setTimeout(r,150));
    assert.equal((await json('/api/ai/chats/'+chat.id+'/stop','POST',{})).data.stopped,true);
    const stopped=await pending;assert.equal(stopped.at(-1).data.status,'stopped');providerSlow=false;
    // Force downstream backpressure without waiting for OS socket buffers.
    const {EventEmitter}=require('node:events');const fake=new EventEmitter();Object.assign(fake,{destroyed:false,writableEnded:false,writableNeedDrain:true,headersSent:false,setHeader(){},flushHeaders(){this.headersSent=true},write(){return false},end(){this.writableEnded=true}});
    const fakeReq={method:'POST',socket:{localPort:gateway.server.address().port},url:'/api/ai/chats/'+chat.id+'/stream'};
    const blockedStream=handler(fakeReq,fake,{user_id:'alice',role_code:'school_admin'},fakeReq.url,{text:'slow downstream',profileId:profile.id,model:'fixture-a'});
    await new Promise(r=>setTimeout(r,80));assert.equal((await json('/api/ai/chats/'+chat.id+'/stop','POST',{})).data.stopped,true);
    await Promise.race([blockedStream,new Promise((_,reject)=>setTimeout(()=>reject(new Error('backpressure stop hung')),1800))]);assert.equal(fake.writableEnded,true);
    assert.equal((await json('/api/ai/chats/'+chat.id+'/stop','POST',{})).data.stopped,false);
    await json('/api/ai/profiles/'+profile.id,'PUT',{apiKey:'incorrect'});
    bad=await sse(chat.id,profile.id,'凭证错误');assert.equal(bad.at(-1).data.code,'UPSTREAM_AUTH');
    await json('/api/ai/profiles/'+profile.id,'PUT',{apiKey:'protocol-fixture-key'});
    await close(fixture.server);
    bad=await sse(chat.id,profile.id,'网络中断');assert.equal(bad.at(-1).data.code,'UPSTREAM_NETWORK');
    db.close();db=new DatabaseSync(filename);handler=createAI({db,secretKey,log:(event,details)=>logEvents.push({event,details})});
    assert.equal((await json('/api/ai/profiles')).data.profiles[0].hasApiKey,true);
    history=await json('/api/ai/chats/'+chat.id);assert.equal(history.data.messages[3].content,'第一段第二段');assert.ok(history.data.messages.some(m=>m.status==='stopped'));
    assert.ok(!JSON.stringify(logEvents).includes('protocol-fixture-key'));assert.ok(!JSON.stringify(logEvents).includes('人工协议测试第一问'));
    assert.equal((await json('/api/ai/chats/'+chat.id,'DELETE')).status,200);
    assert.equal((await json('/api/ai/chats/'+chat.id)).status,404);
    assert.equal((await json('/api/ai/profiles/'+profile.id,'DELETE')).status,200);
    console.log('PASS: local protocol fixture ONLY — encrypted profile and owner isolation, real SSE framing/deltas, context, stopped stream, invalid auth/response/500/network/redirect handling, restart persistence, cleanup. Live model credential NOT verified.');
  }finally{try{await close(fixture.server)}catch{};await close(gateway.server);db.close();fs.rmSync(temp,{recursive:true,force:true});}
}
run().catch(e=>{console.error(e);process.exitCode=1});

