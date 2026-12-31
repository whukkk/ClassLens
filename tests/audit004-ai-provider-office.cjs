'use strict';
// Regression for Antigravity R1-10, R1-11, R1-13. Pure loopback fixtures, no real model credentials or data.
const assert=require('node:assert/strict'),http=require('node:http'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {createAI}=require('../server/ai.cjs');
const {zip,reportDocx}=require('../server/report-ooxml.cjs');
const {extractOffice,extractWorkbook}=require('../server/ai-office.cjs');
async function listen(handler){
 const server=http.createServer(handler);
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
 return {server,port:server.address().port};
}
async function close(s){s.closeAllConnections();await new Promise(r=>s.close(r))}
async function requestBody(req){const chunks=[];for await(const c of req)chunks.push(c);return JSON.parse(Buffer.concat(chunks).toString()||'{}')}
async function main(){
 const seenA=[],seenB=[];let modeA='failure';
 let slowStarted;const slowReady=new Promise(resolve=>{slowStarted=resolve});
 const a=await listen(async(req,res)=>{
  if(req.url==='/v1/models'){res.writeHead(200,{'content-type':'application/json'});res.end('{"data":[{"id":"test"}]}');return}
  seenA.push({host:req.headers.host,body:await requestBody(req)});
  if(modeA==='failure'){res.writeHead(500);res.end();return}
  if(modeA==='partial'){res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');return}
  if(modeA==='slow'){res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: {"choices":[{"delta":{"content":"slow"}}]}\n\n');slowStarted();const timer=setTimeout(()=>{if(!res.destroyed)res.end('data: [DONE]\n\n')},1500);res.once('close',()=>clearTimeout(timer));return}
  if(modeA==='cr-only'){res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: {"choices":[{"delta":{"content":"CR result"}}]}\r\rdata: {"choices":[{"finish_reason":"stop"}]}\r');const timer=setTimeout(()=>{if(!res.destroyed)res.end('\n\r\ndata: [DONE]\r\r')},25);res.once('close',()=>clearTimeout(timer));return}
  res.writeHead(200,{'content-type':'application/json'});res.end('{"choices":[{"message":{"content":"A"},"finish_reason":"stop"}]}');
 });
 const b=await listen(async(req,res)=>{
  seenB.push(await requestBody(req));res.writeHead(200,{'content-type':'application/json'});
  res.end('{"choices":[{"message":{"content":"B"},"finish_reason":"stop"}]}');
 });
 const db=new DatabaseSync(':memory:');
 process.env.CLASSLENS_ALLOWED_LOCAL_MODEL_PORTS=a.port+','+b.port;
 const users={admin:{user_id:'admin',role_code:'school_admin',scope_revision:1},teacher:{user_id:'teacher',role_code:'subject_teacher',scope_revision:1},other:{user_id:'other',role_code:'school_admin',scope_revision:1}};
 const live=req=>users[req.headers['x-fixture-actor']||'admin']||null;
 const handler=createAI({db,secretKey:crypto.randomBytes(32),authorizeRequest:live});
 const gateway=await listen(async(req,res)=>{
  await handler(req,res,live(req),req.url,await requestBody(req));
 });
 async function api(route,method='GET',body,owner='admin'){
  const r=await fetch('http://127.0.0.1:'+gateway.port+'/api/ai'+route,{method,headers:{'content-type':'application/json','x-fixture-actor':owner},body:body===undefined?undefined:JSON.stringify(body)});
  if((r.headers.get('content-type')||'').includes('text/event-stream')){
   const events=(await r.text()).trim().split('\n\n').filter(Boolean).map(x=>JSON.parse(x.split('\n')[1].slice(6)));
   return {status:r.status,data:events.at(-1),events};
  }
  return {status:r.status,data:await r.json()};
 }
 try{
  const make=(baseUrl,allowLocal=true,owner='admin')=>api('/profiles','POST',{name:'Test',baseUrl,allowLocal,models:['test']},owner);
  const localhost='http://localhost:'+a.port+'/v1',numeric='http://127.0.0.1:'+b.port+'/v1';
  assert.equal((await make(localhost,false)).data.code,'LOCAL_DISABLED');
  assert.equal((await make(localhost,true,'teacher')).data.code,'LOCAL_FORBIDDEN');
  assert.equal((await make('http://localhost:'+gateway.port+'/v1')).data.code,'LOCAL_FORBIDDEN');
  const pa=await make(localhost),pb=await make(numeric);
  assert.equal(pa.status,201);assert.equal(pb.status,201);
  assert.deepEqual((await api('/profiles/'+pa.data.profile.id+'/models')).data.models,['test']);
  const [aId,bId]=[pa.data.profile.id,pb.data.profile.id],newChat=async()=> (await api('/chats','POST',{})).data.chat.id;
  const ask=(chat,profileId,text)=>api('/chats/'+chat+'/stream','POST',{profileId,text,model:'test'});
  const view=async chat=>(await api('/chats/'+chat)).data;
  const chat=await newChat();
  assert.equal((await ask(chat,aId,'FIRST-FAILED-PROMPT')).data.code,'UPSTREAM_ERROR');
  assert.equal(seenA[0].host,'localhost:'+a.port);
  assert.equal((await view(chat)).chat.providerLocked,false);
  assert.equal((await ask(chat,bId,'fresh prompt')).data.status,'complete');
  assert.deepEqual(seenB[0].messages,[{role:'user',content:'fresh prompt'}]);
  assert.equal((await view(chat)).chat.providerLocked,true);
  assert.equal((await ask(chat,bId,'next question')).data.status,'complete');
  assert.deepEqual(seenB[1].messages,[{role:'user',content:'fresh prompt'},{role:'assistant',content:'B'},{role:'user',content:'next question'}]);
  assert.equal((await ask(chat,aId,'switch after success')).data.code,'CHAT_PROVIDER_CHANGED');
  assert((await view(chat)).messages.some(m=>m.content==='FIRST-FAILED-PROMPT'));
  const retryChat=await newChat();
  assert.equal((await ask(retryChat,aId,'explicit retry')).data.code,'UPSTREAM_ERROR');
  assert.equal((await api('/chats/'+retryChat+'/stream','POST',{profileId:bId,model:'test',retry:true})).data.status,'complete');
  assert.deepEqual(seenB[2].messages,[{role:'user',content:'explicit retry'}]);
  const partial=await newChat();modeA='partial';
  assert.equal((await ask(partial,aId,'partial old service')).data.code,'UPSTREAM_INTERRUPTED');
  assert.equal((await view(partial)).chat.providerLocked,true);
  assert.equal((await ask(partial,bId,'switch after partial')).data.code,'CHAT_PROVIDER_CHANGED');
  console.log('PASS localhost pinned loopback + explicit admin/port/disabled gates; failed-only provider retry/switch; history not leaked; complete/partial provider boundary kept');
  const concurrent=await newChat(),contender=await newChat();modeA='slow';
  const pending=ask(concurrent,aId,'slow concurrent request');await slowReady;
  assert.equal((await ask(contender,bId,'same owner concurrent')).data.code,'BUSY');
  const otherProfile=(await make(numeric,true,'other')).data.profile.id;
  const otherChat=(await api('/chats','POST',{},'other')).data.chat.id;
  assert.equal((await api('/chats/'+otherChat+'/stream','POST',{profileId:otherProfile,text:'other owner',model:'test'},'other')).data.status,'complete');
  users.admin={...users.admin,scope_revision:2};
  assert.equal((await pending).data.code,'AUTH_SCOPE_CHANGED');
  assert.equal((await api('/chats/'+concurrent)).status,403);
  const clean=await newChat();assert.equal((await ask(clean,bId,'new scope')).data.status,'complete');
  console.log('PASS same-owner simultaneous generation rejected, second owner can generate, midstream permission revision interrupts and releases the owner lock');
  const crChat=await newChat();modeA='cr-only';
  const cr=await ask(crChat,aId,'valid CR-separated SSE');
  assert.equal(cr.data.status,'complete');assert.equal(cr.data.message.content,'CR result');
  const crConnection=await api('/profiles/'+aId+'/test','POST',{model:'test'});assert.equal(crConnection.status,200);
  console.log('PASS valid bare-CR and split-CRLF SSE framing in connection test and chat generation');
  const types='<?xml version="1.0"?><Types><Override ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
  const doc=xml=>zip({'[Content_Types].xml':types,'word/document.xml':xml});
  const nested=doc('<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>A&amp;B</w:t></w:r><w:r><!-- <w:t>fake</w:t> --><w:pict><w:txbxContent><w:p><w:r><w:t>BOX</w:t></w:r></w:p><w:p><w:r><w:t>BOX2</w:t></w:r></w:p></w:txbxContent></w:pict></w:r><w:r><w:t>OUTER END</w:t><w:tab/><w:t>tabbed</w:t><w:br/><w:t>line</w:t></w:r></w:p><w:p><w:r><w:t><![CDATA[😀]]></w:t></w:r></w:p></w:body></w:document>');
  const extracted=await api('/attachments/prepare','POST',{name:'nested.docx',data:nested.toString('base64')});
  assert.equal(extracted.status,200);
  assert.equal(extracted.data.text,'A&B\nBOX\nBOX2\nOUTER END\ttabbed\nline\n😀');
  const clipped=extractOffice(nested,'docx',extracted.data.text.length-1);assert.equal(clipped.truncated,true);assert(!/[\uD800-\uDBFF]$/.test(clipped.text));
  assert.throws(()=>extractOffice(doc('<w:document><w:p><w:t>invalid</w:p></w:t></w:document>'),'docx'),/标签不匹配/);
  const normal=extractOffice(reportDocx({title:'Report',subtitle:'A',sections:[{heading:'Section',paragraphs:['First\nSecond'],table:{headers:['Name'],rows:[['Student']]}}]}),'docx');
  assert.match(normal.text,/Report\nA\nSection\nFirst\nSecond\nName\nStudent/);
  console.log('PASS nested DOCX paragraphs/text box complete text, normal report/table, comments ignored, tabs/breaks/entities, invalid XML rejected, safe truncation');
  const workbook=xml=>zip({
   '[Content_Types].xml':'<Types>application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml</Types>',
   'xl/workbook.xml':'<workbook><sheets><sheet name="Scores > 0" r:id="r1"/></sheets></workbook>',
   'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="r1" Type="https://x/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
   'xl/worksheets/sheet1.xml':xml
  });
  const validXlsx=workbook('<worksheet><sheetData><!-- <row r="1"><c r="A1"><v>999</v></c></row> --><?test <row r="1"><c r="A1"><v>999</v></c></row> ?><row r="2"><c r="A2"><v>85</v></c><c r="B2" t="inlineStr"><is><t><![CDATA[<row>literal & text</row>]]></t></is></c></row></sheetData></worksheet>');
  const scores=extractWorkbook(validXlsx);
  assert.deepEqual(scores.sheets,[{name:'Scores > 0',rows:[['85','<row>literal & text</row>']],rowNumbers:[2]}]);
  const xlsxAttachment=extractOffice(validXlsx,'xlsx');
  assert(xlsxAttachment.text.includes('A2：85'));assert(!xlsxAttachment.text.includes('999'));
  assert.throws(()=>extractWorkbook(workbook('<worksheet><sheetData><row r="1"><c r="A1"><v>99</v></c></sheetData></row></worksheet>')),/标签不匹配/);
  console.log('PASS XLSX XML comments/instructions cannot inject phantom grade rows, CDATA as literal text, quoted >, malformed structure rejected');
  const extended=workbook('<worksheet><sheetData><row r="1"><c r="A1"><v>85</v></c><c r="B1" t="inlineStr"><is><r><t>Real</t></r><r><t> text</t></r><rPh><t>private phonetic annotation</t></rPh></is></c></row></sheetData><extLst><ext uri="custom"><foo:row xmlns:foo="urn:custom" r="2"><foo:c r="A2"><foo:v>777</foo:v></foo:c></foo:row></ext></extLst></worksheet>');
  const structured=extractOffice(extended,'xlsx');assert.equal(structured.text,'【工作表：Scores > 0】\nA1：85\tB1：Real text');assert.deepEqual(extractWorkbook(extended).sheets[0].rows,[['85','Real text']]);
  assert.throws(()=>extractWorkbook(workbook('<worksheet><sheetData><row r="1"><c r="A1"><f/><v>99</v></c></row></sheetData></worksheet>')),/公式/);
  console.log('PASS XLSX extension rows and phonetic annotations ignored, true rich text preserved, self-closing formulas rejected for score input');
  const badCRC=Buffer.from(nested),cd=badCRC.readUInt32LE(badCRC.length-22+16);badCRC.writeUInt32LE((badCRC.readUInt32LE(cd+16)^1)>>>0,cd+16);
  assert.throws(()=>extractOffice(badCRC,'docx'),/校验失败/);
  assert.throws(()=>extractOffice(doc('<!DOCTYPE x [<!ENTITY y SYSTEM "file:///synthetic-only">]><w:document><w:p><w:t>&y;</w:t></w:p></w:document>'),'docx'),/实体声明/);
  assert.throws(()=>extractOffice(zip({'[Content_Types].xml':types,'word/document.xml':'<w:document/>','word/vbaProject.bin':'fixture'}),'docx'),/VBA/);
  assert.throws(()=>extractOffice(zip({'[Content_Types].xml':types,'word/document.xml':'<w:document/>','../escape.xml':'fixture'}),'docx'),/不安全/);
  assert.throws(()=>extractOffice(zip({'[Content_Types].xml':types,'word/document.xml':'<w:document><w:p><w:t>'+'x'.repeat(3*1024*1024)+'</w:t></w:p></w:document>'}),'docx'),/体积过大/);
  const tooMany=Object.fromEntries(Array.from({length:257},(_,i)=>['fixture'+i+'.xml','<fixture/>']));
  assert.throws(()=>extractOffice(zip(tooMany),'docx'),/条目过多/);
  const largeAttachment=await api('/attachments/prepare','POST',{name:'oversize.docx',data:Buffer.alloc(1024*1024+1).toString('base64')});assert.equal(largeAttachment.status,400);
  assert((await api('/chats')).status===200);
  console.log('PASS Office attachment limits: corrupted CRC, external entity, macros, unsafe archive path, expanded XML cap, entry count, >1MB payload; service remains available');
 }finally{
  await close(gateway.server);await close(a.server);await close(b.server);db.close();
 }
}
main().catch(e=>{console.error(e);process.exitCode=1});
