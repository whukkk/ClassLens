'use strict';
const crypto=require('node:crypto');
const own=(o,key)=>Object.hasOwn(o,key);
const KEYS=new Set(['appearance','sidebarHidden','density','colorMotion','chartAnimation','interactionMotion','notificationPrefs','notificationMuted']);
function fail(status,message,code='INVALID_PREFERENCE'){throw Object.assign(Error(message),{status,code})}
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
function exact(obj,keys){return object(obj)&&Object.keys(obj).every(k=>keys.includes(k))}
function positiveImageDimensions(buf,kind){
 const bad=()=>fail(400,'壁纸图片不完整或格式无效。');
 if(kind==='png'){
  if(buf.length<45||!buf.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||buf.readUInt32BE(8)!==13||buf.toString('ascii',12,16)!=='IHDR')bad();
  let p=8,hasData=false,ended=false;
  while(p+12<=buf.length){const n=buf.readUInt32BE(p),t=buf.toString('ascii',p+4,p+8);if(n>buf.length-p-12)bad();if(t==='IDAT'&&n>0)hasData=true;p+=n+12;if(t==='IEND'){if(n!==0||p!==buf.length)bad();ended=true;break}}
  if(!hasData||!ended)bad();return [buf.readUInt32BE(16),buf.readUInt32BE(20)];
 }
 if(kind==='gif'){
  if(buf.length<14||!['GIF87a','GIF89a'].includes(buf.toString('ascii',0,6)))bad();
  let p=13,hasImage=false,ended=false;
  if(buf[10]&128)p+=3*(1<<((buf[10]&7)+1));
  const blocks=()=>{let count=0;while(p<buf.length){const n=buf[p++];if(!n)return count;if(p+n>buf.length)bad();count+=n;p+=n}bad()};
  while(p<buf.length){const b=buf[p++];if(b===0x3b){ended=p===buf.length;break}if(b===0x21){if(p>=buf.length)bad();p++;blocks();continue}if(b!==0x2c||p+9>buf.length)bad();const packed=buf[p+8];p+=9;if(packed&128)p+=3*(1<<((packed&7)+1));if(p>=buf.length||buf[p]<2||buf[p]>8)bad();p++;if(!blocks())bad();hasImage=true}
  if(!hasImage||!ended)bad();return [buf.readUInt16LE(6),buf.readUInt16LE(8)];
 }
 if(kind==='jpeg'){
  if(buf.length<15||buf[0]!==255||buf[1]!==216||buf[2]!==255||buf[buf.length-2]!==255||buf[buf.length-1]!==217)bad();
  let p=2,dimensions=null;
  while(p<buf.length-1){
   if(buf[p++]!==255)bad();while(p<buf.length&&buf[p]===255)p++;
   if(p>=buf.length)bad();const marker=buf[p++];if(marker===217)break;
   if(marker===0||marker===216||(marker>=208&&marker<=215)||marker===1)bad();
   if(p+2>buf.length)bad();const n=buf.readUInt16BE(p);if(n<2||p+n>buf.length)bad();
   if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)){if(n<8)bad();dimensions=[buf.readUInt16BE(p+5),buf.readUInt16BE(p+3)]}
   if(marker===218){if(!dimensions||n<6||p+n>=buf.length-2)bad();return dimensions}
   p+=n;
  }
  bad();
 }
 if(kind==='webp'){
  if(buf.length<26||buf.toString('ascii',0,4)!=='RIFF'||buf.toString('ascii',8,12)!=='WEBP'||buf.readUInt32LE(4)+8!==buf.length)bad();
  let p=12,dimensions=null,hasImage=false;
  const imageData=(t,start,n)=>{
   if(t==='VP8 '&&n>10&&buf[start+3]===157&&buf[start+4]===1&&buf[start+5]===42)return [buf.readUInt16LE(start+6)&0x3fff,buf.readUInt16LE(start+8)&0x3fff];
   if(t==='VP8L'&&n>5&&buf[start]===47){const v=buf.readUInt32LE(start+1);return [(v&0x3fff)+1,((v>>>14)&0x3fff)+1]}
   return null;
  };
  while(p+8<=buf.length){const t=buf.toString('ascii',p,p+4),n=buf.readUInt32LE(p+4),start=p+8,end=start+n;if(end+(n&1)>buf.length)bad();
   if(t==='VP8X'){if(n!==10)bad();dimensions=[buf.readUIntLE(start+4,3)+1,buf.readUIntLE(start+7,3)+1]}
   const image=imageData(t,start,n);if(image){dimensions=dimensions||image;hasImage=true}
   if(t==='ANMF'&&n>24){let q=start+16;while(q+8<=end){const k=buf.toString('ascii',q,q+4),z=buf.readUInt32LE(q+4);if(q+8+z+(z&1)>end)bad();if(imageData(k,q+8,z))hasImage=true;q+=8+z+(z&1)}if(q!==end)bad()}
   p=end+(n&1);
  }
  if(p!==buf.length||!dimensions||!hasImage)bad();return dimensions;
 }
 bad();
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
   const payload=Buffer.concat([d.update(Buffer.from(data,'base64')),d.final()]).toString('utf8');const value=JSON.parse(payload);if(row.key==='appearance'&&object(value)){try{wallpaper(value.wall ?? '')}catch(e){if(e.status!==400)throw e;return appearance({...value,wallKind:'theme',wall:''})}}return validatePreference(row.key,value)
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
