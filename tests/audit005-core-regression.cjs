'use strict';
// ClassLens v0.0.5 core regression: real local HTTP entrypoints, invented data and
// a protocol fixture only. No network requests outside loopback; no installed data.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const {spawn}=require('node:child_process'),{DatabaseSync}=require('node:sqlite'),{crc32,deflateRawSync}=require('node:zlib');
const {extractWorkbook}=require('../server/ai-office.cjs');
const SERVER=path.join(__dirname,'../server/server.cjs');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'classlens-audit005-core-'));
const data=path.join(tmp,'data'),wait=ms=>new Promise(r=>setTimeout(r,ms));
const children=new Set();
async function stop(child,graceful=true){
 if(!child||child.exitCode!==null||child.signalCode!==null)return;
 const done=new Promise(r=>child.once('exit',r));
 if(graceful)try{child.stdin.write('shutdown\n')}catch{}
 else child.kill();
 await Promise.race([done,wait(5000)]);
 if(child.exitCode===null&&child.signalCode===null){child.kill();await done;}
}
function launch(dir,extraEnv={}){
 const ready=path.join(tmp,'ready-'+crypto.randomUUID()+'.json');
 const child=spawn(process.execPath,[SERVER,'--data-dir',dir,'--port','0','--ready-file',ready],{env:{...process.env,...extraEnv},stdio:['pipe','ignore','pipe'],windowsHide:true});
 children.add(child);child.once('exit',()=>children.delete(child));let stderr='';child.stderr.on('data',b=>stderr+=b.toString());
 const launched={child,ready,get stderr(){return stderr}};
 return launched;
}
async function outcome(run){
 for(let i=0;i<350;i++){
  if(run.child.exitCode!==null||run.child.signalCode!==null)return {started:false,stderr:run.stderr};
  if(fs.existsSync(run.ready)){const v=JSON.parse(fs.readFileSync(run.ready,'utf8'));fs.unlinkSync(run.ready);return {started:true,base:v.url,child:run.child}}
  await wait(100);
 }
 await stop(run.child,false);throw Error('service start timeout: '+run.stderr);
}
async function start(dir,env){const r=await outcome(launch(dir,env));assert(r.started,r.stderr);return r}
function client(base,cookie=''){
 return async (method,url,body)=>{
  const headers={Origin:base};if(cookie)headers.Cookie=cookie;if(body!==undefined)headers['Content-Type']='application/json';
  const res=await fetch(base+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
  const sc=res.headers.get('set-cookie');if(sc)cookie=sc.split(';')[0];const raw=await res.text();let json;try{json=JSON.parse(raw)}catch{}
  return {status:res.status,json,raw,headers:res.headers};
 };
}
function zip(entries){
 const local=[],central=[];let offset=0;
 for(const [name,text] of Object.entries(entries)){
  const n=Buffer.from(name),raw=Buffer.from(text),comp=deflateRawSync(raw),crc=crc32(raw),h=Buffer.alloc(30),c=Buffer.alloc(46);
  h.writeUInt32LE(0x04034b50,0);h.writeUInt16LE(20,4);h.writeUInt16LE(0x800,6);h.writeUInt16LE(8,8);h.writeUInt32LE(crc,14);h.writeUInt32LE(comp.length,18);h.writeUInt32LE(raw.length,22);h.writeUInt16LE(n.length,26);
  local.push(h,n,comp);
  c.writeUInt32LE(0x02014b50,0);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(0x800,8);c.writeUInt16LE(8,10);c.writeUInt32LE(crc,16);c.writeUInt32LE(comp.length,20);c.writeUInt32LE(raw.length,24);c.writeUInt16LE(n.length,28);c.writeUInt32LE(offset,42);
  central.push(c,n);offset+=h.length+n.length+comp.length;
 }
 const cd=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(Object.keys(entries).length,8);end.writeUInt16LE(Object.keys(entries).length,10);end.writeUInt32LE(cd.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...local,cd,end]);
}
function xlsx(target,external=false){
 return zip({
  '[Content_Types].xml':'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
  'xl/workbook.xml':'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Fixture" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="'+target+'"'+(external?' TargetMode="External"':'')+'/></Relationships>',
  'xl/worksheets/sheet1.xml':'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Fixture score</t></is></c><c r="C1"><v>0</v></c></row></sheetData></worksheet>'
 });
}
let mode='blank';
const upstream=http.createServer(async(req,res)=>{
 assert.equal(req.url,'/v1/chat/completions');let body='';for await(const b of req)body+=b;assert(JSON.parse(body).model==='fixture');
 if(mode==='json_blank'){res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:'ok'},finish_reason:''}]}));return}
 res.setHeader('content-type','text/event-stream');const frame=(content,reason)=>'data: '+JSON.stringify({choices:[{delta:{content},finish_reason:reason}]})+'\n\n';
 let frames=frame('first','')+frame(' second',' \t')+frame('',mode==='trunc'?'length':mode==='filter'?'content_filter':mode==='wrong_type'?false:'stop');
 if(mode==='trunc'||mode==='filter'||mode==='eof_after_stop')frames+=frame('','');
 res.end(frames+(mode==='eof_after_stop'?'':'data: [DONE]\n\n'));
});
const pw='Synthetic!QZ94_',registration=i=>({username:'fixture_req_'+i,password:pw,confirmPassword:pw,displayName:'Fictional Applicant '+i,role_code:'grade_lead',allowed_grades:['Fixture Grade']});
(async()=>{
 let srv,admin,anon,legacy;
 try{
  await new Promise(r=>upstream.listen(0,'127.0.0.1',r));const env={CLASSLENS_ALLOWED_LOCAL_MODEL_PORTS:String(upstream.address().port)};
  srv=await start(data,env);admin=client(srv.base);anon=client(srv.base);
  let r=await admin('POST','/api/auth/setup',{username:'fixture_root',password:pw,confirmPassword:pw,displayName:'Synthetic Administrator',organization:'Synthetic School',gradeName:'Fixture Grade',classNames:['Fixture Class']});
  assert.equal(r.status,200,JSON.stringify(r.json));
  let prof=await admin('POST','/api/ai/profiles',{name:'Local protocol fixture',baseUrl:'http://localhost:'+upstream.address().port+'/v1',allowLocal:true,models:['fixture'],activeModel:'fixture',responseMode:'stream'});
  assert.equal(prof.status,201,JSON.stringify(prof.json));let profile=prof.json.profile.id;
  const test=()=>admin('POST','/api/ai/profiles/'+profile+'/test',{model:'fixture'});
  const stream=async()=>{const c=await admin('POST','/api/ai/chats',{title:'Local fixture'});assert(c.json?.chat?.id);return admin('POST','/api/ai/chats/'+c.json.chat.id+'/stream',{profileId:profile,model:'fixture',text:'Synthetic fixture'})};
  assert.equal((await test()).status,200);assert.match((await stream()).raw,/"status":"complete"/);
  mode='eof_after_stop';assert.equal((await test()).status,200);assert.match((await stream()).raw,/"status":"complete"/);
  for(const [m,code] of [['trunc','OUTPUT_TRUNCATED'],['filter','OUTPUT_FILTERED'],['wrong_type','UPSTREAM_PROTOCOL']]){
   mode=m;assert.equal((await test()).status,502);assert.match((await stream()).raw,new RegExp('"code":"'+code+'"'));
  }
  mode='json_blank';assert.equal((await admin('PUT','/api/ai/profiles/'+profile,{responseMode:'json'})).status,200);assert.equal((await test()).status,200);assert.match((await stream()).raw,/"status":"complete"/);
  console.log('PASS R4-05 blank/whitespace interim & terminal-usage compatibility, EOF after stop, truncation/filter cannot be masked, malformed finish reason rejected, JSON blank compatibility');
  for(const target of ['./worksheets/sheet1.xml','././worksheets/sheet1.xml','worksheets/sheet1.xml','/xl/worksheets/sheet1.xml']){
   const file=xlsx(target),out=await admin('POST','/api/ai/attachments/prepare',{name:'fixture.xlsx',data:file.toString('base64')});
   assert.equal(out.status,200,JSON.stringify(out.json));assert.match(out.json.text,/Fixture score/);assert.deepEqual(extractWorkbook(file).sheets[0].rows,[['Fixture score','','0']]);
  }
  for(const [target,external] of [['../worksheets/sheet1.xml',false],['./../worksheets/sheet1.xml',false],['./worksheets/../sheet1.xml',false],['./worksheets%2fsheet1.xml',false],['./worksheets\\sheet1.xml',false],['https://127.0.0.1/worksheets/sheet1.xml',true]]){
   const file=xlsx(target,external);const out=await admin('POST','/api/ai/attachments/prepare',{name:'fixture.xlsx',data:file.toString('base64')});
   assert.equal(out.status,400,target+':'+JSON.stringify(out.json));assert.equal(out.json.code,'OFFICE_INVALID');assert.throws(()=>extractWorkbook(file));
  }
  console.log('PASS R4-10 relative/absolute in-package worksheets; strict sparse-value extraction; path traversal, encoded/backslash/external targets rejected');
  // Split cheap/expensive quotas; maintain a hard upper bound even for malformed requests.
  for(let i=0;i<13;i++)assert.equal((await anon('POST','/api/auth/register',{username:'x'})).status,400);
  const pending=[];
  for(let i=0;i<24;i++){r=await anon('POST','/api/auth/register',registration(i));assert.equal(r.status,200,JSON.stringify(r.json));assert.equal(r.json.status,'pending');pending.push(r.json.user_id);}
  r=await anon('POST','/api/auth/register',registration(24));assert.equal(r.status,429);assert.equal(r.json.code,'RATE_LIMIT');assert.ok(Number(r.headers.get('retry-after'))>0);
  for(let i=38;i<72;i++)assert.equal((await anon('POST','/api/auth/register',{username:'x'})).status,400);
  r=await anon('POST','/api/auth/register',{username:'x'});assert.equal(r.status,429);assert.ok(Number(r.headers.get('retry-after'))>0);
  console.log('PASS R4-08 thirteen malformed forms do not exhaust valid quota; validated 24-hash and 72-total request ceilings plus Retry-After');
  // Synthesize pre-5.1 inactive accounts in this isolated stopped database.
  await stop(srv.child);srv=null;
  const db=new DatabaseSync(path.join(data,'classlens.sqlite3'));
  try{
   const rows=db.prepare("SELECT record_key,payload FROM business_records WHERE collection='users'").all();
   for(const [i,stale] of [[0,null],[1,{allowed_classes:['Missing Class']}],[2,{allowed_subjects:['Missing Subject']}]]){
    const id=pending[i],row=rows.find(x=>JSON.parse(x.payload).user_id===id);assert(row);
    const old=JSON.parse(row.payload);if(stale)db.prepare("UPDATE business_records SET payload=? WHERE collection='users' AND record_key=?").run(JSON.stringify({...old,...stale}),row.record_key);
    db.prepare("UPDATE account_access SET status='disabled',strict_scope=0 WHERE user_id=?").run(id);
    db.prepare('UPDATE account_credentials SET disabled=1 WHERE user_id=?').run(id);
   }
  }finally{db.close()}
  srv=await start(data,env);admin=client(srv.base);
  r=await admin('POST','/api/auth/login',{username:'fixture_root',password:pw});assert.equal(r.status,200);
  r=await admin('PUT','/api/auth/users/'+pending[0],{status:'enabled'});assert.equal(r.status,200,JSON.stringify(r.json));
  for(const i of [1,2]){r=await admin('PUT','/api/auth/users/'+pending[i],{status:'enabled'});assert.equal(r.status,400,JSON.stringify(r.json));assert.equal(r.json.code,'INVALID_SCOPE');}
  r=await admin('PUT','/api/auth/users/'+pending[1],{status:'enabled',allowed_grades:['Fixture Grade']});assert.equal(r.status,200,JSON.stringify(r.json));assert.deepEqual(r.json.user.allowed_classes,['Fixture Class']);
  console.log('PASS R4-04 companion: inactive legacy valid grant reenabled; missing class or subject rejected; current explicit replacement grant accepted');
  // A concurrent modern server cannot acquire SQLite guard, and cannot modify lock.
  const lock=path.join(data,'server.lock');const original=fs.readFileSync(lock,'utf8');
  let contender=await outcome(launch(data,env));assert.equal(contender.started,false);assert.equal(fs.readFileSync(lock,'utf8'),original);assert.equal((await admin('GET','/api/health')).status,200);
  await stop(srv.child);srv=null;
  if(process.platform==='win32'){
   fs.writeFileSync(lock,JSON.stringify({pid:process.pid,token:'synthetic-stale-pid'}));
   srv=await start(data,env);assert.notEqual(JSON.parse(fs.readFileSync(lock,'utf8')).pid,process.pid);assert(fs.readdirSync(data).some(n=>n.startsWith('server.lock.recovered-')));
   await stop(srv.child);srv=null;
   fs.writeFileSync(lock,'');srv=await start(data,env);await stop(srv.child);srv=null;
   // Simulate an old version without the modern SQLite guard, whose command
   // line identifies the same directory. This process does not access DB files.
   const stub=path.join(tmp,'legacy-server.cjs');fs.writeFileSync(stub,"setInterval(()=>{},1000);");
   legacy=spawn(process.execPath,[stub,'--data-dir',data],{windowsHide:true,stdio:['ignore','ignore','ignore']});
   children.add(legacy);legacy.once('exit',()=>children.delete(legacy));await new Promise((r,j)=>{legacy.once('spawn',r);legacy.once('error',j)});await wait(200);
   const legacyRecord=JSON.stringify({pid:legacy.pid,token:'synthetic-live-legacy'});fs.writeFileSync(lock,legacyRecord);
   contender=await outcome(launch(data,env));assert.equal(contender.started,false);assert.equal(fs.readFileSync(lock,'utf8'),legacyRecord);
   await stop(legacy,false);legacy=null;srv=await start(data,env);assert.notEqual(fs.readFileSync(lock,'utf8'),legacyRecord);
   console.log('PASS R4-12 real Windows: guard refuses modern concurrent server; reused PID/zero-byte stale lock recover; live same-directory legacy stub refused and lock retained; dead legacy lock recovers');
  }else console.log('PASS modern singleton guard; Windows PID recovery not exercised on this platform');
 }finally{
  await Promise.all([...children].map(c=>stop(c,false)));upstream.closeAllConnections();await new Promise(r=>upstream.close(r));
  const intended=path.resolve(os.tmpdir()),resolved=fs.realpathSync(tmp);if(path.dirname(resolved).toLowerCase()===fs.realpathSync(intended).toLowerCase()&&path.basename(resolved).startsWith('classlens-audit005-core-'))fs.rmSync(resolved,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1});
