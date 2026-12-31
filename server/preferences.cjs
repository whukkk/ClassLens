'use strict';
const crypto=require('node:crypto');
const own=(o,key)=>Object.hasOwn(o,key);
const KEYS=new Set(['appearance','sidebarHidden','density','colorMotion','chartAnimation','interactionMotion','notificationPrefs','notificationMuted']);
function fail(status,message,code='INVALID_PREFERENCE'){throw Object.assign(Error(message),{status,code})}
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
function exact(obj,keys){return object(obj)&&Object.keys(obj).every(k=>keys.includes(k))}
function positiveImageDimensions(buf,kind){
 const tooShort=()=>fail(400,'壁纸图片头无效。');
 if(kind==='png'){
  if(buf.length<33||!buf.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||buf.readUInt32BE(8)!==13||buf.toString('ascii',12,16)!=='IHDR')tooShort();
  return [buf.readUInt32BE(16),buf.readUInt32BE(20)];
 }
 if(kind==='gif'){
  if(buf.length<13||!['GIF87a','GIF89a'].includes(buf.toString('ascii',0,6)))tooShort();
  return [buf.readUInt16LE(6),buf.readUInt16LE(8)]
 }
 if(kind==='jpeg'){
  if(buf.length<11||buf[0]!==255||buf[1]!==216||buf[2]!==255||buf[buf.length-2]!==255||buf[buf.length-1]!==217)tooShort();
  let p=2;
  while(p<buf.length-1){
   if(buf[p++]!==255)tooShort();
   while(p<buf.length&&buf[p]===255)p++;
   if(p>=buf.length)tooShort();const marker=buf[p++];
   if(marker===217||marker===218)break;
   if(marker===0||marker===216||(marker>=208&&marker<=215)||marker===1)tooShort();
   if(p+2>buf.length)tooShort();const n=buf.readUInt16BE(p);if(n<2||p+n>buf.length)tooShort();
   if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)){
    if(n<8)tooShort();
    return [buf.readUInt16BE(p+5),buf.readUInt16BE(p+3)]
   }
   p+=n
  }
  tooShort();
 }
 if(kind==='webp'){
  if(buf.length<26||buf.toString('ascii',0,4)!=='RIFF'||buf.toString('ascii',8,12)!=='WEBP'||buf.readUInt32LE(4)+8!==buf.length)tooShort();
  const t=buf.toString('ascii',12,16),n=buf.readUInt32LE(16);
  if(n+20>buf.length)tooShort();
  if(t==='VP8X'&&n>=10)return [buf.readUIntLE(24,3)+1,buf.readUIntLE(27,3)+1];
  if(t==='VP8 '&&n>=10&&buf[23]===157&&buf[24]===1&&buf[25]===42)return [buf.readUInt16LE(26)&0x3fff,buf.readUInt16LE(28)&0x3fff];
  if(t==='VP8L'&&n>=5&&buf[20]===47){const v=buf.readUInt32LE(21);return [(v&0x3fff)+1,((v>>>14)&0x3fff)+1]}
  tooShort()
 }
 tooShort()
}
function wallpaper(value){
 if(value==='')return value;
 if(typeof value!=='string'||value.length>1024100)fail(400,'壁纸图片不得超过 750 KB。');
 const m=/^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
 if(!m||m[2].length%4!==0)fail(400,'仅支持有效的本地 PNG/JPEG/WebP/GIF 壁纸。');
 const buf=Buffer.from(m[2],'base64');
 if(!buf.length||buf.length>750*1024||buf.toString('base64')!==m[2])fail(400,'壁纸编码无效或超过 750 KB。');
 const [w,h]=positiveImageDimensions(buf,m[1]);
 if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w>4096||h>4096||w*h>8*1024*1024)fail(400,'壁纸尺寸过大，请缩小后再保存。');
 return value
}
const appearanceDefaults={theme:'blue',background:'#dbeaf6',accent:'#2165b6',customBackground:'#dbeaf6',customAccent:'#2165b6',glass:78,wallKind:'theme',wall:'',wallStrength:65};
function appearance(value){
 if(!exact(value,Object.keys(appearanceDefaults)))fail(400,'外观字段无效。');
 const out={...appearanceDefaults,...value};
 if(!['blue','mint','warm','violet','dark','custom'].includes(out.theme)||!['theme','morning','paper','forest','dusk','custom'].includes(out.wallKind))fail(400,'外观预设无效。');
 for(const key of ['background','accent','customBackground','customAccent'])if(typeof out[key]!=='string'||!/^#[0-9a-f]{6}$/i.test(out[key]))fail(400,'外观颜色无效。');
 for(const key of ['glass','wallStrength'])if(typeof out[key]!=='number'||!Number.isFinite(out[key])||out[key]<0||out[key]>100)fail(400,'外观强度必须处于 0 到 100 之间。');
 out.wall=wallpaper(out.wall);
 if(out.wallKind==='custom'&&!out.wall)fail(400,'自定义壁纸未提供图片。');
 return out
}
function validatePreference(key,value){
 if(!KEYS.has(key))fail(400,'不支持该个人偏好。');
 if(key==='appearance')return appearance(value);
 if(['sidebarHidden','colorMotion','chartAnimation','interactionMotion'].includes(key)){
  if(typeof value!=='boolean')fail(400,'该偏好必须是布尔值。');return value
 }
 if(key==='density'){if(!['compact','comfortable'].includes(value))fail(400,'界面密度无效。');return value}
 if(key==='notificationPrefs'){
  if(!exact(value,['messages','tasks'])||typeof value.messages!=='boolean'||typeof value.tasks!=='boolean')fail(400,'通知偏好无效。');
  return {messages:value.messages,tasks:value.tasks}
 }
 if(key==='notificationMuted'){
  if(!Array.isArray(value)||value.length>2000||value.some(v=>typeof v!=='string'||! /^(?:task|message):[A-Za-z0-9_.:-]{1,180}$/.test(v)))fail(400,'静音提醒记录格式无效。');
  return [...new Set(value)]
 }
 fail(400,'偏好无效。')
}
function createPreferences({db,secretKey}){
 if(!secretKey||secretKey.length!==32)throw Error('个人偏好加密密钥无效');
 const keyFor=userId=>Buffer.from(crypto.hkdfSync('sha256',secretKey,Buffer.from('ClassLens local preference v1'),Buffer.from(userId),32));
 const aad=(owner,key)=>Buffer.from('classlens-preferences-v1\0'+owner+'\0'+key,'utf8');
 const seal=(owner,key,value)=>{
  const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',keyFor(owner),iv);c.setAAD(aad(owner,key));
  const data=Buffer.concat([c.update(JSON.stringify(value),'utf8'),c.final()]);return 'v1.'+[iv,c.getAuthTag(),data].map(x=>x.toString('base64')).join('.')
 };
 const unseal=(owner,row)=>{
  try{
   const [version,iv,tag,data]=row.value.split('.');if(version!=='v1'||!iv||!tag||!data)throw Error('format');
   const d=crypto.createDecipheriv('aes-256-gcm',keyFor(owner),Buffer.from(iv,'base64'));d.setAAD(aad(owner,row.key));d.setAuthTag(Buffer.from(tag,'base64'));
   const payload=Buffer.concat([d.update(Buffer.from(data,'base64')),d.final()]).toString('utf8');return validatePreference(row.key,JSON.parse(payload))
  }catch(e){fail(500,'个人偏好无法安全读取，请联系管理员。','PREFERENCE_DECRYPT_FAILED')}
 };
 const ownerOf=user=>{if(!user||user.status!=='enabled'||typeof user.user_id!=='string'||!user.user_id)fail(401,'请登录后继续。','AUTH_REQUIRED');return user.user_id};
 const select=db.prepare('SELECT key,value,updated_at FROM account_preferences WHERE user_id=? ORDER BY key');
 const upsert=db.prepare('INSERT INTO account_preferences(user_id,key,value,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_id,key) DO UPDATE SET value=excluded.value,updated_at=MAX(account_preferences.updated_at+1,excluded.updated_at)');
 const selectOne=db.prepare('SELECT updated_at FROM account_preferences WHERE user_id=? AND key=?');
 return {
  get(user){const owner=ownerOf(user),rows=select.all(owner),preferences={};for(const r of rows){if(!KEYS.has(r.key))fail(500,'个人偏好版本不受支持。','PREFERENCE_VERSION');preferences[r.key]=unseal(owner,r)}return {ownerId:owner,preferences,updatedAt:rows.length?Math.max(...rows.map(r=>r.updated_at)):null}},
  put(user,body){
   const owner=ownerOf(user);
   if(!exact(body,['key','value','expectedUserId'])||typeof body.key!=='string'||!own(body,'value')||typeof body.expectedUserId!=='string')fail(400,'只允许修改当前账号的一个个人偏好。');
   if(body.expectedUserId!==owner)fail(409,'账号已变化，请重新登录后再保存。','EXPECTED_ACCOUNT_MISMATCH');
   const key=body.key,value=validatePreference(key,body.value);
   upsert.run(owner,key,seal(owner,key,value),Date.now());
   return {ok:true,key,value,updatedAt:selectOne.get(owner,key).updated_at}
  }
 }
}
module.exports={createPreferences,validatePreference};
