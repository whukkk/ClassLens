'use strict';
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const readline=require('node:readline');
const {openDatabase,protectUpgradeBackup}=require('./database.cjs');
const {DatabaseSync}=require('node:sqlite');
const {createAuth}=require('./auth.cjs');
const {createPreferences}=require('./preferences.cjs');
const {createBusiness}=require('./business.cjs');
const {createAI}=require('./ai.cjs');

const appRoot=path.resolve(__dirname,'..');
function arg(name,fallback){const i=process.argv.indexOf(name);return i!==-1&&process.argv[i+1]?process.argv[i+1]:fallback;}
const dataDir=path.resolve(arg('--data-dir',process.env.CLASSLENS_DATA_DIR||path.join(process.env.LOCALAPPDATA||process.env.HOME||appRoot,'ClassLensV5')));
const port=Number(arg('--port',process.env.CLASSLENS_PORT||'0'));
const readyFile=arg('--ready-file',null);
const nativeOwned=process.argv.includes('--parent-owned'), nativeSetupToken=process.env.CLASSLENS_SETUP_TOKEN||'';
if(nativeOwned&&!/^[a-f0-9]{64}$/.test(nativeSetupToken))throw Error('启动器初始化授权缺失，请通过班镜桌面入口重新打开。');
if(!Number.isInteger(port)||port<0||port>65535)throw Error('端口无效');
const {db,key,releaseLock}=openDatabase(dataDir);
const aiFile=path.join(dataDir,'ai.sqlite3'),hadAiDatabase=fs.existsSync(aiFile);
const aiDb=new DatabaseSync(aiFile),eventsDb=new DatabaseSync(path.join(dataDir,'events.sqlite3'));
for(const c of [aiDb,eventsDb])c.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF;');
const aiSchemaVersion=Number(aiDb.prepare('PRAGMA user_version').get().user_version||0);
if(aiSchemaVersion>530)throw Error('AI 会话数据由更高版本创建，请勿使用旧版打开。');
if(hadAiDatabase&&aiSchemaVersion<530){
  const backup=path.join(dataDir,'ai-pre5.3-'+Date.now()+'-'+crypto.randomBytes(5).toString('hex')+'.sqlite3');
  aiDb.prepare('VACUUM INTO ?').run(backup);
  protectUpgradeBackup(backup);
}
eventsDb.exec('CREATE TABLE IF NOT EXISTS service_events(id INTEGER PRIMARY KEY AUTOINCREMENT,time TEXT NOT NULL,event TEXT NOT NULL,user_id TEXT,status INTEGER,code TEXT)');
if(process.platform!=='win32'){for(const f of ['ai.sqlite3','events.sqlite3'])try{fs.chmodSync(path.join(dataDir,f),0o600)}catch{}}
let serial=Promise.resolve(),serialDepth=0,serialBytes=0;function serialize(fn,cost=0){if(serialDepth>=32||serialBytes+cost>64*1024*1024)reject(429,'工作台正在处理较多请求，请稍后再试。','BUSY');serialDepth++;serialBytes+=cost;const work=serial.then(fn).finally(()=>{serialDepth--;serialBytes-=cost});serial=work.catch(()=>{});return work;}
const business=createBusiness(db);
function log(event,fields={}){
  try{
    if(event&&typeof event==='object'){fields=event;event=event.event||event.action||'SERVICE_EVENT';}
    const safe=String(event||'SERVICE_EVENT').replace(/[^A-Za-z0-9_-]/g,'').slice(0,70)||'SERVICE_EVENT';
    const uid=typeof fields.user_id==='string'?fields.user_id.slice(0,80):typeof fields.userId==='string'?fields.userId.slice(0,80):null;
    const status=Number.isInteger(fields.status)?fields.status:null;
    const code=typeof fields.code==='string'?fields.code.replace(/[^A-Za-z0-9_-]/g,'').slice(0,40):null;
    eventsDb.prepare('INSERT INTO service_events(time,event,user_id,status,code) VALUES(?,?,?,?,?)').run(new Date().toISOString(),safe,uid,status,code);
    if(Math.random()<.01)eventsDb.exec('DELETE FROM service_events WHERE id < (SELECT COALESCE(MAX(id),0)-20000 FROM service_events)');
  }catch{} // 不写入请求正文、密码、密钥、模型对话、学生信息。
}
const preferences=createPreferences({db,secretKey:key});
const auth=createAuth({db,business,log,preferences});
const ai=createAI({db:aiDb,secretKey:key,log,authorizeRequest:req=>auth.session(req)});
aiDb.exec('PRAGMA user_version=530');
const MAX_BODY=32*1024*1024;let bodyReaders=0,bufferedBytes=0;const MAX_BUFFERED=64*1024*1024;
function bodyLimit(route){if(route==='/api/ai/attachments/prepare')return 2*1024*1024;return /\/api\/(?:files|data\/restore|backup)/.test(route)?MAX_BODY:/\/api\/(?:import|v45\/intake)/.test(route)?16*1024*1024:route.startsWith('/api/ai/')?256*1024:1024*1024;}
const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon','.woff2':'font/woff2','.jpg':'image/jpeg','.webp':'image/webp'};
function headers(res){
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('Permissions-Policy','microphone=(),geolocation=()');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
}
function json(res,status,value,extra={}){
  if(res.headersSent)return;
  for(const [k,v] of Object.entries(extra||{}))if(typeof v==='string'||typeof v==='number')res.setHeader(k,v);
  res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');res.writeHead(status);res.end(JSON.stringify(value===undefined?null:value));
}
function fail(res,status,msg,code){json(res,status,{error:msg,code});}
function reject(status,msg,code){let e=new Error(msg);e.status=status;e.code=code;throw e;}
function verifyExpectedActor(req,user){
  const expected=req.headers['x-classlens-actor'];if(expected===undefined)return;
  if(!user)reject(401,'请重新登录。','AUTH_REQUIRED');
  if(typeof expected!=='string'||expected!==user.user_id)reject(409,'当前登录账号已切换，请刷新工作台。','EXPECTED_ACCOUNT_MISMATCH');
}
function validateJSON(value,depth=0){
  if(depth>40)reject(400,'请求数据层级过深。','INVALID_DATA');
  if(value&&typeof value==='object'){for(const k of Object.keys(value)){if(k==='__proto__'||k==='constructor'||k==='prototype')reject(400,'请求包含不支持的字段。','INVALID_DATA');validateJSON(value[k],depth+1);}}
}
async function body(req,route){
  const limit=bodyLimit(route),size=Number(req.headers['content-length']||0);if(size>limit)reject(413,'上传文件或请求内容过大，请拆分后重试。','BODY_TOO_LARGE');
  if(bodyReaders>=12||bufferedBytes+size>MAX_BUFFERED)reject(429,'当前有较多上传请求，请稍后重试。','BUSY');
  const chunks=[];let total=0;bodyReaders++;
  try{
    for await(const chunk of req.iterator({destroyOnReturn:false})){if(total+chunk.length>limit||bufferedBytes+chunk.length>MAX_BUFFERED)reject(413,'上传文件或请求内容过大，请拆分后重试。','BODY_TOO_LARGE');total+=chunk.length;bufferedBytes+=chunk.length;chunks.push(chunk)}
    req.classlensBodyBytes=total;if(!total)return {};
    const buf=Buffer.concat(chunks),contentType=String(req.headers['content-type']||'').toLowerCase();
    if(contentType.startsWith('multipart/form-data')){
      try{return await new Request('http://127.0.0.1/',{method:'POST',headers:{'content-type':req.headers['content-type']},body:buf}).formData()}catch{reject(400,'无法读取上传表单。','INVALID_MULTIPART')}
    }
    if(!contentType.includes('application/json'))reject(415,'请使用 JSON 或文件上传格式。','UNSUPPORTED_MEDIA');
    let result;try{result=JSON.parse(buf.toString('utf8'))}catch{reject(400,'请求格式不正确。','INVALID_JSON')}
    if(result==null||typeof result!=='object'||Array.isArray(result))reject(400,'请求须为对象。','INVALID_JSON');validateJSON(result);return result;
  }finally{bodyReaders--;bufferedBytes-=total}
}
// A TCP close while the peer is still sending a body can reset the response on Windows.
// Drain a bounded amount of a rejected upload without retaining it in memory. Never
// wait indefinitely for an untrusted sender or process the rejected payload.
async function drainRejectedBody(req){
  if(req.complete||req.destroyed){req.resume();return;}
  await new Promise(resolve=>{
    let drained=0,timer;const max=8*1024*1024;
    const finish=()=>{clearTimeout(timer);req.removeListener('data',onData);req.removeListener('end',finish);req.removeListener('close',finish);req.removeListener('error',finish);req.pause();resolve();};
    const onData=chunk=>{drained+=chunk.length;if(drained>max)finish();};
    timer=setTimeout(finish,2000);
    req.on('data',onData);req.once('end',finish);req.once('close',finish);req.once('error',finish);req.resume();
  });
}
function staticFile(req,res,url){
  let decoded;try{decoded=decodeURIComponent(url.pathname);}catch{return fail(res,400,'页面地址不正确。','BAD_URL');}
  if(decoded==='/')decoded='/index.html';
  const publicRoot=path.join(appRoot,'public'),file=path.resolve(publicRoot,'.'+decoded);
  if(file!==publicRoot&&!file.startsWith(publicRoot+path.sep))return fail(res,404,'找不到页面。','NOT_FOUND');
  const type=mime[path.extname(file).toLowerCase()];if(!type)return fail(res,404,'找不到页面。','NOT_FOUND');
  try{const st=fs.statSync(file);if(!st.isFile())return fail(res,404,'找不到页面。','NOT_FOUND');
    res.setHeader('Content-Type',type);res.setHeader('Content-Length',st.size);res.setHeader('Cache-Control',type.startsWith('text/html')?'no-store':'no-cache');res.writeHead(200);
    if(req.method==='HEAD')return res.end();const reader=fs.createReadStream(file);reader.on('error',()=>res.destroy());reader.pipe(res);
  }catch{return fail(res,404,'找不到页面。','NOT_FOUND');}
}
// An offline session is issued only by its own database. Never upgrade it to a school session.
let personal=null;
function personalWorkspace(){
  if(personal)return personal;
  const dir=path.join(dataDir,'personal-offline');
  if(fs.existsSync(dir)&&fs.lstatSync(dir).isSymbolicLink())throw Error('Invalid workspace');
  const store=openDatabase(dir);
  try{
    const localBusiness=createBusiness(store.db);
    const prefs=createPreferences({db:store.db,secretKey:store.key});
    const localAuth=createAuth({db:store.db,business:localBusiness,log:()=>{},preferences:prefs,personal:true});
    personal={auth:localAuth,business:localBusiness,close(){store.db.close();store.releaseLock()}};
    return personal;
  }catch(e){store.db.close();store.releaseLock();throw e}
}
let address=null;
const school={auth,business};
const server=http.createServer(async(req,res)=>{
  headers(res);
  let user=null,url=null,parsingBody=false;
  try {
    const hostname=String(req.headers.host||'').toLowerCase(),allowed=address&&['127.0.0.1:'+address.port,'localhost:'+address.port];
    if(!allowed||!allowed.includes(hostname))return fail(res,421,'请通过本机地址访问。','INVALID_HOST');
    url=new URL(req.url,'http://'+hostname);
    if(url.origin!=='http://'+hostname||url.username||url.password)return fail(res,400,'无效请求地址。','BAD_URL');
    if(!['GET','HEAD','POST','PUT','PATCH','DELETE'].includes(req.method))return fail(res,405,'不支持此请求方式。','METHOD_NOT_ALLOWED');
    const origin=req.headers.origin,fetchSite=req.headers['sec-fetch-site'];
    if(origin&&origin!=='http://'+hostname)return fail(res,403,'请求来源不受信任。','ORIGIN_REJECTED');
    if(url.pathname.startsWith('/api/')&&['cross-site','same-site'].includes(fetchSite))return fail(res,403,'请求来源不受信任。','ORIGIN_REJECTED');
    if(url.pathname.startsWith('/api/')&&/%(?:2f|5c|00)/i.test(url.pathname))return fail(res,400,'无效接口地址。','BAD_URL');
    if(req.method==='GET'&&url.pathname==='/api/health')return json(res,200,{ok:true,service:'ClassLens',version:'0.0.7'});
    if(!url.pathname.startsWith('/api/')){if(req.method!=='GET'&&req.method!=='HEAD')return fail(res,405,'不支持此请求方式。','METHOD_NOT_ALLOWED');return staticFile(req,res,url);}
    const workspace=personal?.auth.session(req)?personal:school;
    const {auth,business}=workspace;
    user=auth.session(req);verifyExpectedActor(req,user);
    const mutation=req.method!=='GET'&&req.method!=='HEAD';if(mutation&&origin!=='http://'+hostname){res.setHeader('Connection','close');req.resume();return fail(res,403,'状态变更须来自当前工作台。','ORIGIN_REQUIRED');}
    if(url.pathname==='/api/auth/offline'&&req.method==='POST'){
      if(user)return fail(res,409,'请先退出当前工作区。','LOGOUT_FIRST');
      await body(req,url.pathname);
      return json(res,200,await serialize(()=>personalWorkspace().auth.handle(req,res,null,url,{})));
    }
    if(workspace!==school&&url.pathname.startsWith('/api/ai/'))return fail(res,403,'离线模式不连接模型服务。','OFFLINE_ONLY');
    const publicAuth=['/api/auth/code','/api/auth/reset','/api/auth/status','/api/auth/setup','/api/auth/login','/api/auth/register','/api/auth/registration-options'].includes(url.pathname);
    if(!user&&!publicAuth){res.setHeader('Connection','close');req.resume();return fail(res,401,'请登录后继续。','AUTH_REQUIRED');}
    parsingBody=mutation;const parsed=mutation?await body(req,url.pathname):{};parsingBody=false;
    if(nativeOwned&&req.method==='POST'&&url.pathname==='/api/auth/setup'){
      const submitted=typeof parsed.setupToken==='string'?parsed.setupToken:'';
      if(!/^[a-f0-9]{64}$/.test(submitted)||!crypto.timingSafeEqual(Buffer.from(submitted),Buffer.from(nativeSetupToken)))reject(403,'首次校方初始化必须在班镜原生窗口内进行。','SETUP_AUTH_REQUIRED');
      delete parsed.setupToken;
    }
    if(url.pathname.startsWith('/api/auth/')){const a=await serialize(()=>{const fresh=auth.session(req);verifyExpectedActor(req,fresh);return auth.handle(req,res,fresh,url,parsed)},(req.classlensBodyBytes||0));return json(res,200,a);}
    // Revalidate the session after awaiting a request body: an administrator may have revoked it while upload was in flight.
    user=auth.session(req);verifyExpectedActor(req,user);
    if(!user)return fail(res,401,'请登录后继续。','AUTH_REQUIRED');
    if(url.pathname.startsWith('/api/ai/')){const handled=await ai.handle(req,res,user,url,parsed);if(handled)return;if(!res.headersSent)return fail(res,404,'找不到模型服务接口。','NOT_FOUND');return;}
    if(mutation&&url.pathname.startsWith('/api/rbac/users'))return fail(res,403,'请通过账号管理修改账号权限。','ACCOUNT_ROUTE_REQUIRED');
    const result=await serialize(()=>{const fresh=auth.session(req);verifyExpectedActor(req,fresh);if(!fresh)reject(401,'请重新登录。','AUTH_REQUIRED');return business.route(req.method,url.pathname+url.search,parsed,fresh)},(req.classlensBodyBytes||0));
    if(!result)return fail(res,404,'找不到此功能接口。','NOT_FOUND');
    const status=Number(result.status||200);
    if(Buffer.isBuffer(result.body)||result.body instanceof Uint8Array){
      const extra=result.headers||{};for(const [k,v] of Object.entries(extra))if(typeof v==='string')res.setHeader(k,v);if(!res.getHeader('Content-Type'))res.setHeader('Content-Type','application/octet-stream');
      res.setHeader('Cache-Control','no-store');res.writeHead(status);return res.end(result.body);
    }
    if(status===501){log('FEATURE_UNSUPPORTED',{user_id:user.user_id,status,code:'NOT_IMPLEMENTED'});return fail(res,501,String(result.body?.error||'此业务操作暂不支持。').slice(0,300),'NOT_IMPLEMENTED');}
    if(status>=500){log('BUSINESS_ERROR',{user_id:user.user_id,status,code:'BUSINESS_ERROR'});return fail(res,500,'操作未完成，请稍后重试。','BUSINESS_ERROR');}
    return json(res,status,result.body,result.headers);
  }catch(e){
    if(res.headersSent){if(!res.writableEnded)res.end();return;}
    if(parsingBody){res.setHeader('Connection','close');await drainRejectedBody(req);}
    const status=Number(e.status||e.statusCode)||500,code=typeof e.code==='string'?e.code.slice(0,50):'SERVER_ERROR';
    log('REQUEST_ERROR',{user_id:user?.user_id,status,code});
    if(status>=500){console.error('请求处理失败',code);return fail(res,500,'服务暂时无法完成操作，请重试。','SERVER_ERROR');}
    return fail(res,status,String(e.message||'操作未完成。').slice(0,300),code);
  }
});
server.requestTimeout=120000;server.headersTimeout=15000;server.keepAliveTimeout=5000;
server.on('clientError',(_err,socket)=>{socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');});
server.listen(port,'127.0.0.1',()=>{
  address=server.address();const url='http://127.0.0.1:'+address.port;
  const info={url,port:address.port,pid:process.pid};if(readyFile){
    const f=path.resolve(readyFile),tmp=f+'.'+crypto.randomBytes(6).toString('hex')+'.tmp';fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(tmp,JSON.stringify(info),{mode:0o600});fs.renameSync(tmp,f);
  }
  log('SERVICE_STARTED',{status:200});console.log('ClassLens 服务已启动：'+url);
});
process.on('exit',()=>{try{personal?.close()}catch{}});
let stopping=false;
function shutdown(){if(stopping)return;stopping=true;log('SERVICE_STOPPED');const timer=setTimeout(()=>{server.closeAllConnections?.();try{db.close();aiDb.close();eventsDb.close();}catch{}releaseLock();process.exit(0);},4500);timer.unref();server.close(()=>{clearTimeout(timer);try{db.close();aiDb.close();eventsDb.close();}catch{}releaseLock();process.exit(0);});}
process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
if(!process.stdin.isTTY){try{const rl=readline.createInterface({input:process.stdin,terminal:false});rl.on('line',line=>{if(line.trim()==='shutdown')shutdown();});if(process.argv.includes('--parent-owned'))rl.on('close',shutdown);}catch{}}
