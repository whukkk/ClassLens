"""Visual QA for real ClassLens application. Synthetic isolated SQLite only.
Usage: python tests/glass-visual-qa.py --root <source-dir> --output <dir> --label before --baseline
For complete run remove --baseline, --label after. No screenshots of other apps/desktop.
"""
import argparse, contextlib, datetime, json, os, re, shutil, statistics, subprocess, tempfile, time, math
from PIL import Image
from pathlib import Path
from playwright.sync_api import sync_playwright
parser=argparse.ArgumentParser()
parser.add_argument('--root',type=Path,default=Path(__file__).resolve().parents[1])
parser.add_argument('--output',type=Path,required=True)
parser.add_argument('--label',default='after')
parser.add_argument('--baseline',action='store_true')
parser.add_argument('--quick',action='store_true')
parser.add_argument('--spot-check',action='store_true')
parser.add_argument('--table-only',action='store_true')
parser.add_argument('--seg-only',action='store_true')
parser.add_argument('--public-screenshots',type=Path)
args=parser.parse_args();root=args.root.resolve();out=(args.output/args.label).resolve();out.mkdir(parents=True,exist_ok=True)
assert (root/'server/server.cjs').is_file();assert args.label in ('before','after','retest','preview','before-table','revision','revision-table','seg-retest','public-release')
PW='FictionalVisual-927!Cloud';GRADE='初一年级';CLASSES=['初一一班','初一二班','初一三班'];SUBS=['数学','语文','英语']
USERS={'school':'visual_school','lead':'visual_lead','manager':'visual_manager','teacher':'visual_teacher','other':'visual_other'}
MAIN=['dashboard','scores','class-analysis','students','score-approvals','ai-chat','settings','rbac','class-affairs','teaching']
ALL=['dashboard','schedule','teaching','class-affairs','scores','score-approvals','class-analysis','students','alerts','interventions','communications','ai-chat','reports','templates','rbac','settings']
SEED_COUNT=120
results=[];screens=[];errors=[];warnings=[];http_errors=[];roles={};metrics=[];seed={}
def checkpoint():
    data={'label':args.label,'rootVersion':root.name,'partial':True,'seed':seed,'results':results,'screenshots':screens,'metrics':metrics,'warnings':warnings,'pageErrors':errors,'serverErrors':http_errors}
    (out/'visual-progress.json').write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf8')
def record(name,status,detail=None):
    results.append({'name':name,'status':status,'detail':detail});print(f'[{status}] {name} {str(detail or "")[:320]}',flush=True);checkpoint()
def step(name,fn,strict=False):
    try:val=fn();record(name,'PASS',val);return val
    except Exception as e:
        record(name,'FAIL',str(e)[:500])
        if strict:raise
def req(ctx,method,path,body=None,expected=None):
    r=ctx.request.fetch(base+path,method=method,data=body,headers={'Origin':base},timeout=20000)
    if expected is None:assert r.ok,(method,path,r.status,r.text()[:500])
    else:assert r.status==expected,(method,path,r.status,r.text()[:500])
    return r.json()
def post(ctx,path,body):return req(ctx,'POST',path,body)
def get(ctx,path):return req(ctx,'GET',path)
def ctx_for(browser,w,h,motion=None):
    return browser.new_context(viewport={'width':w,'height':h},device_scale_factor=1,reduced_motion=motion or 'no-preference',locale='zh-CN',extra_http_headers={'Origin':base})
def seed_data(browser):
    ctx={r:ctx_for(browser,1440,900) for r in USERS};school=ctx['school']
    post(school,'/api/auth/setup',{'username':USERS['school'],'password':PW,'confirmPassword':PW,'displayName':'视觉验收校方','organization':'澄光实验学校（虚构）','gradeName':GRADE,'classNames':CLASSES})
    def create(parent,role,kind,classes,subjects,name):
        resp=post(ctx[parent],'/api/auth/users',{'username':USERS[role],'password':PW,'confirmPassword':PW,'displayName':name,'role_code':kind,'allowed_grades':[GRADE],'allowed_classes':classes,'allowed_subjects':subjects})
        post(ctx[role],'/api/auth/login',{'username':USERS[role],'password':PW})
        roles[role]=resp['user']['user_id']
    create('school','lead','grade_lead',[],[],'林老师 · 年级组长')
    create('lead','manager','homeroom_teacher',[CLASSES[0]],[],'周老师 · 一班')
    create('lead','other','homeroom_teacher',[CLASSES[1]],[],'陈老师 · 二班')
    create('manager','teacher','subject_teacher',[CLASSES[0]],['数学'],'苏老师 · 数学')
    surnames=['林','周','许','陈','叶','梁','沈','何','陆','丁','唐','孟','余','温','徐','方']
    givens=['晨曦','之远','嘉禾','清溪','亦可','安然','星宇','明澈','念一','若竹','听澜','子悦','知行','嘉宁','文心','景行']
    people=[]
    for i in range(SEED_COUNT):
        cl=CLASSES[i//40];name=surnames[i%len(surnames)]+givens[(i//len(surnames)+i*3)%len(givens)]+('' if i<64 else str(i))
        no=f'QA{i+1:03d}'
        data=post(school,'/api/students/roster',{'name':name,'no':no,'className':cl,'gradeName':GRADE})
        people.append({'id':data['student']['student_uid'],'name':name,'class':cl})
    exams=[]
    for e,(title,day) in enumerate([('秋季阶段复习检测','2026-11-28'),('期末综合学情检测','2026-12-28')]):
        scores=[]
        for i,p in enumerate(people):
            for n,sub in enumerate(SUBS):
                v=50+(i*13+n*17+e*9)%49
                if i==0 and n==0 and e==1:v=78
                status='ABSENT' if i==8 and n==2 and e==1 else 'PRESENT'
                scores.append({'uid':p['id'],'subject':sub,'status':status,'score':v if status=='PRESENT' else None})
        result=post(school,'/api/v45/intake/save',{'title':title,'date':day,'type':'期末' if e else '月考','classes':CLASSES,'subjects':[{'name':s,'full':100} for s in SUBS],'newStudents':[],'scores':scores,'papers':[]})
        exams.append(result['exam']['exam_id'])
    proof={'name':'虚构评分核对单.txt','data':'data:text/plain;base64,c3ludGhldGljIHZpc3VhbCBxYSBvbmx5'}
    for i,decision in [(0,'PENDING'),(1,'APPROVED'),(2,'REJECTED')]:
        try:
            data=post(ctx['teacher'],'/api/v4/corrections',{'examId':exams[-1],'studentUid':people[i]['id'],'subject':'数学','score':83 if i==0 else 87,'status':'PRESENT','reason':'评分复核：独立视觉验收数据。','proof':proof})
            item=data['item']['id']
            if decision!='PENDING':post(ctx['manager'],'/api/v4/corrections/'+item,{'decision':decision,'opinion':'虚构阅卷核对意见'})
        except Exception as exc:warnings.append('seed correction: '+str(exc)[:250]);raise
    today=datetime.date.today().isoformat()
    for n,title in enumerate(['备课：一次函数复习','整理本周课堂反馈','核对期末考试缺考名单','完成阶段学习目标跟进']):
        post(ctx['manager'],'/api/todos',{'title':title,'class_name':CLASSES[0],'subject':'数学','due_date':today if n<2 else '2027-01-08','priority':'HIGH' if n==0 else 'MEDIUM'})
    for n,title in enumerate(['一次函数与图像','期末复习 · 综合练习']):
        post(ctx['manager'],'/api/schedules',{'class_name':CLASSES[0],'subject':'数学','topic':title,'date':today,'period':str(n+1),'start_time':'08:30' if n==0 else '10:10','end_time':'09:15' if n==0 else '10:55'})
    post(ctx['manager'],'/api/teaching/plans',{'class_name':CLASSES[0],'subject':'数学','unit_title':'函数与几何综合复习','planned_hours':8,'completed_hours':3,'reflection':'以错题复盘和图像理解为重点。'})
    # Report/data screens use actual persisted synthetic scores, not static screenshots.
    for c in ctx.values():c.close()
    return {'students':len(people),'scores':len(people)*len(SUBS)*2,'exams':exams,'student_name':people[0]['name'],'first_student':people[0]['id']}
def attach(page,role):
    page.set_default_timeout(9000)
    page.on('pageerror',lambda e:errors.append({'role':role,'error':str(e)}))
    page.on('response',lambda r:http_errors.append({'role':role,'status':r.status,'path':r.url.replace(base,'')}) if '/api/' in r.url and r.status>=500 else None)
    page.on('dialog',lambda d:d.dismiss())
def page_ready(p):
    p.locator('body.cl-authenticated').wait_for(state='visible',timeout=12000)
    p.locator('#page-root').wait_for(state='visible')
    p.locator('#page-root[aria-busy=true]').wait_for(state='detached',timeout=12000)
def login_actual(browser,role,w,h,motion=None):
    c=ctx_for(browser,w,h,motion);p=c.new_page();attach(p,role);p.goto(base,wait_until='domcontentloaded')
    p.locator('#cl-auth [name=username]').fill(USERS[role]);p.locator('#cl-auth [name=password]').fill(PW)
    p.get_by_role('button',name='登录',exact=True).click();page_ready(p);p.wait_for_timeout(250)
    return c,p
def menu_button(p):
    return p.locator('button.mobile-menu-btn,[aria-controls=sidebar]:visible').filter(visible=True).first
def target_nav(p,v):
    return p.locator('#sidebar [data-view="'+v+'"]').first
def go(p,v,wait=True):
    nav=target_nav(p,v)
    assert nav.count(),f'nav item {v} absent'
    if not nav.is_visible():
        mb=p.locator('.mobile-menu-btn')
        if mb.count() and mb.first.is_visible():mb.first.click()
    elif p.viewport_size['width']<=860:
        # Old mobile sidebars are sometimes off-canvas but still 'visible' by CSS, check rect.
        rect=nav.bounding_box()
        if rect and (rect['x']<0 or rect['x']>=p.viewport_size['width']):
            mb=p.locator('.mobile-menu-btn')
            if mb.count() and mb.first.is_visible():mb.first.click()
    nav.click(timeout=8000)
    if wait:page_ready(p);p.wait_for_timeout(320)
def theme(p,dark=False):
    go(p,'settings')
    target=('深色模式' if root.name=='ClassLens-5.3.1' else '深蓝夜读') if dark else '晴空蓝'
    btn=p.get_by_role('button',name=target,exact=True)
    if not btn.count():
        btn=p.locator('.v45-theme-tile').filter(has_text=target).first
    btn.click();p.wait_for_timeout(220)
    return p.evaluate("({className:document.documentElement.className,data:document.documentElement.dataset.theme,mode:document.documentElement.style.colorScheme,bg:getComputedStyle(document.body).backgroundColor})")
def theme_state(p):
    return p.evaluate("({className:document.documentElement.className,data:document.documentElement.dataset.theme,mode:document.documentElement.style.colorScheme})")
PIXEL_TEXT_JS=r"""() => {
 const W=innerWidth,H=innerHeight;
 return [...document.querySelectorAll('#page-root p,#page-root td,#page-root button,#page-root label,#page-root h2,#page-root h3,#page-root .section-sub,#sidebar .nav-label,.topbar button,#cl-auth label,#cl-auth p')].filter(e=>e.childElementCount===0&&e.textContent.trim().length>=2&&e.textContent.trim().length<=150&&!e.disabled).map(e=>{
   const r=document.createRange();r.selectNodeContents(e);const rect=r.getBoundingClientRect(),box=e.getBoundingClientRect(),parent=e.parentElement.getBoundingClientRect(),st=getComputedStyle(e);
   if(rect.left<0||rect.top<0||rect.right>W||rect.bottom>H||rect.width<5||rect.height<5||st.visibility==='hidden'||st.display==='none'||st.opacity!=='1')return null;
   const closed=e.closest('details:not([open])');if(closed&&!e.closest('summary'))return null;
   if(e.checkVisibility&&!e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true}))return null;
   const h=document.elementFromPoint((rect.left+rect.right)/2,(rect.top+rect.bottom)/2);if(!h||(!e.contains(h)&&h!==e.parentElement))return null;
   for(let q=e.parentElement;q&&q!==document.body;q=q.parentElement){const qs=getComputedStyle(q),qr=q.getBoundingClientRect();if(['auto','hidden','scroll','clip'].includes(qs.overflowX)&&((rect.left<qr.left-1)||(rect.right>qr.right+1)))return null;if(['auto','hidden','scroll','clip'].includes(qs.overflowY)&&((rect.top<qr.top-1)||(rect.bottom>qr.bottom+1)))return null}
   const matches=st.color.match(/[\d.]+/g);if(!matches||matches.length<3)return null;let fg=matches.map(Number);if(st.color.startsWith('color(srgb '))fg=fg.map((v,i)=>i<3?v*255:v);else if(!st.color.startsWith('rgb'))return null;
   return {text:e.textContent.trim().slice(0,52),fg,font:parseFloat(st.fontSize),weight:parseInt(st.fontWeight)||400,r:[rect.left,rect.top,rect.right,rect.bottom],box:[Math.max(0,parent.left),Math.max(0,parent.top),Math.min(W,parent.right),Math.min(H,parent.bottom)],element:[box.left,box.top,box.right,box.bottom]};
 }).filter(Boolean).slice(0,90)
}"""
def pixel_contrast(p,file):
    # Screenshot of the isolated APP viewport only. Sample uniform local ring around text;
    # approximates actual rendered bg for translucent/gradient panels, not a certified contrast audit.
    im=Image.open(file).convert('RGB');W,H=im.size
    out=[];unknown=0
    def lum(c):
        v=[x/255 for x in c];v=[x/12.92 if x<=.04045 else ((x+.055)/1.055)**2.4 for x in v]
        return sum(a*b for a,b in zip(v,[.2126,.7152,.0722]))
    for e in p.evaluate(PIXEL_TEXT_JS):
        l,t,r,b=e['r'];bl,bt,br,bb=e['box'];el,et,er,eb=e['element']
        pts=[]
        for dx in [3,5,7]:
            for q in [.2,.5,.8]:
                x=l+(r-l)*q;y=t+(b-t)*q
                pts += [(x,t-dx),(x,b+dx),(l-dx,y),(r+dx,y)]
        # Use pixels immediately outside text, but inside same element when possible.
        inner=[(round(x),round(y)) for x,y in pts if el+1<=x<er-1 and et+1<=y<eb-1 and 0<=x<W and 0<=y<H]
        if len(inner)<5:
            inner=[(round(x),round(y)) for x,y in pts if bl+2<=x<br-2 and bt+2<=y<bb-2 and 0<=x<W and 0<=y<H]
        if len(inner)<5:unknown+=1;continue
        samples=[im.getpixel((min(W-1,x),min(H-1,y))) for x,y in inner]
        bg=[statistics.median(z[k] for z in samples) for k in range(3)]
        dist=sorted(math.sqrt(sum((a-b)**2 for a,b in zip(z,bg))) for z in samples)
        if dist[int((len(dist)-1)*.85)]>23:unknown+=1;continue
        alpha=e['fg'][3] if len(e['fg'])>=4 else 1
        if alpha<.15:unknown+=1;continue
        fg=[e['fg'][k]*alpha+bg[k]*(1-alpha) for k in range(3)]
        L1,L2=lum(fg),lum(bg);ratio=(max(L1,L2)+.05)/(min(L1,L2)+.05);threshold=3 if e['font']>=24 or (e['font']>=18.66 and e['weight']>=700) else 4.5
        out.append({'text':e['text'],'ratio':round(ratio,2),'threshold':threshold,'font':e['font'],'foreground':fg,'backgroundSample':bg,'bounds':[round(z,1) for z in e['r']]})
    low=[x for x in out if x['ratio']<x['threshold']]
    return {'method':'heuristic uniform local screenshot ring; not certified WCAG','checked':len(out),'unknown':unknown,'low':low[:20],'sample':out[:8]}
def capture(p,role,view,theme_name='light',suffix=''):
    w,h=p.viewport_size['width'],p.viewport_size['height']
    file=f'{w}x{h}-{theme_name}-{role}-{view}{suffix}.png'
    p.screenshot(path=str(out/file),animations='allow',timeout=15000)
    entry={'filename':file,'role':role,'view':view,'theme':theme_name,'width':w,'height':h}
    if not suffix and view not in ('dashboard-notification','initial-setup'):
        try:entry['pixelContrast']=pixel_contrast(p,out/file)
        except Exception as exc:entry['pixelContrast']={'error':str(exc)[:200]}
    screens.append(entry);checkpoint()
    return file
MEASURE_JS="""() => {
 const d=document.documentElement,b=document.body,root=document.querySelector('#page-root'),W=innerWidth,H=innerHeight;
 function styles(sel){const e=document.querySelector(sel);if(!e)return null;const s=getComputedStyle(e),r=e.getBoundingClientRect();return {radius:s.borderRadius,cornerShape:s.cornerShape||null,bg:s.backgroundColor,color:s.color,shadow:s.boxShadow,blur:s.backdropFilter||s.webkitBackdropFilter,overflow:s.overflowX,position:s.position,width:Math.round(r.width),height:Math.round(r.height),left:Math.round(r.left),right:Math.round(r.right),visible:!!(r.width&&r.height),duration:s.transitionDuration,animation:s.animationName}}
 function rgb(x){const v=x.match(/rgba?\\(([^)]+)\\)/);if(!v)return null;const a=v[1].replaceAll(',', ' ').split(/\\s+|\\//).filter(Boolean).map(Number);return a.length>=3&&!a.some(Number.isNaN)?[a[0],a[1],a[2],a[3]===undefined?1:a[3]]:null}
 function mix(a,b){const k=a[3]+b[3]*(1-a[3]);return k?[0,1,2].map(i=>(a[i]*a[3]+b[i]*b[3]*(1-a[3]))/k).concat(k):[0,0,0,0]}
 function lum(c){return c.slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((v,x,i)=>v+x*[.2126,.7152,.0722][i],0)}
 const issues=[],sample=[];let unknown=0;
 const nodes=Array.from(document.querySelectorAll('#page-root p,#page-root td,#page-root label,#page-root h2,#page-root h3,#page-root .section-sub,#sidebar .nav-label,.topbar .topbar-title,#cl-auth label,#cl-auth p')).filter(e=>{let r=e.getBoundingClientRect();return r.width&&r.height&&r.bottom>0&&r.top<H&&r.right>0&&r.left<W&&e.textContent.trim()&&getComputedStyle(e).visibility!=='hidden'}).slice(0,100);
 for(const e of nodes){const st=getComputedStyle(e),color=rgb(st.color);if(!color)continue;let bg=[0,0,0,0],n=e,valid=true;while(n&&bg[3]<.999){const a=getComputedStyle(n);if(a.backgroundImage!=='none'&&bg[3]<.999){valid=false;break}if(a.opacity!=='1'){valid=false;break}const c=rgb(a.backgroundColor);if(c)bg=mix(bg,c);n=n.parentElement}if(!valid||bg[3]<.999){unknown++;continue}const fg=mix(color,bg);let ratio=(Math.max(lum(fg),lum(bg))+.05)/(Math.min(lum(fg),lum(bg))+.05);const large=parseFloat(st.fontSize)>=24||(parseFloat(st.fontSize)>=18.66&&parseInt(st.fontWeight)>=700);const min=large?3:4.5;const s={tag:e.tagName,cls:e.className?.toString().slice(0,80),text:e.textContent.trim().slice(0,42),ratio:Math.round(ratio*100)/100,min};sample.push(s);if(ratio<min)issues.push(s)}
 const cut=[];for(const e of Array.from((root||b).querySelectorAll('button,input,select,.section-title,.nav-label,.card,.topbar'))){const r=e.getBoundingClientRect();if(!r.width||!r.height||r.bottom<0||r.top>H||getComputedStyle(e).visibility==='hidden')continue;if(r.left<-.5||r.right>W+.5){let n=e.parentElement,clipped=false;while(n&&n!==b){if(['auto','scroll','hidden','clip'].includes(getComputedStyle(n).overflowX)){let p=n.getBoundingClientRect();if(p.left>=0&&p.right<=W+1){clipped=true;break}}n=n.parentElement}if(!clipped)cut.push({cls:e.className?.toString().slice(0,100),text:(e.textContent||'').trim().slice(0,35),left:Math.round(r.left),right:Math.round(r.right)})};if(cut.length>=12)break}
 return {viewport:[W,H],docOverflow:Math.max(d.scrollWidth-W,b.scrollWidth-W,0),rootScrollWidth:root?.scrollWidth,rootClientWidth:root?.clientWidth,regions:{sidebar:styles('#sidebar'),topbar:styles('.topbar'),card:styles('#page-root .card'),button:styles('#page-root .btn'),table:styles('#page-root .data-table'),input:styles('#page-root input'),dialog:styles('dialog[open]'),aiComposer:styles('.ai5-compose')},tokens:Object.fromEntries(['--radius-xs','--radius-sm','--radius-md','--radius-lg','--radius-xl','--radius-2xl','--radius-pill','--glass-card-bg','--glass-border','--ink-1'].map(k=>[k,getComputedStyle(d).getPropertyValue(k).trim()])),contrast:{checked:sample.length,unknown,issues,sample:sample.slice(0,12)},uncontainedOutside:cut,activeNav:document.querySelector('#sidebar [data-view].active')?.dataset.view,scene:root?.innerText.trim().slice(0,100)}
}"""
def inspect(p,role,view,mode):
    v=p.evaluate(MEASURE_JS);v.update({'role':role,'view':view,'theme':mode});metrics.append(v)
    assert v['scene'],f'blank page {view}'
    if v['docOverflow']>2:warnings.append(f"{p.viewport_size['width']} {mode} {role}/{view}: page-level horizontal overflow {v['docOverflow']}px")
    if v['uncontainedOutside']:warnings.append(f"{p.viewport_size['width']} {mode} {role}/{view}: {len(v['uncontainedOutside'])} visible control(s) outside viewport estimate")
    if v['contrast']['issues']:warnings.append(f"{p.viewport_size['width']} {mode} {role}/{view}: {len(v['contrast']['issues'])} CSS-solid contrast sample(s) below threshold (inspect JSON)")
    return v
def auth_views(browser,w,h):
    c=ctx_for(browser,w,h);p=c.new_page();attach(p,'auth');p.goto(base,wait_until='domcontentloaded')
    p.locator('#cl-auth').wait_for(state='visible');p.wait_for_timeout(300)
    capture(p,'auth','login');metrics.append({'role':'auth','view':'login','theme':'light',**p.evaluate(MEASURE_JS)})
    p.get_by_role('button',name='注册申请',exact=True).click();p.locator('#cl-auth [name=role_code]').wait_for(state='attached');p.wait_for_timeout(300)
    p.locator('#cl-auth [name=username]').fill('fictional_visual_reg');p.locator('#cl-auth [name=password]').fill('Fictional-Secure!927');p.locator('#cl-auth [name=confirmPassword]').fill('Fictional-Secure!927')
    p.wait_for_timeout(220)
    capture(p,'auth','register')
    role_grid=p.locator('#cl-auth [role=radiogroup]')
    if role_grid.count():
        choices=role_grid.get_by_role('radio');assert choices.count()==3,'three role cards required'
        choices.filter(has_text='学科教师').click();p.wait_for_timeout(230)
        assert p.locator('#cl-auth [name=role_code]').input_value()=='subject_teacher'
        assert p.locator('#cl-auth [name=scopeSubject]').count()>0,'real scoped subject options did not update'
        role_grid.scroll_into_view_if_needed();capture(p,'auth','register-role')
    metrics.append({'role':'auth','view':'register','theme':'light',**p.evaluate(MEASURE_JS)})
    c.close()
def view_suite(browser,role,w,h,views,modes=('light','dark')):
    c,p=login_actual(browser,role,w,h)
    try:
        for mode in modes:
            if mode=='dark':step(f'{w} {role} 真实深色主题切换',lambda:theme(p,True))
            for v in views:
                def one():
                    started=time.perf_counter();go(p,v);m=inspect(p,role,v,mode);m['navigation_render_ms']=round((time.perf_counter()-started)*1000,1)
                    m['visible_table_rows']=p.locator('#page-root tbody tr').count()
                    if v=='dashboard' and mode=='light':
                        notice=p.locator('.v47-notice:visible')
                        if notice.count():
                            capture(p,role,'dashboard-notification','light')
                            nbox=notice.bounding_box();bar=p.locator('.topbar').bounding_box()
                            m['noticeUnderToolbar']=bool(nbox and bar and nbox['y']>=bar['y']+bar['height']-1)
                            if not m['noticeUnderToolbar'] and not args.baseline:warnings.append(f"{w} {role} notification overlaps toolbar")
                            mute=notice.get_by_role('button',name=re.compile('不再提醒'))
                            if mute.count():mute.first.click()
                            else:notice.get_by_role('button',name='关闭顶部提醒').click()
                            p.wait_for_timeout(180)
                    f=capture(p,role,v,mode)
                    return {'shot':f,'overflow':m['docOverflow'],'activeNav':m['activeNav']}
                step(f'{w} {mode} {role}/{v}',one)
        return c,p
    except Exception:c.close();raise
def score_table_probe(browser,w,h,mode):
    c,p=login_actual(browser,'school',w,h)
    try:
        if mode=='dark':theme(p,True)
        go(p,'scores')
        table=p.locator('#page-root .data-table').filter(has_text='数学').last
        assert table.count(),'actual score table not found'
        table.locator('thead').scroll_into_view_if_needed();p.wait_for_timeout(420)
        # Dismiss notification in the isolated session without changing any grade.
        notice=p.locator('.v47-notice:visible')
        if notice.count():
            mute=notice.get_by_role('button',name=re.compile('不再提醒'))
            if mute.count():mute.first.click()
            else:notice.get_by_role('button',name='关闭顶部提醒').click()
        f=capture(p,'school','scores-table',mode)
        detail=table.evaluate("""e=>{const th=e.querySelector('thead th'),row=e.querySelector('tbody tr'),td=row?.querySelector('td');let scroll=e.parentElement;while(scroll&&scroll!==document.body&&scroll.scrollWidth<=scroll.clientWidth+2)scroll=scroll.parentElement;return {rows:e.querySelectorAll('tbody tr').length,header:th?.innerText,headerPosition:th&&getComputedStyle(th).position,headerTop:th&&getComputedStyle(th).top,firstCellPosition:td&&getComputedStyle(td).position,firstCellLeft:td&&getComputedStyle(td).left,numeric:Array.from(row?.cells||[]).slice(0,6).map(x=>({text:x.innerText.slice(0,35),fontVariantNumeric:getComputedStyle(x).fontVariantNumeric,childNumeric:x.querySelector('button')?getComputedStyle(x.querySelector('button')).fontVariantNumeric:null})),scroll:scroll&&scroll!==document.body?{clientWidth:scroll.clientWidth,scrollWidth:scroll.scrollWidth}:null}}""")
        assert detail['rows']==120,detail
        if not args.baseline:assert detail['headerPosition']=='sticky' and detail['firstCellPosition']=='sticky' and all('tabular-nums' in x['fontVariantNumeric'].split() and (x['childNumeric'] is None or 'tabular-nums' in x['childNumeric'].split()) for x in detail['numeric']),detail
        return {'shot':f,**detail}
    finally:c.close()
def spot_check(browser):
    # Color-tweak retest and visual evidence only; all actual business state remains isolated.
    for mode,views in [('light',['class-affairs','class-analysis','scores','students']),('dark',['teaching','scores','ai-chat'])]:
        c,p=login_actual(browser,'school',1440,900)
        try:
            if mode=='dark':theme(p,True)
            for v in views:
                def one():
                    go(p,v);p.wait_for_timeout(350)
                    m=inspect(p,'school',v,mode)
                    f=capture(p,'school',v,mode)
                    if v=='class-affairs':
                        menu=p.evaluate("""()=>Array.from(document.querySelectorAll('#sidebar [data-view]')).filter(e=>!e.hidden).map(e=>{const l=e.querySelector('.nav-label');return {view:e.dataset.view,label:l?.innerText,opacity:l?getComputedStyle(l).opacity:null}})""")
                        assert all(x['label'] for x in menu),menu
                    return {'shot':f,'overflow':m['docOverflow'],'pixelLow':screens[-1].get('pixelContrast',{}).get('low',[])[:8]}
                step('spot '+mode+' '+v,one)
        finally:c.close()
    for w,h,mode in [(1440,900,'light'),(1440,900,'dark'),(390,844,'light')]:
        step(f'{w} {mode} actual 120-row score table and sticky header/key columns',lambda w=w,h=h,mode=mode:score_table_probe(browser,w,h,mode))
def mobile_tools_probe(browser):
    c,p=login_actual(browser,'school',390,844)
    try:
        go(p,'scores')
        switch=p.locator('.cl52-tools-toggle');group=p.locator('#cl52-mobile-tool-group')
        assert switch.is_visible() and switch.get_attribute('aria-expanded')=='false','mobile page tools not initially collapsed'
        assert not group.is_visible(),'mobile full group not hidden by default'
        switch.click();assert switch.get_attribute('aria-expanded')=='true';group.wait_for(state='visible')
        capture(p,'school','page-tools-open','light')
        compact=group.get_by_role('button',name='紧凑视图',exact=True);compact.click()
        assert p.evaluate("document.documentElement.classList.contains('v43-compact')"),'page density control is decorative'
        group.get_by_role('button',name='舒适视图',exact=True).click()
        assert not p.evaluate("document.documentElement.classList.contains('v43-compact')"),'comfort restoration failed'
        nav=group.get_by_role('button',name='本页导航',exact=True)
        nav.click();assert nav.get_attribute('aria-expanded')=='true';p.locator('.v43-tool-panel').wait_for(state='visible')
        switch.click();assert switch.get_attribute('aria-expanded')=='false';assert not p.locator('.v43-tool-panel').is_visible();assert not group.is_visible()
        return {'compactAndComfortFunctional':True,'navigationPanelOpened':True,'initialAndFinalCollapsed':True}
    finally:c.close()
def footer_probe(p):
    go(p,'dashboard');account=p.get_by_role('button',name='个人中心与设置',exact=True)
    assert account.is_visible(),'sidebar account footer not visible';r=account.bounding_box();assert r and r['y']>=0 and r['y']+r['height']<=900,'account footer clipped at 900px'
    capture(p,'school','sidebar-account-visible','light')
    account.click();page_ready(p);assert p.evaluate("document.querySelector('#sidebar [data-view].active')?.dataset.view")=='settings','account footer not functional'
    return {'height':r['height'],'bottom':r['y']+r['height'],'active':'settings'}
def rail_probe(p):
    go(p,'dashboard');toggle=p.locator('#v46-sidebar-toggle');assert toggle.is_visible()
    before=p.locator('#sidebar').bounding_box()['width'];toggle.click();p.wait_for_timeout(320)
    after=p.locator('#sidebar').bounding_box()['width']
    assert target_nav(p,'scores').is_visible(),'collapsed navigation icon hidden'
    title=target_nav(p,'scores').get_attribute('title')
    go(p,'scores');last=inspect(p,'school','collapsed-scores','light')
    capture(p,'school','collapsed-scores','light')
    toggle.click();p.wait_for_timeout(320);restored=p.locator('#sidebar').bounding_box()['width']
    assert last['activeNav']=='scores'
    if not args.baseline:assert after<=100 and restored>after+80 and title,'icon rail width, accessible title or restore missing'
    return {'expandedWidth':round(before),'collapsedWidth':round(after),'restoredWidth':round(restored),'iconTitle':title,'active':last['activeNav']}
def dark_auth(browser,w,h):
    c,p=login_actual(browser,'school',w,h)
    try:
        theme(p,True)
        req(c,'POST','/api/auth/logout',{})
        p.reload(wait_until='domcontentloaded');p.locator('#cl-auth').wait_for(state='visible');p.wait_for_timeout(260)
        f=capture(p,'auth','login','dark');m=p.evaluate(MEASURE_JS);m.update(role='auth',view='login',theme='dark');metrics.append(m)
        p.get_by_role('button',name='注册申请',exact=True).click();p.locator('#cl-auth [name=role_code]').wait_for(state='attached');p.wait_for_timeout(260)
        capture(p,'auth','register','dark')
        return theme_state(p)
    finally:c.close()
def teacher_scope(c,p):
    b=get(c,'/api/bootstrap');a={'classAffairsHidden':not target_nav(p,'class-affairs').is_visible(),'scope':b['classes'],'subjects':b['currentUser']['allowed_subjects']}
    assert a=={'classAffairsHidden':True,'scope':[CLASSES[0]],'subjects':['数学']},a
    return a
def liquid_tabs_probe(p):
    go(p,'teaching');group=p.locator('#page-root .seg-tabs').first
    group.wait_for(state='visible')
    tabs=group.locator(':scope > .seg-tab');assert tabs.count()>=2
    names=tabs.all_inner_texts()
    first=names[0]
    tabs.nth(1).click(timeout=10000)
    # API-backed tab rerender may transiently remove the DOM. Observe the *new* real selected tab and indicator,
    # instead of treating an arbitrary 15ms sample during network loading as an animation failure.
    try:p.wait_for_function("name=>{const g=document.querySelector('#page-root .seg-tabs');return g?.querySelector('.seg-tab.active')?.innerText.trim()===name.trim()&&!!g?.querySelector('.cl52-seg-indicator')}",arg=names[1],timeout=3000)
    except Exception as e:
        raise AssertionError(str({'expected':names[1],'groups':p.evaluate("()=>[...document.querySelectorAll('#page-root .seg-tabs')].map(g=>({items:[...g.querySelectorAll('.seg-tab')].map(b=>[b.innerText,b.className]),indicator:!!g.querySelector('.cl52-seg-indicator')}))"),'view':p.locator('#page-root').inner_text()[:200]})) from e
    mid=p.evaluate("""()=>{const e=document.querySelector('#page-root .cl52-seg-indicator');if(!e)return null;const b=e.getBoundingClientRect();return {rect:[b.left,b.top,b.width,b.height],animation:e.getAnimations().map(x=>({state:x.playState,duration:x.effect?.getTiming().duration})),transform:getComputedStyle(e).transform}}""")
    capture(p,'school','liquid-tabs-moving','light','-motion')
    group=p.locator('#page-root .seg-tabs').first
    group.locator(':scope > .seg-tab').nth(0).click(timeout=10000)
    page_ready(p)
    p.wait_for_function("name=>{const g=document.querySelector('#page-root .seg-tabs');return g?.querySelector('.seg-tab.active')?.innerText.trim()===name.trim()&&!!g?.querySelector('.cl52-seg-indicator')}",arg=first,timeout=3000)
    p.wait_for_timeout(310)
    final=p.evaluate("""()=>{const g=document.querySelector('#page-root .seg-tabs'),a=g?.querySelector('.seg-tab.active'),e=g?.querySelector('.cl52-seg-indicator');if(!a||!e)return null;const x=a.getBoundingClientRect(),y=e.getBoundingClientRect();return {name:a.innerText,alignment:[Math.abs(x.left-y.left),Math.abs(x.top-y.top),Math.abs(x.width-y.width),Math.abs(x.height-y.height)],running:e.getAnimations().filter(x=>x.playState==='running').length}}""")
    assert mid and final,'actual liquid indicator not present'
    assert final['name'].strip()==first.strip() and max(final['alignment'])<4.5,(first,final)
    return {'before':first,'after':final,'mid':mid}
def indicator_probe(p):
    # CSS/DOM instrumentation only; genuine pointer/keyboard actions and real navigation.
    go(p,'dashboard')
    target=target_nav(p,'scores')
    target.focus();p.keyboard.press('Tab');p.wait_for_timeout(40)
    focused=p.evaluate("""()=>{const e=document.activeElement,s=getComputedStyle(e);return{tag:e.tagName,label:e.getAttribute('aria-label')||e.getAttribute('title')||e.innerText?.slice(0,40),outline:s.outlineStyle,outlineWidth:s.outlineWidth,shadow:s.boxShadow,focusVisible:e.matches(':focus-visible')}}""")
    p.evaluate("""()=>{window.__glassFrames=[];let n=0,last=performance.now();function tick(t){window.__glassFrames.push(t-last);last=t;if(++n<90)requestAnimationFrame(tick)}requestAnimationFrame(tick)}""")
    target.click();p.wait_for_timeout(40);capture(p,'school','navigation-mid','light','-motion')
    for item in ['class-analysis','students','dashboard','scores']:
        target_nav(p,item).click(force=True,timeout=4000)
    p.wait_for_timeout(500);page_ready(p)
    final=p.evaluate("""()=>({active:document.querySelector('#sidebar [data-view].active')?.dataset.view,anims:document.getAnimations().filter(a=>a.playState==='running').length,frameTimes:window.__glassFrames||[]})""")
    assert final['active']=='scores',f'rapid rerouting selected {final["active"]}'
    samples=[x for x in final.pop('frameTimes') if x>0]
    final['frames_sample']=len(samples);final['rAF_median_ms']=round(statistics.median(samples),2) if samples else None
    final['focus']=focused;return final
def modal_probe(p):
    go(p,'scores');button=p.get_by_role('button',name='78',exact=True).first
    if not button.count():button=p.locator('#page-root td button').first
    button.click();d=p.locator('dialog[open]').last;d.wait_for(state='visible');p.wait_for_timeout(100)
    capture(p,'manager','score-dialog','light')
    data=p.evaluate("""()=>{const e=document.querySelector('dialog[open]'),r=e.getBoundingClientRect();const a=e.getAnimations().map(x=>({playState:x.playState,duration:x.effect?.getTiming().duration}));return {bounds:[r.left,r.top,r.right,r.bottom],viewport:[innerWidth,innerHeight],radius:getComputedStyle(e).borderRadius,focusInside:e.contains(document.activeElement),animations:a}}""")
    p.keyboard.press('Tab');data['focusInsideAfterTab']=d.evaluate('(e)=>e.contains(document.activeElement)')
    p.keyboard.press('Escape');p.wait_for_timeout(260)
    if d.is_visible():
        cancel=d.get_by_role('button',name='取消',exact=True)
        if cancel.count():cancel.click();p.wait_for_timeout(220)
    data['closed']=not d.is_visible();assert data['closed'],'score modal did not close with Escape/cancel'
    return data
def reduced_probe(browser):
    c,p=login_actual(browser,'school',1366,768,'reduce')
    try:
        go(p,'dashboard');go(p,'scores');m=p.evaluate("""()=>({media:matchMedia('(prefers-reduced-motion: reduce)').matches,active:document.querySelector('#sidebar [data-view].active')?.dataset.view,animations:document.getAnimations().filter(x=>x.playState==='running').map(x=>({duration:x.effect?.getTiming().duration,iterations:x.effect?.getTiming().iterations})),buttons:Array.from(document.querySelectorAll('#sidebar button')).slice(0,4).map(e=>({transition:getComputedStyle(e).transitionDuration,animation:getComputedStyle(e).animationDuration}))})""")
        assert m['media'] and m['active']=='scores';return m
    finally:c.close()
with tempfile.TemporaryDirectory(prefix='classlens-glass-qa-') as tmp:
    d=Path(tmp);ready=d/'ready.json';log=d/'server.log'
    runtime=root/'packaging/dist/portable/runtime/node.exe';node=str(runtime) if runtime.is_file() else shutil.which('node')
    with log.open('w',encoding='utf8') as lf:
      proc=subprocess.Popen([node,str(root/'server/server.cjs'),'--data-dir',str(d/'data'),'--port','0','--ready-file',str(ready)],stdin=subprocess.PIPE,stdout=lf,stderr=lf,cwd=root,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
      try:
        for _ in range(150):
            if proc.poll() is not None:raise RuntimeError(log.read_text(encoding='utf8',errors='replace')[-1500:])
            if ready.exists():break
            time.sleep(.1)
        assert ready.exists(),'service not ready';base=json.loads(ready.read_text(encoding='utf8'))['url']
        with sync_playwright() as pw:
          browser=pw.chromium.launch(channel='chrome',headless=True)
          # Genuine empty first-start screen, before actual account setup:
          c=ctx_for(browser,1440,900);p=c.new_page();attach(p,'setup');p.goto(base,wait_until='domcontentloaded');p.locator('#cl-auth').wait_for();p.wait_for_timeout(260);capture(p,'auth','initial-setup');c.close()
          seed=step('seed isolated real synthetic 120 students / 720 scores / 2 exams',lambda:seed_data(browser),strict=True)
          if args.public_screenshots:
              target=args.public_screenshots.resolve();target.mkdir(parents=True,exist_ok=True)
              def snap(p,name):
                  p.locator('body').wait_for();p.wait_for_timeout(500)
                  # Genuine controls dismiss only fictional in-app notifications; no DOM edits.
                  for _ in range(5):
                      notice=p.locator('.v47-notice:visible')
                      if not notice.count():break
                      mute=notice.get_by_role('button',name=re.compile('不再提醒'))
                      if mute.count():mute.first.click()
                      else:notice.get_by_role('button',name='关闭顶部提醒').click()
                      p.wait_for_timeout(450)
                  p.locator('#toast').wait_for(state='hidden',timeout=6000)
                  p.locator('.v47-notice:visible').wait_for(state='hidden',timeout=6000)
                  p.wait_for_timeout(350);p.screenshot(path=str(target/(name+'.png')),animations='disabled');assert (target/(name+'.png')).stat().st_size>10000
              def public_views():
                  c=ctx_for(browser,1440,900);p=c.new_page();attach(p,'public-login');p.goto(base,wait_until='domcontentloaded');p.locator('#cl-auth-form').wait_for();assert not p.locator('[name=username]').input_value() and not p.locator('[name=password]').input_value();snap(p,'login');c.close()
                  c,p=login_actual(browser,'school',1440,900)
                  try:
                      go(p,'dashboard');snap(p,'overview')
                      go(p,'class-analysis');snap(p,'analysis')
                      toggle=p.get_by_role('button',name='切换深色模式',exact=True);toggle.click();p.wait_for_function("()=>document.documentElement.dataset.v45Dark==='true'")
                      go(p,'dashboard');snap(p,'dark')
                      p.reload(wait_until='domcontentloaded');page_ready(p);p.wait_for_function("()=>document.documentElement.dataset.v45Dark==='true'")
                      pref=get(c,'/api/auth/preferences');assert pref['preferences']['appearance']['theme']=='dark'
                  finally:c.close()
                  c,p=login_actual(browser,'manager',1440,900)
                  try:
                      assert p.evaluate("()=>document.documentElement.dataset.v45Dark")!='true','school dark leaked into separate account'
                      go(p,'score-approvals');snap(p,'approval')
                  finally:c.close()
                  assert not errors and not http_errors
                  return {'screenshots':[p.name for p in sorted(target.glob('*.png'))],'fictional':True,'darkAfterReload':True,'otherAccountLight':True}
              step('public release actual five views and logged-in dark mode persisted & isolated',public_views,strict=True)
          elif args.seg_only:
              for _ in range(3):
                  c,p=login_actual(browser,'school',1440,900)
                  try:step(f'actual liquid segmented tabs repeated {_+1}',lambda:liquid_tabs_probe(p))
                  finally:c.close()
          elif args.table_only:
              for w,h,mode in [(1440,900,'light'),(1440,900,'dark'),(390,844,'light')]:
                  step(f'{w} {mode} retained real 120-row table header/key columns',lambda w=w,h=h,mode=mode:score_table_probe(browser,w,h,mode))
          elif args.spot_check:
              spot_check(browser)
          else:
              for w,h in [(1440,900),(390,844)] if args.baseline or args.quick else [(1440,900),(1366,768),(390,844),(768,1024)]:
                  step(f'{w} 实际登录注册页面',lambda w=w,h=h:auth_views(browser,w,h))
              if args.baseline or args.quick:
                  for w,h in [(1440,900),(1366,768)]:
                      step(f'{w} desktop launch',lambda w=w,h=h:(lambda pair:pair[0].close())(view_suite(browser,'school',w,h,MAIN if w==1440 else ['dashboard','scores','class-analysis','settings'],('light','dark') if w==1440 else ('light',))))
              else:
                  for w,h in [(1440,900),(1366,768)]:
                      step(f'{w} desktop launch',lambda w=w,h=h:(lambda pair:pair[0].close())(view_suite(browser,'school',w,h,ALL if w==1440 else ALL,('light','dark'))))
              for w,h in [(390,844),(768,1024)] if not args.baseline else [(390,844)]:
                  step(f'{w} mobile/tablet launch',lambda w=w,h=h:(lambda pair:pair[0].close())(view_suite(browser,'school',w,h,['dashboard','scores','settings','class-analysis','score-approvals'] if args.quick and not args.baseline else ['dashboard','scores','settings'] if args.quick else ['dashboard','scores','class-analysis','settings','ai-chat','score-approvals'] if not args.baseline else ['dashboard','scores','class-analysis'],('light','dark') if not args.baseline and not args.quick else ('light',))))
              for role in (['manager','teacher'] if args.quick else ['lead','manager','teacher','other']):
                  c,p=login_actual(browser,role,1440,900)
                  try:
                    for v in ['dashboard','scores','score-approvals','rbac'] if role!='other' else ['score-approvals']:
                        step(f'role {role}/{v}',lambda v=v:(go(p,v),inspect(p,role,v,'light'),capture(p,role,v,'light'))[-1])
                    if role=='teacher':
                        step('teacher only assigned class and math; no forbidden class affairs menu',lambda:teacher_scope(c,p))
                    if role=='manager':step('score correction real modal keyboard opening/focus/closing',lambda:modal_probe(p))
                  finally:c.close()
              c,p=login_actual(browser,'school',1440,900)
              try:
                  step('rapid real nav, interrupted animation and keyboard focus',lambda:indicator_probe(p))
                  if not args.baseline:
                    step('expanded sidebar -> compact icon rail -> restore',lambda:rail_probe(p))
                    step('liquid segmented tabs real rapid switch, measured indicator position',lambda:liquid_tabs_probe(p))
                    step('900px sidebar footer account visible, clickable settings',lambda:footer_probe(p))
              finally:c.close()
              step('reduced-motion actual browser preference',lambda:reduced_probe(browser))
              if not args.baseline:
                  step('390px folded page tools expand and actual density/navigation controls',lambda:mobile_tools_probe(browser))
                  if not args.quick:step('dark mode login and registration persisted through sign-out',lambda:dark_auth(browser,1440,900))
                  if args.label=='revision':
                      for w,h,mode in [(1440,900,'light'),(1440,900,'dark'),(390,844,'light')]:
                          step(f'{w} {mode} retained real 120-row table header/key columns',lambda w=w,h=h,mode=mode:score_table_probe(browser,w,h,mode))
          browser.close()
      finally:
        if proc.stdin:proc.stdin.close()
        try:proc.wait(timeout=5)
        except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=5)
report={'rootVersion':root.name,'label':args.label,'browser':'Chrome headless Playwright','sourceData':'fictional isolated test database; no customer data; no external model','seed':seed,'screenshots':screens,'metrics':metrics,'results':results,'warnings':warnings,'pageErrors':errors,'serverErrors':http_errors,'notVerified':['real external AI provider / live fee / semantic quality','separate customer Windows & actual native desktop transparency','hardware-specific 60 fps and all pixel contrast; CSS gradient/blur samples not measurable by solid-color approximation']}
(out/'visual-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8')
print('VISUAL_RESULT',json.dumps({'label':args.label,'pass':sum(x['status']=='PASS' for x in results),'fail':sum(x['status']=='FAIL' for x in results),'screenshots':len(screens),'warnings':len(warnings),'pageErrors':len(errors),'serverErrors':len(http_errors)},ensure_ascii=False),flush=True)
raise SystemExit(1 if any(x['status']=='FAIL' for x in results) or errors or http_errors else 0)
