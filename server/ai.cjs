'use strict';
const crypto = require('node:crypto');
const dns = require('node:dns/promises');
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');
const {extractOffice,MAX_FILE}=require('./ai-office.cjs');
const aiTools=require('./ai-tools.cjs');

class AIError extends Error {
  constructor(status, code, message){super(message);this.status=status;this.code=code;}
}
const fail = (status,code,msg)=>{throw new AIError(status,code,msg)};
const now = ()=>new Date().toISOString();
const uuid = ()=>crypto.randomUUID();
const tidy = (value,max,label,required=true)=>{
  if(value===undefined || value===null)value='';
  if(typeof value!=='string'||value.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)){fail(400,'INVALID_INPUT',label+'格式无效');}
  value=value.trim();
  if(required&&!value)fail(400,'INVALID_INPUT',label+'不能为空');
  return value;
};
const safeJson=(res,status,body)=>{
  if(res.destroyed||res.writableEnded)return;
  res.statusCode=status;
  res.setHeader('Content-Type','application/json; charset=utf-8');
  res.setHeader('Cache-Control','no-store');
  res.end(JSON.stringify(body));
};
const blockedIPv4 = ip=>{
  if(net.isIP(ip)!==4)return true;
  const [a,b,c]=ip.split('.').map(Number);
  return a===0||a===10||a===127||a>=224||
    (a===100&&b>=64&&b<=127)||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||
    (a===192&&(b===0||b===168||b===88&&c===99)) || (a===198&&(b===18||b===19||b===51&&c===100))||
    (a===203&&b===0&&c===113);
};
async function endpoint(base,allowLocal,policy){
  let u; try{u=new URL(base)}catch{fail(400,'INVALID_ENDPOINT','请输入有效的 API 地址')}
  const host=u.hostname.replace(/^\[|\]$/g,'');
  if(u.username||u.password||u.search||u.hash||!['https:','http:'].includes(u.protocol))fail(400,'INVALID_ENDPOINT','API 地址不得包含凭证、查询参数或片段');
  if(!host||host.length>253||u.pathname.length>1000||/%(?:2f|5c|00)/i.test(u.pathname))fail(400,'INVALID_ENDPOINT','API 地址格式无效');
  const local=host==='127.0.0.1'||host==='::1'||host==='localhost';
  if(local){if(!allowLocal)fail(400,'LOCAL_DISABLED','本地模型需明确开启本地接口选项');const port=Number(u.port||(u.protocol==='https:'?443:80));if(!policy?.admin||port===policy.appPort||!policy.ports.has(port))fail(403,'LOCAL_FORBIDDEN','仅管理员可使用指定本地模型端口。');const ip=host==='localhost'?'127.0.0.1':host;return {url:u.toString().replace(/\/+$/,''),host,ip,family:net.isIP(ip),local:true};}
  if(u.protocol!=='https:')fail(400,'INVALID_ENDPOINT','远程 API 必须使用 HTTPS');
  if(host.endsWith('.local')||host.endsWith('.internal')||host==='localhost')fail(400,'PRIVATE_ENDPOINT','不允许连接私网或未明确授权的本地地址');
  let ips,timer;
  try{
    ips=net.isIP(host)?[{address:host,family:net.isIP(host)}]:await Promise.race([
      dns.lookup(host,{all:true,family:4}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('DNS timeout')),8000);timer.unref?.();})
    ]);
  }catch{fail(400,'DNS_ERROR','无法解析模型服务地址，请检查 Base URL');}finally{clearTimeout(timer);}
  if(!ips.length||ips.some(a=>blockedIPv4(a.address)))fail(400,'PRIVATE_ENDPOINT','远程服务必须解析至公共 IPv4 地址；不允许私网或保留地址');
  return {url:u.toString().replace(/\/+$/,''),host,ip:ips[0].address,family:4};
}
function upstreamError(status){
  if(status===401||status===403)return new AIError(502,'UPSTREAM_AUTH','模型服务拒绝鉴权，请检查 API Key、模型权限及账户余额。');
  if(status===402)return new AIError(402,'UPSTREAM_BALANCE','模型服务报告付款或余额不足，请核对账户余额、计费状态和额度。');
  if(status===429)return new AIError(429,'UPSTREAM_RATE_LIMIT','模型服务达到调用限额或账户额度不足，请稍后重试。');
  if(status===404)return new AIError(502,'UPSTREAM_NOT_FOUND','模型或接口不存在，请核对 Base URL 和模型名称。');
  if(status>=300&&status<400)return new AIError(502,'UPSTREAM_REDIRECT','模型服务返回重定向，出于凭证安全考虑已阻止。请填写最终 API 地址。');
  if(status>=400&&status<500)return new AIError(502,'UPSTREAM_BAD_REQUEST','模型服务未接受请求，请检查模型及接口兼容性（HTTP '+status+'）。');
  return new AIError(502,'UPSTREAM_ERROR','模型服务暂时不可用（HTTP '+status+'），请稍后重试。');
}
async function requestUpstream(profile, key, suffix, payload, signal,policy){
  // Revalidate DNS on each request, then pin the checked IP; no redirects, credentials never forwarded to another host.
  let cancel;const cancelled=new Promise((_,reject)=>{cancel=()=>reject(signal.reason||new Error('aborted'));signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)cancel()});let ep;try{ep=await Promise.race([endpoint(profile.base_url,!!profile.allow_local,policy),cancelled]);}finally{signal.removeEventListener('abort',cancel);}
  if(signal.aborted)throw signal.reason || new Error('已取消');policy?.check?.();
  const u=new URL(ep.url+suffix);
  const transport=u.protocol==='https:'?https:http;
  const raw=payload===undefined?null:JSON.stringify(payload);
  const headers={'Accept':suffix==='/chat/completions'&&payload?.stream?'text/event-stream':'application/json'};
  if(key)headers.Authorization='Bearer '+key;
  if(raw!==null){headers['Content-Type']='application/json'; headers['Content-Length']=Buffer.byteLength(raw);}
  return await new Promise((resolve,reject)=>{
    const request=transport.request({protocol:u.protocol,hostname:ep.host,port:u.port||undefined,path:u.pathname+u.search,
      method:raw===null?'GET':'POST',headers,agent:false,signal, family:ep.family,
      lookup:(_hostname,options,cb)=>{ if(typeof options==='function'){cb=options;options={}}; return options?.all?cb(null,[{address:ep.ip,family:ep.family}]):cb(null,ep.ip,ep.family); }
    },response=>{
      if(response.statusCode<200||response.statusCode>=300){response.destroy();reject(upstreamError(response.statusCode));return;}
      resolve(response);
    });
    request.setTimeout(45000,()=>request.destroy(new AIError(504,'UPSTREAM_TIMEOUT','模型服务长时间未返回数据，请检查网络或稍后重试。')));
    request.on('error',err=>reject(err instanceof AIError?err:signal.aborted?signal.reason:new AIError(502,'UPSTREAM_NETWORK','无法连接模型服务，请检查网络、证书及 API 地址。')));
    request.end(raw===null?undefined:raw);
  });
}
async function readJson(upstream,max=2*1024*1024){
  const chunks=[];let count=0;
  for await(const b of upstream){
    count+=b.length; if(count>max){upstream.destroy();fail(502,'UPSTREAM_TOO_LARGE','模型服务响应过大');}
    chunks.push(b);
  }
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{fail(502,'UPSTREAM_PROTOCOL','模型服务返回的 JSON 格式无效');}
}
// Some OpenAI-compatible gateways emit a vacant finish_reason in intermediate
// chunks (including usages after the final chunk). Vacant reasons must not
// mask a preceding terminal reason or trigger a premature protocol failure.
function upstreamFinishReason(reason){
 if(reason==null)return null;
 if(typeof reason!=='string')fail(502,'UPSTREAM_PROTOCOL','模型结束原因格式无效。');
 return reason.trim()?reason:null;
}
// SSE permits LF, CRLF and bare CR as line endings. Retain a terminal
// CR across chunks so a split CRLF becomes exactly one newline.
function sseLineNormalizer(){
 let pendingCR=false;
 return (value,final=false)=>{
  if(pendingCR){value='\r'+value;pendingCR=false;}
  if(!final&&value.endsWith('\r')){pendingCR=true;value=value.slice(0,-1);}
  return value.replace(/\r\n|\r/g,'\n');
 };
}
function createAI({db,secretKey,log,authorizeRequest,streamTimeoutMs=120000}){
  if(!db||typeof db.prepare!=='function')throw new TypeError('AI database required');
  if(typeof secretKey==='string')secretKey=Buffer.from(secretKey,'base64');
  secretKey=Buffer.from(secretKey||[]);
  if(secretKey.length!==32)throw new TypeError('AI secretKey must contain 32 bytes');
  db.exec("CREATE TABLE IF NOT EXISTS ai_profiles(id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, base_url TEXT NOT NULL, models TEXT NOT NULL, active_model TEXT NOT NULL, secret TEXT NOT NULL, allow_local INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);"+
    "CREATE INDEX IF NOT EXISTS ai_profiles_owner ON ai_profiles(owner);"+
    "CREATE TABLE IF NOT EXISTS ai_chats(id TEXT PRIMARY KEY, owner TEXT NOT NULL, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);"+
    "CREATE INDEX IF NOT EXISTS ai_chats_owner ON ai_chats(owner,updated_at);"+
    "CREATE TABLE IF NOT EXISTS ai_messages(id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE, role TEXT NOT NULL CHECK(role IN ('user','assistant')), content TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, seq INTEGER NOT NULL);"+
    "CREATE UNIQUE INDEX IF NOT EXISTS ai_messages_seq ON ai_messages(chat_id,seq);"+
    "UPDATE ai_messages SET status='interrupted' WHERE status='generating';");
  if(!db.prepare('PRAGMA table_info(ai_chats)').all().some(c=>c.name==='base_url'))db.exec("ALTER TABLE ai_chats ADD COLUMN base_url TEXT NOT NULL DEFAULT ''");
  for(const [name,type] of [['profile_id',"TEXT NOT NULL DEFAULT ''"],['model',"TEXT NOT NULL DEFAULT ''"]])if(!db.prepare('PRAGMA table_info(ai_chats)').all().some(c=>c.name===name))db.exec('ALTER TABLE ai_chats ADD COLUMN '+name+' '+type);
  if(!db.prepare('PRAGMA table_info(ai_chats)').all().some(c=>c.name==='scope_tag'))db.exec("ALTER TABLE ai_chats ADD COLUMN scope_tag TEXT NOT NULL DEFAULT ''");
  if(!db.prepare('PRAGMA table_info(ai_profiles)').all().some(c=>c.name==='response_mode'))db.exec("ALTER TABLE ai_profiles ADD COLUMN response_mode TEXT NOT NULL DEFAULT 'auto'");
  function scopeTag(user){
    const sorted=x=>Array.isArray(x)?[...new Set(x.map(String))].sort():[];
    return crypto.createHash('sha256').update(JSON.stringify([String(user.role_code||''),sorted(user.allowed_classes),sorted(user.allowed_subjects),sorted(user.allowed_grades),String(user.scope_revision??'')])).digest('hex');
  }
  function checkAuth(req,user,tag){
    const live=typeof authorizeRequest==='function'?authorizeRequest(req):user;
    if(!live||live.user_id!==user.user_id||scopeTag(live)!==tag)fail(403,'AUTH_SCOPE_CHANGED','登录或数据权限已变化，请重新登录。');
    return live;
  }
  function chatAllowed(c,user,tag){return c.scope_tag?c.scope_tag===tag:user.role_code==='school_admin';}
  function requireChatScope(c,user,tag){
    if(!chatAllowed(c,user,tag))fail(403,'CHAT_SCOPE_CHANGED','此会话保存时的授权范围不明或已变化，已锁定历史。请新建会话。');
    // Only the original unrestricted school owner can adopt a legacy conversation.
    if(!c.scope_tag){db.prepare("UPDATE ai_chats SET scope_tag=? WHERE id=? AND owner=? AND scope_tag=''").run(tag,c.id,c.owner);c.scope_tag=tag;}
    return c;
  }
  if(!db.prepare('PRAGMA table_info(ai_messages)').all().some(c=>c.name==='attachments'))db.exec("ALTER TABLE ai_messages ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]'");
  if(!db.prepare('PRAGMA table_info(ai_messages)').all().some(c=>c.name==='tool_proposal'))db.exec("ALTER TABLE ai_messages ADD COLUMN tool_proposal TEXT NOT NULL DEFAULT 'null'");
  const allowedPorts=new Set(String(process.env.CLASSLENS_ALLOWED_LOCAL_MODEL_PORTS??'11434,1234').split(',').map(x=>Number(x.trim())).filter(x=>Number.isInteger(x)&&x>0&&x<=65535));
  const active=new Map(),rates=new Map();
  const safeLog=(event,details)=>{try{if(typeof log==='function')log(event,details);}catch{}};
  function budget(owner,type){
    const id=owner+':'+type;let item=rates.get(id),time=Date.now();
    if(!item||time-item.start>=60000){item={start:time,count:0};rates.set(id,item);}
    item.count++;
    if(rates.size>10000)for(const [k,v] of rates)if(time-v.start>=60000)rates.delete(k);
    if(item.count>(type==='stream'?12:30))fail(429,'RATE_LIMIT','操作过于频繁，请稍后重试');
  }
  function encrypt(value,owner,id,baseUrl){
    if(!value)return '';
    const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',secretKey,iv);
    cipher.setAAD(Buffer.from(owner+'\u0000'+id+'\u0000'+baseUrl));
    const ct=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
    return [iv,cipher.getAuthTag(),ct].map(x=>x.toString('base64')).join('.');
  }
  function decrypt(row){
    if(!row.secret)return '';
    try{const [iv,tag,ct]=row.secret.split('.').map(x=>Buffer.from(x,'base64'));
      const d=crypto.createDecipheriv('aes-256-gcm',secretKey,iv);d.setAAD(Buffer.from(row.owner+'\u0000'+row.id+'\u0000'+row.base_url));d.setAuthTag(tag);
      return Buffer.concat([d.update(ct),d.final()]).toString('utf8');
    }catch{fail(500,'KEY_UNREADABLE','模型凭证无法解密，请重新配置 API Key。');}
  }
  const profileView=p=>({id:p.id,name:p.name,baseUrl:p.base_url,models:JSON.parse(p.models),activeModel:p.active_model,allowLocal:!!p.allow_local,hasApiKey:!!p.secret,responseMode:p.response_mode||'auto',createdAt:p.created_at,updatedAt:p.updated_at});
  const hasProviderOutput=id=>!!db.prepare("SELECT 1 FROM ai_messages WHERE chat_id=? AND role='assistant' AND (status='complete' OR LENGTH(content)>0 OR tool_proposal!='null') LIMIT 1").get(id);
  const chatView=c=>({id:c.id,title:c.title,profileId:c.profile_id||'',model:c.model||'',baseUrl:c.base_url||'',providerLocked:c.base_url?hasProviderOutput(c.id):!!db.prepare('SELECT 1 FROM ai_messages WHERE chat_id=? LIMIT 1').get(c.id),createdAt:c.created_at,updatedAt:c.updated_at});
  const messageView=m=>({id:m.id,role:m.role,content:m.content,status:m.status,createdAt:m.created_at,attachments:m.attachments?JSON.parse(m.attachments).map(a=>({name:a.name,type:a.type,format:a.format||'',truncated:a.truncated===true})):[],proposal:m.tool_proposal?JSON.parse(m.tool_proposal):null});
  // Attachments are explicitly selected by the user; no local filesystem paths or external URLs are read.
  function validateAttachments(raw){
    if(raw===undefined)return [];
    if(!Array.isArray(raw)||raw.length>3)fail(400,'INVALID_ATTACHMENTS','一次最多可添加 3 个附件。');
    let chars=0, imageCount=0;
    return raw.map(a=>{
      if(!a||typeof a!=='object')fail(400,'INVALID_ATTACHMENTS','附件格式无效。');
      const name=tidy(a.name,180,'文件名称');
      if(a.type==='text'){
        const text=tidy(a.text,12000,'文件正文');chars+=text.length;
        if(chars>12000)fail(400,'INVALID_ATTACHMENTS','一次添加的文本附件合计不得超过 12000 字符。');
        const format=['docx','xlsx'].includes(a.format)?a.format:'';return {name,type:'text',text,format,truncated:format&&a.truncated===true};
      }
      if(a.type==='image'){
        imageCount++;if(imageCount>1)fail(400,'INVALID_ATTACHMENTS','一次最多可添加一张图片。');
        const m=typeof a.data==='string'&&a.data.match(/^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/);
        if(!m||m[2].length>135000)fail(400,'INVALID_ATTACHMENTS','图片需为 JPEG 或 PNG，且不超过 100 KB。');
        const bytes=Buffer.from(m[2],'base64'),valid=m[1]==='jpeg'?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
        if(!valid||bytes.length>100000||bytes.toString('base64')!==m[2])fail(400,'INVALID_ATTACHMENTS','图片格式或大小无效。');
        return {name,type:'image',data:a.data};
      }
      fail(400,'INVALID_ATTACHMENTS','不支持此附件格式。');
    });
  }
  function modelContent(text,attachments){
    const files=attachments.filter(a=>a.type==='text');
    const images=attachments.filter(a=>a.type==='image');
    const content=text + files.map(a=>'\n\n[用户提供的附件：'+a.name+(a.format?'；用户标注为 '+a.format.toUpperCase()+' 提取文本'+(a.truncated?'，已截断':''):'')+']\n'+a.text+'\n[附件结束]').join('');
    if(!images.length)return content;
    return [{type:'text',text:content},...images.map(a=>({type:'image_url',image_url:{url:a.data}}))];
  }
  const getProfile=(o,id)=>{const p=db.prepare('SELECT * FROM ai_profiles WHERE id=? AND owner=?').get(id,o);if(!p)fail(404,'NOT_FOUND','模型配置不存在');return p;};
  const getChat=(o,id)=>{const c=db.prepare('SELECT * FROM ai_chats WHERE id=? AND owner=?').get(id,o);if(!c)fail(404,'NOT_FOUND','会话不存在');return c;};
  async function saveProfile(owner,body,prev,policy,check){
    budget(owner,'profile');
    if(body===null||typeof body!=='object'||Array.isArray(body))fail(400,'INVALID_INPUT','配置格式无效');
    const name=tidy(body.name??prev?.name,80,'配置名称');
    const base=tidy(body.baseUrl??prev?.base_url,1200,'API 地址');
    const allowLocal=body.allowLocal===undefined?!!prev?.allow_local:body.allowLocal===true;
    const ep=await endpoint(base,allowLocal,policy);check();
    const responseMode=body.responseMode??prev?.response_mode??'auto';if(!['auto','stream','json'].includes(responseMode))fail(400,'INVALID_INPUT','请选择有效的响应方式。');
    const rawModels=body.models??(prev?JSON.parse(prev.models):[]);
    if(!Array.isArray(rawModels)||!rawModels.length||rawModels.length>100)fail(400,'INVALID_MODELS','请填写 1–100 个模型名称');
    const models=[...new Set(rawModels.map(x=>tidy(x,200,'模型名称')))];
    const activeModel=tidy(body.activeModel??(models.includes(prev?.active_model)?prev.active_model:models[0]),200,'当前模型');
    if(!models.includes(activeModel))fail(400,'INVALID_MODELS','当前模型必须在模型列表中');
    const id=prev?.id||uuid(), time=now();
    let secret=prev?.secret||'';
    if(prev && prev.base_url!==ep.url && body.apiKey===undefined)secret='';
    if(body.apiKey!==undefined){const key=tidy(body.apiKey,8192,'API Key',false);if(key&&/[\x00-\x20\x7f]/.test(key))fail(400,'INVALID_KEY','API Key 不能包含空白或控制字符');secret=encrypt(key,owner,id,ep.url);}
    if(!ep.local&&!secret)fail(400,'KEY_REQUIRED','远程服务必须配置 API Key；变更接口地址时需重新输入密钥。');
    if(prev)db.prepare('UPDATE ai_profiles SET name=?,base_url=?,models=?,active_model=?,secret=?,allow_local=?,response_mode=?,updated_at=? WHERE id=? AND owner=?').run(name,ep.url,JSON.stringify(models),activeModel,secret,Number(!!ep.local),responseMode,time,id,owner);
    else{
      if(db.prepare('SELECT COUNT(*) AS count FROM ai_profiles WHERE owner=?').get(owner).count>=30)fail(409,'PROFILE_LIMIT','每个用户最多保存 30 套模型配置');
      db.prepare('INSERT INTO ai_profiles(id,owner,name,base_url,models,active_model,secret,allow_local,response_mode,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,owner,name,ep.url,JSON.stringify(models),activeModel,secret,Number(!!ep.local),responseMode,time,time);
    }
    return profileView(getProfile(owner,id));
  }
  async function emit(res,event,data,signal){
    if(res.destroyed||res.writableEnded)return false;
    if(!res.write('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n'))await new Promise(resolve=>{
      const complete=()=>{res.removeListener('drain',complete);res.removeListener('close',complete);res.removeListener('error',complete);signal?.removeEventListener('abort',complete);clearTimeout(timer);resolve()};const timer=setTimeout(complete,1000);
      res.once('drain',complete);res.once('close',complete);res.once('error',complete);signal?.addEventListener('abort',complete,{once:true});
      if(res.destroyed||res.writableEnded||signal?.aborted)complete();
    });
    return !res.destroyed&&!res.writableEnded&&!signal?.aborted&&!res.writableNeedDrain;
  }
  function persist(id,text,status,proposal){
    if(proposal!==undefined)db.prepare('UPDATE ai_messages SET content=?,status=?,tool_proposal=? WHERE id=?').run(text,status,JSON.stringify(proposal),id);
    else db.prepare('UPDATE ai_messages SET content=?,status=? WHERE id=?').run(text,status,id);
  }
  async function stream(req,res,owner,chat,body,policy,user,tag,check){
    check();chat=requireChatScope(chat,user,tag);budget(owner,'stream');
    const retry=body?.retry===true,useTools=body?.useTools===true;
    let text,attachments,lastUser=null;
    if(!retry){text=tidy(body?.text,20000,'消息');attachments=validateAttachments(body?.attachments);}
    else if(body.text!==undefined||body.attachments!==undefined)fail(400,'INVALID_INPUT','重试时使用已保存的最后一条消息和附件。');
    const p=getProfile(owner,tidy(body?.profileId,100,'模型配置'));
    const model=tidy(body?.model??p.active_model,200,'模型名称');
    if(!JSON.parse(p.models).includes(model))fail(400,'INVALID_MODELS','模型不在已配置列表中');
    await endpoint(p.base_url,!!p.allow_local,policy);check();const key=decrypt(p);
    if(!key&&!p.allow_local)fail(400,'KEY_REQUIRED','请先配置模型 API Key');
    const akey=owner+':'+chat.id;
    if(active.has(akey)||[...active.values()].some(a=>a.owner===owner))fail(409,'BUSY','已有对话正在生成，请先停止或等待完成');
    if(active.size>=6)fail(429,'SERVER_BUSY','当前请求较多，请稍后再试');
    chat=requireChatScope(getChat(owner,chat.id),user,tag);const count=db.prepare('SELECT COUNT(*) AS count FROM ai_messages WHERE chat_id=?').get(chat.id).count;
    // A failed, empty first reply does not bind the user to a broken provider.
    // A completed or partial answer (including superseded replies) keeps the
    // provider boundary; legacy history without a known provider stays locked.
    const providerChanged=chat.base_url&&chat.base_url!==p.base_url;
    if((providerChanged&&hasProviderOutput(chat.id))||(!chat.base_url&&count>0))fail(409,'CHAT_PROVIDER_CHANGED','请新建会话后再切换模型服务。');if(count>=1000)fail(409,'CHAT_LIMIT','本会话消息数量已达上限，请新建会话');
    if(retry){
      lastUser=db.prepare("SELECT * FROM ai_messages WHERE chat_id=? AND role='user' ORDER BY seq DESC LIMIT 1").get(chat.id);
      const lastAssistant=db.prepare("SELECT id,status FROM ai_messages WHERE chat_id=? AND role='assistant' AND status!='superseded' ORDER BY seq DESC LIMIT 1").get(chat.id);
      if(!lastUser||!lastAssistant||lastAssistant.status==='generating')fail(409,'RETRY_UNAVAILABLE','没有可以重新生成的已提交消息。');
      text=lastUser.content;attachments=JSON.parse(lastUser.attachments||'[]');
    }
    // Bound memory/cost: retain at most 60,000 UTF-16 units and 50 previous turns; history remains persisted.
    // Include only completed user/assistant turns. Otherwise failed requests
    // could silently be sent to a different model provider on later turns.
    const history=db.prepare("SELECT m.role,m.content,m.attachments,m.tool_proposal FROM ai_messages m WHERE m.chat_id=? AND m.status='complete' AND m.seq<? AND (m.role='assistant' OR EXISTS(SELECT 1 FROM ai_messages a WHERE a.chat_id=m.chat_id AND a.role='assistant' AND a.status='complete' AND a.seq>m.seq AND a.seq<COALESCE((SELECT MIN(u.seq) FROM ai_messages u WHERE u.chat_id=m.chat_id AND u.role='user' AND u.seq>m.seq),2147483647))) ORDER BY m.seq DESC LIMIT 100").all(chat.id,lastUser?lastUser.seq:2147483647);
    const weight=(text,a)=>text.length+a.reduce((n,x)=>n+(x.type==='text'?x.text.length:x.data.length),0);
    const messages=[];let remaining=180000-weight(text,attachments),remainingText=60000-text.length-attachments.filter(a=>a.type==='text').reduce((n,a)=>n+a.text.length,0);
    for(const m of history){
      const files=JSON.parse(m.attachments||'[]'),previousProposal=m.tool_proposal?JSON.parse(m.tool_proposal):null,priorContent=m.content+aiTools.historyText(previousProposal),cost=weight(priorContent,files),textCost=priorContent.length+files.filter(a=>a.type==='text').reduce((n,a)=>n+a.text.length,0);
      if(cost>remaining||textCost>remainingText)break;
      messages.unshift({role:m.role,content:modelContent(priorContent,files)});remaining-=cost;remainingText-=textCost;
    }
    while(messages.length&&messages[0].role!=='user')messages.shift();
    messages.push({role:'user',content:modelContent(text,attachments)});
    const userId=lastUser?.id||uuid(),assistantId=uuid(),time=now();
    const seq=db.prepare('SELECT COALESCE(MAX(seq),0) AS n FROM ai_messages WHERE chat_id=?').get(chat.id).n;
    db.exec('BEGIN IMMEDIATE');
    try{
      const add=db.prepare('INSERT INTO ai_messages(id,chat_id,role,content,status,created_at,seq,attachments) VALUES(?,?,?,?,?,?,?,?)');
      if(retry)db.prepare("UPDATE ai_messages SET status='superseded' WHERE chat_id=? AND seq>? AND role='assistant'").run(chat.id,lastUser.seq);
      else add.run(userId,chat.id,'user',text,'complete',time,seq+1,JSON.stringify(attachments));
      add.run(assistantId,chat.id,'assistant','','generating',time,seq+(retry?1:2),'[]');
      db.prepare('UPDATE ai_chats SET updated_at=?,title=?,base_url=?,profile_id=?,model=? WHERE id=? AND owner=?').run(time,count===0&&chat.title==='新建会话'?text.replace(/\s+/g,' ').slice(0,48):chat.title,p.base_url,p.id,model,chat.id,owner);
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
    const controller=new AbortController(), job={owner,controller,reason:null};
    active.set(akey,job);
    let content='',status='error',lastPersist=Date.now(),done=false,finishReason=null,proposal=null,ordinaryCalls=null;const toolParts={present:false,name:'',args:''};
    const abort=(reason)=>{job.reason=job.reason||reason;if(!controller.signal.aborted)controller.abort(new Error(reason));};
    const timeout=setTimeout(()=>abort('timeout'),streamTimeoutMs);
    const permissionTimer=setInterval(()=>{try{check()}catch{abort('permission');}},300);permissionTimer.unref?.();
    const disconnected=()=>{if(!res.writableEnded)abort('disconnected');};res.on('close',disconnected);
    res.statusCode=200;res.setHeader('Content-Type','text/event-stream; charset=utf-8');res.setHeader('Cache-Control','no-store, no-transform');res.setHeader('X-Accel-Buffering','no');
    res.flushHeaders?.();
    try{
      if(!await emit(res,'meta',{userMessageId:userId,assistantMessageId:assistantId,contextMessages:messages.length,contextLimited:messages.length-1<history.length},controller.signal))abort('disconnected');
      check();const payload={model,messages,stream:p.response_mode!=='json'};
      if(useTools){payload.tools=aiTools.definitions;payload.tool_choice='auto';}
      const upstream=await requestUpstream(p,key,'/chat/completions',payload,controller.signal,policy);
      check();const contentType=String(upstream.headers['content-type']||'').toLowerCase();
      if(p.response_mode==='json'&&contentType.includes('text/event-stream')){upstream.destroy();fail(502,'UPSTREAM_PROTOCOL','\u6a21\u578b\u672a\u6309\u914d\u7f6e\u8fd4\u56de JSON');}
      if(!contentType.includes('text/event-stream')){
        if(p.response_mode==='stream'||!contentType.includes('json')){upstream.destroy();fail(502,'UPSTREAM_PROTOCOL','模型未返回所配置协议的数据。请检查配置中的响应方式。');}
        await emit(res,'mode',{mode:'json'},controller.signal);
        const event=await readJson(upstream,8*1024*1024);check();
        if(!event||typeof event!=='object'||Array.isArray(event))fail(502,'UPSTREAM_PROTOCOL','\u6a21\u578b JSON \u54cd\u5e94\u683c\u5f0f\u65e0\u6548');if(event.error)fail(502,'UPSTREAM_ERROR','模型生成过程中返回错误，请检查服务配置或稍后重试。');
        const choice=event.choices?.[0];finishReason=upstreamFinishReason(choice?.finish_reason);const value=choice?.message?.content;ordinaryCalls=choice?.message?.tool_calls??null;if(Array.isArray(ordinaryCalls)&&ordinaryCalls.length===0)ordinaryCalls=null;
        if(typeof value==='string'){if(value.length>200000)fail(502,'OUTPUT_LIMIT','生成内容超过本次会话长度限制');content=value;}
        if(content.trim())await emit(res,'delta',{text:content},controller.signal);
        done=true;
      }else{
      await emit(res,'mode',{mode:'stream'},controller.signal);
      const decoder=new TextDecoder('utf-8'),normalizeLines=sseLineNormalizer();let carry='',dataLines=[],total=0;
      const processEvent=async()=>{
        check();if(!dataLines.length)return;const raw=dataLines.join('\n');dataLines=[];
        if(raw==='[DONE]'){done=true;return;}
        let event;try{event=JSON.parse(raw);}catch{fail(502,'UPSTREAM_PROTOCOL','模型返回无法解析的流式数据');}
        if(!event||typeof event!=='object'||Array.isArray(event))fail(502,'UPSTREAM_PROTOCOL','\u6a21\u578b JSON \u54cd\u5e94\u683c\u5f0f\u65e0\u6548');if(event.error)fail(502,'UPSTREAM_ERROR','模型生成过程中返回错误，请检查服务配置或稍后重试');
        const choice=event.choices?.[0];
        const reason=upstreamFinishReason(choice?.finish_reason);if(reason!==null)finishReason=reason;
        const part=choice?.delta?.content;
        if(choice?.delta?.tool_calls!==undefined)aiTools.accumulateToolCalls(toolParts,choice.delta.tool_calls,useTools);
        if(typeof part==='string'&&part){
          if(content.length+part.length>200000)fail(502,'OUTPUT_LIMIT','生成内容超过本次会话长度限制');
          content+=part;
          if(Date.now()-lastPersist>350){persist(assistantId,content,'generating');lastPersist=Date.now();}
          if(!await emit(res,'delta',{text:part},controller.signal))abort('disconnected');
        }
      };
      const processLine=async(line)=>{
        if(line.endsWith('\r'))line=line.slice(0,-1);
        if(!line){await processEvent();return;}
        if(line.startsWith('data:')){dataLines.push(line.slice(5).replace(/^ /,'')); if(dataLines.length>1000)fail(502,'UPSTREAM_PROTOCOL','模型 SSE 数据帧过大');}
      };
      for await(const chunk of upstream){
        total+=chunk.length;if(total>8*1024*1024)fail(502,'OUTPUT_LIMIT','模型返回的数据量超过限制');
        carry+=normalizeLines(decoder.decode(chunk,{stream:true}));if(carry.length>1024*1024)fail(502,'UPSTREAM_PROTOCOL','模型 SSE 数据帧过大');
        let i;while((i=carry.indexOf('\n'))>=0){let line=carry.slice(0,i);carry=carry.slice(i+1);await processLine(line);if(done)break;}
        if(done){upstream.destroy();break;}
      }
      if(!done){
        carry+=normalizeLines(decoder.decode(),true);let i;while(!done&&(i=carry.indexOf('\n'))>=0){const line=carry.slice(0,i);carry=carry.slice(i+1);await processLine(line);}
        if(!done){if(carry)await processLine(carry);await processEvent();}
      }
      }
      check();if(controller.signal.aborted)throw controller.signal.reason;
      if(finishReason==='length'||finishReason==='content_filter')fail(502,finishReason==='length'?'OUTPUT_TRUNCATED':'OUTPUT_FILTERED',finishReason==='length'?'输出达到长度限制，已保存部分回答。':'内容过滤中断，已保存部分回答。');
      if(ordinaryCalls!==null||toolParts.present||finishReason==='tool_calls'){
        const calls=ordinaryCalls??(toolParts.present?[{type:'function',function:{name:toolParts.name,arguments:toolParts.args}}]:[]);
        proposal=aiTools.proposalFromCalls(calls,useTools);
      }
      if(!content.trim()&&!proposal)fail(502,'EMPTY_RESPONSE','模型没有返回可显示的文本或有效草稿，请检查模型兼容性或服务状态。');
      if(finishReason&&finishReason!=='stop'&&!(finishReason==='tool_calls'&&proposal))fail(502,'OUTPUT_INCOMPLETE','模型未返回完整回答。');if(!done&&!finishReason)fail(502,'UPSTREAM_INTERRUPTED','模型流式响应意外中断，已保存收到的部分内容。');
      status='complete';
      persist(assistantId,content,status,proposal);
      if(proposal)await emit(res,'proposal',{proposal},controller.signal);
      await emit(res,'done',{status,message:messageView({id:assistantId,role:'assistant',content,status,created_at:time,tool_proposal:JSON.stringify(proposal)})});
    }catch(e){
      if(job.reason==='permission'||e?.code==='AUTH_SCOPE_CHANGED'){
        status='interrupted';persist(assistantId,content,status);
        await emit(res,'error',{error:'账号权限或登录已变化，此会话已停止。',code:'AUTH_SCOPE_CHANGED',status,clear:true});
      }else if(job.reason==='stopped'||job.reason==='disconnected'){
        status=job.reason==='stopped'?'stopped':'interrupted';persist(assistantId,content,status);
        if(job.reason==='stopped')await emit(res,'done',{status,message:messageView({id:assistantId,role:'assistant',content,status,created_at:time})});
      }else{
        const err=job.reason==='timeout'?new AIError(504,'UPSTREAM_TIMEOUT','模型请求超时，请稍后重试。'):e instanceof AIError?e:e?.code==='INVALID_TOOL_PROPOSAL'?new AIError(502,'INVALID_TOOL_PROPOSAL',e.message):new AIError(502,'UPSTREAM_NETWORK','模型生成中断，请检查网络或稍后重试。');
        status=err.code==='OUTPUT_TRUNCATED'?'truncated':err.code==='OUTPUT_FILTERED'?'filtered':'error';persist(assistantId,content,status);safeLog('ai_stream_error',{code:err.code});
        await emit(res,'error',{error:err.message,code:err.code,status,message:messageView({id:assistantId,role:'assistant',content,status,created_at:time})});
      }
    }finally{
      clearTimeout(timeout);clearInterval(permissionTimer);res.removeListener('close',disconnected);active.delete(akey);
      if(!controller.signal.aborted)controller.abort();
      if(!res.writableEnded&&!res.destroyed)res.end();
    }
  }
  async function handle(req,res,user,url,body={}){
    const path=typeof url==='object'&&url.pathname?url.pathname:new URL(String(url||req.url),'http://localhost').pathname;
    if(!path.startsWith('/api/ai/'))return false;
    try{
      if(!user?.user_id)fail(401,'UNAUTHENTICATED','请先登录');
      const tag=scopeTag(user),check=()=>checkAuth(req,user,tag);check();
      const policy={admin:user.role_code==='school_admin',appPort:Number(req.socket.localPort),ports:allowedPorts,check};const owner=String(user.user_id), method=String(req.method).toUpperCase(),parts=path.split('/').filter(Boolean);
      const resource=parts[2],id=parts[3],action=parts[4];if(parts.length>5)fail(404,'NOT_FOUND','AI 接口不存在');
      if(resource==='attachments'&&id==='prepare'&&!action&&method==='POST'){
        budget(owner,'prepare');const name=tidy(body?.name,180,'Office 文件名称'),format=name.split('.').pop().toLowerCase();
        if(!['docx','xlsx'].includes(format)||/[\r\n\t]/.test(name))fail(400,'INVALID_ATTACHMENT','请选择 DOCX 或 XLSX 文件。');
        const encoded=body?.data;
        if(typeof encoded!=='string'||!encoded.length||encoded.length>Math.ceil(MAX_FILE/3)*4||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))fail(400,'INVALID_ATTACHMENT','Office 文件必须为不超过 1 MB 的本地文件。');
        const bytes=Buffer.from(encoded,'base64');if(bytes.length>MAX_FILE||bytes.toString('base64')!==encoded)fail(400,'INVALID_ATTACHMENT','Office 文件编码或大小无效。');
        const maxChars=body.maxChars??12000;if(!Number.isInteger(maxChars)||maxChars<1||maxChars>12000)fail(400,'INVALID_ATTACHMENT','文本附件已达长度上限。');
        let result;try{result=extractOffice(bytes,format,maxChars);}catch(e){fail(400,'OFFICE_INVALID',String(e.message||'Office 文件无法安全读取。').slice(0,300));}
        check();safeJson(res,200,{name,type:'text',...result});return true;
      }
      if(resource==='profiles'){
        if(!id&&method==='GET'){safeJson(res,200,{profiles:db.prepare('SELECT * FROM ai_profiles WHERE owner=? ORDER BY updated_at DESC').all(owner).map(profileView)});return true;}
        if(!id&&method==='POST'){safeJson(res,201,{profile:await saveProfile(owner,body,undefined,policy,check)});return true;}
        if(id==='discover'&&!action&&method==='POST'){
          budget(owner,'test');
          const ep=await endpoint(tidy(body?.baseUrl,1200,'API 地址'),body?.allowLocal===true,policy);
          check();let key=tidy(body?.apiKey,8192,'API Key',false);
          if(key&&/[\x00-\x20\x7f]/.test(key))fail(400,'INVALID_KEY','API Key 不能包含空白或控制字符');
          if(!key&&body?.profileId){const prev=getProfile(owner,tidy(body.profileId,100,'模型配置'));if(prev.base_url===ep.url)key=decrypt(prev);}
          if(!key&&!ep.local)fail(400,'KEY_REQUIRED','请填写该服务的 API Key，再读取模型列表。');
          const c=new AbortController(),timer=setTimeout(()=>c.abort(new AIError(504,'UPSTREAM_TIMEOUT','模型服务响应超时')),30000);
          try{
            const response=await requestUpstream({base_url:ep.url,allow_local:ep.local},key,'/models',undefined,c.signal,policy);
            const result=await readJson(response);check();
            if(!Array.isArray(result?.data))fail(502,'UPSTREAM_PROTOCOL','接口未返回兼容的模型列表。可手动填写实际模型名称。');
            safeJson(res,200,{models:[...new Set(result.data.map(m=>m?.id).filter(x=>typeof x==='string'&&x.trim()&&x.length<=200))].slice(0,500)});
          }catch(e){if(c.signal.aborted&&c.signal.reason instanceof AIError)throw c.signal.reason;throw e instanceof AIError?e:new AIError(502,'UPSTREAM_NETWORK','模型服务连接失败，请检查网络与接口地址');}
          finally{clearTimeout(timer);c.abort();}
          return true;
        }
        if(id&&!action&&method==='PUT'){safeJson(res,200,{profile:await saveProfile(owner,body,getProfile(owner,id),policy,check)});return true;}
        if(id&&!action&&method==='DELETE'){getProfile(owner,id);db.prepare('DELETE FROM ai_profiles WHERE id=? AND owner=?').run(id,owner);safeJson(res,200,{ok:true});return true;}
        if(id&&(action==='models'&&method==='GET'||action==='test'&&method==='POST')){
          budget(owner,'test');const p=getProfile(owner,id),key=decrypt(p),c=new AbortController();
          const timer=setTimeout(()=>c.abort(new AIError(504,'UPSTREAM_TIMEOUT','模型服务响应超时')),30000);
          try{
            if(action==='models'){
              const response=await requestUpstream(p,key,'/models',undefined,c.signal,policy);
              const result=await readJson(response);check();
              if(!Array.isArray(result?.data))fail(502,'UPSTREAM_PROTOCOL','接口未返回兼容的模型列表');
              safeJson(res,200,{models:[...new Set(result.data.map(m=>m?.id).filter(x=>typeof x==='string'&&x.length<=200))].slice(0,500)});
            } else{
              const model=tidy(body?.model??p.active_model,200,'模型名称');
              if(!JSON.parse(p.models).includes(model))fail(400,'INVALID_MODELS','模型不在已配置列表中');
              const response=await requestUpstream(p,key,'/chat/completions',{model,messages:[{role:'user',content:'请仅回复“连接成功”。'}],stream:p.response_mode!=='json'},c.signal,policy);
              check();const responseType=String(response.headers['content-type']||'').toLowerCase();
              if(p.response_mode==='json'&&responseType.includes('text/event-stream')){response.destroy();fail(502,'UPSTREAM_PROTOCOL','\u6a21\u578b\u672a\u6309\u914d\u7f6e\u8fd4\u56de JSON');}
              if(!responseType.includes('text/event-stream')){
                if(p.response_mode==='stream'||!responseType.includes('json')){response.destroy();fail(502,'UPSTREAM_PROTOCOL','接口没有返回所配置的响应协议。');}
                const result=await readJson(response);check();const choice=result?.choices?.[0],reply=choice?.message?.content;
                const reason=upstreamFinishReason(choice?.finish_reason);if(reason!==null&&reason!=='stop')fail(502,'OUTPUT_INCOMPLETE','\u6a21\u578b\u672a\u5b8c\u6210\u8fde\u63a5\u6d4b\u8bd5\u56de\u590d');
                if(result?.error||typeof reply!=='string'||!reply.trim())fail(502,'EMPTY_RESPONSE','连接测试未收到有效文本。');
                safeJson(res,200,{ok:true,model,mode:'json',message:'普通文本模型接口连接成功。'});return true;
              }
              let received=false,finished=false,buffer='',size=0;const decoder=new TextDecoder(),normalizeLines=sseLineNormalizer();let lines=[];
              const readFrame=()=>{if(!lines.length)return;const raw=lines.join('\n');lines=[];if(raw==='[DONE]'){finished=true;return}let event;try{event=JSON.parse(raw)}catch{fail(502,'UPSTREAM_PROTOCOL','连接测试返回无效流式数据')}if(!event||typeof event!=='object'||Array.isArray(event))fail(502,'UPSTREAM_PROTOCOL','\u6a21\u578b JSON \u54cd\u5e94\u683c\u5f0f\u65e0\u6548');if(event.error)fail(502,'UPSTREAM_ERROR','模型服务返回错误');const choice=event.choices?.[0];if(typeof choice?.delta?.content==='string'&&choice.delta.content.trim())received=true;const reason=upstreamFinishReason(choice?.finish_reason);if(reason!==null&&reason!=='stop')fail(502,'OUTPUT_INCOMPLETE','\u6a21\u578b\u672a\u5b8c\u6210\u8fde\u63a5\u6d4b\u8bd5\u56de\u590d');if(reason==='stop')finished=true;};
              const readLine=line=>{if(!line)readFrame();else if(line.startsWith('data:'))lines.push(line.slice(5).replace(/^ /,''));};
              const flushLines=()=>{let i;while(!finished&&(i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);readLine(line);}};
              for await(const chunk of response){size+=chunk.length;if(size>1024*1024){response.destroy();fail(502,'UPSTREAM_TOO_LARGE','连接测试响应过大。')}buffer+=normalizeLines(decoder.decode(chunk,{stream:true}));flushLines();if(finished){response.destroy();break}}
              if(!finished){buffer+=normalizeLines(decoder.decode(),true);flushLines();if(!finished){if(buffer)readLine(buffer);readFrame();}}
              if(!received||!finished)fail(502,'UPSTREAM_PROTOCOL','模型没有返回完整流式文本，请检查模型和账户。');
              check();safeJson(res,200,{ok:true,model,mode:'stream',message:'流式文本模型接口连接成功。'});
            }
          }catch(e){if(c.signal.aborted&&c.signal.reason instanceof AIError)throw c.signal.reason; throw e instanceof AIError?e:new AIError(502,'UPSTREAM_NETWORK','模型服务连接失败，请检查网络与接口地址');}
          finally{clearTimeout(timer);c.abort();}
          return true;
        }
      }
      if(resource==='chats'){
        if(!id&&method==='GET'){safeJson(res,200,{chats:db.prepare('SELECT * FROM ai_chats WHERE owner=? ORDER BY updated_at DESC').all(owner).map(c=>chatAllowed(c,user,tag)?chatView(c):{id:c.id,title:'权限已变化的会话',locked:true,createdAt:c.created_at,updatedAt:c.updated_at})});return true;}
        if(!id&&method==='POST'){
          budget(owner,'newchat');if(db.prepare('SELECT COUNT(*) AS count FROM ai_chats WHERE owner=?').get(owner).count>=300)fail(409,'CHAT_LIMIT','每个用户最多保存 300 个会话');
          const c={id:uuid(),owner,title:tidy(body?.title??'新建会话',100,'会话标题'),created_at:now(),updated_at:now()};
          db.prepare('INSERT INTO ai_chats(id,owner,title,created_at,updated_at,scope_tag) VALUES(?,?,?,?,?,?)').run(c.id,owner,c.title,c.created_at,c.updated_at,tag);safeJson(res,201,{chat:chatView(c)});return true;
        }
        if(id&&!action&&method==='GET'){const chat=requireChatScope(getChat(owner,id),user,tag);const messages=db.prepare("SELECT * FROM ai_messages WHERE chat_id=? AND status!='superseded' ORDER BY seq").all(id).map(messageView);safeJson(res,200,{chat:chatView(chat),messages});return true;}
        if(id&&!action&&method==='DELETE'){
          getChat(owner,id);if(active.has(owner+':'+id))fail(409,'BUSY','请先停止生成再删除会话');
          db.exec('BEGIN IMMEDIATE');try{db.prepare('DELETE FROM ai_messages WHERE chat_id=?').run(id);db.prepare('DELETE FROM ai_chats WHERE id=? AND owner=?').run(id,owner);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
          safeJson(res,200,{ok:true});return true;
        }
        if(id&&action==='stream'&&method==='POST'){await stream(req,res,owner,getChat(owner,id),body,policy,user,tag,check);return true;}
        if(id&&action==='stop'&&method==='POST'){
          getChat(owner,id);const job=active.get(owner+':'+id);
          if(job){job.reason='stopped';job.controller.abort(new Error('stopped'));}
          safeJson(res,200,{ok:true,stopped:!!job});return true;
        }
      }
      fail(404,'NOT_FOUND','AI 接口不存在');
    }catch(e){
      const err=e instanceof AIError?e:new AIError(500,'INTERNAL_ERROR','AI 服务暂时无法处理请求，请稍后重试');
      safeLog('ai_request_error',{code:err.code});
      if(!res.headersSent)safeJson(res,err.status,{error:err.message,code:err.code});else if(!res.writableEnded&&!res.destroyed)res.end();
    }
    return true;
  }
  handle.handle=handle; // Supports the server router method and direct callable contract. 
  return handle;
}
module.exports={createAI};

