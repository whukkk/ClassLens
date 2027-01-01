(function () {
  'use strict';
  var BASE = '/api/ai';
  var active = null;
  var nextMount = 0;
  var pendingText = null;
  var pendingContext = null;
  document.addEventListener('visibilitychange',function(){
    if(active&&active.root?.isConnected)active.root.dataset.pageHidden=String(document.hidden);
  });
  function aiIcon(name){
    var svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
    svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.8');
    svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');
    var paths={send:['M12 19V5','m6 11 6-6 6 6'],stop:['M8 8h8v8H8z'],spark:['M12 3.5 13.9 9.2 19.6 11.1 13.9 13 12 18.7 10.1 13 4.4 11.1 10.1 9.2 12 3.5z','M18.7 15.4v4','M16.7 17.4h4'],paper:['M8 11l5.4-5.4a3.2 3.2 0 0 1 4.5 4.5l-7 7a4.6 4.6 0 0 1-6.5-6.5l7-7','M7.1 13.8l7-7a1.2 1.2 0 1 1 1.7 1.7l-5.5 5.5'],down:['M12 5v14','m6 13 6 6 6-6']};
    (paths[name]||[]).forEach(function(d){var path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',d);svg.append(path);});
    return svg;
  }
  function prefill(text) {
    pendingText = String(text || '');
    if (active && active.applyPrefill && active.root.isConnected) active.applyPrefill(pendingText);
  }
  function setDraftContext(ctx) {
    pendingContext = ctx && ['prep','comm'].includes(ctx.kind) && ctx.payload && typeof ctx.payload === 'object'
      ? {kind:ctx.kind,payload:Object.assign({},ctx.payload)} : null;
    if (active && active.setContext && active.root.isConnected) active.setContext(pendingContext);
  }
  function actionId(){return typeof crypto.randomUUID==='function'?crypto.randomUUID():Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');}
  async function businessJSON(route,method='GET',payload){
    let res;try{res=await fetch(route,{method,credentials:'same-origin',headers:headers(payload!==undefined),body:payload===undefined?undefined:JSON.stringify(payload)});}catch(e){throw new Error('工作台连接中断，保存结果尚未确认。请在同一窗口重试以复用操作编号。');}
    let raw;try{raw=await res.json()}catch{raw={};}
    if(!res.ok||raw.ok===false){window.ClassLensAuth?.handleApiFailure(res.status,raw.code);throw new Error(jsonError(raw,res.status));}return raw;
  }
  async function verifyBusiness(route,listKey,idKey,id){
    if(typeof id!=='string'||!id)throw new Error('接口未返回有效业务记录标识，不能确认保存成功。');
    try{const data=await businessJSON(route);if(!Array.isArray(data[listKey])||!data[listKey].some(row=>row?.[idKey]===id))throw Error('record not returned');}
    catch(e){throw new Error('服务已返回记录标识，但读回尚未确认。请在对应页面核对；同一窗口重试将复用操作编号，不会重复提交。');}
  }
  async function allowedBusinessScope(includeClassAffairs){
    const data=await businessJSON('/api/bootstrap'),classes=Array.isArray(data.classes)?data.classes.filter(c=>typeof c==='string'&&c&&c!=='ALL'):[],allowed=data.currentUser?.allowed_subjects||[];
    let subjects=allowed.includes('*')?Object.keys(data.settings?.subjectRules||{}):allowed;
    if(includeClassAffairs&&allowed.includes('*'))subjects=subjects.concat(['班务']);
    subjects=Array.from(new Set(subjects.filter(x=>typeof x==='string'&&x&&x!=='ALL')));
    if(!classes.length||!subjects.length)throw new Error('当前账号尚无可用班级或学科，请由上级确认授权范围。');
    return {classes,subjects};
  }
  function saveDraft(context, content, root) {
    var prep=context.kind==='prep';
    var d=$('dialog','v42-glass-dialog ai5-dialog ai5-draft-dialog');
    d.append($('h3','section-title',prep?'保存教案草稿':'保存沟通草稿'),
      $('p','section-sub','请核对以下内容并按需要修改。保存只写入工作台草稿，不会自动发送或发布。'));
    var destination=context.payload;
    var targetText='班级：'+(destination.class_name||destination.className||'未指定');
    if(prep){targetText+='；学科：'+(destination.subject||'未指定')+'；课题：'+(destination.topic||'未指定');}
    else {targetText+='；对象：'+(destination.studentName||destination.studentUid||'班级')+'；考试：'+(destination.examId||'未指定');}
    d.append($('p','ai5-draft-destination',targetText));
    var input=$('textarea','input ai5-draft-text'); input.value=content;input.rows=12;input.setAttribute('aria-label','草稿内容');
    var error=$('p','ai5-error');error.hidden=true;error.setAttribute('role','alert');
    var actions=$('div','ai5-actions');var busySave=false,idempotency=actionId();
    var cancel=button('取消',function(){if(!busySave)d.close();});
    var save=button('确认保存',async function(){
      var value=input.value.trim();if(!value){error.hidden=false;error.textContent='请填写草稿内容。';input.focus();return;}
      busySave=true;cancel.disabled=true;setLoading(save,true,'正在保存…');error.hidden=true;
      try{
        var payload=Object.assign({},context.payload,{content:value,ai_action_id:idempotency});delete payload.studentName;
        var raw=await businessJSON(prep?'/api/teaching/preps/draft':'/api/comms/draft','POST',payload);
        if(prep)await verifyBusiness('/api/teaching/preps?className='+encodeURIComponent(payload.class_name),'preps','prep_id',raw.prep?.prep_id);
        else await verifyBusiness('/api/comms?className='+encodeURIComponent(payload.className)+'&examId='+encodeURIComponent(payload.examId),'communications','comm_id',raw.comm_id);
        d.close();if(root.isConnected)status(root,prep?'教案草稿已保存。':'沟通草稿已保存，未发送。');
      }catch(e){error.hidden=false;error.textContent=e.message||'草稿保存失败，请重试。';}
      finally{busySave=false;cancel.disabled=false;setLoading(save,false);}
    },'btn-primary');
    d.addEventListener('cancel',function(e){if(busySave)e.preventDefault();});
    d.addEventListener('close',function(){d.remove();});
    actions.append(cancel,save);d.append(input,error,actions);document.body.append(d);d.showModal();input.focus();
  }
  async function createTodo(content,root,proposal=null,stableAction=null){
    var {classes,subjects}=await allowedBusinessScope(true),idempotency=stableAction||actionId();
    var d=$('dialog','v42-glass-dialog ai5-dialog ai5-draft-dialog'),form=$('form','ai5-profile-form');
    d.append($('h3','section-title',proposal?'核对模型待办草稿':'从回答创建待办'),$('p','section-sub','检查并修改建议，然后明确班级、学科、截止日期。确认前不会新增任何待办。'));
    function f(label,input,sub){input.setAttribute('aria-label',label);var labelEl=$('label','ai5-field');labelEl.append($('span','',label),input);if(sub)labelEl.append($('small','ai5-muted',sub));return labelEl;}
    var title=$('input','input');title.required=true;title.maxLength=160;title.value=proposal?proposal.title:(content.split('\n').find(x=>x.trim())?.replace(/^\s*[-*#]+\s*/,'').slice(0,160)||'');
    var cls=$('select','select');cls.required=true;addOptions(cls,(proposal?[{value:'',label:'请选择班级'}]:[]).concat(classes.map(x=>({value:x,label:x}))));
    var subject=$('select','select');subject.required=true;addOptions(subject,(proposal?[{value:'',label:'请选择学科'}]:[]).concat(subjects.map(x=>({value:x,label:x}))));
    var due=$('input','input');due.required=true;due.type='date';if(proposal?.dueDate)due.value=proposal.dueDate;
    var category=$('select','select');addOptions(category,['教学任务','班级事务','家校沟通','学生复查','个人日程'].map(x=>({value:x,label:x})));
    var pri=$('select','select');addOptions(pri,[{value:'HIGH',label:'高'},{value:'MEDIUM',label:'中'},{value:'LOW',label:'低'}],proposal?.priority||'MEDIUM');
    var reason=$('textarea','input');reason.maxLength=2000;reason.rows=5;reason.value=(proposal?proposal.description:content).slice(0,2000);
    form.append(f('待办标题',title),f('班级',cls),f('学科',subject),f('截止日期',due),f('任务分类',category),f('优先级',pri),f('任务说明',reason,'请确认内容与日期；较长回答仅预填前 2000 字符。'));
    var error=$('p','ai5-error');error.hidden=true;error.setAttribute('role','alert');
    var controls=$('div','ai5-actions'),saving=false;
    var cancel=button('取消',function(){if(!saving)d.close();});
    var save=$('button','btn btn-primary','确认创建待办');save.type='submit';
    controls.append(cancel,save);form.append(error,controls);d.append(form);document.body.append(d);d.showModal();
    d.addEventListener('cancel',function(e){if(saving)e.preventDefault();});d.addEventListener('close',function(){d.remove();});
    form.addEventListener('submit',async function(e){e.preventDefault();if(saving)return;
      if(!title.value.trim()||!due.value||!cls.value||!subject.value){error.hidden=false;error.textContent='请填写标题、截止日期、班级和学科。';return;}
      saving=true;cancel.disabled=true;setLoading(save,true,'保存中…');
      try{
        var raw=await businessJSON('/api/todos','POST',{title:title.value.trim(),class_name:cls.value,subject:subject.value,category:category.value,due_date:due.value,priority:pri.value,priority_reason:reason.value.trim(),source_view:'ai-chat',ai_action_id:idempotency});
        await verifyBusiness('/api/todos?scope=all&className='+encodeURIComponent(cls.value),'todos','todo_id',raw.todo?.todo_id);
        d.close();if(root.isConnected)status(root,raw.deduplicated?'已核对原待办记录，未重复创建。':'待办已创建，可在日程与待办中查看。');
      }catch(e){error.hidden=false;error.textContent=e.message;}
      finally{saving=false;cancel.disabled=false;setLoading(save,false);}
    });
  }
  async function createPlan(content,root,proposal=null,stableAction=null){
    var {classes,subjects}=await allowedBusinessScope(false),idempotency=stableAction||actionId();
    var d=$('dialog','v42-glass-dialog ai5-dialog ai5-draft-dialog'),form=$('form','ai5-profile-form');
    d.append($('h3','section-title',proposal?'核对模型教学计划草稿':'从回答创建教学计划'),$('p','section-sub','请选择实际授权班级与学科并核对各项计划。只有点击确认后才会保存到教学中心，不会自动通知任何人。'));
    function field(label,input,tip){input.setAttribute('aria-label',label);var row=$('label','ai5-field');row.append($('span','',label),input);if(tip)row.append($('small','ai5-muted',tip));return row;}
    var title=$('input','input');title.required=true;title.maxLength=200;title.value=proposal?.unitTitle||content.split('\n').find(x=>x.trim())?.slice(0,200)||'';
    var cls=$('select','select');cls.required=true;addOptions(cls,[{value:'',label:'请选择班级'},...classes.map(x=>({value:x,label:x}))]);
    var subject=$('select','select');subject.required=true;addOptions(subject,[{value:'',label:'请选择学科'},...subjects.map(x=>({value:x,label:x}))]);
    var textbook=$('input','input');textbook.maxLength=200;textbook.placeholder='如：教材版本（待教师确认）';
    var hours=$('input','input');hours.type='number';hours.min='1';hours.max='120';hours.step='1';hours.required=true;hours.value=String(proposal?.plannedHours||2);
    var objectives=$('textarea','input');objectives.rows=5;objectives.maxLength=4000;objectives.value=proposal?.objectives||content.slice(0,4000);
    var key=$('textarea','input');key.rows=3;key.maxLength=3000;key.value=proposal?.keyPoints||'';
    var homework=$('textarea','input');homework.rows=3;homework.maxLength=3000;homework.value=proposal?.homeworkPlan||'';
    form.append(field('单元 / 课题',title),field('班级',cls),field('学科',subject),field('教材版本',textbook,'如不确定可留空，保存为待教师确认。'),field('计划课时',hours),field('教学目标',objectives),field('教学重点',key),field('作业安排',homework));
    var error=$('p','ai5-error');error.hidden=true;error.setAttribute('role','alert');var controls=$('div','ai5-actions'),saving=false;
    var cancel=button('取消',function(){if(!saving)d.close();}),save=$('button','btn btn-primary','确认保存教学计划');save.type='submit';controls.append(cancel,save);form.append(error,controls);d.append(form);document.body.append(d);d.showModal();
    d.addEventListener('cancel',function(e){if(saving)e.preventDefault();});d.addEventListener('close',function(){d.remove();});
    form.addEventListener('submit',async function(e){e.preventDefault();if(saving)return;
      const h=Number(hours.value);
      if(!title.value.trim()||!cls.value||!subject.value||!Number.isInteger(h)||h<1||h>120){error.hidden=false;error.textContent='请核对班级、学科、课题及计划课时。';return;}
      saving=true;cancel.disabled=true;setLoading(save,true,'正在保存…');error.hidden=true;
      try{
        const raw=await businessJSON('/api/teaching/plans','POST',{class_name:cls.value,subject:subject.value,unit_title:title.value.trim(),textbook_version:textbook.value.trim()||'未指定，待教师确认',planned_hours:h,completed_hours:0,objectives:objectives.value.trim(),key_points:key.value.trim(),homework_plan:homework.value.trim(),ai_action_id:idempotency});
        await verifyBusiness('/api/teaching/plans?className='+encodeURIComponent(cls.value),'plans','plan_id',raw.plan?.plan_id);
        d.close();if(root.isConnected)status(root,raw.deduplicated?'已核对原教学计划，未重复创建。':'教学计划已保存，可在教学中心查看。');
      }catch(e){error.hidden=false;error.textContent=e.message;}
      finally{saving=false;cancel.disabled=false;setLoading(save,false);}
    });
  }
  function previewAttachment(a){
    const d=$('dialog','v42-glass-dialog ai5-dialog ai5-draft-dialog');d.append($('h3','section-title',a.name),$('p','section-sub',a.summary||'本地附件预览；发送前请核对是否含需要保护的学生资料。'));
    if(a.truncated)d.append($('p','ai5-error','仅保留前 '+a.text.length+' 字符，原文有 '+a.totalChars+' 字符；未提取部分不会发给模型。'));
    if(a.type==='image'){const img=$('img','ai5-attachment-preview-image');img.alt='所选本地图片';img.src=a.data;d.append(img);}
    else d.append($('pre','ai5-attachment-preview',a.text));
    const controls=$('div','ai5-actions');controls.append(button('关闭预览',()=>d.close()));d.append(controls);document.body.append(d);d.addEventListener('close',()=>d.remove());d.showModal();
  }
  var $ = function (tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== null && text !== undefined) node.textContent = String(text);
    return node;
  };
  function button(text, handler, kind) {
    var b = $('button', 'btn ai5-button ' + (kind || 'btn-ghost'), text);
    b.type = 'button';
    b.addEventListener('click', function (ev) {
      try { Promise.resolve(handler(ev)).catch(function (e) { alertError(b.closest('.ai5-root'), e); }); }
      catch (e) { alertError(b.closest('.ai5-root'), e); }
    });
    return b;
  }
  function section(title, description) {
    var box = $('section', 'card ai5-section');
    var header = $('header', 'ai5-header');
    header.append($('h2', 'section-title', title));
    if (description) header.append($('p', 'section-sub', description));
    box.append(header);
    return box;
  }
  function alertError(root, e) {
    if (!root) return;
    var node = root.querySelector('.ai5-feedback');
    if (!node) { node = $('div', 'ai5-feedback'); root.prepend(node); }
    node.hidden = false; node.classList.add('ai5-error'); node.setAttribute('role', 'alert');
    node.textContent = (e && e.message) || String(e || '操作未完成，请重试。');
  }
  function status(root, text) {
    var n = root && root.querySelector('.ai5-feedback');
    if (!n) return;
    n.classList.remove('ai5-error'); n.hidden = !text; n.setAttribute('role','status'); n.textContent = text || '';
  }
  function feedback() { var n = $('div','ai5-feedback'); n.hidden=true; n.setAttribute('aria-live','polite'); return n; }
  function jsonError(body, code) {
    if (body && typeof body === 'object') {
      if (typeof body.message === 'string') return body.message;
      if (typeof body.error === 'string') return body.error;
      if (body.error && typeof body.error.message === 'string') return body.error.message;
    }
    if (code === 401) return '登录状态已失效，请重新登录。';
    if (code === 403) return '当前账号没有此操作权限。';
    if (code === 404) return '未找到这项记录，请刷新后重试。';
    if (code === 429) return '请求过于频繁，请稍后重试。';
    if (code >= 500) return '服务暂时不可用，请检查连接并稍后重试。';
    return '操作失败（HTTP ' + code + '），请检查填写的信息。';
  }
  function headers(hasBody, accept) {
    var h = {Accept: accept || 'application/json'};
    var actor=window.ClassLensAuth?.actorId();if(!actor)throw new Error('登录已失效，请重新登录。');h['X-ClassLens-Actor']=actor;
    if (hasBody) h['Content-Type'] = 'application/json';
    var csrf = document.querySelector('meta[name="csrf-token"]');
    var token = window.classlensCSRFToken || (csrf && csrf.content);
    if (token && hasBody) h['X-CSRF-Token'] = token;
    return h;
  }
  async function request(path, method, payload, signal) {
    var hasBody = payload !== undefined;
    var res;
    try { res = await fetch(BASE + path, {method:method || 'GET',credentials:'same-origin',
      headers:headers(hasBody),body:hasBody ? JSON.stringify(payload) : undefined,signal:signal}); }
    catch(e) { if (e.name === 'AbortError') throw e; throw new Error('连接工作台服务失败，请确认软件服务正在运行。'); }
    if (res.status === 204) return {};
    var j; try { j = await res.json(); } catch(e) { j = {}; }
    if (!res.ok) { window.ClassLensAuth?.handleApiFailure(res.status,j.code);var err = new Error(jsonError(j,res.status)); err.status = res.status;err.code=j.code; throw err; }
    return j;
  }
  function items(x, name) {
    if (Array.isArray(x)) return x;
    if (x && Array.isArray(x[name])) return x[name];
    if (x && Array.isArray(x.items)) return x.items;
    if (x && x.data && Array.isArray(x.data[name])) return x.data[name];
    return [];
  }
  function idOf(x) { return String((x && (x.id || x.chatId || x.chat_id || x.profileId || x.profile_id)) || ''); }
  function modelsOf(p) {
    var a = Array.isArray(p.models) ? p.models : (Array.isArray(p.modelIds) ? p.modelIds : []);
    var primary = p.activeModel || p.model || p.defaultModel || p.default_model;
    return Array.from(new Set(a.map(function(m) { return typeof m === 'string' ? m.trim() : String((m && (m.id || m.name)) || '').trim(); }).concat(primary ? [String(primary)] : []).filter(Boolean)));
  }
  function profileName(p) { return String(p.name || p.label || p.title || '未命名配置'); }
  function modelOf(p) { return String(p.activeModel || p.model || p.defaultModel || p.default_model || modelsOf(p)[0] || ''); }
  function baseOf(p) { return String(p.baseUrl || p.base_url || ''); }
  function dateLabel(v) {
    if (!v) return '';
    var d = new Date(v);
    if (Number.isNaN(d.getTime())) return '';
    var today = new Date();
    return d.toDateString() === today.toDateString() ? d.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}) : d.toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'});
  }
  function confirmDialog(title, detail, confirmText) {
    return new Promise(function(resolve) {
      var d=$('dialog','v42-glass-dialog ai5-dialog');
      d.append($('h3','section-title',title),$('p','section-sub',detail));
      var actions=$('div','ai5-actions');
      var done=false;
      function finish(v){ if(done)return; done=true; if(d.open)d.close(); d.remove(); resolve(v); }
      actions.append(button('取消',function(){finish(false);}),button(confirmText || '确认',function(){finish(true);},'btn-danger'));
      d.append(actions);
      d.addEventListener('cancel',function(e){e.preventDefault();finish(false);});
      document.body.append(d);
      d.showModal();
      actions.querySelector('button').focus();
    });
  }
  function addOptions(select, opts, current) {
    select.replaceChildren();
    opts.forEach(function(o) { var el=$('option','',o.label); el.value=String(o.value); select.append(el); });
    if (current !== undefined && opts.some(function(o){return String(o.value)===String(current);})) select.value=String(current);
  }
  function setLoading(button, on, label) {
    if(on){button.dataset.prev=button.textContent;button.disabled=true;button.textContent=label||'处理中…';}
    else{button.disabled=false;if(button.dataset.prev){button.textContent=button.dataset.prev;delete button.dataset.prev;}}
  }
  function navSettings() {
    if (window.app && window.app.navigate) return window.app.navigate('settings');
    document.querySelector('[data-view="settings"]')?.click();
  }
  function profileSelect(profiles, pick, chosen) {
    pick.replaceChildren();
    if (!profiles.length) {var empty=$('option','','请先添加模型配置');empty.value='';pick.append(empty);pick.disabled=true;return;}
    pick.disabled=false;
    profiles.forEach(function(p){
      var group=$('optgroup'); group.label=profileName(p);
      modelsOf(p).forEach(function(m){
        var opt=$('option','',m);opt.value=JSON.stringify([idOf(p),m]);group.append(opt);
      });
      if(group.children.length)pick.append(group);
    });
    if (!pick.options.length) { var missing=$('option','','配置中没有可用模型');missing.value='';pick.append(missing);pick.disabled=true;return; }
    if(chosen){var value=JSON.stringify(chosen);if(Array.from(pick.options).some(function(o){return o.value===value;}))pick.value=value;}
  }
  function chosenModel(select) {
    if (!select.value) return null;
    try {var p=JSON.parse(select.value); if(Array.isArray(p)&&p.length===2)return p;} catch(e){}
    return null;
  }
  function chatInfo(raw) { return raw && (raw.chat || raw.conversation || raw.item || raw.data || raw) || {}; }
  function chatMessages(raw) { var a=items(raw,'messages'); if (!a.length && raw.chat) a=items(raw.chat,'messages'); return a; }
  async function mount(host) {
    var mark = ++nextMount;
    if(active && active.controller){try{active.controller.abort();}catch(e){}}
    active?.resizeObserver?.disconnect();
    host.replaceChildren();
    var root=$('section','ai5-root ai5-chat-root');root.dataset.pageHidden=String(document.hidden);root.dataset.aiPhase='idle';
    var head=$('header','ai5-chat-head');
    var intro=$('div','ai5-chat-title');
    var titleBadge=$('span','ai5-assistant-mark');titleBadge.append(aiIcon('spark'));
    intro.append($('h2','section-title','AI 教学助手'),$('p','section-sub','通过已配置的模型连续交流。支持本地附件、经确认创建待办/教学计划及草稿；不会替您发送消息、修改成绩或配置密钥。'));
    var openSettings=button('模型配置',navSettings);
    var headingGroup=$('div','ai5-title-group');headingGroup.append(titleBadge,intro);head.append(headingGroup,openSettings);
    root.append(head,feedback());
    var layout=$('div','ai5-chat-layout');
    var sidebar=$('aside','card ai5-conversations');
    var sidebarTitle=$('div','ai5-side-title');
    sidebarTitle.append($('h3','section-title','历史会话'));
    sidebar.dataset.mobileOpen='false';
    var historyToggle=button('历史会话',function(){
      var open=sidebar.dataset.mobileOpen!=='true';sidebar.dataset.mobileOpen=String(open);historyToggle.setAttribute('aria-expanded',String(open));
    });historyToggle.classList.add('ai5-history-toggle');historyToggle.setAttribute('aria-expanded','false');historyToggle.append(aiIcon('down'));sidebarTitle.append(historyToggle);
    function closeMobileHistory(){sidebar.dataset.mobileOpen='false';historyToggle.setAttribute('aria-expanded','false');}
    var newChatButton=button('＋ 新建会话',newChat,'btn-primary');
    sidebar.append(sidebarTitle,newChatButton);
    var list=$('div','ai5-chat-list');sidebar.append(list);
    var pane=$('section','card ai5-pane');pane.setAttribute('aria-label','当前对话');
    var bar=$('div','ai5-chat-bar');
    var modelLabel=$('label','ai5-model-picker');
    modelLabel.append($('span','','当前模型'));
    var select=$('select','select ai5-model-select');select.setAttribute('aria-label','当前对话模型');
    modelLabel.append(select);
    var historyNote=$('span','ai5-muted','新会话');
    bar.append(modelLabel,historyNote);
    var messages=$('div','ai5-messages');messages.setAttribute('role','log');messages.setAttribute('aria-label','对话消息');messages.setAttribute('aria-live','polite');messages.tabIndex=0;
    var compose=$('form','ai5-composer');
    var prompt=$('textarea','input ai5-prompt');prompt.placeholder='输入问题…（Enter 发送，Shift + Enter 换行）';prompt.rows=2;prompt.maxLength=20000;prompt.setAttribute('aria-label','输入问题');
    var footer=$('div','ai5-compose-footer');
    var hint=$('span','ai5-muted','请勿提交不必要的学生敏感信息；联网模型可能将输入发送至所选服务。');
    var stop=button('停止生成',stopGeneration,'btn-danger');stop.hidden=true;
    var send=$('button','btn btn-primary ai5-button');send.type='submit';send.classList.add('ai5-send-button');send.setAttribute('aria-label','发送');send.title='发送（Enter）';send.append(aiIcon('send'));
    stop.classList.add('ai5-send-button','ai5-stop-button');stop.setAttribute('aria-label','停止生成');stop.title='停止生成';stop.replaceChildren(aiIcon('stop'));
    var submitSlot=$('div','ai5-submit-slot');submitSlot.append(stop,send);
    footer.append(hint,submitSlot);var attachmentList=$('div','ai5-attachment-list');attachmentList.hidden=true;
    var picker=$('input');picker.type='file';picker.multiple=true;picker.hidden=true;picker.accept='.txt,.csv,.md,.json,.docx,.xlsx,.jpg,.jpeg,.png,text/plain,text/csv,image/jpeg,image/png,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';picker.setAttribute('aria-label','添加文件');
    var attach=button('＋ 添加文件',function(){picker.click();});
    attach.title='支持 TXT、CSV、MD、JSON、DOCX、XLSX、JPEG、PNG。微信文件与照片需先保存本地。';attach.classList.add('ai5-attach-button');attach.setAttribute('aria-label','＋ 添加文件');attach.replaceChildren(aiIcon('paper'),$('span','','添加文件'));
    var fileHelp=button('支持格式',function(){
      var d=$('dialog','v42-glass-dialog ai5-dialog');d.append($('h3','section-title','本地附件说明'),$('p','section-sub','TXT / CSV / MD / JSON：UTF-8 文本；DOCX / XLSX：1 MB 内，本地提取正文/表格文本；JPEG / PNG：选取本地图片并压缩。每次最多 3 个附件（含一张图），文本合计 12000 字符。'),$('p','section-sub','微信文件请先在微信另存到本地；拍照请使用系统相机保存图片后再添加。软件不直接访问微信、相机，也不支持 PDF/扫描 OCR、旧 DOC/XLS 或自动读取其他应用。'),$('p','section-sub','文件选取和 Office 提取不联网；只有您确认发送后，所选内容才会交给当前模型服务。'),button('知道了',()=>d.close(),'btn-primary'));document.body.append(d);d.addEventListener('close',()=>d.remove());d.showModal();
    });fileHelp.classList.add('ai5-file-help');
    footer.prepend(attach,fileHelp,picker);
    var toolLine=$('label','ai5-tool-optin');var toolToggle=$('input');toolToggle.type='checkbox';toolToggle.setAttribute('aria-label','允许模型提出受控操作草稿');toolLine.append(toolToggle,$('span','','允许模型提出待办 / 教学计划草稿（需手工确认）'));toolLine.title='仅在支持 OpenAI 兼容 function tools 的模型上使用；没有自动执行权限。';
    var reading=$('div','ai5-reading');var jump=button('回到最新',function(){scroll(true);});jump.classList.add('ai5-jump-latest');jump.hidden=true;jump.prepend(aiIcon('down'));
    reading.append(messages,jump);compose.append(prompt,attachmentList,toolLine,footer);pane.append(bar,reading,compose);layout.append(sidebar,pane);root.append(layout);host.append(root);
    var state={id:null,profiles:[],chats:[],busy:false,loading:false,controller:null,mark:mark,root:root,draftContext:pendingContext,draftChats:new Map(),loadEpoch:0,attachments:[],readingFile:false,chatBaseUrl:'',providerLocked:true,followLatest:true,scrollFrame:0,keyboardSend:false}; active=state;
    pendingContext=null;
    var startClean=!!state.draftContext||pendingText!==null;
    state.setContext=function(ctx){state.draftContext=ctx;if(ctx&&!state.busy){state.loadEpoch++;state.loading=false;state.id=null;state.chatBaseUrl='';drawChats();drawHistory([]);historyNote.textContent='新会话';busy(false);}};
    state.applyPrefill=function(text){if(!state.busy){prompt.value=text;syncPromptHeight();prompt.focus({preventScroll:true});pendingText=null;}};
    if(pendingText!==null)state.applyPrefill(pendingText);
    function current(){return root.isConnected && active === state && mark===nextMount;}
    function phase(value){root.dataset.aiPhase=value;}
    function syncPromptHeight(){
      prompt.style.height='auto';
      var needed=prompt.scrollHeight,limit=192;
      prompt.style.height=Math.min(limit,Math.max(50,needed))+'px';
      prompt.style.overflowY=needed>limit?'auto':'hidden';
    }
    prompt.addEventListener('input',syncPromptHeight);
    function nearLatest(){return messages.scrollHeight-messages.clientHeight-messages.scrollTop<58;}
    function updateJump(){
      jump.hidden=state.followLatest||messages.scrollHeight<=messages.clientHeight+4;
      var scrolled=String(messages.scrollTop>2);if(reading.dataset.scrolled!==scrolled)reading.dataset.scrolled=scrolled;
    }
    messages.addEventListener('scroll',function(){state.followLatest=nearLatest();updateJump();},{passive:true});
    messages.addEventListener('wheel',function(e){if(e.deltaY<0){state.followLatest=false;updateJump();}},{passive:true});
    messages.addEventListener('keydown',function(e){if(['PageUp','Home','ArrowUp'].includes(e.key)){state.followLatest=false;updateJump();}});
    if(typeof ResizeObserver!=='undefined'){
      state.resizeObserver=new ResizeObserver(function(){
        if(!current()){state.resizeObserver.disconnect();return;}
        if(state.followLatest)scroll();else updateJump();
      });state.resizeObserver.observe(messages);
    }
    function scroll(force){
      if(force===true)state.followLatest=true;
      if(!state.followLatest){updateJump();return;}
      if(state.scrollFrame)cancelAnimationFrame(state.scrollFrame);
      state.scrollFrame=requestAnimationFrame(function(){
        state.scrollFrame=0;if(!current())return;
        if(state.followLatest){messages.scrollTop=messages.scrollHeight;}updateJump();
      });
    }
    function readAnchor(){
      var top=messages.getBoundingClientRect().top;
      var row=Array.from(messages.children).find(function(el){return el.dataset.messageId&&el.getBoundingClientRect().bottom>top+2;});
      return {top:messages.scrollTop,id:row?.dataset.messageId,offset:row?row.getBoundingClientRect().top-top:0};
    }
    function restoreAnchor(anchor){
      var row=Array.from(messages.children).find(function(el){return el.dataset.messageId===anchor.id;});
      messages.scrollTop=row&&anchor.id?messages.scrollTop+row.getBoundingClientRect().top-messages.getBoundingClientRect().top-anchor.offset:anchor.top;
      updateJump();
    }
    async function imageAttachment(file){
      if(file.size>12*1024*1024)throw new Error('单张原图不能超过 12 MB。');
      var url=URL.createObjectURL(file),image=new Image();
      try{
        await new Promise(function(resolve,reject){image.onload=resolve;image.onerror=function(){reject(new Error('无法读取此图片。'));};image.src=url;});
        var scale=Math.min(1,1024/Math.max(image.naturalWidth,image.naturalHeight)); 
        var canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
        for(var i=0;i<6;i++){canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
          var data=canvas.toDataURL('image/jpeg',0.75);
          if(data.length<=133360)return {name:file.name,type:'image',data:data};
          scale*=0.72;
        }
        throw new Error('图片无法压缩到 100 KB 内，请裁剪后重试。');
      }finally{URL.revokeObjectURL(url);}
    }
    async function officeAttachment(file,maxChars){
      if(file.size>1024*1024)throw new Error('DOCX / XLSX 压缩文件须在 1 MB 以内，请拆分后重试。');
      if(maxChars<1)throw new Error('文本附件已达到 12000 字符上限。');
      const bytes=new Uint8Array(await file.arrayBuffer());var raw='';
      for(let i=0;i<bytes.length;i+=16384)raw+=String.fromCharCode(...bytes.subarray(i,i+16384));
      const result=await request('/attachments/prepare','POST',{name:file.name,data:btoa(raw),maxChars});
      if(result.type!=='text'||typeof result.text!=='string'||!result.text.trim()||result.text.length>maxChars||!['docx','xlsx'].includes(result.format))throw new Error('本地提取接口未返回可核对文本。');
      return result;
    }
    function drawAttachments(){
      attachmentList.replaceChildren();attachmentList.hidden=!state.attachments.length;
      state.attachments.forEach(function(a,index){
        var chip=$('div','ai5-attachment-chip'),label=a.name+(a.type==='image'?'（图片）':a.format?'（'+a.format.toUpperCase()+' 文本'+(a.truncated?'，已截断':'')+'）':'（文本）');
        chip.append($('span','',label),button('查看',()=>previewAttachment(a)),button('移除',function(){if(!state.busy){state.attachments.splice(index,1);drawAttachments();}}));attachmentList.append(chip);
      });
      attachmentList.querySelectorAll('button').forEach(function(b){b.disabled=state.busy||state.readingFile});
    }
    picker.addEventListener('change',async function(){
      if(state.busy||state.readingFile)return;
      var files=Array.from(picker.files||[]);picker.value='';if(!files.length)return;
      state.readingFile=true;busy(false);
      var added=[];
      try{
        if(state.attachments.length+files.length>3)throw new Error('一次最多添加 3 个附件。');
        var count=state.attachments.filter(a=>a.type==='image').length,total=state.attachments.filter(a=>a.type==='text').reduce((n,a)=>n+a.text.length,0);
        for(var f of files){
          var ext=(f.name.split('.').pop()||'').toLowerCase();
          if(['jpg','jpeg','png'].includes(ext)){if(++count>1)throw new Error('一次最多添加一张图片。');added.push(await imageAttachment(f));}
          else if(['txt','csv','md','json'].includes(ext)){
            if(f.size>50000)throw new Error('文本附件过大。每次最多读取 12000 字符。');
            var content;try{content=new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer()).trim();}catch{throw new Error('请先将文本文件另存为 UTF-8 编码。');}
            if(!content||content.includes('\u0000')||(total+=content.length)>12000)throw new Error('文本附件须可读且合计不超过 12000 字符。');
            added.push({name:f.name,type:'text',text:content});
          }else if(['docx','xlsx'].includes(ext)){
            const prepared=await officeAttachment(f,12000-total);total+=prepared.text.length;added.push(prepared);
          }else throw new Error('目前支持 TXT、CSV、MD、JSON、DOCX、XLSX、JPEG、PNG。PDF、扫描件 OCR、旧 DOC/XLS 或微信直读不支持，请先另存为受支持文件。');
        }
        state.attachments=state.attachments.concat(added);drawAttachments();
        var office=added.filter(a=>a.format);status(root,office.length?'Office 文件已在本机提取文本。'+(office.some(a=>a.truncated)?'有内容已截断；':'')+'可点「查看」核对，确认发送前不会交给模型。':'附件已准备。发送时会将文件内容提供给当前选择的模型。');
      }catch(e){alertError(root,e);}
      finally{state.readingFile=false;if(current())busy(false);}
    });
    function busy(on){
      state.busy=on;
      send.disabled=on || !chosenModel(select) || state.loading || state.readingFile;send.hidden=on;
      stop.hidden=!on;stop.disabled=false;
      select.disabled=on || !state.profiles.length;
      newChatButton.disabled=on;
      list.querySelectorAll('button').forEach(function(i){i.disabled=on;});
      prompt.disabled=on;attach.disabled=on||state.readingFile;toolToggle.disabled=on;messages.querySelectorAll('.ai5-message-actions button,.ai5-draft-save').forEach(function(b){b.disabled=on;});drawAttachments();
      if(!on){phase('idle');syncPromptHeight();}
      if(!on&&!state.loading&&current()&&state.followLatest&&[document.body,send,stop,prompt].includes(document.activeElement))prompt.focus({preventScroll:true});
    }
    function emptyMessages(text, sub) {
      state.followLatest=true;messages.replaceChildren();updateJump();
      var box=$('div','ai5-empty');
      var mark=$('span','ai5-empty-mark');mark.append(aiIcon('spark'));box.append(mark,$('strong','',text),$('p','section-sub',sub || ''));
      messages.append(box);
    }
    function renderMessage(role,text,statusText,files,enter){
      var isUser=role==='user';
      var row=$('article','ai5-message '+(isUser?'ai5-user':'ai5-assistant'));
      var name=$('div','ai5-role');
      if(!isUser&&role!=='system'){var avatar=$('span','ai5-message-avatar');avatar.append(aiIcon('spark'));name.append(avatar);}
      name.append($('span','',isUser?'我':role==='system'?'系统':'AI 助手'));if(enter)row.classList.add('ai5-message-enter');
      var content=$('div','ai5-message-text',text || '');
      row.append(name,content);
      if(Array.isArray(files)&&files.length){var fileLabel=$('div','ai5-message-files','附件：'+files.map(function(a){return a.name;}).join('、'));row.append(fileLabel);}
      if(statusText)row.append($('small','ai5-muted',statusText));
      if(messages.querySelector('.ai5-empty')) messages.replaceChildren();
      messages.append(row);
      return {row:row,content:content};
    }
    function drawHistory(data,preserve){
      var keep=preserve&&!state.followLatest,anchor=keep?readAnchor():null;
      if(state.scrollFrame){cancelAnimationFrame(state.scrollFrame);state.scrollFrame=0;}
      if(!keep)state.followLatest=true;
      messages.replaceChildren();
      if(!data.length){emptyMessages('开始新的对话','输入任意问题即可向当前选择的模型发起对话。');return;}
      data.forEach(function(m,index){
        if(m.role==='user'||m.role==='assistant'||m.role==='system'){
          var modelText=typeof m.content==='string'?m.content:(typeof m.text==='string'?m.text:'');var content=modelText;
          var flag=m.status==='stopped'?'已停止':m.status==='error'?'生成失败':m.status==='interrupted'?'生成中断':m.status==='generating'?'生成中':m.status==='truncated'?'回答达到长度上限':m.status==='filtered'?'回答被服务过滤':null;
          if(!content&&m.role==='assistant'&&flag)content=flag+'。';
          if(!content&&m.proposal)content='模型提出了一个本地操作草稿，需要您核对并确认；尚未执行。';
          var rendered=renderMessage(m.role,content,flag,m.attachments);if(m.id)rendered.row.dataset.messageId=m.id;
          if(m.role==='assistant'){
            var actions=$('div','ai5-message-actions');
            if(modelText.trim())actions.append(button('复制回复',async function(){
              if(!content.trim())return;
              await window.ClassLensAuth.verifyCurrent();try{if(!navigator.clipboard?.writeText)throw new Error('clipboard unavailable');await navigator.clipboard.writeText(content);}
              catch(e){var field=$('textarea','ai5-copy-buffer');field.value=content;document.body.append(field);field.select();var copied=false;try{copied=document.execCommand('copy');}finally{field.remove();}if(!copied)throw new Error('未能访问剪贴板，可选中回复文字后手动复制。');}
              status(root,'回复已复制。');
            }));
            if(index===data.length-1&&m.status!=='generating'){
              actions.append(button(m.status==='complete'?'重新生成':'重试',function(){return sendMessage(true);}));
            }
            if(actions.childNodes.length)rendered.row.append(actions);
          }
          if(m.role==='assistant'&&m.status==='complete'&&m.proposal&&['todo','plan'].includes(m.proposal.kind)){
            const proposal=m.proposal,box=$('div','ai5-tool-proposal');
            box.append($('strong','',proposal.kind==='todo'?'待核对的待办草稿':'待核对的教学计划草稿'),$('p','section-sub',proposal.kind==='todo'?proposal.title:proposal.unitTitle));
            box.append($('p','ai5-muted','仅建议，未自动创建记录。您需明确选择实际班级和学科。'));
            box.append(button('查看并确认草稿',function(){return proposal.kind==='todo'?createTodo(modelText,root,proposal,m.id):createPlan(modelText,root,proposal,m.id);},'btn-primary'));
            rendered.row.append(box);
          }
          if(m.role==='assistant'&&m.status==='complete'&&modelText.trim()){
            var taskButton=button('从回答创建待办',function(){return createTodo(modelText,root);});taskButton.classList.add('ai5-draft-save');
            var planButton=button('从回答创建教学计划',function(){return createPlan(modelText,root);});planButton.classList.add('ai5-draft-save');
            (rendered.row.querySelector('.ai5-message-actions')||rendered.row).append(taskButton,planButton);
          }
          var ctx=state.draftChats.get(state.id);
          if(ctx && m.role==='assistant' && m.status==='complete' && modelText.trim()){
            var saveButton=button(ctx.kind==='prep'?'保存教案草稿':'保存沟通草稿',function(){saveDraft(ctx,modelText,root);});
            saveButton.classList.add('ai5-draft-save');(rendered.row.querySelector('.ai5-message-actions')||rendered.row).append(saveButton);
          }
        }
      });if(keep){state.followLatest=false;restoreAnchor(anchor);}else scroll(true);
    }
    function drawChats(){
      list.replaceChildren();
      if(!state.chats.length){list.append($('p','ai5-muted ai5-list-empty','暂无会话记录'));return;}
      state.chats.forEach(function(c){
        var id=idOf(c); if(!id)return;
        var row=$('div','ai5-chat-item'+(id===state.id?' active':''));row.dataset.chatId=id;
        var link=button(c.title||c.name||'新会话',function(){
          if(c.locked){status(root,'此会话的权限范围已变化，历史已锁定。可新建会话或删除旧记录。');return;}
          return chooseChat(id);
        });
        link.className='ai5-chat-link';if(id===state.id)link.setAttribute('aria-current','true');
        link.title=c.locked?'历史已锁定':link.textContent;if(c.locked){link.setAttribute('aria-label','权限已变化的会话');}
        var tm=$('small','ai5-muted',dateLabel(c.updatedAt||c.updated_at||c.createdAt||c.created_at));
        var del=button('删除',async function(){
          if(state.busy)return;
          if(!await confirmDialog('删除这段会话？','此会话及其消息将从当前账号中移除。','删除'))return;
          await request('/chats/'+encodeURIComponent(id),'DELETE');
          if(state.id===id){state.id=null;state.chatBaseUrl='';drawHistory([]);}
          await refreshChats();
        });
        del.className='ai5-chat-delete';del.setAttribute('aria-label','删除会话 '+link.textContent);
        row.append(link,tm,del);list.append(row);
      });
      if(state.busy) list.querySelectorAll('button').forEach(function(x){x.disabled=true;});
    }
    async function refreshChats(){
      var result=await request('/chats');
      if(!current())return;
      state.chats=items(result,'chats');
      drawChats();
    }
    async function chooseChat(id){
      if(state.busy || !id)return;
      var epoch=++state.loadEpoch;state.loading=true;send.disabled=true;status(root,'正在读取会话…');
      try{
        var raw=await request('/chats/'+encodeURIComponent(id));
        if(!current()||epoch!==state.loadEpoch)return;
        state.draftContext=null;
        var info=chatInfo(raw);
        state.id=id;state.chatBaseUrl=info.baseUrl||'';state.providerLocked=info.providerLocked!==false;drawChats();
        var profile=info.profileId||info.profile_id;
        var model=info.model||info.modelId||info.model_id;
        if(profile&&model)profileSelect(state.profiles,select,[String(profile),String(model)]);
        historyNote.textContent=info.title||'历史会话';
        drawHistory(chatMessages(raw));closeMobileHistory();status(root,'');
      }catch(e){if(current()&&epoch===state.loadEpoch){
        if(e.status===401||e.status===403){state.id=null;state.chatBaseUrl='';state.draftChats.clear();state.attachments=[];prompt.value='';emptyMessages('会话无法访问','权限或登录已变化，请重新登录或新建会话。');drawAttachments();}
        throw e;
      }}
      finally{if(current()&&epoch===state.loadEpoch){state.loading=false;busy(false);}}
    }
    async function newChat(){
      if(state.busy||state.loading)return;
      state.draftContext=null;state.followLatest=true;var epoch=++state.loadEpoch;state.loading=true;newChatButton.disabled=true;send.disabled=true;
      try{
        var raw=await request('/chats','POST',{title:'新建会话'});
        var id=idOf(chatInfo(raw));if(!id)throw new Error('创建会话后未收到会话标识，请刷新重试。');
        if(!current()||epoch!==state.loadEpoch)return;
        state.id=id;state.chatBaseUrl='';state.attachments=[];drawAttachments();historyNote.textContent=chatInfo(raw).title||'新建会话';
        await refreshChats();if(!current()||epoch!==state.loadEpoch)return;drawHistory([]);closeMobileHistory();prompt.value='';syncPromptHeight();status(root,'');
      }finally{if(current()&&epoch===state.loadEpoch){state.loading=false;busy(false);}}
    }
    async function createChat(selection){
      var raw=await request('/chats','POST',{title:'新建会话'});
      var id=idOf(chatInfo(raw));
      if(!id) throw new Error('新会话创建后未返回会话标识，请刷新后重试。');
      state.id=id;state.chatBaseUrl='';if(state.draftContext){state.draftChats.set(id,state.draftContext);state.draftContext=null;}await refreshChats();return id;
    }
    function setSelectionHint(){
      var valid=!!chosenModel(select);
      send.disabled=state.busy||state.loading||!valid;
      if(!valid && !state.busy)status(root,'尚未配置可用模型，请先在模型配置中添加接口、密钥和模型。');
      else if(!state.busy)status(root,'');
    }
    select.addEventListener('change',setSelectionHint);
    async function stopGeneration(){
      if(!state.busy)return;
      var ctrl=state.controller,chat=state.id;stop.disabled=true;phase('stopping');status(root,'正在停止生成…');
      try {
        if(!chat){if(ctrl&&state.controller===ctrl)ctrl.abort();return;}
        var result=await request('/chats/'+encodeURIComponent(chat)+'/stop','POST',{});
        if(!current()||state.controller!==ctrl||state.id!==chat)return;
        if(result.stopped===false){if(ctrl)ctrl.abort();}
        else if(ctrl){setTimeout(function(){if(state.controller===ctrl && state.busy)ctrl.abort();},1800);}
      }catch(e){if(current()&&state.controller===ctrl&&state.id===chat){alertError(root,e);if(ctrl)ctrl.abort();}}
    }
    compose.addEventListener('submit',function(ev){ev.preventDefault();return sendMessage(false);});
    async function sendMessage(retry){
      if(state.busy||state.loading||state.readingFile)return;
      var selection=chosenModel(select),text=retry?'':prompt.value.trim();
      if(!selection){status(root,'请先配置并选择一个模型。');return;}
      if(retry&&!state.id)return;if(!retry&&!text){prompt.focus();return;}
      var selectedProfile=state.profiles.find(function(p){return idOf(p)===selection[0];});
      if(state.chatBaseUrl&&selectedProfile&&baseOf(selectedProfile)!==state.chatBaseUrl){
        if(state.providerLocked===false){
          const detail=retry?'该会话尚无成功或部分模型回复。选择继续后，上次问题与附件将发送至新模型服务。':'该会话尚无成功或部分模型回复。选择继续后，仅发送本次问题及选中的附件，不发送失败的历史问题。';
          if(!await confirmDialog('切换模型服务',detail,'确认切换并发送'))return;
        }else{
          if(retry){status(root,'重新生成必须使用原会话所属的模型服务；如需其他服务请新建会话。');return;}
          if(!await confirmDialog('切换模型服务','现有会话的内容不会发送到另一家服务。新建会话，并向新服务发送这条消息及此次选中的附件？','新建会话'))return;
          state.id=null;state.chatBaseUrl='';drawHistory([]);
        }
      }
      var files=retry?[]:state.attachments.slice(),useTools=toolToggle.checked;
      if(files.length&&!await confirmDialog('发送附件给模型','所选附件的文字或图片将随提示一并发送至模型服务并保存在本机历史中。'+(files.some(a=>a.format)?'Office 文件仅发送本地提取后的文本，不上传原二进制文件。':'')+(files.some(a=>a.truncated)?'部分附件已截断，请先核对提取范围。':'')+'请确认不包含不必要的学生个人信息。','发送'))return;
      var animateNew=!state.keyboardSend;state.keyboardSend=false;if(!retry){prompt.value='';syncPromptHeight();}busy(true);phase('sending');status(root,'正在发送至模型服务…');
      var controller=new AbortController();state.controller=controller;
      var target=null, userRow=null, partial='', reachedEnd=false, streamError=null, cancelled=false, displayed=false, savedByServer=false,revoked=false,mode='',proposed=false;
      try {
        var id=state.id||await createChat(selection);
        if(controller.signal.aborted)throw new DOMException('已停止','AbortError');
        if(!current())return;
        if(!retry)userRow=renderMessage('user',text,null,files,animateNew);
        target=renderMessage('assistant','正在等待模型响应…',null,null,animateNew);target.row.classList.add('ai5-waiting');phase('waiting');scroll();displayed=true;
        var response;
        try{response=await fetch(BASE+'/chats/'+encodeURIComponent(id)+'/stream',{
          method:'POST',credentials:'same-origin',headers:headers(true,'text/event-stream'),body:JSON.stringify(retry?{retry:true,profileId:selection[0],model:selection[1],useTools}:{text:text,profileId:selection[0],model:selection[1],attachments:files,useTools}),signal:controller.signal
        });}catch(e){if(e.name==='AbortError')throw e;throw new Error('无法连接模型服务，请检查网络或模型配置。');}
        if(!response.ok){var errbody;try{errbody=await response.json();}catch(e){}revoked=response.status===401||response.status===403||errbody?.code==='EXPECTED_ACCOUNT_MISMATCH';window.ClassLensAuth?.handleApiFailure(response.status,errbody?.code);throw new Error(jsonError(errbody,response.status));}
        if(!response.body || !(response.headers.get('content-type')||'').includes('text/event-stream'))throw new Error('模型接口未返回可读取的流式响应。');
        status(root,'正在思考 · 等待模型响应…');
        await readSSE(response.body,function(event, raw){
          var data;
          if(raw==='[DONE]'){reachedEnd=true;return;}
          try{data=JSON.parse(raw);}catch(e){if(event==='delta'||event==='message'){data={text:raw};}else throw new Error('收到格式无效的模型响应。');}
          var typ=event==='message'?(data.type||data.event||event):event;
          if(typ==='meta'){savedByServer=true;if(userRow&&data.userMessageId)userRow.row.dataset.messageId=data.userMessageId;if(data.assistantMessageId)target.row.dataset.messageId=data.assistantMessageId;if(!retry){state.attachments=[];drawAttachments();}if(data.contextLimited)hint.textContent='长会话仅携带近期上下文；历史消息仍保存在工作台。请勿提交不必要的学生敏感信息。';return;}
          if(typ==='proposal'&&data.proposal){proposed=true;target.row.classList.remove('ai5-waiting','ai5-streaming');phase('saving');if(!partial)target.content.textContent='已收到模型提出的待确认操作草稿，尚未执行。';status(root,'正在保存操作草稿…');return;}
          if(typ==='mode'){mode=data.mode;status(root,mode==='json'?'普通响应 · 等待完整回答…':'正在思考 · 等待模型首段输出…');return;}
          if(typ==='error'||data.error){revoked=data.clear===true||data.code==='AUTH_SCOPE_CHANGED';var m=(typeof data.error==='string'?data.error:data.error&&data.error.message)||(typeof data.message==='string'?data.message:'')||'模型生成失败。'; streamError=new Error(m);return;}
          if(typ==='done'||typ==='completed'||typ==='finish'||data.done===true){cancelled=data.status==='stopped'||data.status==='cancelled'; reachedEnd=true;return;}
          if(typ==='stopped'||typ==='cancelled'){cancelled=true;reachedEnd=true;return;}
          var delta='';
          if(typ==='delta'||typ==='token'||typ==='chunk'||typ==='message'){
            delta=typeof data.text==='string'?data.text:typeof data.delta==='string'?data.delta:typeof data.content==='string'?data.content:data.delta&&typeof data.delta.content==='string'?data.delta.content:'';
            if(!delta&&data.choices&&data.choices[0]&&data.choices[0].delta)delta=data.choices[0].delta.content||'';
          }
          if(delta&&!revoked){partial+=delta;target.row.classList.remove('ai5-waiting');target.row.classList.add('ai5-streaming');phase(mode==='json'?'saving':'streaming');target.content.textContent=partial;scroll();status(root,mode==='json'?'已收到完整响应，正在保存…':'正在生成…');}
        });
        if(streamError)throw streamError;
        if(!reachedEnd && !cancelled)throw new Error('模型连接意外中断，已接收的内容可能不完整。');
        if(!partial&&!cancelled&&!proposed)throw new Error('模型结束生成但没有返回文本或草稿，请换一个问题或检查模型配置。');
        status(root,cancelled?'已停止生成。':proposed?'操作建议已保存，尚未执行。':'回答已保存。');
      }catch(e){
        cancelled=cancelled||e.name==='AbortError';
        if(current()){
          if(revoked){state.id=null;state.chatBaseUrl='';state.draftChats.clear();state.attachments=[];prompt.value='';emptyMessages('账号权限已变化','请重新登录或新建会话。');drawAttachments();alertError(root,e);}
          else if(cancelled){if(!savedByServer&&!retry)prompt.value=text;status(root,'已停止生成。');}
          else {alertError(root,e);if(!savedByServer&&!retry)prompt.value=text;}
          if(!revoked&&!savedByServer){userRow?.row.remove();target?.row.remove();if(!messages.children.length)drawHistory([]);}
          else if(!revoked&&target){
            target.row.classList.remove('ai5-waiting','ai5-streaming');target.content.textContent=partial || (cancelled?'已停止生成。':'未收到模型回答。');
            target.row.append($('small','ai5-muted',cancelled?'已停止':'回答未完成'));
          }
        }
      }finally{
        state.controller=null;
        if(current()){
          try{
            await refreshChats();
            if(state.id){var snapshot=await request('/chats/'+encodeURIComponent(state.id));if(current()){
              var saved=chatMessages(snapshot);
              if(saved.length)drawHistory(saved,true);
              else if(!savedByServer)emptyMessages('开始新的对话','输入任意问题即可向当前选择的模型发起对话。');
              historyNote.textContent=chatInfo(snapshot).title||'当前会话';state.chatBaseUrl=chatInfo(snapshot).baseUrl||'';state.providerLocked=chatInfo(snapshot).providerLocked!==false;
            }}
          }catch(e){
            if(e.status===401||e.status===403){state.id=null;state.chatBaseUrl='';state.draftChats.clear();state.attachments=[];prompt.value='';emptyMessages('账号权限已变化','请重新登录或新建会话。');}
            alertError(root,e);
          }
          busy(false);
        }
      }
    }
    prompt.addEventListener('keydown',function(e){if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){e.preventDefault();if(!send.disabled){state.keyboardSend=true;compose.requestSubmit();}}});
    emptyMessages('准备开始对话','正在加载您的模型配置和历史会话…');
    state.loading=true;send.disabled=true;var loadFailed=false,bootstrapEpoch=state.loadEpoch,autoChoose=false;
    try {
      var responses=await Promise.all([request('/profiles'),request('/chats')]);
      if(!current())return;
      state.profiles=items(responses[0],'profiles');state.chats=items(responses[1],'chats');
      var config=state.profiles[0];profileSelect(state.profiles,select,config?[idOf(config),modelOf(config)]:null);
      drawChats();
      emptyMessages('开始新的对话','输入任意问题即可向已配置的模型提问，也可从左侧继续历史会话。');
      var accessible=state.chats.find(function(c){return !c.locked;});if(accessible&&!startClean&&!state.draftContext){autoChoose=true;await chooseChat(idOf(accessible));}
      if(!state.profiles.length)emptyMessages('请先配置模型','点击右上角“模型配置”，添加您可以访问的大模型服务。');
    }catch(e){loadFailed=true;if(current())alertError(root,e);}
    finally{if(current()&&!autoChoose&&state.loadEpoch===bootstrapEpoch){state.loading=false;busy(false);if(!loadFailed)setSelectionHint();}}
    return root;
  }
  async function readSSE(stream,onEvent){
    var reader=stream.getReader(), decoder=new TextDecoder('utf-8'),buffer='',evt='message',lines=[];
    function dispatch(){if(lines.length)onEvent(evt,lines.join('\n'));evt='message';lines=[];}
    function receive(line){
      if(line.endsWith('\r'))line=line.slice(0,-1);
      if(!line){dispatch();return;}
      if(line.startsWith(':'))return;
      var colon=line.indexOf(':');var field=colon<0?line:line.slice(0,colon);var val=colon<0?'':line.slice(colon+1);if(val.startsWith(' '))val=val.slice(1);
      if(field==='event')evt=val||'message';else if(field==='data')lines.push(val);
    }
    try{for(;;){var part=await reader.read();if(part.done){buffer+=decoder.decode();break;}buffer+=decoder.decode(part.value,{stream:true});var p;while((p=buffer.indexOf('\n'))>=0){receive(buffer.slice(0,p));buffer=buffer.slice(p+1);}if(buffer.length>2*1024*1024)throw new Error('模型响应异常，单条数据过大。');}
    if(buffer)receive(buffer);dispatch();}
    finally{reader.releaseLock();}
  }
  async function settings(container){
    container.replaceChildren();
    var root=$('section','ai5-root ai5-settings');
    var card=section('模型配置','配置大模型兼容接口。密钥保存在本机服务端，不会在页面中回显。');
    card.append(feedback());
    var top=$('div','ai5-settings-toolbar');
    var plus=button('＋ 添加模型配置',function(){editProfile(null);},'btn-primary');
    top.append(plus,$('span','ai5-muted','可为同一个接口添加多个模型名称，使用时自由切换。'));card.append(top);
    var list=$('div','ai5-profile-grid');card.append(list);root.append(card);
    var editor=$('section','card ai5-editor');editor.hidden=true;root.append(editor);container.append(root);
    var profiles=[],saving=false;
    var valid=()=>root.isConnected;
    async function load(){
      status(root,'正在读取配置…');
      try{var result=await request('/profiles');if(!valid())return;profiles=items(result,'profiles');draw();status(root,'');}
      catch(e){alertError(root,e);}
    }
    function draw(){
      list.replaceChildren();
      if(!profiles.length){var n=$('div','ai5-empty');n.append($('strong','','尚未添加模型'),$('p','section-sub','添加您的接口地址、API Key 和模型名称后，即可在 AI 教学助手中开始对话。'));list.append(n);return;}
      profiles.forEach(function(p){
        var id=idOf(p);if(!id)return;
        var item=$('article','ai5-profile-card');
        var title=$('div','ai5-profile-title');title.append($('h3','section-title',profileName(p)),$('span','ai5-pill',p.hasApiKey||p.hasKey||p.has_key||p.keyConfigured?'密钥已配置':(p.allowLocal?'本地接口':'尚未配置密钥')));
        var url=$('p','ai5-url',baseOf(p));
        var chips=$('div','ai5-chips');modelsOf(p).forEach(function(m){chips.append($('span','ai5-chip',m));});
        if(!chips.children.length)chips.append($('span','ai5-muted','未填写模型名称'));
        var controls=$('div','ai5-actions');
        controls.append(button('编辑',function(){editProfile(p);}),button('查询模型',function(){editProfile(p,true);}),button('测试连接',async function(e){
          var b=e.currentTarget;if(!await confirmDialog('测试模型连接','将向所选模型发送一条简短测试消息。服务商可能按 API 调用计费。','开始测试'))return;setLoading(b,true,'测试中…');
          try{var result=await request('/profiles/'+encodeURIComponent(id)+'/test','POST',{model:modelOf(p)});if(result&&result.ok===false)throw new Error(jsonError(result,400));status(root,result.message||'模型文本接口连接成功。');}
          finally{setLoading(b,false);}
        }),button('删除',async function(){
          if(!await confirmDialog('删除模型配置？','删除后，该配置将不能再用于新的对话。历史会话仍可查看。','删除'))return;
          await request('/profiles/'+encodeURIComponent(id),'DELETE');if(!valid())return;editor.hidden=true;await load();status(root,'模型配置已删除。');
        },'btn-danger'));
        item.append(title,url,chips,controls);list.append(item);
      });
    }
    function editProfile(p, queryNow){
      editor.replaceChildren();editor.hidden=false;
      var title=$('div','ai5-editor-title');title.append($('h3','section-title',p?'编辑模型配置':'新建模型配置'),button('关闭',function(){editor.hidden=true;editor.replaceChildren();}));
      editor.append(title);
      var form=$('form','ai5-profile-form');
      function field(label, input, sub){
        var l=$('label','ai5-field');l.append($('span','',label),input);
        if(sub)l.append($('small','ai5-muted',sub));return l;
      }
      var name=$('input','input');name.required=true;name.maxLength=80;name.placeholder='例如：教研模型';name.value=p?profileName(p):'';
      var base=$('input','input');base.required=true;base.type='url';base.maxLength=500;base.placeholder='https://api.example.com/v1';base.value=p?baseOf(p):'';
      var key=$('input','input');key.type='password';key.autocomplete='new-password';key.spellcheck=false;key.maxLength=4096;key.placeholder=p&&(p.hasApiKey||p.hasKey||p.has_key||p.keyConfigured)?'已设置，留空保留原密钥':'填写模型服务的 API Key（如需）';
      var models=$('textarea','input');models.required=true;models.rows=3;models.maxLength=16000;models.placeholder='每行一个模型名称，例如教研模型的实际 ID';models.value=p?modelsOf(p).join('\n'):'';
      var model=$('select','select');
      var mode=$('select','select');addOptions(mode,[{value:'auto',label:'自动识别（优先流式）'},{value:'stream',label:'流式 SSE（严格）'},{value:'json',label:'普通 JSON 完整回答'}],p?.responseMode||'auto');
      function modelValues(){return Array.from(new Set(models.value.split(/[\n,，]+/).map(function(m){return m.trim();}).filter(Boolean)));}
      function updateDefault(){var previous=model.value||(p&&modelOf(p));var values=modelValues();addOptions(model,values.length?values.map(function(v){return{value:v,label:v};}):[{value:'',label:'请先填写模型名称'}],previous);}
      models.addEventListener('input',updateDefault);
      updateDefault();
      var allowLocal=$('input');allowLocal.type='checkbox';allowLocal.checked=!!(p&&(p.allowLocal||p.allow_local));var localRow=$('label','ai5-check');localRow.append(allowLocal,$('span','','此接口是本机运行的模型服务（仅允许回环地址）'));
      form.append(field('方案名称',name),field('API Base URL',base,'填写服务的兼容 API 根地址，不要填完整 chat/completions 地址。'),field('API Key',key,'仅提交到本机后端；修改其他信息时可保留原密钥。'),localRow,field('候选模型',models,'支持每行一个或逗号分隔，保存后可从对话顶部切换。'),field('默认模型',model),field('响应方式',mode,'不支持流式的服务请选择普通 JSON，软件不会伪造逐字输出。'));
      var discovery=$('div','ai5-discovery');discovery.hidden=true;
      var toolRow=$('div','ai5-actions');
      var discover=button('读取服务可用模型',discoverModels);
      toolRow.append($('span','ai5-muted','填写接口与密钥后即可查询实际模型，无需提前知道模型名称。'));
      var save=$('button','btn btn-primary ai5-button','保存配置');save.type='submit';
      toolRow.append(discover,save);form.append(discovery,toolRow);editor.append(form);
      function appendModels(values){
        models.value=Array.from(new Set(modelValues().concat(values))).join('\n');
        updateDefault();
      }
      async function discoverModels(){
        if(!base.value.trim()){alertError(root,new Error('请先填写 API 地址。'));base.focus();return;}
        setLoading(discover,true,'正在查询…');discovery.hidden=false;discovery.replaceChildren($('p','ai5-muted','正在查询该配置对应的模型服务…'));
        try{
          var payload={baseUrl:base.value.trim(),allowLocal:allowLocal.checked};if(key.value)payload.apiKey=key.value;if(p)payload.profileId=idOf(p);var raw=await request('/profiles/discover','POST',payload);
          var found=items(raw,'models').map(function(x){return typeof x==='string'?x:String((x&&(x.id||x.name))||'');}).filter(Boolean);
          if(!found.length&&Array.isArray(raw.data))found=raw.data.map(function(x){return x.id||x.name;}).filter(Boolean);
          discovery.replaceChildren($('strong','', '可用模型（' + found.length + '）'));
          if(!found.length){discovery.append($('p','ai5-muted','接口未返回模型。可手动填写服务提供商的准确模型名称。'));return;}
          var filter=$('input','input');filter.placeholder='搜索模型名称';var rows=$('div','ai5-discovery-list');
          var selected=new Set(modelValues().filter(function(m){return found.includes(m);}));
          function render(){rows.replaceChildren();found.filter(function(m){return String(m).toLowerCase().includes(filter.value.toLowerCase());}).forEach(function(m){
            var label=$('label','ai5-check');var check=$('input');check.type='checkbox';check.checked=selected.has(m);check.addEventListener('change',function(){if(check.checked)selected.add(m);else selected.delete(m);});label.append(check,$('span','',m));rows.append(label);
          });}
          filter.addEventListener('input',render);render();
          discovery.append(filter,rows,button('添加选中模型',function(){appendModels(Array.from(selected));status(root,'选中的模型已加入候选，请保存配置。');}));
        }catch(e){discovery.replaceChildren($('p','ai5-error',e.message));}
        finally{setLoading(discover,false);}
      }
      form.addEventListener('submit',async function(e){
        e.preventDefault();if(saving)return;
        var all=modelValues();
        if(!name.value.trim()||!base.value.trim()||!all.length){status(root,'请填写名称、接口地址及至少一个模型名称。');return;}
        if(all.some(function(m){return m.length>200;})){alertError(root,new Error('模型名称过长，请检查后保存。'));return;}
        var payload={name:name.value.trim(),baseUrl:base.value.trim(),models:all,activeModel:model.value||all[0],allowLocal:allowLocal.checked,responseMode:mode.value};
        if(key.value)payload.apiKey=key.value;
        saving=true;setLoading(save,true,'正在保存…');
        try {
          await request(p?'/profiles/'+encodeURIComponent(idOf(p)):'/profiles',p?'PUT':'POST',payload);
          key.value='';if(!valid())return;editor.hidden=true;editor.replaceChildren();await load();status(root,'模型配置已保存。可在 AI 助手中选择。');
        }catch(err){alertError(root,err);}
        finally{saving=false;setLoading(save,false);}
      });
      editor.scrollIntoView({block:'nearest',behavior:'smooth'});name.focus({preventScroll:true});
      if(queryNow&&p)discoverModels();
    }
    await load();
    return root;
  }
  window.ClassLensAI={mount:mount,settings:settings,prefill:prefill,setDraftContext:setDraftContext};
})();
