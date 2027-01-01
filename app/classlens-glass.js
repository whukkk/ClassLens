(() => {
  'use strict';
  const root=document.documentElement, page=document.getElementById('page-root'),nav=document.getElementById('nav-list');
  const user=document.getElementById('cl-current-user'),footer=document.querySelector('.privacy-foot');
  const reduce=matchMedia('(prefers-reduced-motion: reduce)');
  let account,accountName,accountRole,avatar;
  const svg=(path)=>'<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+path+'</svg>';
  if(footer){
    account=document.createElement('button');account.type='button';account.className='cl52-account';
    account.setAttribute('aria-label','个人中心与设置');account.title='个人中心与设置';
    account.innerHTML='<span class="cl52-avatar" aria-hidden="true">班</span><span class="cl52-account-copy"><strong>个人中心</strong><small>账号与设置</small></span>'+svg('<path d="M9 5l7 7-7 7"/>');
    accountName=account.querySelector('strong');accountRole=account.querySelector('small');avatar=account.querySelector('.cl52-avatar');
    account.addEventListener('click',()=>window.app?.navigate('settings'));
    footer.prepend(account);
  }
  function syncIdentity(){
    if(!account)return;
    const authenticated=document.body.classList.contains('cl-authenticated');
    const value=authenticated?(user?.textContent||'').trim():'';
    const split=value.lastIndexOf(' · '),name=split<0?value:value.slice(0,split);
    accountName.textContent=name||'个人中心';accountRole.textContent=split<0?'账号与设置':value.slice(split+3);
    avatar.textContent=name?Array.from(name)[0]:'班';
    account.title=authenticated&&value?value+' · 个人中心与设置':'个人中心与设置';
  }
  function decorateNav(){
    nav?.querySelectorAll('.nav-btn[data-view]').forEach(b=>{
      const name=b.title||b.querySelector('.nav-label')?.textContent||b.dataset.view;
      b.setAttribute('aria-label',name);
      if(b.classList.contains('active')) b.setAttribute('aria-current','page'); else b.removeAttribute('aria-current');
    });
    const key=nav?.querySelector('.nav-btn.active')?.dataset.view;
    if(key){page.dataset.cl52View=key;root.toggleAttribute('data-cl52-still',['scores','class-analysis','score-approvals','students','teaching','reports'].includes(key));}
  }
  function addTopButton(label,path,fn){
    const top=document.querySelector('.topbar-right'), anchor=document.getElementById('notif-wrap');if(!top||!anchor)return;
    const b=document.createElement('button');b.type='button';b.className='icon-glass-btn cl52-quick';b.title=label;b.setAttribute('aria-label',label);b.innerHTML=svg(path);b.addEventListener('click',fn);top.insertBefore(b,anchor);
  }
  addTopButton('打开 AI 助手','<path d="m12 3 2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z"/>',()=>window.app?.navigate('ai-chat'));
  addTopButton('主题与壁纸','<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',async()=>{await window.app?.navigate('settings');page.querySelector('[data-cl-theme]')?.scrollIntoView({block:'start',behavior:reduce.matches?'auto':'smooth'})});
  const tabMemory=new Map();
  const tabKey=(group,index)=>((page.dataset.cl52View||'')+'|'+index+'|'+Array.from(group.querySelectorAll(':scope > .seg-tab')).map(x=>x.textContent.trim()).join('|'));
  // Capture the actual composited pill, not the previous destination, before a click can re-render the tab list.
  page.addEventListener('click',e=>{
    const tab=e.target?.closest('.seg-tab');if(!tab)return;
    const group=tab.closest('.seg-tabs'),indicator=group?.querySelector('.cl52-seg-indicator');if(!group||!indicator)return;
    const i=Array.from(page.querySelectorAll('.seg-tabs')).indexOf(group);
    const base=group.getBoundingClientRect(),rect=indicator.getBoundingClientRect();
    if(rect.width&&rect.height)tabMemory.set(tabKey(group,i),{left:rect.left-base.left-group.clientLeft+group.scrollLeft,top:rect.top-base.top-group.clientTop+group.scrollTop,width:rect.width,height:rect.height});
  },true);
  function decorateTabs(){
    const groups=page.querySelectorAll('.seg-tabs');
    const view=page.dataset.cl52View||'';
    groups.forEach((group,index)=>{
      const tabs=Array.from(group.querySelectorAll(':scope > .seg-tab')),active=tabs.find(b=>b.classList.contains('active'));
      if(tabs.length<2||!active)return;
      const key=tabKey(group,index);
      let indicator=group.querySelector('.cl52-seg-indicator');
      if(!indicator){indicator=document.createElement('span');indicator.className='cl52-seg-indicator';indicator.setAttribute('aria-hidden','true');group.prepend(indicator)}
      group.classList.add('cl52-liquid-tabs');
      const target={left:active.offsetLeft,top:active.offsetTop,width:active.offsetWidth,height:active.offsetHeight};
      if(!target.width||!target.height)return;
      const prev=tabMemory.get(key);
      indicator.style.width=target.width+'px';indicator.style.height=target.height+'px';
      indicator.style.transform='translate('+target.left+'px,'+target.top+'px)';
      if(prev&&prev.left!==target.left&&!reduce.matches&&indicator.animate&&!root.classList.contains('v49-motion-off')){
        indicator.getAnimations().forEach(a=>a.cancel());
        indicator.animate([{transform:'translate('+prev.left+'px,'+prev.top+'px) scaleX('+Math.max(.55,Math.min(1.5,prev.width/target.width))+')'},{transform:'translate('+target.left+'px,'+target.top+'px) scaleX(1.025)',offset:.84},{transform:'translate('+target.left+'px,'+target.top+'px) scaleX(1)'}],{duration:220,easing:'cubic-bezier(.22,.8,.24,1)'});
      }
      tabMemory.set(key,target);if(tabMemory.size>70)tabMemory.delete(tabMemory.keys().next().value);
      tabs.forEach(b=>{b.setAttribute('aria-pressed',String(b===active))});
    });
  }
  function decorateDashboard(){
    if(page.dataset.cl52View!=='dashboard')return;
    page.querySelectorAll('.kpi-card[onclick]').forEach(el=>{if(el.hasAttribute('data-cl52-keyboard'))return;el.setAttribute('data-cl52-keyboard','');el.tabIndex=0;el.setAttribute('role','button');el.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();el.click()}})});
  }
  let scheduled=0;
  const refresh=()=>{scheduled=0;decorateNav();syncIdentity();decorateTabs();decorateDashboard()};
  const schedule=()=>{if(!scheduled)scheduled=requestAnimationFrame(refresh)};
  // Observe app rendering and actual account label; no reading of private storage, no extra network calls.
  if(nav)new MutationObserver(schedule).observe(nav,{subtree:true,attributes:true,attributeFilter:['class','title','hidden']});
  if(user)new MutationObserver(schedule).observe(user,{subtree:true,childList:true,characterData:true});
  new MutationObserver(schedule).observe(document.body,{attributes:true,attributeFilter:['class']});
  if(page)new MutationObserver(records=>{if(records.some(r=>r.target===page||r.type==='attributes'&&r.target.matches?.('.seg-tab')||Array.from(r.addedNodes).some(n=>n.nodeType===1&&(n.matches?.('.seg-tabs,.kpi-card')||n.querySelector?.('.seg-tabs,.kpi-card')))))schedule()}).observe(page,{subtree:true,childList:true,attributes:true,attributeFilter:['class']});
  function decoratePageTools(){
    const shell=document.getElementById('v43-page-tools');if(!shell||shell.querySelector('.cl52-tools-toggle'))return;
    const group=shell.querySelector('.v43-tool-group');if(!group)return;group.id='cl52-mobile-tool-group';
    const button=document.createElement('button');button.type='button';button.className='cl52-tools-toggle';button.setAttribute('aria-controls',group.id);button.setAttribute('aria-expanded','false');button.innerHTML=svg('<path d="M5 7h14M5 12h14M5 17h14"/><circle cx="9" cy="7" r="1.6" fill="currentColor"/><circle cx="15" cy="12" r="1.6" fill="currentColor"/>')+'<span>页面工具</span>';
    button.addEventListener('click',()=>{const open=shell.classList.toggle('cl52-tool-open');button.setAttribute('aria-expanded',String(open));if(!open){const panel=shell.querySelector('.v43-tool-panel');if(panel)panel.hidden=true;group.querySelector('[aria-expanded]')?.setAttribute('aria-expanded','false')}});
    shell.append(button);
  }
  new MutationObserver(decoratePageTools).observe(document.body,{childList:true});
  decoratePageTools();
  const noticePopover=document.getElementById('notif-popover'),noticeTrigger=document.querySelector('#notif-wrap > button');
  function fitNotice(){
    if(!noticePopover||!noticeTrigger)return;
    const open=noticePopover.classList.contains('open');noticeTrigger.setAttribute('aria-expanded',String(open));noticeTrigger.setAttribute('aria-controls','notif-popover');
    if(!open)return;
    const anchor=noticeTrigger.getBoundingClientRect(),width=noticePopover.offsetWidth;
    if(!width)return;
    const left=Math.max(12,Math.min(innerWidth-width-12,anchor.right-width));
    noticePopover.style.right=(anchor.right-left-width)+'px';
    noticePopover.style.maxHeight=Math.max(90,Math.min(420,innerHeight-anchor.bottom-22))+'px';
  }
  if(noticePopover)new MutationObserver(fitNotice).observe(noticePopover,{attributes:true,attributeFilter:['class']});
  function noticeOffset(){fitNotice();const bar=document.querySelector('.topbar');if(bar&&document.body.classList.contains('cl-authenticated'))root.style.setProperty('--cl52-notice-offset',Math.ceil(bar.getBoundingClientRect().bottom+8)+'px')}
  if(window.ResizeObserver){const observer=new ResizeObserver(noticeOffset);const bar=document.querySelector('.topbar');if(bar)observer.observe(bar)}
  window.addEventListener('resize',()=>{schedule();noticeOffset()},{passive:true});
  new MutationObserver(noticeOffset).observe(document.body,{attributes:true,attributeFilter:['class']});
  refresh();noticeOffset();fitNotice();
})();

