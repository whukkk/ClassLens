
(()=>{
'use strict';
let authenticatedActor=null,sessionBroadcast=null,sessionCheckNow=null;
try{sessionBroadcast=new BroadcastChannel('classlens-session');sessionBroadcast.onmessage=e=>{if(e.data?.event==='changed'&&authenticatedActor)sessionCheckNow?.()}}catch{}
function announceSessionChange(){try{sessionBroadcast?.postMessage({event:'changed'})}catch{}}
const raw=async(url,opts={})=>{
 if(sessionInvalidated){const e=Error('当前登录已失效，请重新登录。');e.status=401;throw e}
 const headers=new Headers(opts.headers||{});let body=opts.body;try{const target=new URL(url,location.href);if(authenticatedActor&&target.origin===location.origin&&target.pathname.startsWith('/api/')&&!['/api/auth/setup','/api/auth/login','/api/auth/register'].includes(target.pathname))headers.set('X-ClassLens-Actor',authenticatedActor)}catch{}
 if(body&&typeof body==='object'&&!(body instanceof FormData)&&!(body instanceof Blob)&&!(body instanceof ArrayBuffer)){headers.set('Content-Type','application/json');body=JSON.stringify(body)}
 const {rawResponse,...fetchOptions}=opts;
 const res=await fetch(url,{...fetchOptions,body,headers,credentials:'same-origin',cache:'no-store'});
 if(!res.ok){let msg='操作未完成（'+res.status+'）',code='';try{const j=await res.json();msg=j.error||j.message||msg;code=j.code||''}catch{}const e=new Error(msg);e.status=res.status;e.code=code;if(code==='EXPECTED_ACCOUNT_MISMATCH'&&document.body.classList.contains('cl-authenticated'))invalidateSession();throw e}
 return rawResponse?res:(res.headers.get('content-type')||'').includes('application/json')?res.json():res;
};

// Account preferences are authoritative on the authenticated service, never inherited from the previous browser user.
const preferenceState=(()=> {
 let owner=null,epoch=0,ready=false,cache={},tail=Promise.resolve();
 const clone=x=>x===undefined?undefined:JSON.parse(JSON.stringify(x));
 function reset(){++epoch;owner=null;ready=false;cache={};tail=Promise.resolve()}
 async function load(user){
  reset();owner=String(user?.user_id||'');if(!owner)throw Error('未确认当前账号，无法读取偏好');
  const generation=epoch,result=await raw('/api/auth/preferences');
  if(generation!==epoch||!owner)throw Error('账号已切换，请重新登录');
  if(String(result.ownerId||'')!==owner)throw Error('账号已切换，请重新登录');
  if(!result||!result.preferences||typeof result.preferences!=='object')throw Error('偏好服务返回格式错误');
  cache=clone(result.preferences);ready=true;return clone(cache)
 }
 function read(key,fallback){return clone(ready&&Object.hasOwn(cache,key)?cache[key]:fallback)}
 function save(key,value){
  if(!ready||!owner)return Promise.reject(Error('当前账号偏好尚未成功读取，请重新登录后再保存'));
  const generation=epoch,who=owner,data=clone(value);
  const commit=async()=>{
   if(generation!==epoch||!ready||owner!==who)throw Error('账号已切换，本次偏好未保存');
   const active=await raw('/api/auth/status');
   if(!active.authenticated||String(active.user?.user_id)!==who){invalidateSession();throw Error('当前账号已退出或切换，本次偏好未保存')}
   const result=await raw('/api/auth/preferences',{method:'PUT',body:{key,value:data,expectedUserId:who}});
   if(generation!==epoch||owner!==who)throw Error('账号已切换');
   if(!result?.ok||result.key!==key||!Object.hasOwn(result,'value'))throw Error('服务器没有确认本次偏好保存');
   cache[key]=clone(result.value);return clone(result.value)
  };
  const task=tail.catch(()=>{}).then(commit).catch(e=>{if(e.status===401)invalidateSession();throw e});tail=task.catch(()=>{});return task
 }
 return {load,read,save,reset,isReady:()=>ready,userId:()=>owner}
})();
window.ClassLensPreferences=preferenceState;
window.classlensFetch=async(url,opts={})=>{
 try{return await raw(url,opts)}catch(e){if(e.status===401&&document.body.classList.contains('cl-authenticated'))invalidateSession();throw e}
};
const el=(tag,txt,cls)=>{const x=document.createElement(tag);if(txt!==undefined)x.textContent=txt;if(cls)x.className=cls;return x};
const input=(form,label,name,{type='text',required=true,minlength,placeholder,textarea=false,value}={})=>{
 const wrap=el('label',label);const x=el(textarea?'textarea':'input',undefined,'input');x.name=name;if(!textarea)x.type=type;x.required=required;if(minlength)x.minLength=minlength;if(placeholder)x.placeholder=placeholder;if(value!==undefined)x.value=value;
 if(type==='password')x.autocomplete='current-password';wrap.append(x);form.append(wrap);return x
};
const button=(txt,fn,cls='btn btn-primary')=>{const b=el('button',txt,cls);b.type='button';b.onclick=fn;return b};

let setupToken=typeof window.__classlensSetupToken==='string'?window.__classlensSetupToken:'';try{delete window.__classlensSetupToken}catch{};if(/^[a-f0-9]{64}$/.test(setupToken))document.documentElement.dataset.nativeSetupAuthorized='true';
const authStyle=el('link');authStyle.rel='stylesheet';authStyle.href='./auth-ui.css';document.head.append(authStyle);
const ROLE_LABELS={school_admin:'校方管理员',grade_lead:'年级组长',homeroom_teacher:'班级管理员',subject_teacher:'学科教师',teacher:'学科教师（原有账号）'};
const STATUS_LABELS={pending:'待审核',enabled:'已启用',rejected:'已驳回',disabled:'已停用'};
const MANAGER_ROLES={school_admin:['grade_lead','homeroom_teacher','subject_teacher'],grade_lead:['homeroom_teacher','subject_teacher'],homeroom_teacher:['subject_teacher']};
const arrays=x=>Array.isArray(x)?x:[];
const accountStatus=x=>x.status||(x.disabled?'disabled':'enabled');
const roleText=r=>ROLE_LABELS[r]||r||'—';
const scopeText=x=>arrays(x).includes('*')?'全部授权范围':arrays(x).join('、')||'—';
function feedback(form){
 const msg=el('p','','cl-admin-message');msg.setAttribute('role','status');form.append(msg);return (text,error=false)=>{msg.textContent=text;msg.classList.toggle('error',error)}
}
function labeledSelect(form,label,name,items,value=''){
 const wrap=el('label',label),x=el('select',undefined,'select');x.name=name;x.required=true;for(const [v,n] of items){const o=el('option',n);o.value=v;if(v===value)o.selected=true;x.append(o)}wrap.append(x);form.append(wrap);return x
}

function authIcon(kind){
 const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.setAttribute('class','cl-auth-icon');
 const add=(d,cls='')=>{const p=document.createElementNS(ns,'path');p.setAttribute('d',d);if(cls)p.setAttribute('class',cls);svg.append(p)};
 if(kind==='eye'){add('M2.4 12s3.5-6.2 9.6-6.2S21.6 12 21.6 12s-3.5 6.2-9.6 6.2S2.4 12 2.4 12Z');add('M14.8 12a2.8 2.8 0 1 1-5.6 0 2.8 2.8 0 0 1 5.6 0Z','cl-eye-pupil');add('M4.2 4.2l15.6 15.6','cl-eye-slash')}
 else if(kind==='sun'){add('M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M19 5l-1.5 1.5m-11 11L5 19')}
 else if(kind==='moon'){add('M20.8 15.1A8.7 8.7 0 0 1 9 3.2 9 9 0 1 0 20.8 15.1Z')}
 else if(kind==='grade_lead'){add('M9 3h6v5H9zM3 16h6v5H3zm12 0h6v5h-6zM12 8v4m-6 4v-4h12v4')}
 else if(kind==='homeroom_teacher'){add('M15.4 7.2a3.4 3.4 0 1 1-6.8 0 3.4 3.4 0 0 1 6.8 0ZM6 19v-1.7a5.9 5.9 0 0 1 5.9-5.9h.2a5.9 5.9 0 0 1 5.9 5.9V19M7.2 5.7a2.7 2.7 0 1 0-2.8 4.5 M16.8 5.7a2.7 2.7 0 1 1 2.8 4.5M2.5 17.2a4.6 4.6 0 0 1 3.3-4.6m15.7 4.6a4.6 4.6 0 0 0-3.3-4.6')}
 else {add('M3 5.2c3.6-.8 6.3-.1 9 2 2.7-2.1 5.4-2.8 9-2v13.7c-3.6-.8-6.3-.1-9 2-2.7-2.1-5.4-2.8-9-2zM12 7.2v13.7M6 9l3 .8m6 0 3-.8')}
 return svg
}
function liquidMove(group,index,{instant=false,initial=false}={}){
 const previous=Number(group.dataset.liquidCurrent??index);group.dataset.liquidCurrent=String(index);
 if(group.clLiquidTimer)clearTimeout(group.clLiquidTimer);
 if(instant||initial){group.dataset.liquidInstant='true';group.dataset.moving='false'}
 else {delete group.dataset.liquidInstant;group.dataset.moving=String(previous!==index);group.clLiquidTimer=setTimeout(()=>{group.dataset.moving='false'},125)}
 group.style.setProperty('--liquid-index',String(index))
}
function rolePicker(form,label,name,items,value=''){
 const field=el('fieldset',undefined,'cl-auth-role-field');field.append(el('legend',label));
 // Native select remains the single canonical form value. Cards are the interactive, accessible controls.
 const select=el('select',undefined,'cl-auth-role-select');select.name=name;select.required=true;select.tabIndex=-1;select.setAttribute('aria-hidden','true');
 for(const [v,n] of items){const o=el('option',n);o.value=v;if(v===value)o.selected=true;select.append(o)}
 const group=el('div',undefined,'cl-auth-role-grid');group.setAttribute('role','radiogroup');group.setAttribute('aria-label',label);group.style.setProperty('--liquid-count',String(items.length));group.append(el('span',undefined,'cl-auth-liquid-indicator'));
 const roles=items.map(([v,title])=>{const b=button(undefined,()=>choose(v,false),'cl-auth-role-card');b.setAttribute('role','radio');b.setAttribute('aria-label',title);b.append(authIcon(v),el('span',title,'cl-role-title'));group.append(b);return [v,b]});
 const description=el('p','','cl-auth-role-desc');let instant=false;
 const descriptions={grade_lead:'组织所在年级及下属班级的教学管理。',homeroom_teacher:'专注本班学生、班务与成绩审批。',subject_teacher:'管理本人获授权班级的对应学科。'};
 function sync(initial=false){const i=Math.max(0,roles.findIndex(([v])=>v===select.value));for(const [v,b] of roles){const yes=v===select.value;b.setAttribute('aria-checked',String(yes));b.tabIndex=yes?0:-1}description.textContent=descriptions[select.value]||'请先确认所属岗位及授权范围。';liquidMove(group,i,{instant,initial});instant=false}
 function choose(v,keyboard){if(select.value===v)return;instant=keyboard;select.value=v;select.dispatchEvent(new Event('change',{bubbles:true}));if(keyboard)roles.find(x=>x[0]===v)?.[1].focus()}
 select.addEventListener('change',()=>sync());
 group.addEventListener('keydown',e=>{const key=e.key;if(!['ArrowRight','ArrowDown','ArrowLeft','ArrowUp','Home','End'].includes(key))return;e.preventDefault();const i=Math.max(0,roles.findIndex(([v])=>v===select.value));const next=key==='Home'?0:key==='End'?items.length-1:(i+(['ArrowRight','ArrowDown'].includes(key)?1:-1)+items.length)%items.length;choose(roles[next][0],true)});
 field.append(select,group,description);form.append(field);sync(true);return select
}
function wireAuthSheen(panel){
 if(matchMedia('(prefers-reduced-motion: reduce)').matches||!matchMedia('(pointer: fine)').matches)return;
 const light=el('span',undefined,'cl-auth-sheen');light.setAttribute('aria-hidden','true');panel.append(light);
 let frame=0,x=0,y=0;const paint=()=>{frame=0;light.style.transform='translate3d('+(x-110)+'px,'+(y-110)+'px,0)';light.dataset.active='true'};
 panel.addEventListener('pointermove',e=>{const r=panel.getBoundingClientRect();x=e.clientX-r.left;y=e.clientY-r.top;if(!frame)frame=requestAnimationFrame(paint)},{passive:true});
 panel.addEventListener('pointerleave',()=>{if(frame){cancelAnimationFrame(frame);frame=0}light.dataset.active='false'},{passive:true})
}
function pwInput(form,label,name,{newPassword=false,required=true}={}){
 const field=input(form,label,name,{type:'password',placeholder:newPassword?'至少 3 个字符（建议 12+）':'请输入密码',required});
 field.maxLength=256;field.autocomplete=newPassword?'new-password':'current-password';if(newPassword)field.minLength=3;
 const wrap=el('span',undefined,'cl-pw-wrap');field.parentElement.replaceChild(wrap,field);wrap.append(field);
 const toggle=button(undefined,()=>{const show=field.type==='password';field.type=show?'text':'password';toggle.title=show?'隐藏'+label:'显示'+label;toggle.setAttribute('aria-pressed',String(show));toggle.setAttribute('aria-label',show?'隐藏'+label:'显示'+label)},'cl-pw-toggle');toggle.setAttribute('aria-pressed','false');toggle.setAttribute('aria-label','显示'+label);toggle.title='显示'+label;toggle.append(authIcon('eye'));wrap.append(toggle);return field
}
function weakPassword(value,userName=''){
 const normalized=value.normalize('NFKC').toLowerCase().trim(), compact=normalized.replace(/[\s\p{P}\p{S}]/gu,'');
 const common=/^(?:password|passw0rd|p@ssw0rd|qwerty|qwertyuiop|admin|administrator|classlens|letmein|welcome|iloveyou|abc123|123456|111111|changeme|default|passwordpassword)(?:[\d\p{P}\p{S}])*$/u;
 const userCompact=userName.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,''),userBase=userCompact.replace(/\d+$/,'');const weakId=!!userCompact&&(compact===userCompact||!!userBase&&compact.replace(/\d+$/,'')===userBase);
 return !compact||common.test(normalized)||common.test(compact)||!!weakId||
    /^(.{1,12})\1+$/u.test(compact)||/^(?:[0-9]{3,}|[a-z]+)$/u.test(compact)&&
     ['012345678901234567890123456789','987654321098765432109876543210','abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz','zyxwvutsrqponmlkjihgfedcbazyxwvutsrqponmlkjihgfedcba','qwertyuiopasdfghjklzxcvbnm'].some(x=>x.includes(compact))||
    /^(?:1234567890|0987654321|123456789|987654321|qwertyuiop|asdfghjkl|9876543210)(?:[0-9a-z]{0,12})$/u.test(compact);
}
function passwordPair(form,{name='password',label='密码',confirmName='confirmPassword'}={}){
 const field=pwInput(form,label,name,{newPassword:true});const hints=el('div',undefined,'cl-password-hints');
 const row=el('div',undefined,'cl-strength-row'),track=el('div',undefined,'cl-strength-track'),fill=el('div',undefined,'cl-strength-fill'),strength=el('span','尚未输入','cl-strength-text');
 track.setAttribute('role','progressbar');track.setAttribute('aria-label','密码强度');track.setAttribute('aria-valuemin','0');track.setAttribute('aria-valuemax','3');track.setAttribute('aria-valuenow','0');track.append(fill);row.append(track,strength);hints.append(row);
 const rules=el('ul',undefined,'cl-rule-list'),lengthRule=el('li','至少3个字符'),weakRule=el('li','避免常见弱密码'),repeatRule=el('li','两次密码一致');rules.append(lengthRule,weakRule,repeatRule);hints.append(rules);const advice=el('p','建议使用至少 12 个字符的独立密码。3–11 个字符的密码安全风险较高，不适合学校正式使用。','cl-password-advice');hints.append(advice);form.append(hints);
 const repeat=pwInput(form,'确认密码',confirmName,{newPassword:true});
 function update(){
  const p=field.value,validLength=Array.from(p).length>=3&&p.length<=256,long=Array.from(p).length>=12&&p.length<=256,uncommon=!!p.trim()&&!weakPassword(p,form.elements.username?.value||''),match=p.length>0&&p===repeat.value;
  let level=0;if(p){const varied=[/[a-z]/i.test(p),/\d/.test(p),/[^a-zA-Z0-9\s]/.test(p),/\s/.test(p)].filter(Boolean).length;level=long&&uncommon?(p.length>=16||varied>=3?3:2):1}
  const names=['尚未输入','弱 · 建议增强','中 · 可进一步增强','强 · 强度良好'];strength.textContent=names[level];hints.dataset.strength=String(level);fill.style.transform='scaleX('+(level/3)+')';track.setAttribute('aria-valuenow',String(level));
  for(const [node,good,entered] of [[lengthRule,validLength,!!p],[weakRule,uncommon,!!p],[repeatRule,match,!!repeat.value]]){node.classList.toggle('good',good);node.classList.toggle('bad',entered&&!good)}
  repeat.setCustomValidity(repeat.value&&!match?'两次输入的密码不一致。':'');
 }
 field.addEventListener('input',update);repeat.addEventListener('input',update);form.elements?.username?.addEventListener('input',update);update();
 return {field,repeat,validate(){update();if(Array.from(field.value).length<3||field.value.length>256)return '请设置 3–256 个字符的密码（建议至少 12 个字符）。';if(!field.value.trim()||weakPassword(field.value,form.elements.username?.value||''))return '该密码过于常见或容易猜测，请更换长口令。';if(field.value!==repeat.value)return '两次输入的密码不一致。';return '';}}
}
function usernameInput(form,placeholder='2–48 位字母、数字或 _ . -',label='账号'){
 const x=input(form,label,'username',{placeholder});x.minLength=2;x.maxLength=48;x.autocomplete='username';
 const valid=()=>x.setCustomValidity(x.value&&!/^[\p{L}\p{N}_.-]{2,48}$/u.test(x.value.trim().normalize('NFKC'))?'请输入 2–48 位字母、数字、点、下划线或连字符。':'');x.addEventListener('input',valid);return x
}
function scopedOptions(data,actor){
 const rawGrades=arrays(data.grades),classes=arrays(data.classes),subjects=arrays(data.subjects),unassignedClasses=arrays(data.unassignedClasses);
 if(!actor||actor.role_code==='school_admin')return {grades:rawGrades,classes,subjects,unassignedClasses};
 const cls=arrays(actor.allowed_classes),sub=arrays(actor.allowed_subjects),allowClass=c=>cls.includes('*')||cls.includes(c),allowSubject=s=>sub.includes('*')||sub.includes(s);
 return {grades:rawGrades.map(g=>({...g,classes:arrays(g.classes).filter(allowClass)})).filter(g=>g.classes.length),classes:classes.filter(allowClass),subjects:subjects.filter(allowSubject),unassignedClasses:unassignedClasses.filter(allowClass)};
}

function scopePicker(form,role,options,preset={}){
 const holder=el('div',undefined,'cl-scope-picker');form.append(holder);
 const grades=arrays(options.grades).filter(g=>g.grade_name&&arrays(g.classes).length);
 const grouped=grades.flatMap(g=>g.classes.map(cls=>({cls,grade:g.grade_name})));
 const chosen=new Set(arrays(preset.allowed_classes)),chosenSubs=new Set(arrays(preset.allowed_subjects));
 let gradeSelect=null,checks=[],subChecks=[],roleValue='';
 const line=(label,choices,multiple,selected)=>{const fieldset=el('fieldset'),legend=el('legend',label),list=el('div',undefined,'cl-checks');fieldset.append(legend,list);const items=[];
   for(const [value,text] of choices){const labelEl=el('label',undefined,'cl-choice'),check=el('input');check.type=multiple?'checkbox':'radio';check.name=multiple?(label.includes('学科')?'scopeSubject':'scopeClasses'):'scopeClass';check.value=value;check.checked=selected.has(value);labelEl.append(check,el('span',text));list.append(labelEl);items.push(check)}
   if(!items.length)list.append(el('span','暂无可选项，请先联系校方配置授权范围。','cl-scope-note'));holder.append(fieldset);return items
 };
 function render(){
   holder.replaceChildren();gradeSelect=null;checks=[];subChecks=[];roleValue=typeof role==='string'?role:role.value;
   if(roleValue==='grade_lead'){
     gradeSelect=labeledSelect(holder,'申请 / 授权年级','scopeGrade',[['','请选择年级'],...grades.map(g=>[g.grade_name,g.grade_name+' · '+g.classes.length+' 个班级'])],arrays(preset.allowed_grades)[0]||'');
     holder.append(el('p','年级组长授予该年级已登记的全部班级；不允许选择其他年级。','cl-scope-note'));
   }else if(roleValue==='homeroom_teacher'){
     const initial=arrays(preset.allowed_grades)[0]||grouped.find(c=>chosen.has(c.cls))?.grade||'';
     gradeSelect=labeledSelect(holder,'先选择所属年级','scopeGrade',[['','请选择年级'],...grades.map(g=>[g.grade_name,g.grade_name+' · '+g.classes.length+' 个班级'])],initial);
     const note=el('p','','cl-scope-note');holder.append(note);
     const showClasses=()=>{holder.querySelector('[data-cl-grade-members]')?.remove();checks=[];const g=grades.find(x=>x.grade_name===gradeSelect.value);if(!g){note.textContent='先选择年级，随后显示该年级可申请的班级。';return}
      note.textContent='班级管理员仅能管理所选班级，由对应年级组长审核。';
      checks=line('再选择授权班级（单选）',g.classes.map(c=>[c,c]),false,chosen);holder.lastElementChild.dataset.clGradeMembers='true'
     };gradeSelect.addEventListener('change',showClasses);showClasses();
   }else{
     checks=line('授权班级（可多选）',grouped.map(c=>[c.cls,c.grade+' · '+c.cls]),true,chosen);
     if(roleValue==='subject_teacher'||roleValue==='teacher')subChecks=line('授权学科（可多选）',arrays(options.subjects).map(s=>[s,s]),true,chosenSubs);
   }
 }
 if(typeof role!=='string')role.addEventListener('change',render);render();
 return {payload(){
  if(roleValue==='grade_lead'){
    const g=grades.find(v=>v.grade_name===gradeSelect?.value);if(!g)throw Error('请选择申请或授权年级。');return {allowed_grades:[g.grade_name],allowed_classes:g.classes.slice(),allowed_subjects:[]}
  }
  if(roleValue==='homeroom_teacher'&&!gradeSelect?.value)throw Error('请先选择所属年级，再选择班级。');
  const selected=checks.filter(x=>x.checked).map(x=>x.value),subjects=subChecks.filter(x=>x.checked).map(x=>x.value),selectedGrades=[...new Set(grouped.filter(c=>selected.includes(c.cls)).map(c=>c.grade))];
  if(!selected.length||roleValue==='homeroom_teacher'&&selected.length!==1)throw Error('请选择有效的授权班级。');
  if((roleValue==='subject_teacher'||roleValue==='teacher')&&!subjects.length)throw Error('请选择至少一个授权学科。');
  return {allowed_classes:selected,allowed_subjects:subjects,allowed_grades:selectedGrades}
 }};
}

let sessionTimer=null,sessionChecking=false,sessionInvalidated=false,sessionSignature='';
function scopeSignature(u){return JSON.stringify([u?.user_id,u?.role_code,u?.scope_revision,[...arrays(u?.allowed_classes)].sort(),[...arrays(u?.allowed_subjects)].sort(),[...arrays(u?.allowed_grades)].sort()])}
function invalidateSession(){
 if(sessionInvalidated)return;sessionInvalidated=true;
 if(sessionTimer)clearInterval(sessionTimer);
 preferenceState.reset();authenticatedActor=null;sessionCheckNow=null;
 document.body.classList.remove('cl-authenticated');
 // Remove displayed sensitive records immediately; fresh load discards all in-memory state.
 for(const sel of ['#page-root','#sidebar','.topbar','#cmd-results','#global-search-results','#v41-tip'])document.querySelectorAll(sel).forEach(e=>e.replaceChildren());
 window.fluid?.closeCommandPalette();document.getElementById('notif-popover')?.remove();
 document.querySelectorAll('dialog[open]').forEach(d=>{try{d.close()}catch{}d.remove()});
 location.reload()
}
async function verifyCurrent(){
 const actor=authenticatedActor,signature=sessionSignature;
 if(!actor||sessionInvalidated)throw Error('当前登录已失效，请重新登录。');
 try{
  const current=await raw('/api/auth/status');
  if(actor!==authenticatedActor||signature!==sessionSignature||!current?.authenticated||!current.user||scopeSignature(current.user)!==signature){invalidateSession();throw Error('当前登录或授权已变化，请重新登录。')}
  return current.user;
 }catch(e){if(e.status===401||e.code==='EXPECTED_ACCOUNT_MISMATCH')invalidateSession();throw e}
}
function startSessionMonitor(user){
 sessionSignature=scopeSignature(user);if(sessionTimer)clearInterval(sessionTimer);
 const check=async()=>{
  if(sessionChecking||sessionInvalidated||!document.body.classList.contains('cl-authenticated'))return;
  sessionChecking=true;try{const st=await raw('/api/auth/status');if(st?.authenticated===false||st?.authenticated===true&&st.user&&scopeSignature(st.user)!==sessionSignature)invalidateSession()}catch(e){if(e.status===401)invalidateSession()}finally{sessionChecking=false}
 };
 sessionCheckNow=check;sessionTimer=setInterval(check,15000);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)check()},{passive:true});
}
let auth;
const authHost=()=>{
 if(auth?.isConnected)return auth;
 auth=el('div');auth.id='cl-auth';auth.setAttribute('role','dialog');auth.setAttribute('aria-modal','true');auth.setAttribute('aria-label','登录班镜');document.body.append(auth);auth.dataset.paused=String(document.hidden);document.addEventListener('visibilitychange',()=>{auth.dataset.paused=String(document.hidden)},{passive:true});return auth;
};

function authShell(host){
 host.replaceChildren();host.classList.remove('cl-auth-leaving');const shell=el('div',undefined,'cl-auth-shell'),art=el('aside',undefined,'cl-auth-art'),brand=el('div',undefined,'cl-auth-brand');
 const brandText=el('span','班镜 ClassLens');brandText.append(el('small','TEACHING WORKSPACE'));brand.append(el('span','班','cl-auth-brand-mark'),brandText);art.append(brand);
 const copy=el('div',undefined,'cl-auth-art-copy');copy.append(el('div','教育工作空间','cl-auth-caption'),el('h2','让进步，有迹可循。'),el('p','清晰管理班级、学情与教学日常，让每一次认真都被看见。'));art.append(copy);
 const ill=el('img');ill.src='./auth-campus.svg';ill.alt='水晶书、铅笔、透明棱镜与知识轨迹组成的原创教育玻璃插画';art.append(ill,el('div','本机数据 · 授权访问 · 安心教学','cl-auth-art-note'));
 const panel=el('section',undefined,'cl-auth-panel');shell.append(art,panel);host.append(shell);
 const isDark=()=>host.dataset.authAppearance?host.dataset.authAppearance==='dark':document.documentElement.dataset.v45Dark==='true'||document.documentElement.dataset.v4Theme==='dark';
 const theme=button(undefined,()=>{host.dataset.authAppearance=isDark()?'light':'dark';syncTheme()},'cl-auth-theme');
 function syncTheme(){const dark=isDark(),name='切换为'+(dark?'浅色':'深色')+'登录外观';theme.replaceChildren(authIcon(dark?'sun':'moon'));theme.setAttribute('aria-label',name);theme.title=name}
 panel.append(theme);syncTheme();wireAuthSheen(panel);return panel
}

function contactInput(form,optional=false){
 const field=input(form,optional?'手机号或邮箱（选填）':'手机号或邮箱','contact',{placeholder:'大陆手机号或邮箱地址',required:!optional});
 field.maxLength=254;field.autocomplete='off';field.autocapitalize='none';
 return field;
}
function sendCode(form,address,msg,current){
 const action=button('获取验证码',async()=>{
  if(!address.reportValidity()||(current&&!current.reportValidity()))return;
  action.disabled=true;msg.textContent='正在请求验证码…';
  try{
   const result=await raw('/api/auth/code',{method:'POST',body:{contact:address.value.trim(),purpose:current?'bind':'reset',currentPassword:current?.value}});
   msg.textContent=result.message;
   setTimeout(()=>{action.disabled=false},60000);
  }catch(err){msg.textContent=err.message;action.disabled=false}
 },'btn btn-ghost cl-code-send');
 const code=input(form,'验证码','code',{placeholder:'6 位数字'});
 code.inputMode='numeric';code.autocomplete='one-time-code';code.maxLength=6;code.pattern='[0-9]{6}';
 form.append(action);
 return action;
}
function passwordRecovery(form,host,render){
 const address=contactInput(form),msg=el('div');msg.setAttribute('role','alert');
 sendCode(form,address,msg);
 const pair=passwordPair(form,{name:'newPassword',label:'新密码'});
 const submit=el('button','重置密码','btn btn-primary');submit.type='submit';
 form.append(msg,submit);
 host.append(button('返回登录',()=>render('login'),'btn btn-ghost cl-back-login'));
 form.onsubmit=async e=>{
  e.preventDefault();const invalid=pair.validate();if(invalid){msg.textContent=invalid;return}
  submit.disabled=true;
  try{
   await raw('/api/auth/reset',{method:'POST',body:Object.fromEntries(new FormData(form))});
   form.replaceChildren(el('p','密码已重置，请用新密码登录。','cl-auth-success'));
  }catch(err){msg.textContent=err.message;submit.disabled=false}
 };
 address.focus();
}
async function contactSettings(){
 if(document.getElementById('cl-contact-dialog'))return;
 let data;
 try{data=await raw('/api/auth/contact')}catch(err){alert(err.message);return}
 const d=el('dialog',undefined,'cl-rbac cl-contact-dialog');d.id='cl-contact-dialog';d.setAttribute('aria-label','找回方式');
 const form=el('form'),msg=el('p','','section-sub');msg.setAttribute('role','status');
 d.append(el('h2','找回方式','section-title'),el('p',data.verified?'此联系方式已验证，可用于找回密码。':'联系方式验证后才能找回密码。未验证时仍可用已登记的手机号或邮箱和密码登录。','section-sub'),form);
 const contact=contactInput(form);contact.value=data.address;
 if(!data.configured){contact.readOnly=true;msg.textContent='尚未配置短信或邮件发送服务。如忘记密码，请联系上级管理员。'}
 else{
  const current=pwInput(form,'当前密码','currentPassword');
  sendCode(form,contact,msg,current);
  const submit=el('button','验证并保存','btn btn-primary');submit.type='submit';form.append(submit);
  form.onsubmit=async e=>{
   e.preventDefault();submit.disabled=true;
   try{
    await raw('/api/auth/contact',{method:'POST',body:Object.fromEntries(new FormData(form))});
    alert('已验证。请重新登录以应用新的找回方式。');
    await raw('/api/auth/logout',{method:'POST'});location.reload()
   }catch(err){msg.textContent=err.message;submit.disabled=false}
  };
 }
 form.append(msg,button('关闭',()=>d.close(),'btn btn-ghost'));
 d.onclose=()=>d.remove();document.body.append(d);d.showModal();
}
function markWorkspace(user){
 document.body.classList.toggle('cl-offline',!!user.offline);
 if(user.offline){
  const exit=document.querySelector('button[onclick*="ClassLensAuth.logout"]');
  if(exit){exit.textContent='网页数据';exit.onclick=()=>window.showWebInfo()}
 }
}
const authenticate=(status)=>new Promise(resolve=>{
 const host=authHost();host.hidden=false;const setup=!!status.needsSetup;
 let renderSeq=0;const panel=authShell(host),heading=el('header',undefined,'cl-auth-heading'),tabs=setup?null:el('div',undefined,'cl-auth-switch'),modeHost=el('div',undefined,'cl-auth-mode');
 panel.append(heading);const tabItems=[];
 if(tabs){tabs.setAttribute('aria-label','登录或注册');tabs.style.setProperty('--liquid-count','2');tabs.append(el('span',undefined,'cl-auth-liquid-indicator'));for(const [m,title] of [['login','账号登录'],['register','注册申请']]){const b=button(title,e=>{if(b.getAttribute('aria-pressed')!=='true')render(m,'',e.detail===0)},'');tabItems.push([m,b]);tabs.append(b)}panel.append(tabs)}
 panel.append(modeHost);
 const render=async(mode='login',savedUsername='',keyboard=false)=>{
  const seq=++renderSeq;
  heading.replaceChildren(el('div',setup?'校方初始化':'教师与班主任工作台','cl-auth-kicker'),el('h1',setup?'建立学校管理员账号':mode==='register'?'申请年级组长账号':mode==='recover'?'找回密码':'欢迎回来'),el('p',setup?'仅首次使用，由获授权的校方管理人员初始化；此后所有教学账号按层级开通。':mode==='register'?'选择负责的年级，提交后由校方管理员审核。':mode==='recover'?'请使用已验证的手机号或邮箱接收验证码。':'使用手机号、邮箱或昵称登录。','section-sub'));
  if(tabs){for(const [m,b] of tabItems)b.setAttribute('aria-pressed',String(mode===m));liquidMove(tabs,mode==='register'?1:0,{instant:keyboard,initial:seq===1})}
  modeHost.dataset.keyboard=String(keyboard);modeHost.replaceChildren();
  if(seq>1&&!keyboard&&!matchMedia('(prefers-reduced-motion: reduce)').matches){modeHost.getAnimations().forEach(a=>a.cancel());modeHost.animate([{opacity:.62,transform:'translateY(3px)'},{opacity:1,transform:'translateY(0)'}],{duration:210,easing:'cubic-bezier(.2,.8,.2,1)'})}
  const form=el('form');form.id='cl-auth-form';form.dataset.authMode=setup?'setup':mode;if(setup||mode==='register')form.className='cl-auth-form-grid';modeHost.append(form);
  if(mode==='recover'){passwordRecovery(form,modeHost,render);return}
  const username=setup||mode==='register'?usernameInput(form,'2–48 位字母、数字、汉字或 _ . -','登录昵称'):input(form,'手机号 / 邮箱 / 昵称','username',{placeholder:'请输入手机号、邮箱或登录昵称'});
  username.value=savedUsername;username.autocomplete='username';username.autocapitalize='none';
  if(setup||mode==='register')contactInput(form,setup);
  if(mode==='register'&&!setup)input(form,'真实姓名','displayName',{placeholder:'请输入姓名'});
  let pass,pair;
  if(setup||mode==='register'){pair=passwordPair(form);pass=pair.field}
  else pass=pwInput(form,'密码','password');
  let role,scope,registrationReady=true;
  if(setup){
   input(form,'管理员姓名','displayName',{placeholder:'请输入姓名'});
   input(form,'学校名称','organization',{placeholder:'请输入学校名称'});
   input(form,'年级名称','gradeName',{placeholder:'例如：初一年级'});
   input(form,'负责的班级','classNames',{placeholder:'多个班级用逗号或换行分隔',textarea:true});
  }else if(mode==='register'){
   role='grade_lead';const fixedRole=el('input');fixedRole.type='hidden';fixedRole.name='role_code';fixedRole.value=role;form.append(fixedRole);
   const pending=el('p','正在读取学校已设定的年级、班级和学科…','section-sub');form.append(pending);
   let data;
   try{data=await raw('/api/auth/registration-options')}catch(err){if(seq===renderSeq){pending.textContent=err.message||'暂时无法读取申请选项，请稍后再试。';modeHost.append(button('重新读取',()=>render('register'),'btn btn-ghost'))}return}
   if(seq!==renderSeq)return;pending.remove();const options=scopedOptions(data,null);registrationReady=options.grades.length>0;
   if(!registrationReady){
    const empty=el('section',undefined,'cl-auth-registration-empty');empty.setAttribute('role','status');
    empty.append(el('strong',options.classes.length?'学校尚未建立年级归属':'学校尚未配置教学班级'));
    empty.append(el('p',options.classes.length?'已登记 '+options.classes.length+' 个班级，但没有可申请的年级。请联系校方管理员登录，在「账号与权限 → 年级与班级归属」中完成配置后再注册。':'请联系校方管理员完成班级和年级配置后再注册。目前无法提交账号申请。'));
    empty.append(button('重新读取配置',()=>render('register'),'btn btn-ghost'));form.append(empty)
   }
   scope=scopePicker(form,role,options);
  }
  const msg=el('div');msg.setAttribute('role','alert');form.append(msg);
  const submitLabel=setup?'建立管理员账号':mode==='register'?'提交注册申请':'登录',submit=el('button',submitLabel,'btn btn-primary');submit.type='submit';submit.disabled=!registrationReady;form.append(submit);
  if(mode!=='register'){
   const actions=el('div',undefined,'cl-auth-tools');
   if(!setup)actions.append(button('忘记密码',()=>render('recover'),'cl-auth-text'));
   const local=button('离线使用',async()=>{
    local.disabled=true;submit.disabled=true;
    try{
     await raw('/api/auth/offline',{method:'POST',body:{}});
     announceSessionChange();location.reload();
    }catch(e){msg.textContent=e.message;local.disabled=false;submit.disabled=false}
   },'cl-auth-text');
   actions.append(local);modeHost.append(actions);
  }
  modeHost.append(el('p',mode==='register'?'仅开放年级组长申请。其他教学账号请联系管理员开通。':'离线使用无需账号。数据单独保存在这台电脑，同一 Windows 用户可直接打开。','cl-auth-policy'));
  form.addEventListener('submit',async e=>{
   e.preventDefault();msg.textContent='';const error=pair?.validate();if(error){msg.textContent=error;return}
   let payload=Object.fromEntries(new FormData(form));
   try{
    if(setup){payload.classNames=String(payload.classNames||'').split(/[,，\n]+/).map(x=>x.trim()).filter(Boolean);if(setupToken)payload.setupToken=setupToken}
    if(mode==='register'&&!setup){Object.assign(payload,scope.payload());delete payload.scopeClass;delete payload.scopeClasses;delete payload.scopeSubject;delete payload.scopeGrade;}
   }catch(err){msg.textContent=err.message;return}
   submit.disabled=true;submit.setAttribute('aria-busy','true');submit.classList.add('cl-auth-busy');submit.textContent=setup?'正在建立账号…':mode==='register'?'正在提交申请…':'正在登录…';
   try{
    const output=await raw(setup?'/api/auth/setup':mode==='register'?'/api/auth/register':'/api/auth/login',{method:'POST',body:payload});
    if(!setup&&mode==='register'){
     if(!output?.ok||output.status!=='pending')throw Error('无法确认注册申请，请联系管理员。');
     if(seq!==renderSeq)return;
     form.replaceChildren();const success=el('p','申请已提交，当前状态为「待审核」。请等待对应上级开通账号，审核通过后才能登录。','cl-auth-success');success.setAttribute('role','status');form.append(success,button('返回登录',()=>render('login',payload.username)));
     return
    }
    const st=await raw('/api/auth/status');if(!st.authenticated||!st.user)throw Error('无法确认登录状态，请重新登录');
    setupToken='';delete document.documentElement.dataset.nativeSetupAuthorized;pass.value='';if(pair)pair.repeat.value='';authenticatedActor=String(st.user.user_id);document.body.classList.add('cl-authenticated');startSessionMonitor(st.user);announceSessionChange();resolve(st.user);
    const hide=()=>{host.hidden=true;host.replaceChildren();host.classList.remove('cl-auth-leaving')};
    if(matchMedia('(prefers-reduced-motion: reduce)').matches)hide();else{host.classList.add('cl-auth-leaving');setTimeout(hide,185)}
   }catch(err){if(seq!==renderSeq)return;msg.textContent=err.message||'操作失败，请重试';submit.disabled=false;submit.removeAttribute('aria-busy');submit.classList.remove('cl-auth-busy');submit.textContent=submitLabel;if(mode==='login'&&!setup){pass.value='';pass.focus()}}
  });
  username.focus();
 };
 render(setup?'setup':'login');
});
async function start(){
 const status=await raw('/api/auth/status');if(status.authenticated&&status.user){markWorkspace(status.user);authenticatedActor=String(status.user.user_id);document.body.classList.add('cl-authenticated');startSessionMonitor(status.user);return status.user}
 return authenticate(status);
}
async function logout(){
 if(!confirm(document.body.classList.contains('cl-offline')?'退出离线模式？本机记录会保留。':'退出当前账号？'))return;
 try{await raw('/api/auth/logout',{method:'POST'});preferenceState.reset();authenticatedActor=null;sessionCheckNow=null;announceSessionChange();location.reload()}catch(e){alert(e.message)}
}
function fail(message){
 document.body.classList.remove('cl-authenticated');const host=authHost();host.hidden=false;const panel=authShell(host);panel.append(el('h1','暂时无法打开班镜'));const p=el('p',message||'服务未启动，请稍候再试');p.setAttribute('role','alert');panel.append(p,button('重新连接',()=>location.reload()));
}
const AUDIT_ACTION_LABELS={SCHOOL_SETUP:'校方初始化',ACCOUNT_REQUEST:'提交账号申请',ACCOUNT_CREATE:'开通下级账号',ACCOUNT_APPROVE:'审核通过',ACCOUNT_REJECT:'驳回申请',ACCOUNT_DISABLE:'停用账号',ACCOUNT_ENABLE:'恢复账号',ACCOUNT_SCOPE_UPDATE:'调整授权范围',ACCOUNT_PASSWORD_RESET:'重设密码',ACCOUNT_UPDATE:'更改登录信息',PASSWORD_CHANGE:'修改登录密码',GRADE_SCOPE_UPDATE:'更新年级班级归属',ACCOUNT_OPERATION_DENIED:'拦截未授权操作'};
const AUDIT_RESULT_LABELS={success:'成功',denied:'拒绝'};
function closeRbacModal(dialog,instant=false){
 if(dialog.dataset.closing==='true')return;
 dialog.dataset.closing='true';const finish=()=>{if(dialog.open)dialog.close();dialog.remove()};
 if(instant||matchMedia('(prefers-reduced-motion: reduce)').matches){finish();return}
 dialog.classList.add('cl-closing');setTimeout(finish,145)
}
function operationDialog(title,build,action){
 if(document.querySelector('#cl-account-operation'))return;
 const d=el('dialog',undefined,'v41-correction v42-glass-dialog cl-rbac');d.id='cl-account-operation';d.setAttribute('aria-label',title);d.style.cssText='width:min(550px,92vw);padding:24px;border-radius:20px;background:var(--glass-card-bg);border:1px solid var(--border);color:var(--ink-1);max-height:90vh;overflow:auto;';
 d.append(el('h2',title,'section-title'));const f=el('form');f.style.cssText='display:grid;gap:10px';d.append(f);const formPayload=build(f),status=feedback(f),foot=el('div',undefined,'v41-foot'),cancel=button('取消',()=>closeRbacModal(d),'btn btn-ghost'),submit=el('button','保存','btn btn-primary');submit.type='submit';foot.append(cancel,submit);f.append(foot);
 f.onsubmit=async e=>{e.preventDefault();let data;try{data=formPayload()}catch(err){status(err.message,true);return}submit.disabled=true;cancel.disabled=true;
 try{await action(data);closeRbacModal(d)}catch(err){status(err.message,true);submit.disabled=false;cancel.disabled=false}};
 d.addEventListener('cancel',e=>{e.preventDefault();if(!submit.disabled)closeRbacModal(d,true)});
 document.body.append(d);d.showModal()
}
async function adminAccounts(host,roles={}){
 if(!host)return;host.replaceChildren();
 if(document.body.classList.contains('cl-offline')){host.append(el('p','个人离线工作区无需登录。要管理学校账号，请先退出离线模式。','section-sub'));return}
 const board=el('div',undefined,'cl-rbac');host.append(board);
 const loading=el('p','正在读取当前账号的授权范围…','section-sub');board.append(loading);
 let self,options,accounts,audit;
 try{
  const status=await raw('/api/auth/status');self=status.user;if(!self)throw Error('请登录后继续。');
  const [optionData,auditData]=await Promise.all([raw('/api/auth/registration-options'),raw('/api/auth/audit')]);options=scopedOptions(optionData,self);audit=auditData.records||[];
  if(MANAGER_ROLES[self.role_code])accounts=(await raw('/api/auth/users')).users||[];else accounts=[];
 }catch(err){loading.textContent=err.message||'账号管理暂时无法读取';return}
 if(!board.isConnected)return;loading.remove();
 const reload=()=>adminAccounts(host,roles);
 const openRoles=MANAGER_ROLES[self.role_code]||[];
 if(self.role_code==='school_admin'){
  const gradesCard=el('div',undefined,'cl-management-block cl-grade-config');gradesCard.id='cl-grade-config';gradesCard.append(el('h3','年级与班级归属','section-title'),el('p','第一步 · 将已登记班级明确归入对应年级，配置后才能办理班级管理员与学科教师注册。','section-sub'));board.append(gradesCard);
  const old=arrays(options.grades),unassigned=arrays(options.unassignedClasses),gradeSummary=el('div',undefined,'grid grid-2');
  if(!old.length||unassigned.length){
   const warning=el('div',undefined,'cl-grade-setup-notice');warning.setAttribute('role','status');
   warning.append(el('strong',!old.length?'尚未建立年级归属':'还有未归属年级的班级'),el('p',unassigned.length?'未归属班级：'+unassigned.join('、')+'。请在下方填写年级名称并勾选实际所属班级，再保存。未归属班级不能用于账号申请。':'请先登记学校实际班级，再配置年级。当前无法完成教学账号申请。'));gradesCard.append(warning)
  }
  gradesCard.append(gradeSummary);
  for(const g of old){const item=el('div',undefined,'inset cl-grade-summary');item.append(el('strong',g.grade_name),el('p',g.classes.join('、'),'section-sub'),button('调整归属',()=>{name.value=g.grade_name;name.dispatchEvent(new Event('change'));name.focus()},'btn btn-ghost btn-sm'));gradeSummary.append(item)}
  const f=el('form');f.className='grid grid-2';gradesCard.append(f);
  const name=input(f,'年级名称','grade_name',{placeholder:'例如：初一年级'}),fieldset=el('fieldset'),legend=el('legend','归属班级'),checks=el('div',undefined,'cl-checks');fieldset.append(legend,checks);fieldset.style.gridColumn='1/-1';f.append(fieldset);const members=[];
  for(const cls of options.classes){const wrap=el('label',undefined,'cl-choice'),cb=el('input');cb.type='checkbox';cb.value=cls;wrap.append(cb,el('span',cls));checks.append(wrap);members.push(cb)}
  fieldset.className='cl-scope-picker';name.addEventListener('change',()=>{const g=old.find(x=>x.grade_name===name.value.trim());members.forEach(c=>c.checked=!!g?.classes.includes(c.value))});
  const notify=feedback(f),submit=el('button','保存年级班级归属','btn btn-primary btn-sm');submit.type='submit';f.append(submit);f.onsubmit=async e=>{e.preventDefault();let classes=members.filter(x=>x.checked).map(x=>x.value);if(!classes.length){if(!old.some(x=>x.grade_name===name.value.trim())){notify('新年级必须至少包含一个已登记班级。',true);return}if(!confirm('解除该年级全部班级归属？相关教师须重新登录并重新确认授权。'))return}submit.disabled=true;try{await raw('/api/auth/grades',{method:'PUT',body:{grade_name:name.value.trim(),classes}});await reload()}catch(err){notify(err.message,true);submit.disabled=false}}
 }
 if(openRoles.length){
  const create=el('div',undefined,'cl-management-block');create.append(el('h3','开通下级账号','section-title'),el('p','仅可开通本岗位授权范围内的下级，不能自行提升权限。开通后可使用初始密码登录。','section-sub'));board.append(create);
  const form=el('form');form.className='grid grid-2';create.append(form);
  usernameInput(form,'2–48 位字母、数字、汉字或 _ . -','登录昵称');input(form,'姓名','displayName');contactInput(form);
  if(!options.grades.length)create.append(el('p','请先完成年级与班级归属配置，再开通下级账号。','cl-grade-setup-notice'));
  const role=rolePicker(form,'角色','role_code',openRoles.map(x=>[x,roleText(x)]));
  const pair=passwordPair(form,{label:'初始密码'}),scope=scopePicker(form,role,options);
  const notify=feedback(form),submit=el('button','创建账号','btn btn-primary btn-sm');submit.type='submit';submit.disabled=!options.grades.length;form.append(submit);
  form.onsubmit=async e=>{e.preventDefault();const err=pair.validate();if(err){notify(err,true);return}let d=Object.fromEntries(new FormData(form));try{Object.assign(d,scope.payload());for(const k of ['scopeClass','scopeClasses','scopeSubject','scopeGrade'])delete d[k]}catch(err){notify(err.message,true);return}submit.disabled=true;try{await raw('/api/auth/users',{method:'POST',body:d});await reload();const label=el('p','账号已创建，可使用新账号登录。','section-sub cl-account-created');label.setAttribute('role','status');host.prepend(label)}catch(err){notify(err.message,true);submit.disabled=false}};
  const card=el('div',undefined,'cl-management-block');card.append(el('h3','账号申请与人员管理','section-title'),el('p','待审核申请仅表示申请身份；批准后才可以访问教学业务。','section-sub'));board.append(card);
  const list=el('div',undefined,'table-wrap'),table=el('table',undefined,'data-table'),thead=el('thead'),head=el('tr'),tbody=el('tbody');card.append(list);list.append(table);thead.append(head);table.append(thead,tbody);for(const label of ['账号 / 姓名','申请角色','授权范围','状态','操作'])head.append(el('th',label));
  function put(id,data){return raw('/api/auth/users/'+encodeURIComponent(id),{method:'PUT',body:data}).then(async r=>{await reload();const changed=Array.from(host.querySelectorAll('[data-cl-account-row]')).find(row=>row.dataset.clAccountRow===String(id));if(changed)changed.classList.add('cl-account-updated');return r})}
  for(const account of accounts){
   const id=account.user_id||account.id,st=accountStatus(account),row=el('tr'),identity=el('td',account.display_name||account.displayName||'—');identity.append(el('div',account.username||'—','cl-table-row-detail'));row.dataset.clAccountRow=String(id);
   const ranges=el('td',scopeText(account.allowed_classes));if(arrays(account.allowed_grades).length)ranges.append(el('div','年级：'+scopeText(account.allowed_grades),'cl-table-row-detail'));ranges.append(el('div','学科：'+scopeText(account.allowed_subjects),'cl-table-row-detail'));
   const statusText=el('td',undefined,'cl-account-status cl-status-'+st);statusText.append(el('span',STATUS_LABELS[st]||st));if(account.approval_reason)statusText.append(el('div',account.approval_reason,'cl-table-row-detail'));
   const actions=el('td'),actionRow=el('div',undefined,'cl-account-actions');actions.append(actionRow);row.append(identity,el('td',roleText(account.role_code)),ranges,statusText,actions);tbody.append(row);
   if(id===self.user_id||account.manageable===false){actionRow.append(el('span','只读','cl-table-row-detail'));continue}
   const direct=(name,status,question,reason=false)=>button(name,()=>operationDialog(name,f=>{f.append(el('p',question,'section-sub'));const why=input(f,reason?'驳回理由（必填）':'审批意见（选填）','approval_reason',{textarea:true,required:reason});return ()=>{if(reason&&!why.value.trim())throw Error('请填写驳回理由。');return {status,approval_reason:why.value.trim()}}},d=>put(id,d)),'btn btn-ghost btn-sm cl-account-action-'+status);
   if(st==='pending'){actionRow.append(direct('审核通过','enabled','确认其身份和授权范围后开通账号。'),direct('驳回申请','rejected','申请被驳回后无法登录。',true))}
   if(st==='enabled'){
    actionRow.append(button('停用账号',()=>operationDialog('停用账号',f=>{f.append(el('p','确认停用该账号？其原有登录会话将失效。','section-sub'));const reason=input(f,'停用说明','approval_reason',{required:false});return ()=>({status:'disabled',approval_reason:reason.value.trim()})},d=>put(id,d)),'btn btn-ghost btn-sm'))
   }else if(st==='disabled'){actionRow.append(direct('恢复账号','enabled','确认恢复此账号登录权限。'))}
   if(st!=='rejected'){
    actionRow.append(button('调整授权',()=>operationDialog('调整授权范围',f=>{f.append(el('p','角色不可在此变更，新的授权范围也必须由当前账号管理。','section-sub'));const picker=scopePicker(f,account.role_code,options,account);return ()=>picker.payload()},d=>put(id,d)),'btn btn-ghost btn-sm'));
    actionRow.append(button('更改登录信息',()=>operationDialog('更改登录信息',f=>{const u=usernameInput(f);u.value=account.username||'';const n=input(f,'姓名','displayName',{value:account.display_name||account.displayName||''});return ()=>({username:u.value.trim(),displayName:n.value.trim()})},d=>put(id,d)),'btn btn-ghost btn-sm'));
    actionRow.append(button('重设密码',()=>operationDialog('重设密码',f=>{const pair=passwordPair(f,{label:'新密码'});return ()=>{const err=pair.validate();if(err)throw Error(err);return {password:pair.field.value,confirmPassword:pair.repeat.value}}},d=>put(id,d)),'btn btn-ghost btn-sm'))
   }
  }
  if(!accounts.length)card.append(el('p','当前未发现授权范围内的下级申请或账号。','section-sub'))
 }
 const logs=el('div',undefined,'cl-management-block');logs.append(el('h3','账号操作记录','section-title'),el('p','仅显示当前身份允许查看的本人或下级账号操作。','section-sub'));board.append(logs);
 if(!audit.length){logs.append(el('p','暂无可见的账号操作记录。','section-sub'));return}
 const list=el('div',undefined,'table-wrap'),table=el('table',undefined,'data-table'),thead=el('thead'),head=el('tr'),body=el('tbody');list.style.maxHeight='320px';list.style.overflow='auto';logs.append(list);list.append(table);table.append(thead,body);thead.append(head);
 for(const name of ['时间','操作人','对象 / 角色','操作','结果 / 说明'])head.append(el('th',name));
 for(const a of audit){const tr=el('tr');tr.append(el('td',a.created_at?new Date(a.created_at).toLocaleString('zh-CN',{hour12:false}):'—'),el('td',a.actor_name||a.actor_id||'—'),el('td',(a.target_name||a.target_id||'—')+' · '+roleText(a.target_role)),el('td',AUDIT_ACTION_LABELS[a.action]||a.action||'—'),el('td',(AUDIT_RESULT_LABELS[a.result]||a.result||'—')+(a.reason?' · '+a.reason:'')));body.append(tr)}
}
async function classes(host){
 host.replaceChildren(el('h2','班级管理','section-title'),el('p','新学期可继续添加班级。','section-sub'));
 const data=await raw('/api/classes');const names=el('p',(data.classes||[]).join('、')||'尚未登记班级');host.append(names);
 const form=el('form');input(form,'新班级名称','name',{placeholder:'请输入班级名称'});const sub=el('button','添加班级','btn btn-primary btn-sm');sub.type='submit';form.append(sub);host.append(form);
 const msg=el('p','','section-sub');host.append(msg);form.onsubmit=async e=>{e.preventDefault();sub.disabled=true;try{await raw('/api/classes',{method:'POST',body:{name:form.elements.name.value.trim()}});location.reload()}catch(err){msg.textContent=err.message;sub.disabled=false}};
}
async function roster(host,scope,classes=[]){
 const card=el('div',undefined,'card');host.replaceChildren(card);card.append(el('h2','学生名册','section-title'));
 const result=await raw('/api/students/roster?className='+encodeURIComponent(scope||'ALL'));const students=result.students||[];
 const details=el('details');details.open=!students.length;const summary=el('summary','学生名单（'+students.length+' 名）');details.append(summary);card.append(details);
 if(students.length){const list=el('div',undefined,'table-wrap');list.style.maxHeight='250px';list.style.overflow='auto';const tbl=el('table',undefined,'data-table');const head=el('thead');const header=el('tr');['姓名','学号','班级'].forEach(x=>header.append(el('th',x)));head.append(header);tbl.append(head);const rows=el('tbody');for(const st of students){const tr=el('tr');[st.real_name,st.student_no,st.class_name].forEach(v=>tr.append(el('td',v||'—')));rows.append(tr)}tbl.append(rows);list.append(tbl);details.append(list)}else{details.append(el('p','当前班级尚未登记学生。','section-sub'))}
 const form=el('form');form.className='grid grid-2';details.append(form);input(form,'学生姓名','name');input(form,'学号','no');input(form,'年级','gradeName',{required:false});const label=el('label','班级'),select=el('select',undefined,'select');select.name='className';select.required=true;for(const c of classes){const o=el('option',c);o.value=c;if(c===scope)o.selected=true;select.append(o)}label.append(select);form.append(label);
 const msg=el('p','','section-sub'),sub=el('button','登记学生','btn btn-primary btn-sm');sub.type='submit';sub.disabled=!classes.length;form.append(sub,msg);form.onsubmit=async e=>{e.preventDefault();sub.disabled=true;try{await raw('/api/students/roster',{method:'POST',body:Object.fromEntries(new FormData(form))});await roster(host,scope,classes);host.querySelector('details').open=true}catch(err){msg.textContent=err.message;sub.disabled=false}};
}


function changePassword(){
 if(document.getElementById('cl-password-dialog'))return;
 const d=el('dialog',undefined,'v41-correction v42-glass-dialog cl-rbac');d.id='cl-password-dialog';d.setAttribute('aria-label','修改登录密码');d.style.cssText='width:min(460px,92vw);padding:24px;border-radius:22px;background:var(--glass-card-bg);border:1px solid var(--border);color:var(--ink-1);';
 d.append(el('h2','修改登录密码','section-title'),el('p','修改后，其他设备需要重新登录。','section-sub'));
 const form=el('form');form.style.cssText='display:grid;gap:10px';d.append(form);
 const current=pwInput(form,'当前密码','currentPassword'),pair=passwordPair(form,{name:'newPassword',label:'新密码'}),msg=el('p','','section-sub');msg.setAttribute('role','alert');form.append(msg);
 const foot=el('div',undefined,'v41-foot');const cancel=button('取消',()=>{d.close();d.remove()},'btn btn-ghost');const submit=el('button','保存新密码','btn btn-primary');submit.type='submit';foot.append(cancel,submit);form.append(foot);
 d.addEventListener('cancel',e=>{e.preventDefault();if(!submit.disabled){d.close();d.remove()}});
 form.onsubmit=async e=>{e.preventDefault();const err=pair.validate();if(err){msg.textContent=err;return}if(pair.field.value===current.value){msg.textContent='新密码不能与当前密码相同。';return}submit.disabled=true;cancel.disabled=true;msg.textContent='正在保存…';try{await raw('/api/auth/password',{method:'POST',body:{currentPassword:current.value,newPassword:pair.field.value,confirmPassword:pair.repeat.value}});current.value=pair.field.value=pair.repeat.value='';d.close();d.remove();alert('密码已修改，其他设备需重新登录。')}catch(err){msg.textContent=err.message;submit.disabled=false;cancel.disabled=false}};
 document.body.append(d);d.showModal();current.focus();
}
window.ClassLensAuth={start,logout,fail,contactSettings,adminAccounts,classes,roster,changePassword,actorId:()=>authenticatedActor,verifyCurrent,handleApiFailure:(status,code)=>{if(status===401||code==='EXPECTED_ACCOUNT_MISMATCH')invalidateSession()}};

})();



// Grade approval decision sheet: visual context only, copied from the already
// authorized, rendered ticket. The original form and API action stay unchanged.
// No new request, decision, permission, or proof handling is introduced.
(() => {
  const el=(tag,value,cls)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!=null)n.textContent=value;return n};
  document.addEventListener('click', event => {
    const button=event.target.closest?.('.v41-ticket-actions button');
    if(!button || !['批准修正','驳回'].includes(button.textContent.trim()))return;
    const ticket=button.closest('.v41-ticket');
    if(!ticket)return;
    // Snapshot text now; the same real click creates the existing review form.
    const title=ticket.querySelector('.v41-ticket-head strong')?.textContent||'';
    const metadata=ticket.querySelector('.v41-ticket-meta')?.textContent||'';
    const parts=[...ticket.querySelectorAll('.v41-ticket-values>*')].map(x=>x.textContent.trim());
    const reason=ticket.querySelector('.section-sub')?.textContent||'';
    const proof=ticket.querySelector('.v41-ticket-actions .v41-ticket-meta')?.textContent||'';
    requestAnimationFrame(()=>{
      const dialog=[...document.querySelectorAll('dialog[open].v42-glass-dialog')].at(-1);
      const headline=dialog?.querySelector('h2'),form=dialog?.querySelector('form');
      if(!dialog||!form||!headline||!headline.textContent.startsWith(button.textContent.trim()+' ·')||dialog.querySelector('.grade-review-context'))return;
      dialog.classList.add('grade-review-drawer');
      const summary=el('section',null,'grade-review-context');summary.setAttribute('aria-label','本次申请信息');
      const caption=el('p','待审核 · 申请详情','grade-review-caption');
      const name=el('h3',title,'grade-review-name');
      const meta=el('p',metadata,'grade-review-meta');
      const compare=el('div',null,'grade-review-compare');
      if(parts.length>=4){
        const old=el('div'),next=el('div');old.append(el('small',parts[0]),el('strong',parts[1]));
        next.append(el('small',parts[2].replace(/^→\s*/,'')),el('strong',parts[3]));
        const arrow=el('span','→','grade-review-arrow');arrow.setAttribute('aria-hidden','true');
        compare.append(old,arrow,next);
      }
      const info=el('dl',null,'grade-review-meta-list');
      if(reason)info.append(el('dt','修改原因'),el('dd',reason.replace(/^修改原因[:：]\s*/,'')));
      if(proof)info.append(el('dt','证明材料'),el('dd',proof.replace(/^证明[:：]\s*/,'')));
      summary.append(caption,name,meta,compare,info);
      dialog.insertBefore(summary,form);
    });
  },true);
})();
