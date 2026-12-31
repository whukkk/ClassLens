"""Capture real Grade & Approval UI with isolated synthetic DB. Usage: python grade-glass-visual.py [before|after]."""
from pathlib import Path
import tempfile, subprocess, os, json, time, shutil, base64, sys, re
from playwright.sync_api import sync_playwright, expect
root=Path(__file__).resolve().parents[1]
which=sys.argv[1] if len(sys.argv)>1 else 'after'
src=root.parent/'ClassLens-5.1' if which=='before' else root
out=Path(os.environ.get('CLASSLENS_QA_OUTPUT',str(root/'visual-evidence'/'grades')))
out.mkdir(exist_ok=True,parents=True)
password='Glass-grade-test-2026!'
with tempfile.TemporaryDirectory(prefix='grade-glass-') as tmp:
    tmp=Path(tmp); ready=tmp/'ready.json'; log=tmp/'server.log'
    with log.open('w',encoding='utf-8') as logs:
      proc=subprocess.Popen([shutil.which('node'),str(src/'server/server.cjs'),'--data-dir',str(tmp/'data'),'--port','0','--ready-file',str(ready)],stdout=logs,stderr=logs,stdin=subprocess.PIPE,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
      try:
        for _ in range(200):
          if proc.poll() is not None:raise AssertionError(log.read_text(encoding='utf-8'))
          if ready.exists():break
          time.sleep(.15)
        base=json.loads(ready.read_text(encoding='utf-8'))['url']
        with sync_playwright() as pw:
          browser=pw.chromium.launch(channel='chrome',headless=True)
          def context():return browser.new_context(viewport={'width':1440,'height':1000},device_scale_factor=1,extra_http_headers={'Origin':base})
          admin=context(); lead=context(); manager=context(); teacher=context()
          def req(ctx,method,path,body=None):
            r=ctx.request.fetch(base+path,method=method,data=body,headers={'Origin':base})
            assert r.ok,(method,path,r.status,r.text());return r.json()
          def post(ctx,path,body):return req(ctx,'POST',path,body)
          def login(ctx,u):post(ctx,'/api/auth/login',{'username':u,'password':password})
          post(admin,'/api/auth/setup',{'username':'visualadmin','password':password,'confirmPassword':password,'displayName':'教务管理员','organization':'示范中学 · 虚构验收','gradeName':'初一','classNames':['七年级一班','七年级二班']})
          def make(ctx,name,role,classes,subs,desc):
            post(ctx,'/api/auth/users',{'username':name,'password':password,'confirmPassword':password,'displayName':desc,'role_code':role,'allowed_grades':['初一'],'allowed_classes':classes,'allowed_subjects':subs})
          make(admin,'visuallead','grade_lead',[],[],'李组长');login(lead,'visuallead')
          make(lead,'visualmanager','homeroom_teacher',['七年级一班'],[],'周老师');login(manager,'visualmanager')
          make(manager,'visualteacher','subject_teacher',['七年级一班'],['数学'],'吴老师');login(teacher,'visualteacher')
          pupils=[]
          for i in range(28):
            cls='七年级一班' if i<25 else '七年级二班'
            st=post(admin,'/api/students/roster',{'name':'虚构学生'+str(i+1).zfill(2),'no':'V'+str(i+1).zfill(3),'className':cls})['student']['student_uid']
            pupils.append(st)
          exams=[]
          subjects=['数学','语文','英语','物理','历史','地理']
          for e,(name,date) in enumerate([('七年级十月阶段测评','2026-10-23'),('七年级十一月期中测评','2026-11-25'),('七年级十二月阶段测评','2026-12-23')]):
            scores=[]
            for i,uid in enumerate(pupils):
              for k,sub in enumerate(subjects):
                score=round(52+((i*11+k*7+e*5)%43),1)
                if i==0 and k==0: score=78
                scores.append({'uid':uid,'subject':sub,'status':'PRESENT','score':score})
            r=post(admin,'/api/v45/intake/save',{'title':name,'date':date,'type':'月考','classes':['七年级一班','七年级二班'],'subjects':[{'name':s,'full':100} for s in subjects],'newStudents':[],'scores':scores,'papers':[]})
            exams.append(r['exam']['exam_id'])
          proof={'data':'data:text/plain;base64,'+base64.b64encode(b'Synthetic audit evidence').decode(),'name':'虚构评分复核说明.txt','size':24,'type':'text/plain'}
          for i in (0,1,2):
            old=78 if i==0 else round(52+((i*11+2*5)%43),1)
            result=post(teacher,'/api/v4/corrections',{'examId':exams[-1],'studentUid':pupils[i],'subject':'数学','status':'PRESENT','score':old+4,'reason':'经核对原始评分记录，申请更正统计误差。','proof':proof})
            if i==1:post(manager,'/api/v4/corrections/'+(result.get('item') or result.get('correction') or result)['id'],{'decision':'APPROVED','opinion':'已核对评分记录'})
            if i==2:post(manager,'/api/v4/corrections/'+(result.get('item') or result.get('correction') or result)['id'],{'decision':'REJECTED','opinion':'请补充原始凭证'})
          errors=[]
          def page_for(ctx):
            p=ctx.new_page();p.set_default_timeout(10000);p.on('pageerror',lambda e:errors.append(str(e)));p.on('dialog',lambda d:d.accept());p.goto(base,wait_until='domcontentloaded');expect(p.locator('body.cl-authenticated')).to_be_visible();return p
          p=page_for(manager)
          if which=='after' and not p.locator('link[href*="grade-glass.css"]').count():
            print('NOTE staging stylesheet injected for isolated component visual testing; integration rerun will use actual link')
            p.add_style_tag(url=base+'/grade-glass.css')
          # Dismiss synthetic notification banner so it does not obscure screenshot headings.
          try:p.get_by_role('button',name='全部已读',exact=True).first.click(timeout=1500)
          except Exception:pass
          def align(el):el.evaluate('''e=>{const c=e.closest(".card")||e;c.scrollIntoView({block:"start"});window.scrollBy(0,-92)}''')
          def go(view):
            p.locator('#nav-list [data-view="'+view+'"]').click();expect(p.locator('#page-root')).not_to_have_attribute('aria-busy','true');p.wait_for_timeout(650)
          def snap(name):
            p.screenshot(path=str(out/f'{which}-{name}.png'),animations='disabled')
          def capture_scores(label):
            go('scores');table=p.locator('table.data-table').filter(has=p.locator('button[onclick*="editCellScore"]')).first
            expect(table).to_be_visible();align(table);p.wait_for_timeout(200)
            snap('scores-'+label)
            if which=='after':
              wrap=table.locator('xpath=..');assert wrap.evaluate('(e)=>e.scrollHeight>e.clientHeight'),"dense table should have internal scroll"
              assert table.locator('thead th').first.evaluate('(e)=>getComputedStyle(e).position')=='sticky'
              assert table.locator('tbody td').first.evaluate('(e)=>getComputedStyle(e).position')=='sticky'
              assert 'tabular-nums' in table.locator('button[onclick*="editCellScore"]').first.evaluate('(e)=>getComputedStyle(e).fontVariantNumeric')
              wrap.evaluate('(e)=>{e.scrollTop=180;e.scrollLeft=140}');p.wait_for_timeout(80)
              snap('scores-scroll-'+label)
              wrap.evaluate('(e)=>{e.scrollTop=0;e.scrollLeft=0}')
          def capture_approvals(label):
            go('score-approvals');expect(p.locator('.v41-ticket')).to_have_count(3)
            align(p.locator('.v41-ticket').first);p.wait_for_timeout(200);snap('approval-'+label)
            p.locator('.v41-ticket').filter(has_text='待审核').get_by_role('button',name='批准修正',exact=True).click()
            d=p.locator('dialog[open]').last;expect(d).to_be_visible()
            if which=='after':expect(d.locator('.grade-review-context')).to_be_visible()
            p.wait_for_timeout(240);snap('drawer-'+label)
            if which=='after':
              vals=p.locator('.v41-status').evaluate_all('''els=>els.map(e=>{const s=getComputedStyle(e);return [s.color,s.backgroundColor,e.textContent]})''')
              def luminance(color):
                v=[int(x)/255 for x in re.findall(r'\d+',color)[:3]]
                v=[x/12.92 if x<=.04045 else ((x+.055)/1.055)**2.4 for x in v]
                return .2126*v[0]+.7152*v[1]+.0722*v[2]
              for fg,bg,label_state in vals:
                x,y=luminance(fg),luminance(bg);ratio=(max(x,y)+.05)/(min(x,y)+.05)
                assert ratio>=4.5,(label,label_state,ratio,fg,bg)
              box=d.bounding_box();assert box and box['x']>p.viewport_size['width']*.45,box
              assert box['height']>p.viewport_size['height']*.6,box
            d.get_by_role('button',name='取消',exact=True).click()
          def capture_analysis(label):
            go('class-analysis');p.locator('#page-root').evaluate('(e)=>e.scrollIntoView({block:"start"})');p.wait_for_timeout(550);snap('analysis-'+label)
          def check_trend(view):
            go(view)
            trend=p.locator('svg.v47-trend').first
            expect(trend).to_be_visible();trend.evaluate('(e)=>e.scrollIntoView({block:"center"})')
            p.wait_for_timeout(550)
            result=trend.evaluate('''async e=>{
              const data=e.querySelector('.v47-trend-data');
              const points=[...data.querySelectorAll('.v46-data-dot')],labels=[...data.querySelectorAll('text')];
              const values=labels.map(n=>parseFloat(n.textContent)),original=points.map(n=>Number(n.getAttribute('cy')));
              if(values.length<2||points.length!==values.length)return {error:'insufficient real data',values};
              window.v48Charts.replay(document.getElementById('page-root'));
              const t0=performance.now(),frames=[];
              while(performance.now()-t0<630){
                await new Promise(requestAnimationFrame);
                const ys=points.map(n=>Number(n.getAttribute('cy'))),opacity=labels.map(n=>Number(getComputedStyle(n).opacity));
                frames.push({time:performance.now()-t0,ys,opacity,state:e.dataset.v48Motion});
              }
              const violations=[];for(const f of frames)for(let i=1;i<values.length;i++){if((values[i]-values[i-1])*(f.ys[i]-f.ys[i-1])>.025)violations.push(f.time)}
              return {values,original,final:points.map(n=>Number(n.getAttribute('cy'))),state:e.dataset.v48Motion,violations,mid:frames.filter(f=>f.state==='running'&&f.opacity.every(o=>o===0)).length,frameCount:frames.length};
            }''')
            assert not result.get('error'),result
            assert not result['violations'],result
            assert result['mid']>0 and result['state']=='done',result
            assert result['original']==result['final'],result
            print('PASS trend direction',view,result['values'],'frames',result['frameCount'],'accuracy preserved',flush=True)
          if which=='after':
            check_trend('dashboard');check_trend('class-analysis')
            go('score-approvals')
            ticket=p.locator('.v41-ticket').filter(has_text='待审核')
            with p.expect_download() as dl:ticket.get_by_role('button',name='查看证明',exact=True).click()
            proof_path=tmp/'proof-check.txt';dl.value.save_as(proof_path)
            assert proof_path.read_bytes()==b'Synthetic audit evidence'
            print('PASS actual proof download bytes',flush=True)
          capture_scores('light');capture_approvals('light');capture_analysis('light')
          go('settings');p.get_by_role('button',name='深色模式').click();p.wait_for_timeout(200)
          assert p.locator('html').get_attribute('data-v45-dark')=='true'
          capture_scores('dark');capture_approvals('dark');capture_analysis('dark')
          if which=='after':
            p.emulate_media(reduced_motion='reduce');go('score-approvals');p.locator('.v41-ticket').filter(has_text='待审核').get_by_role('button',name='批准修正',exact=True).click()
            d=p.locator('dialog[open]').last;assert d.evaluate('(e)=>getComputedStyle(e).animationName')=='none'
            d.get_by_role('button',name='取消',exact=True).click()
            # Check mobile approval layout and native dialog controls using the real nav.
            p.set_viewport_size({'width':390,'height':844})
            p.wait_for_timeout(200)
            p.get_by_role('button',name='展开侧边栏').click()
            p.locator('#nav-list [data-view="score-approvals"]').click()
            expect(p.locator('#page-root')).not_to_have_attribute('aria-busy','true')
            assert p.evaluate('document.documentElement.scrollWidth')<=392
            p.locator('.v41-ticket').filter(has_text='待审核').get_by_role('button',name='批准修正',exact=True).click()
            d=p.locator('dialog[open]').last;box=d.bounding_box();assert box and box['x']>=0 and box['x']+box['width']<=391,box
            expect(d.locator('.grade-review-context')).to_be_visible()
            snap('drawer-mobile-dark')
            d.get_by_role('button',name='取消',exact=True).click()
            print('PASS mobile drawer & page overflow',flush=True)
          assert not errors,errors
          print('PASS',which,'synthetic students 28; 3 exams 6 subjects; actual grade, approval, drawer & analysis light/dark; zero JS errors. Evidence',out)
          browser.close()
      finally:
        if proc.stdin:proc.stdin.close()
        try:proc.wait(timeout=5)
        except subprocess.TimeoutExpired:proc.terminate();proc.wait()
